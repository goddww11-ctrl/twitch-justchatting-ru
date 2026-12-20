import { loadEnvFile } from '../src/env.mjs';
import { DEFAULT_PINNED_MIN_VIEWS, describeSettingsBackend, loadSettings, saveSettings } from '../src/settings.mjs';
import { parsePinnedThresholds } from '../src/select-clips.mjs';

loadEnvFile();

const cmd = process.argv[2] || 'check';
const entries = process.argv.slice(3).filter((arg) => arg !== '--');

function render(settings) {
  return JSON.stringify({
    exists: settings.exists ?? true,
    pinnedBroadcasters: settings.pinnedBroadcasters || [],
    pinnedMinViews: settings.pinnedMinViews ?? DEFAULT_PINNED_MIN_VIEWS,
  }, null, 2);
}

if (cmd === 'init' || cmd === 'set') {
  if (cmd === 'init') {
    const existing = await loadSettings();
    if (existing.exists) {
      console.log(`Settings already exist: ${describeSettingsBackend()}`);
      console.log(render(existing));
      console.log('Use "npm run settings:set -- <login>:<minViews> ..." to overwrite.');
      process.exit(0);
    }
  }

  const thresholds = parsePinnedThresholds(entries.join(','), DEFAULT_PINNED_MIN_VIEWS);
  const saved = await saveSettings({
    pinnedBroadcasters: [...thresholds].map(([login, minViews]) => ({ login, minViews })),
    pinnedMinViews: DEFAULT_PINNED_MIN_VIEWS,
  });
  console.log(`${cmd === 'init' ? 'Created' : 'Saved'}: ${describeSettingsBackend()}`);
  console.log(render({ exists: true, ...saved.settings }));
  process.exit(0);
}

const settings = await loadSettings();
console.log(`backend: ${describeSettingsBackend()}`);
console.log(render(settings));
