import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { env, intEnv, loadEnvFile, required } from './env.mjs';
import { getTopClips } from './twitch.mjs';
import { downloadClip } from './download.mjs';
import { processClipForShorts } from './process.mjs';
import { getAccessToken, uploadThumbnail, uploadVideo } from './youtube.mjs';
import { describeStateBackend, isUploaded, loadState, markUploaded, saveState } from './state.mjs';
import { sendTelegramNotification } from './telegram.mjs';

function daysAgoIso(days) {
  return new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();
}

function resolveSource() {
  const mode = (env('TWITCH_SOURCE_MODE') || (env('TWITCH_CATEGORY') ? 'category' : 'broadcaster')).toLowerCase();
  if (mode === 'category') {
    const categoryName = env('TWITCH_CATEGORY', 'Just Chatting');
    const language = (env('TWITCH_LANGUAGE', 'RU') || '').trim();
    return {
      mode,
      categoryName,
      language,
      label: `category:${categoryName}${language ? ` lang=${language}` : ''}`,
    };
  }

  const broadcasterLogin = required('TWITCH_BROADCASTER_LOGIN');
  return {
    mode,
    broadcasterLogin,
    label: `twitch.tv/${broadcasterLogin}`,
  };
}

function parseForceIds() {
  const raw = env('FORCE_CLIP_IDS', '');
  return new Set(
    raw
      .split(/[\s,]+/)
      .map((s) => s.trim())
      .filter(Boolean)
  );
}

export async function run(options = {}) {
  loadEnvFile();

  const dryRun = options.dryRun ?? process.argv.includes('--dry-run');
  const lookbackDays = intEnv('LOOKBACK_DAYS', 7);
  const clipCount = Math.min(Math.max(intEnv('CLIP_COUNT', 5), 1), 100);
  const stateFile = env('STATE_FILE', './data/state.json');
  const tmpDir = env('TMP_DIR', path.join(os.tmpdir(), 'twitch-justchatting-ru'));
  const privacyStatus = env('YOUTUBE_PRIVACY_STATUS', 'private');
  const titleTemplate = env('YOUTUBE_TITLE_TEMPLATE', '{title} | {broadcaster} #Shorts');
  const source = resolveSource();
  const forceIds = parseForceIds();

  const now = new Date();
  const startedAtIso = daysAgoIso(lookbackDays);
  console.log(`[twitch-clips] period: ${startedAtIso} .. ${now.toISOString()}`);
  console.log(`[twitch-clips] mode: ${dryRun ? 'dry-run' : 'upload'}`);
  console.log(`[twitch-clips] source: ${source.label}`);
  console.log(`[twitch-clips] state: ${describeStateBackend(stateFile)}`);
  if (forceIds.size) console.log(`[twitch-clips] force reupload ids: ${[...forceIds].join(', ')}`);

  const result = await getTopClips({
    broadcasterLogin: source.broadcasterLogin,
    categoryName: source.categoryName,
    language: source.language,
    startedAt: new Date(startedAtIso),
    endedAt: now,
    first: clipCount,
    lookbackDays,
  });
  const clips = result.clips || [];
  console.log(`[twitch-clips] scanned ${result.scanned || 0} clips (range=${result.range || 'n/a'})`);

  if (clips.length === 0) {
    console.log('No clips found for this period.');
    return { ok: true, found: 0, uploaded: 0, dryRun, range: result.range };
  }

  console.log(`Found ${clips.length} clips (top by views):`);
  for (const [i, clip] of clips.entries()) {
    console.log(` ${i + 1}. [${clip.viewCount} views] ${clip.title} - ${clip.broadcasterName} (${clip.creatorName}) - ${clip.url}`);
  }

  const state = await loadState(stateFile);
  const pending = clips.filter((clip) => forceIds.has(String(clip.id)) || !isUploaded(state, clip.id));
  if (pending.length === 0) {
    console.log('Nothing new to upload (all clips already in state).');
    return { ok: true, found: clips.length, uploaded: 0, dryRun, skipped: clips.length, range: result.range };
  }

  console.log(`New clips to upload: ${pending.length}`);
  if (dryRun) {
    for (const clip of pending) {
      console.log(` DRY RUN: would download, process as Short, upload ${clip.id} (${clip.title})`);
    }
    return { ok: true, found: clips.length, pending: pending.length, uploaded: 0, dryRun, range: result.range };
  }

  const youtubeAccessToken = await getAccessToken({
    clientId: required('YOUTUBE_CLIENT_ID'),
    clientSecret: required('YOUTUBE_CLIENT_SECRET'),
    refreshToken: required('YOUTUBE_REFRESH_TOKEN'),
  });

  await fs.mkdir(tmpDir, { recursive: true });

  const uploaded = [];
  for (const clip of pending) {
    console.log(`\nDownloading ${clip.id}: ${clip.title}`);
    const downloaded = await downloadClip(clip, { tmpDir });
    console.log(` Downloaded ${downloaded.bytes} bytes from ${downloaded.sourceUrl}`);

    let processed = null;
    try {
      processed = await processClipForShorts(clip, downloaded.filePath, { tmpDir });
      if (processed.processed) {
        console.log(` Processed for Shorts: ${processed.outputPath} (${processed.duration?.toFixed?.(1) ?? '?'}s)`);
      }

      console.log(` Uploading to YouTube (${privacyStatus})...`);
      const uploadResult = await uploadVideo({
        accessToken: youtubeAccessToken,
        filePath: processed.outputPath,
        clip,
        privacyStatus,
        titleTemplate,
      });
      console.log(` Uploaded: ${uploadResult.url || uploadResult.videoId}`);

      if (processed.thumbnailPath && uploadResult.videoId) {
        try {
          await uploadThumbnail({
            accessToken: youtubeAccessToken,
            videoId: uploadResult.videoId,
            thumbnailPath: processed.thumbnailPath,
          });
          console.log(' Thumbnail uploaded.');
        } catch (err) {
          console.warn(` Thumbnail upload skipped: ${err.message}`);
        }
      }

      markUploaded(state, clip.id, {
        twitchUrl: clip.url,
        title: clip.title,
        creatorName: clip.creatorName,
        broadcasterName: clip.broadcasterName,
        broadcasterLogin: clip.broadcasterLogin || null,
        viewCount: clip.viewCount,
        createdAt: clip.createdAt,
        language: clip.language || null,
        youtubeVideoId: uploadResult.videoId,
        youtubeUrl: uploadResult.url,
        processedAsShort: Boolean(processed.processed),
      });
      await saveState(stateFile, state);

      try {
        const tgText = [
          '🎬 Новый ролик загружен',
          '',
          `${clip.title} | ${clip.broadcasterName}`,
          uploadResult.url || `https://www.youtube.com/watch?v=${uploadResult.videoId}`,
        ].join('\n');
        const tg = await sendTelegramNotification({
          botToken: env('TELEGRAM_BOT_TOKEN'),
          chatId: env('TELEGRAM_CHAT_ID'),
          text: tgText,
        });
        if (tg?.skipped) {
          console.log(` Telegram notification skipped: ${tg.reason}`);
        } else {
          console.log(' Telegram notification sent.');
        }
      } catch (err) {
        console.warn(` Telegram notification failed: ${err.message}`);
      }

      uploaded.push({ clipId: clip.id, youtubeVideoId: uploadResult.videoId, youtubeUrl: uploadResult.url });
    } finally {
      await fs.rm(downloaded.filePath, { force: true });
      if (processed?.outputPath && processed.outputPath !== downloaded.filePath) {
        await fs.rm(processed.outputPath, { force: true });
      }
      if (processed?.thumbnailPath) await fs.rm(processed.thumbnailPath, { force: true });
      if (processed?.srtPath) await fs.rm(processed.srtPath, { force: true });
    }
  }

  console.log(`\nDone. State: ${describeStateBackend(stateFile)}`);
  return { ok: true, found: clips.length, uploaded: uploaded.length, videos: uploaded, dryRun, range: result.range };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  run().catch((err) => {
    console.error('\nERROR:', err.message);
    process.exitCode = 1;
  });
}
