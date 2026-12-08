import fs from 'node:fs/promises';
import path from 'node:path';
import { S3Client, GetObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3';

const EMPTY = { version: 1, uploads: {} };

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

function normalizeState(data) {
  if (!data || typeof data !== 'object' || typeof data.uploads !== 'object') return { ...EMPTY };
  return { version: 1, uploads: { ...data.uploads } };
}

export async function loadState(file) {
  if (isS3Configured()) {
    const s3 = makeS3();
    const bucket = process.env.YCF_STATE_BUCKET;
    const key = process.env.YCF_STATE_KEY || 'twitch-to-youtube/state.json';
    try {
      const res = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
      const raw = await bodyToString(res.Body);
      return normalizeState(JSON.parse(raw));
    } catch (err) {
      const code = err?.$metadata?.httpStatusCode || err?.name;
      if (code === 404 || err?.name === 'NoSuchKey' || err?.Code === 'NoSuchKey') {
        return { ...EMPTY, uploads: {} };
      }
      throw err;
    }
  }

  try {
    const raw = await fs.readFile(file, 'utf8');
    return normalizeState(JSON.parse(String(raw).replace(/^\uFEFF/, '')));
  } catch (err) {
    if (err?.code === 'ENOENT') return { ...EMPTY, uploads: {} };
    throw err;
  }
}

export async function saveState(file, state) {
  if (isS3Configured()) {
    const s3 = makeS3();
    const bucket = process.env.YCF_STATE_BUCKET;
    const key = process.env.YCF_STATE_KEY || 'twitch-to-youtube/state.json';
    await s3.send(new PutObjectCommand({
      Bucket: bucket,
      Key: key,
      Body: JSON.stringify(state, null, 2) + '\n',
      ContentType: 'application/json; charset=utf-8',
    }));
    return { backend: 's3', bucket, key };
  }

  await fs.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  await fs.writeFile(tmp, JSON.stringify(state, null, 2) + '\n', 'utf8');
  await fs.rename(tmp, file);
  return { backend: 'file', file };
}

export function describeStateBackend(file) {
  if (isS3Configured()) {
    return `s3://${process.env.YCF_STATE_BUCKET}/${process.env.YCF_STATE_KEY || 'twitch-to-youtube/state.json'}`;
  }
  return path.resolve(file);
}

export function isUploaded(state, clipId) {
  return Boolean(state.uploads?.[clipId]);
}

export function markUploaded(state, clipId, record) {
  state.uploads[clipId] = {
    ...record,
    uploadedAt: new Date().toISOString(),
  };
}
