import { execFile } from 'node:child_process';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

function bin(name, fallback) {
  return process.env[name] || fallback;
}

async function run(cmd, args, opts = {}) {
  try {
    return await execFileAsync(cmd, args, { maxBuffer: 20 * 1024 * 1024, ...opts });
  } catch (err) {
    const stderr = err?.stderr || '';
    const stdout = err?.stdout || '';
    const msg = [err?.message, stderr.slice(-2000), stdout.slice(-500)].filter(Boolean).join('\n');
    throw new Error(`Command failed: ${cmd} ${args.join(' ')}\n${msg}`);
  }
}

export async function downloadClip(clip, { tmpDir }) {
  const ytdlp = bin('YTDLP_PATH', 'yt-dlp');
  if (!clip?.url) throw new Error(`Clip ${clip?.id || '?'} has no URL`);

  await fsp.mkdir(tmpDir, { recursive: true });
  const outTemplate = path.join(tmpDir, `${clip.id}.%(ext)s`);

  // Download best pre-merged mp4 when possible. ffmpeg location helps remux/merge if needed.
  const args = [
    '-f', 'bv*[ext=mp4]+ba[ext=m4a]/b[ext=mp4]/best',
    '--no-playlist',
    '--no-progress',
    '--merge-output-format', 'mp4',
    '-o', outTemplate,
    clip.url,
  ];
  const ffmpegPath = process.env.FFMPEG_PATH;
  if (ffmpegPath) {
    const ffmpegDir = ffmpegPath.toLowerCase().endsWith('.exe') ? path.dirname(ffmpegPath) : ffmpegPath;
    args.splice(0, 0, '--ffmpeg-location', ffmpegDir);
  }

  await run(ytdlp, args);

  // yt-dlp may choose ext; find produced file.
  const files = await fsp.readdir(tmpDir);
  const match = files
    .filter((name) => name.startsWith(`${clip.id}.`) && !name.endsWith('.part') && !name.endsWith('.ytdl'))
    .map((name) => path.join(tmpDir, name))[0];

  if (!match) throw new Error(`yt-dlp finished but no file found for clip ${clip.id} in ${tmpDir}`);

  const stat = await fsp.stat(match);
  return { filePath: match, sourceUrl: clip.url, bytes: stat.size, contentType: 'video/mp4' };
}
