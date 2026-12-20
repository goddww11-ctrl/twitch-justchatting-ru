function normalizeLogin(value) {
  let s = String(value || '').trim().toLowerCase();
  if (!s) return '';
  s = s.replace(/^@/, '');
  const twitchMatch = s.match(/twitch\.tv\/([^/?#\s]+)/);
  if (twitchMatch) s = twitchMatch[1];
  return s.replace(/^\/+|\/+$/g, '');
}

export function parsePinnedBroadcasters(value = process.env.PINNED_BROADCASTERS) {
  const raw = Array.isArray(value) ? value.join(',') : String(value || '');
  return new Set(
    raw
      .split(/[\s,;]+/)
      .map(normalizeLogin)
      .filter(Boolean)
  );
}

export function selectClipsForUpload(clips, {
  clipCount = 5,
  pinnedBroadcasters = new Set(),
  pinnedMinViews = 2000,
  uploadedIds = new Set(),
  forceIds = new Set(),
} = {}) {
  const max = Math.min(Math.max(Number(clipCount) || 5, 1), 100);
  const minViews = Number.isFinite(Number(pinnedMinViews)) ? Number(pinnedMinViews) : 2000;
  const pinned = pinnedBroadcasters instanceof Set
    ? pinnedBroadcasters
    : parsePinnedBroadcasters(pinnedBroadcasters);
  const uploaded = uploadedIds instanceof Set ? uploadedIds : new Set(uploadedIds || []);
  const forced = forceIds instanceof Set ? forceIds : new Set(forceIds || []);

  const byViews = (a, b) => (Number(b.viewCount) || 0) - (Number(a.viewCount) || 0);

  const candidates = (clips || []).filter((clip) => {
    const id = String(clip?.id || '');
    return Boolean(id) && (forced.has(id) || !uploaded.has(id));
  });

  const isPinnedCandidate = (clip) => {
    const login = normalizeLogin(clip?.broadcasterLogin);
    return Boolean(login) && pinned.has(login) && (Number(clip?.viewCount) || 0) > minViews;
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
    pinnedBroadcasters: [...pinned],
    pinnedMinViews: minViews,
  };
}
