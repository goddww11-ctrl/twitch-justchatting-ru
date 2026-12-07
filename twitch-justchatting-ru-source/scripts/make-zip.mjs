import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const dist = path.join(root, 'dist');
mkdirSync(dist, { recursive: true });
const out = path.join(dist, 'twitch-to-youtube.zip');

const include = ['index.mjs', 'package.json', 'src', 'README.md', '.env.example', 'node_modules'];
for (const item of include) {
  if (!existsSync(path.join(root, item))) {
    throw new Error(`Missing ${item}. Run "npm install" before packaging.`);
  }
}

// Windows 10+ ships with tar.exe (bsdtar). It can create zip archives.
execFileSync('tar.exe', ['-a', '-c', '-f', out, ...include], { stdio: 'inherit', cwd: root });
console.log(`Created ${out}`);
