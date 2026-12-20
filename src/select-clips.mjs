function normalizeLogin(value) {
  let s = String(value || '').trim().toLowerCase();
  if (!s) return '';
  s = s.replace(/^@/, '');
  const twitchMatch = s.match(/twitch\.tv\/([^/?#\s]+)/);
  if (twitchMatch) s = twitchMatch[1];
  return s.replace(/^\/+|\/+$/g, '');
}

function validThreshold(value, fallback) {
  if (value === undefined || value === null || value === '') return fallback;
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

function firstKey(obj, keys) {
  for (const key of keys) {
    if (obj?.[key] !== undefined && obj?.[key] !== null) return obj[key];
  }
  return undefined;
}

/**
 * Разбирает список закреплённых стримеров в Map(login -> minViews).
 * Поддерживает форматы:
 *  - ["buster", "gensyxa"]
 *  - [{ login: "buster", minViews: 3000 }]
 *  - { buster: 3000, gensyxa: 2500 }
 *  - "buster:3000,gensyxa:2500" / "buster,gensyxa"
 */
export function parsePinnedThresholds(value, defaultMinViews = 2000) {
  const fallback = validThreshold(defaultMinViews, 2000);
  const map = new Map();

  const add = (loginRaw, minRaw) => {
    const login = normalizeLogin(loginRaw);
    if (!login) return;
    map.set(login, validThreshold(minRaw, fallback));
  };

  if (value instanceof Map) {
    for (const [login, min] of value) add(login, min);
    return map;
  }

  if (value instanceof Set) {
    for (const login of value) add(login, undefined);
    return map;
  }

  if (Array.isArray(value)) {
    for (const item of value) {
      if (item && typeof item === 'object') {
        add(
          firstKey(item, ['login', 'broadcaster', 'broadcasterLogin', 'name', 'nick']),
          firstKey(item, ['minViews', 'pinnedMinViews', 'min_views', 'threshold'])
        );
      } else if (typeof item === 'string') {
        const raw = item.trim();
        const pair = raw.match(/^([^:=]+)[:=](\d+)$/);
        if (pair) add(pair[1], pair[2]);
        else add(raw, undefined);
      }
    }
    return map;
  }

  if (value && typeof value === 'object') {
    for (const [login, spec] of Object.entries(value)) {
      if (spec && typeof spec === 'object') {
        add(login, firstKey(spec, ['minViews', 'pinnedMinViews', 'min_views', 'threshold']));
      } else {
        add(login, spec);
      }
    }
    return map;
  }

  const raw = String(value || '');
  for (const token of raw.split(/[\s,;]+/).map((s) => s.trim()).filter(Boolean)) {
    const pair = token.match(/^([^:=]+)[:=](\d+)$/);
    if (pair) add(pair[1], pair[2]);
    else add(token, undefined);
  }
  return map;
}

export function parsePinnedBroadcasters(value = process.env.PINNED_BROADCASTERS) {
  return new Set(parsePinnedThresholds(value, 2000).keys());
}

export function selectClipsForUpload(clips, {
  clipCount = 5,
  pinnedBroadcasters = new Map(),
  pinnedMinViews = 2000,
  uploadedIds = new Set(),
  forceIds = new Set(),
} = {}) {
  const max = Math.min(Math.max(Number(clipCount) || 5, 1), 100);
  const minViews = validThreshold(pinnedMinViews, 2000);
  const thresholds = parsePinnedThresholds(pinnedBroadcasters, minViews);
  const uploaded = uploadedIds instanceof Set ? uploadedIds : new Set(uploadedIds || []);
  const forced = forceIds instanceof Set ? forceIds : new Set(forceIds || []);

  const byViews = (a, b) => (Number(b.viewCount) || 0) - (Number(a.viewCount) || 0);

  const candidates = (clips || []).filter((clip) => {
    const id = String(clip?.id || '');
    return Boolean(id) && (forced.has(id) || !uploaded.has(id));
  });

  const isPinnedCandidate = (clip) => {
    const login = normalizeLogin(clip?.broadcasterLogin);
    if (!login || !thresholds.has(login)) return false;
    return (Number(clip?.viewCount) || 0) > thresholds.get(login);
  };

  const forcedClips = candidates.filter((clip) => forced.has(String(clip.id))).sort(byViews);
  const pinnedClips = candidates.filter(isPinnedCandidate).sort(byViews);
  const regularClips = candidates.filter((clip) => !forced.has(String(clip.id)) && !isPinnedCandidate(clip)).sort(byViews);

  const ordered = [];
  const seen = new Set();
  for (const clip of [...forcedClips, ...pinnedClips, ...regularClips]) {
    const id = String(clip.id);
    if (seen.has(id)) continue;
    seen.add(id);
    ordered.push(clip);
    if (ordered.length >= max) break;
  }

  return {
    clips: ordered,
    pinnedCount: ordered.filter((clip) => isPinnedCandidate(clip)).length,
    pinnedAvailable: pinnedClips.length,
    totalCandidates: candidates.length,
    pinnedBroadcasters: [...thresholds.keys()],
    pinnedThresholds: Object.fromEntries(thresholds),
    pinnedMinViews: minViews,
  };
}

export { normalizeLogin };
