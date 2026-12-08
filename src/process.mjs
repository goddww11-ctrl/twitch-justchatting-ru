import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

function bin(name, fallback) {
  return process.env[name] || fallback;
}

function asBool(value, fallback = false) {
  if (value === undefined || value === null || value === '') return fallback;
  return ['1', 'true', 'yes', 'on'].includes(String(value).toLowerCase());
}

function escDrawText(text = '') {
  // Escape for ffmpeg drawtext: \ : ' and also % and newlines
  return String(text)
    .replace(/\\/g, '\\\\')
    .replace(/:/g, '\\:')
    .replace(/'/g, "\\'")
    .replace(/%/g, '\\%')
    .replace(/\r?\n/g, ' ')
    .replace(/\[/g, '\\[')
    .replace(/\]/g, '\\]');
}

async function run(cmd, args, opts = {}) {
  try {
    const { stdout, stderr } = await execFileAsync(cmd, args, {
      maxBuffer: 20 * 1024 * 1024,
      ...opts,
    });
    return { stdout, stderr };
  } catch (err) {
    const stderr = err?.stderr || '';
    const stdout = err?.stdout || '';
    const msg = [err?.message, stderr.slice(-2000), stdout.slice(-500)].filter(Boolean).join('\n');
    throw new Error(`Command failed: ${cmd} ${args.join(' ')}\n${msg}`);
  }
}

export async function probeDuration(filePath) {
  const ffprobe = bin('FFPROBE_PATH', 'ffprobe');
  try {
    const { stdout } = await run(ffprobe, [
      '-v', 'error',
      '-show_entries', 'format=duration',
      '-of', 'default=noprint_wrappers=1:nokey=1',
      filePath,
    ]);
    const n = Number(String(stdout).trim());
    return Number.isFinite(n) && n > 0 ? n : null;
  } catch {
    return null;
  }
}

async function makeThumbnail({ ffmpeg, inputPath, outputPath, seek }) {
  await run(ffmpeg, [
    '-y',
    '-ss', String(seek),
    '-i', inputPath,
    '-frames:v', '1',
    '-vf', 'scale=1080:1920:force_original_aspect_ratio=decrease,pad=1080:1920:(ow-iw)/2:(oh-ih)/2:black',
    outputPath,
  ]);
  return outputPath;
}

function buildShortsFilter({ clip, duration, watermarkText, watermarkImage, captions }) {
  const maxDur = Math.max(1, duration);
  // Blurred vertical background + centered foreground.
  const filters = [];
  filters.push('[0:v]scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,boxblur=20:1,eq=brightness=-0.06[bg]');
  filters.push('[0:v]scale=1080:1920:force_original_aspect_ratio=decrease[fg]');
  filters.push('[bg][fg]overlay=(W-w)/2:(H-h)/2[base]');

  let last = 'base';

  if (captions) {
    const title = escDrawText((clip.title || 'Twitch Clip').slice(0, 90));
    const author = escDrawText(`@${clip.broadcasterName || 'twitch'} • clip by ${clip.creatorName || 'unknown'}`);
    // top caption box text (two lines drawn separately for readability)
    filters.push(`[${last}]drawtext=text='${title}':fontcolor=white:fontsize=52:borderw=3:bordercolor=black@0.85:x=(w-text_w)/2:y=180:box=1:boxcolor=black@0.35:boxborderw=24:enable='between(t,0,${Math.min(maxDur, 6).toFixed(2)})'[t1]`);
    last = 't1';
    filters.push(`[${last}]drawtext=text='${author}':fontcolor=white:fontsize=34:borderw=2:bordercolor=black@0.85:x=(w-text_w)/2:y=280:box=1:boxcolor=black@0.25:boxborderw=16:enable='between(t,0,${Math.min(maxDur, 6).toFixed(2)})'[t2]`);
    last = 't2';
  }

  if (watermarkImage) {
    filters.push(`[1:v]scale=180:-1[wm]`);
    filters.push(`[${last}][wm]overlay=W-w-40:H-h-260[vwm]`);
    last = 'vwm';
  }

  if (watermarkText) {
    const wm = escDrawText(watermarkText.slice(0, 80));
    filters.push(`[${last}]drawtext=text='${wm}':fontcolor=white@0.95:fontsize=36:borderw=2:bordercolor=black@0.8:x=(w-text_w)/2:y=H-170:box=1:boxcolor=black@0.25:boxborderw=14[vout]`);
    last = 'vout';
  }

  // If no optional overlays added, rename base to vout.
  if (last !== 'vout') {
    // last is base/t2/vwm; ensure final label is vout
    filters.push(`[${last}]copy[vout]`);
  }

  return filters.join(';');
}

export async function processClipForShorts(clip, inputPath, { tmpDir }) {
  const enabled = asBool(process.env.PROCESS_VIDEO, true);
  if (!enabled) return { outputPath: inputPath, processed: false };

  const ffmpeg = bin('FFMPEG_PATH', 'ffmpeg');
  const maxDuration = Math.max(5, Number(process.env.MAX_DURATION_SECONDS || 59));
  const loudnorm = asBool(process.env.LOUDNORM, true);
  const captions = asBool(process.env.CAPTIONS, true);
  const muteAudio = asBool(process.env.MUTE_AUDIO, false);
  const audioVolume = Number(process.env.AUDIO_VOLUME ?? 1);
  const makeThumb = asBool(process.env.MAKE_THUMBNAIL, true);
  const watermarkTextTpl = process.env.WATERMARK_TEXT ?? '@{broadcaster}';
  const watermarkText = watermarkTextTpl
    .replaceAll('{broadcaster}', clip.broadcasterName || '')
    .replaceAll('{creator}', clip.creatorName || '')
    .replaceAll('{title}', clip.title || '')
    .trim();
  const watermarkImage = process.env.WATERMARK_IMAGE ? path.resolve(process.env.WATERMARK_IMAGE) : '';

  if (watermarkImage) {
    try { await fs.access(watermarkImage); } catch { throw new Error(`WATERMARK_IMAGE not found: ${watermarkImage}`); }
  }

  const realDuration = await probeDuration(inputPath);
  const duration = Math.min(realDuration || maxDuration, maxDuration);

  const outputPath = path.join(tmpDir, `${clip.id}.short.mp4`);
  const thumbPath = path.join(tmpDir, `${clip.id}.thumb.jpg`);
  const srtPath = path.join(tmpDir, `${clip.id}.srt`);

  // Simple SRT "caption" metadata (useful as sidecar; also good for debugging).
  const srt = `1\n00:00:00,000 --> 00:00:0${Math.min(6, Math.floor(duration))},000\n${clip.title || 'Twitch clip'}\n@${clip.broadcasterName || ''} | clip by ${clip.creatorName || ''}\n\n`;
  await fs.writeFile(srtPath, srt, 'utf8');

  const filter = buildShortsFilter({ clip, duration, watermarkText, watermarkImage, captions });

  const args = ['-y'];
  args.push('-i', inputPath);
  if (watermarkImage) args.push('-i', watermarkImage);
  args.push(
    '-t', String(duration),
    '-filter_complex', filter,
    '-map', '[vout]',
  );
  if (muteAudio) {
    args.push('-an');
  } else {
    args.push('-map', '0:a?');
  }
  args.push(
    '-c:v', 'libx264',
    '-preset', process.env.X264_PRESET || 'veryfast',
    '-crf', process.env.X264_CRF || '23',
    '-pix_fmt', 'yuv420p',
    '-r', '30',
  );

  if (!muteAudio) {
    const af = [];
    if (Number.isFinite(audioVolume) && audioVolume !== 1) {
      af.push(`volume=${audioVolume}`);
    }
    if (loudnorm) {
      // Single-pass loudnorm is pragmatic for short clips.
      af.push('loudnorm=I=-16:TP=-1.5:LRA=11');
    }
    if (af.length) args.push('-af', af.join(','));
    args.push('-c:a', 'aac', '-b:a', '128k', '-ar', '44100');
  }
  args.push('-movflags', '+faststart', outputPath);

  console.log(' Running ffmpeg for Shorts processing...');
  await run(ffmpeg, args);

  let thumbnailPath = null;
  if (makeThumb) {
    try {
      const seek = Math.min(2, Math.max(0, duration / 3)).toFixed(2);
      await makeThumbnail({ ffmpeg, inputPath: outputPath, outputPath: thumbPath, seek });
      thumbnailPath = thumbPath;
    } catch (err) {
      console.warn(` Thumbnail generation failed: ${err.message}`);
    }
  }

  return { outputPath, thumbnailPath, srtPath, processed: true, duration };
}
