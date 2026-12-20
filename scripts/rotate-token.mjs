import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { S3Client, PutObjectCommand } from '@aws-sdk/client-s3';
import { authorizeYouTube } from '../src/youtube-auth.mjs';

const ALG = 'aes-256-gcm';
const VERSION = 1;

function pickStr(value) {
  if (value === undefined || value === null) return undefined;
  const s = String(value).trim();
  return s ? s : undefined;
}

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

function encryptConfig(cfg, passphrase) {
  const salt = crypto.randomBytes(16);
  const iv = crypto.randomBytes(12);
  const key = crypto.scryptSync(passphrase, salt, 32);
  const cipher = crypto.createCipheriv(ALG, key, iv);
  const plaintext = Buffer.from(JSON.stringify(cfg), 'utf8');
  const data = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();

  return {
    v: VERSION,
    alg: ALG,
    salt: salt.toString('base64'),
    iv: iv.toString('base64'),
    tag: tag.toString('base64'),
    data: data.toString('base64'),
    updatedAt: new Date().toISOString(),
  };
}

async function updateEnvValue(file, key, value) {
  let text = '';
  try {
    text = await fs.readFile(file, 'utf8');
  } catch (err) {
    if (err?.code !== 'ENOENT') throw err;
  }

  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const lines = text.split(/\r?\n/);
  let replaced = false;

  for (let i = 0; i < lines.length; i += 1) {
    if (lines[i].trim().startsWith(`${key}=`)) {
      lines[i] = `${key}=${value}`;
      replaced = true;
    }
  }

  if (!replaced) {
    if (lines.length && lines[lines.length - 1] !== '') lines.push('');
    lines.push(`${key}=${value}`);
  }

  await fs.writeFile(file, lines.join(eol) + eol, 'utf8');
}

export async function saveRotatedToken(refreshToken, {
  envFile = process.env.ENV_FILE || '.env',
} = {}) {
  const token = pickStr(refreshToken);
  if (!token) throw new Error('Empty refresh token');

  await updateEnvValue(envFile, 'YOUTUBE_REFRESH_TOKEN', token);
  process.env.YOUTUBE_REFRESH_TOKEN = token;

  const passphrase = pickStr(process.env.CONFIG_ENCRYPTION_KEY);
  if (!passphrase) {
    throw new Error('CONFIG_ENCRYPTION_KEY missing in .env. Run npm run gen:config-key first.');
  }

  const cfg = {};
  const accessToken = pickStr(process.env.YOUTUBE_ACCESS_TOKEN);
  const clientId = pickStr(process.env.YOUTUBE_CLIENT_ID);
  const clientSecret = pickStr(process.env.YOUTUBE_CLIENT_SECRET);
  if (token) cfg.youtubeRefreshToken = token;
  if (accessToken) cfg.youtubeAccessToken = accessToken;
  if (clientId) cfg.youtubeClientId = clientId;
  if (clientSecret) cfg.youtubeClientSecret = clientSecret;

  const payload = encryptConfig(cfg, passphrase);
  const json = JSON.stringify(payload, null, 2) + '\n';

  if (isS3Configured()) {
    const bucket = process.env.YCF_STATE_BUCKET;
    const key = process.env.YCF_CONFIG_KEY || 'twitch-justchatting-ru/config.enc.json';
    await makeS3().send(new PutObjectCommand({
      Bucket: bucket,
      Key: key,
      Body: json,
      ContentType: 'application/json; charset=utf-8',
    }));
    return { backend: 's3', bucket, key };
  }

  const file = path.resolve(process.env.CONFIG_FILE || './data/config.enc.json');
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, json, 'utf8');
  return { backend: 'file', file };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const { loadEnvFile } = await import('../src/env.mjs');
  loadEnvFile();

  const refreshToken = await authorizeYouTube();
  const where = await saveRotatedToken(refreshToken);

  console.log('\nRefresh token updated in', process.env.ENV_FILE || '.env');
  if (where.backend === 's3') {
    console.log(`Encrypted config uploaded to s3://${where.bucket}/${where.key}`);
  } else {
    console.log(`Encrypted config written to ${where.file}`);
  }
  console.log('Done. No redeploy is required.');
}
