import { loadEnvFile } from '../src/env.mjs';
import { DEFAULT_PINNED_MIN_VIEWS, describeSettingsBackend, loadSettings, saveSettings } from '../src/settings.mjs';

loadEnvFile();

const cmd = process.argv[2] || 'check';

if (cmd === 'init') {
  const existing = await loadSettings();
  if (existing.exists) {
    console.log(`Settings already exist: ${describeSettingsBackend()}`);
    console.log(JSON.stringify(existing, null, 2));
    process.exit(0);
  }
  const saved = await saveSettings({
    pinnedBroadcasters: process.argv.slice(3).filter(Boolean),
    pinnedMinViews: DEFAULT_PINNED_MIN_VIEWS,
  });
  console.log(`Created: ${describeSettingsBackend()}`);
  console.log(JSON.stringify(saved.settings, null, 2));
  process.exit(0);
}

const settings = await loadSettings();
console.log(`backend: ${describeSettingsBackend()}`);
console.log(JSON.stringify({
  exists: settings.exists,
  pinnedBroadcasters: settings.pinnedBroadcasters || [],
  pinnedMinViews: settings.pinnedMinViews ?? DEFAULT_PINNED_MIN_VIEWS,
}, null, 2));
