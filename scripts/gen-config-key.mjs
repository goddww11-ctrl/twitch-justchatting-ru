import fs from 'node:fs';
import crypto from 'node:crypto';

const KEY = 'CONFIG_ENCRYPTION_KEY';
const file = '.env';
const value = crypto.randomBytes(32).toString('base64');

let text = '';
try {
  text = fs.readFileSync(file, 'utf8');
} catch {
  // .env may not exist yet
}

const eol = text.includes('\r\n') ? '\r\n' : '\n';
const lines = text.split(/\r?\n/);
let replaced = false;

for (let i = 0; i < lines.length; i += 1) {
  if (lines[i].trim().startsWith(`${KEY}=`)) {
    lines[i] = `${KEY}=${value}`;
    replaced = true;
  }
}

if (!replaced) {
  if (lines.length && lines[lines.length - 1] !== '') lines.push('');
  lines.push(`${KEY}=${value}`);
}

fs.writeFileSync(file, lines.join(eol) + eol);

console.log('CONFIG_ENCRYPTION_KEY saved to .env.');
console.log('Copy the same value into the Yandex Container env variable CONFIG_ENCRYPTION_KEY.');
console.log('Do not paste it into chat.');
