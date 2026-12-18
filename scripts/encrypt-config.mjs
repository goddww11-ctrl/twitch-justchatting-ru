import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { loadEnvFile } from '../src/env.mjs';

loadEnvFile();

const passphrase = process.env.CONFIG_ENCRYPTION_KEY;
if (!passphrase || !String(passphrase).trim()) {
  throw new Error('CONFIG_ENCRYPTION_KEY missing in .env. Run npm run gen:config-key first.');
}

function str(value) {
  if (value === undefined || value === null) return undefined;
  const s = String(value).trim();
  return s ? s : undefined;
}

const cfg = {};
const refreshToken = str(process.env.YOUTUBE_REFRESH_TOKEN);
const accessToken = str(process.env.YOUTUBE_ACCESS_TOKEN);
const clientId = str(process.env.YOUTUBE_CLIENT_ID);
const clientSecret = str(process.env.YOUTUBE_CLIENT_SECRET);

if (refreshToken) cfg.youtubeRefreshToken = refreshToken;
if (accessToken) cfg.youtubeAccessToken = accessToken;
if (clientId) cfg.youtubeClientId = clientId;
if (clientSecret) cfg.youtubeClientSecret = clientSecret;

if (!Object.keys(cfg).length) {
  throw new Error('No YouTube tokens found in .env. Run npm run auth:youtube and put YOUTUBE_REFRESH_TOKEN into .env.');
}

const salt = crypto.randomBytes(16);
const iv = crypto.randomBytes(12);
const key = crypto.scryptSync(passphrase, salt, 32);
const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
const plaintext = Buffer.from(JSON.stringify(cfg), 'utf8');
const data = Buffer.concat([cipher.update(plaintext), cipher.final()]);
const tag = cipher.getAuthTag();

const payload = {
  v: 1,
  alg: 'aes-256-gcm',
  salt: salt.toString('base64'),
  iv: iv.toString('base64'),
  tag: tag.toString('base64'),
  data: data.toString('base64'),
  updatedAt: new Date().toISOString(),
};

const json = JSON.stringify(payload, null, 2) + '\n';
const outArg = process.argv.find((arg) => arg.startsWith('--out='));

if (outArg) {
  const out = path.resolve(outArg.slice('--out='.length));
  await fs.mkdir(path.dirname(out), { recursive: true });
  await fs.writeFile(out, json, 'utf8');
  console.error(`Written to ${out}`);
}

process.stdout.write(json);
