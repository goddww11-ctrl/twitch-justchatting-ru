import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { env, intEnv, loadEnvFile, required } from './env.mjs';
import { getBroadcasterTopClips, getTopClips } from './twitch.mjs';
import { downloadClip } from './download.mjs';
import { processClipForShorts } from './process.mjs';
import { getAccessToken, uploadThumbnail, uploadVideo } from './youtube.mjs';
import { describeStateBackend, loadState, markUploaded, saveState } from './state.mjs';
import { sendTelegramNotification } from './telegram.mjs';
import { describeConfigBackend, getRuntimeConfigStatus, loadRuntimeConfig } from './config-store.mjs';
import { parsePinnedThresholds, selectClipsForUpload } from './select-clips.mjs';
import { DEFAULT_PINNED_MIN_VIEWS, describeSettingsBackend, loadSettings } from './settings.mjs';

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



function parseForceIds(value = env('FORCE_CLIP_IDS', '')) {
  const raw = Array.isArray(value) ? value.join(',') : String(value || '');
  return new Set(
    raw
      .split(/[\s,]+/)
      .map((s) => s.trim())
      .filter(Boolean)
  );
}

function pick(...values) {
  for (const value of values) {
    if (value === undefined || value === null) continue;
    if (typeof value === 'string' && value.trim() === '') continue;
    return value;
  }
  return undefined;
}

async function resolveYoutubeAuth(options = {}) {
  let stored = { config: {}, exists: false };
  const cfgStatus = await getRuntimeConfigStatus();
  if (cfgStatus.configuredEncryption) {
    try {
      stored = await loadRuntimeConfig();
    } catch (err) {
      console.warn(`[twitch-clips] runtime config read failed: ${err?.message || err}`);
    }
  }

  const directAccessToken = pick(options.youtubeAccessToken, env('YOUTUBE_ACCESS_TOKEN'), stored.config.youtubeAccessToken);
  if (directAccessToken) {
    return { accessToken: String(directAccessToken).trim(), source: 'access_token' };
  }

  const refreshToken = pick(options.youtubeRefreshToken, env('YOUTUBE_REFRESH_TOKEN'), stored.config.youtubeRefreshToken);
  const clientId = pick(options.youtubeClientId, env('YOUTUBE_CLIENT_ID'), stored.config.youtubeClientId);
  const clientSecret = pick(options.youtubeClientSecret, env('YOUTUBE_CLIENT_SECRET'), stored.config.youtubeClientSecret);

  const missing = [];
  if (!clientId) missing.push('YOUTUBE_CLIENT_ID');
  if (!clientSecret) missing.push('YOUTUBE_CLIENT_SECRET');
  if (!refreshToken) missing.push('YOUTUBE_REFRESH_TOKEN');
  if (missing.length) {
    throw new Error(
      `Missing YouTube auth. Set env, save encrypted runtime config, or pass youtubeAccessToken/youtubeRefreshToken. Missing: ${missing.join(', ')}`
    );
  }

  const accessToken = await getAccessToken({
    clientId: String(clientId),
    clientSecret: String(clientSecret),
    refreshToken: String(refreshToken),
  });

  const source = pick(options.youtubeRefreshToken)
    ? 'runtime_request_refresh_token'
    : env('YOUTUBE_REFRESH_TOKEN')
      ? 'env_refresh_token'
      : stored.config.youtubeRefreshToken
        ? 'stored_refresh_token'
        : 'refresh_token';

  return { accessToken, source };
}

export async function run(options = {}) {
  loadEnvFile();

  const dryRun = options.dryRun ?? process.argv.includes('--dry-run');
  const lookbackDays = Number(pick(options.lookbackDays, intEnv('LOOKBACK_DAYS', 7)));
  const clipCount = Math.min(Math.max(Number(pick(options.clipCount, intEnv('CLIP_COUNT', 5))), 1), 100);
  const stateFile = String(pick(options.stateFile, env('STATE_FILE', './data/state.json')));
  const tmpDir = String(pick(options.tmpDir, env('TMP_DIR', path.join(os.tmpdir(), 'twitch-justchatting-ru'))));
  const privacyStatus = String(pick(options.privacyStatus, env('YOUTUBE_PRIVACY_STATUS', 'private')));
  const titleTemplate = String(pick(options.titleTemplate, env('YOUTUBE_TITLE_TEMPLATE', '{title} | {broadcaster} #Shorts')));
  const source = resolveSource();
  const forceIds = parseForceIds(pick(options.forceClipIds, env('FORCE_CLIP_IDS', '')));
  const settings = await loadSettings();
  const pinnedMinViewsRaw = pick(
    options.pinnedMinViews,
    settings.pinnedMinViews,
    env('PINNED_MIN_VIEWS')
  );
  const pinnedMinViewsParsed = Number(pinnedMinViewsRaw);
  const pinnedMinViews = Number.isFinite(pinnedMinViewsParsed) && pinnedMinViewsParsed >= 0
    ? pinnedMinViewsParsed
    : DEFAULT_PINNED_MIN_VIEWS;
  const pinnedSource = pick(
    options.pinnedBroadcasters,
    settings.exists && settings.pinnedBroadcasters !== undefined ? settings.pinnedBroadcasters : undefined,
    env('PINNED_BROADCASTERS', '')
  );
  const pinnedThresholds = parsePinnedThresholds(pinnedSource, pinnedMinViews);

  const now = new Date();
  const startedAtIso = daysAgoIso(lookbackDays);
  console.log(`[twitch-clips] period: ${startedAtIso} .. ${now.toISOString()}`);
  console.log(`[twitch-clips] mode: ${dryRun ? 'dry-run' : 'upload'}`);
  console.log(`[twitch-clips] source: ${source.label}`);
  console.log(`[twitch-clips] state: ${describeStateBackend(stateFile)}`);
  console.log(`[twitch-clips] config: ${describeConfigBackend()}`);
  console.log(`[twitch-clips] settings: ${describeSettingsBackend()}${settings.exists ? '' : ' (not found, using env/defaults)'}`);
  if (forceIds.size) console.log(`[twitch-clips] force reupload ids: ${[...forceIds].join(', ')}`);
  console.log(
    `[twitch-clips] pinned: ${pinnedThresholds.size
      ? [...pinnedThresholds].map(([login, min]) => `${login}>${min}`).join(', ')
      : 'none'}`
  );

  const scanFirst = source.mode === 'category'
    ? Math.min(100, Math.max(clipCount, intEnv('SCAN_CLIPS_LIMIT', 100)))
    : clipCount;
  const result = await getTopClips({
    broadcasterLogin: source.broadcasterLogin,
    categoryName: source.categoryName,
    language: source.language,
    startedAt: new Date(startedAtIso),
    endedAt: now,
    first: scanFirst,
    lookbackDays,
  });
  const clips = [...(result.clips || [])];
  const seenClipIds = new Set(clips.map((clip) => String(clip.id)));

  if (pinnedThresholds.size) {
    const pinnedFirst = Math.min(100, Math.max(clipCount, intEnv('PINNED_SCAN_LIMIT', 100)));
    for (const [login, threshold] of pinnedThresholds) {
      try {
        const pinnedResult = await getBroadcasterTopClips({
          broadcasterLogin: login,
          startedAt: new Date(startedAtIso),
          endedAt: now,
          first: pinnedFirst,
          lookbackDays,
        });
        const found = pinnedResult.clips || [];
        let added = 0;
        for (const clip of found) {
          const id = String(clip.id);
          if (seenClipIds.has(id)) continue;
          seenClipIds.add(id);
          clips.push(clip);
          added++;
        }
        const above = found.filter((clip) => (Number(clip.viewCount) || 0) > threshold).length;
        console.log(
          `[twitch-clips] pinned ${login}: scanned ${pinnedResult.scanned || 0}, in period ${found.length}, >${threshold}: ${above}, added ${added}`
        );
      } catch (err) {
        console.warn(`[twitch-clips] pinned ${login}: fetch failed: ${err?.message || err}`);
      }
    }
  } else {
    console.log(`[twitch-clips] scanned ${result.scanned || 0} clips (range=${result.range || 'n/a'})`);
  }

  if (clips.length === 0) {
    console.log('No clips found for this period.');
    return { ok: true, found: 0, uploaded: 0, dryRun, range: result.range };
  }

  const state = await loadState(stateFile);
  const selection = selectClipsForUpload(clips, {
    clipCount,
    pinnedBroadcasters: pinnedThresholds,
    pinnedMinViews,
    uploadedIds: new Set(Object.keys(state.uploads || {})),
    forceIds,
  });
  const pending = selection.clips;
  console.log(
    `[twitch-clips] selected ${pending.length} (pinned: ${selection.pinnedCount}, pinned candidates: ${selection.pinnedAvailable})`
  );

  if (pending.length === 0) {
    console.log('Nothing new to upload (all candidates already in state).');
    return { ok: true, found: clips.length, uploaded: 0, dryRun, skipped: clips.length, range: result.range };
  }

  console.log('Selected clips for upload:');
  for (const [i, clip] of pending.entries()) {
    const login = String(clip.broadcasterLogin || '').toLowerCase();
    const pinnedThreshold = pinnedThresholds.get(login);
    const pinnedMark = pinnedThreshold !== undefined && (Number(clip.viewCount) || 0) > pinnedThreshold
      ? ` [PINNED >${pinnedThreshold}]`
      : '';
    console.log(` ${i + 1}.${pinnedMark} [${clip.viewCount} views] ${clip.title} - ${clip.broadcasterName} (${clip.creatorName}) - ${clip.url}`);
  }
  if (dryRun) {
    for (const clip of pending) {
      console.log(` DRY RUN: would download, process as Short, upload ${clip.id} (${clip.title})`);
    }
    return { ok: true, found: clips.length, pending: pending.length, uploaded: 0, dryRun, range: result.range };
  }

  const auth = await resolveYoutubeAuth(options);
  const youtubeAccessToken = auth.accessToken;
  console.log(`[twitch-clips] youtube auth: ok (${auth.source})`);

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
