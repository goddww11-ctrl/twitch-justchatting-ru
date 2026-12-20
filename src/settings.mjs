import fs from 'node:fs/promises';
import path from 'node:path';
import { S3Client, GetObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3';
import { parsePinnedThresholds } from './select-clips.mjs';

export const DEFAULT_PINNED_MIN_VIEWS = 2000;

function isS3Configured() {
  return Boolean(
    process.env.YCF_STATE_BUCKET &&
    process.env.YC_S3_ACCESS_KEY_ID &&
    process.env.YC_S3_SECRET_ACCESS_KEY
  );
}

function makeS3() {
  return new S3Client({
    region: process.env.YC_S3_REGION || 'ru-central1',
    endpoint: process.env.YC_S3_ENDPOINT || 'https://storage.yandexcloud.net',
    credentials: {
      accessKeyId: process.env.YC_S3_ACCESS_KEY_ID,
      secretAccessKey: process.env.YC_S3_SECRET_ACCESS_KEY,
    },
  });
}

async function bodyToString(body) {
  if (!body) return '';
  if (typeof body.transformToString === 'function') return body.transformToString('utf-8');
  const chunks = [];
  for await (const chunk of body) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks).toString('utf8');
}

export function getSettingsKey() {
  return process.env.YCF_SETTINGS_KEY || 'twitch-justchatting-ru/settings.json';
}

function getLocalSettingsFile() {
  return process.env.SETTINGS_FILE || './data/settings.json';
}

export function describeSettingsBackend() {
  if (isS3Configured()) {
    return `s3://${process.env.YCF_STATE_BUCKET}/${getSettingsKey()}`;
  }
  return path.resolve(getLocalSettingsFile());
}

function pickRaw(input, keys) {
  for (const key of keys) {
    const value = input?.[key];
    if (value !== undefined && value !== null) return value;
  }
  return undefined;
}

export function normalizeSettings(input = {}) {
  const result = {};

  const minViewsRaw = pickRaw(input, ['pinnedMinViews', 'pinned_min_views', 'minPinnedViews']);
  let globalMinViews = DEFAULT_PINNED_MIN_VIEWS;
  if (minViewsRaw !== undefined && minViewsRaw !== '') {
    const n = Number(minViewsRaw);
    if (Number.isFinite(n) && n >= 0) {
      globalMinViews = n;
      result.pinnedMinViews = n;
    }
  }

  const broadcastersRaw = pickRaw(input, [
    'pinnedBroadcasters',
    'pinned_broadcasters',
    'pinnedStreamers',
    'pinned_streamers',
    'pinned',
  ]);
  if (broadcastersRaw !== undefined) {
    const thresholds = parsePinnedThresholds(broadcastersRaw, globalMinViews);
    result.pinnedBroadcasters = [...thresholds].map(([login, minViews]) => ({ login, minViews }));
  }

  return result;
}

export async function loadSettings() {
  if (isS3Configured()) {
    const s3 = makeS3();
    const bucket = process.env.YCF_STATE_BUCKET;
    const key = getSettingsKey();
    try {
      const res = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
      const raw = await bodyToString(res.Body);
      const parsed = JSON.parse(String(raw).replace(/^\uFEFF/, ''));
      return { exists: true, ...normalizeSettings(parsed) };
    } catch (err) {
      const code = err?.$metadata?.httpStatusCode || err?.name;
      if (code === 404 || err?.name === 'NoSuchKey' || err?.Code === 'NoSuchKey') {
        return { exists: false };
      }
      throw err;
    }
  }

  const file = getLocalSettingsFile();
  try {
    const raw = await fs.readFile(file, 'utf8');
    const parsed = JSON.parse(String(raw).replace(/^\uFEFF/, ''));
    return { exists: true, ...normalizeSettings(parsed) };
  } catch (err) {
    if (err?.code === 'ENOENT') return { exists: false };
    throw err;
  }
}

export async function saveSettings(settings = {}) {
  const normalized = normalizeSettings(settings);
  const payload = {
    pinnedBroadcasters: normalized.pinnedBroadcasters || [],
    pinnedMinViews: normalized.pinnedMinViews ?? DEFAULT_PINNED_MIN_VIEWS,
  };
  const text = JSON.stringify(payload, null, 2) + '\n';

  if (isS3Configured()) {
    const s3 = makeS3();
    const bucket = process.env.YCF_STATE_BUCKET;
    const key = getSettingsKey();
    await s3.send(new PutObjectCommand({
      Bucket: bucket,
      Key: key,
      Body: text,
      ContentType: 'application/json; charset=utf-8',
    }));
    return { backend: 's3', bucket, key, settings: payload };
  }

  const file = getLocalSettingsFile();
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, text, 'utf8');
  return { backend: 'file', file, settings: payload };
}
