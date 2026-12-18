import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { S3Client, GetObjectCommand } from '@aws-sdk/client-s3';

const ALG = 'aes-256-gcm';
const VERSION = 1;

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

function getConfigKey() {
  return process.env.YCF_CONFIG_KEY || 'twitch-justchatting-ru/config.enc.json';
}

function getLocalConfigFile() {
  return process.env.CONFIG_FILE || './data/config.enc.json';
}

export function describeConfigBackend() {
  if (isS3Configured()) {
    return `s3://${process.env.YCF_STATE_BUCKET}/${getConfigKey()}`;
  }
  return path.resolve(getLocalConfigFile());
}

function getEncryptionKeyMaterial() {
  const raw = process.env.CONFIG_ENCRYPTION_KEY;
  if (!raw || !String(raw).trim()) {
    throw new Error('Missing CONFIG_ENCRYPTION_KEY (required to decrypt runtime config)');
  }
  return String(raw);
}

function deriveKey(passphrase, salt) {
  return crypto.scryptSync(passphrase, salt, 32);
}

function decryptObject(payload) {
  if (!payload || payload.v !== VERSION || payload.alg !== ALG) {
    throw new Error('Unsupported encrypted config format');
  }
  const passphrase = getEncryptionKeyMaterial();
  const salt = Buffer.from(payload.salt, 'base64');
  const iv = Buffer.from(payload.iv, 'base64');
  const tag = Buffer.from(payload.tag, 'base64');
  const data = Buffer.from(payload.data, 'base64');
  const key = deriveKey(passphrase, salt);
  const decipher = crypto.createDecipheriv(ALG, key, iv);
  decipher.setAuthTag(tag);
  const plaintext = Buffer.concat([decipher.update(data), decipher.final()]);
  return JSON.parse(plaintext.toString('utf8'));
}

async function loadEncryptedPayload() {
  if (isS3Configured()) {
    const s3 = makeS3();
    const bucket = process.env.YCF_STATE_BUCKET;
    const key = getConfigKey();
    try {
      const res = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
      const raw = await bodyToString(res.Body);
      return JSON.parse(raw);
    } catch (err) {
      const code = err?.$metadata?.httpStatusCode || err?.name;
      if (code === 404 || err?.name === 'NoSuchKey' || err?.Code === 'NoSuchKey') return null;
      throw err;
    }
  }

  const file = getLocalConfigFile();
  try {
    const raw = await fs.readFile(file, 'utf8');
    return JSON.parse(String(raw).replace(/^\uFEFF/, ''));
  } catch (err) {
    if (err?.code === 'ENOENT') return null;
    throw err;
  }
}

function pickStr(value) {
  if (value === undefined || value === null) return undefined;
  const s = String(value).trim();
  return s ? s : undefined;
}

function sanitizeRuntimeConfig(input = {}) {
  const cfg = {};
  const youtubeRefreshToken = pickStr(input.youtubeRefreshToken ?? input.refreshToken);
  const youtubeAccessToken = pickStr(input.youtubeAccessToken ?? input.accessToken);
  const youtubeClientId = pickStr(input.youtubeClientId ?? input.clientId);
  const youtubeClientSecret = pickStr(input.youtubeClientSecret ?? input.clientSecret);

  if (youtubeRefreshToken) cfg.youtubeRefreshToken = youtubeRefreshToken;
  if (youtubeAccessToken) cfg.youtubeAccessToken = youtubeAccessToken;
  if (youtubeClientId) cfg.youtubeClientId = youtubeClientId;
  if (youtubeClientSecret) cfg.youtubeClientSecret = youtubeClientSecret;
  return cfg;
}

export async function loadRuntimeConfig() {
  const payload = await loadEncryptedPayload();
  if (!payload) return { config: {}, exists: false, updatedAt: null };
  const config = sanitizeRuntimeConfig(decryptObject(payload));
  return { config, exists: true, updatedAt: payload.updatedAt || null };
}

export async function getRuntimeConfigStatus() {
  const configuredEncryption = Boolean(
    process.env.CONFIG_ENCRYPTION_KEY && String(process.env.CONFIG_ENCRYPTION_KEY).trim()
  );
  if (!configuredEncryption) {
    return { ok: true, configuredEncryption: false, exists: false };
  }
  try {
    const loaded = await loadRuntimeConfig();
    const cfg = loaded.config || {};
    return {
      ok: true,
      configuredEncryption: true,
      exists: loaded.exists,
      updatedAt: loaded.updatedAt || null,
      hasRefreshToken: Boolean(cfg.youtubeRefreshToken),
      hasAccessToken: Boolean(cfg.youtubeAccessToken),
      hasClientId: Boolean(cfg.youtubeClientId),
      hasClientSecret: Boolean(cfg.youtubeClientSecret),
      backend: describeConfigBackend(),
    };
  } catch (err) {
    return {
      ok: false,
      configuredEncryption: true,
      exists: true,
      error: err?.message || String(err),
      backend: describeConfigBackend(),
    };
  }
}
