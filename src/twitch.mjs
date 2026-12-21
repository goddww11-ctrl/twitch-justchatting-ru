import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const TWITCH_GQL = 'https://gql.twitch.tv/gql';
const DEFAULT_CLIENT_ID = 'kimne78kx3ncx6brgo4mv6wki5h1ko'; // public Twitch web client id

function bin(name, fallback) {
  return process.env[name] || fallback;
}

async function run(cmd, args, opts = {}) {
  try {
    const { stdout, stderr } = await execFileAsync(cmd, args, {
      maxBuffer: 30 * 1024 * 1024,
      ...opts,
    });
    return { stdout, stderr };
  } catch (err) {
    const stderr = err?.stderr || '';
    const stdout = err?.stdout || '';
    const msg = [err?.message, stderr.slice(-2000), stdout.slice(-500)].filter(Boolean).join('\n');
    throw new Error(`Command failed: ${cmd} ${args.join(' ')}\n${msg}`);
  }
}

function parseYtDlpJson(stdout) {
  const lines = String(stdout).trim().split(/\r?\n/).filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i--) {
    try {
      return JSON.parse(lines[i]);
    } catch {
      // continue
    }
  }
  throw new Error('yt-dlp did not return JSON');
}

function normalizeClip(item, { broadcasterLogin } = {}) {
  const id = item.id || item.display_id || item.slug || item.url?.split('/').pop();
  const url = item.webpage_url || item.original_url || (String(item.url || '').startsWith('http') ? item.url : null) || (item.slug && item.broadcaster?.login ? `https://www.twitch.tv/${item.broadcaster.login}/clip/${item.slug}` : null);
  if (!id || !url) return null;

  const broadcaster = item.broadcaster?.displayName || item.broadcaster?.login || item.channel || item.uploader || broadcasterLogin || 'unknown';
  const creator =
    item.curator?.displayName ||
    item.curator?.login ||
    item.creator ||
    (Array.isArray(item.creators) && item.creators[0]) ||
    item.uploader ||
    broadcaster ||
    'unknown';

  return {
    id: String(id),
    slug: item.slug || null,
    url,
    embedUrl: item.embedURL || null,
    broadcasterId: item.broadcaster?.id || item.channel_id || item.uploader_id || null,
    broadcasterName: broadcaster,
    broadcasterLogin: item.broadcaster?.login || broadcasterLogin || null,
    creatorName: creator,
    title: item.title || `Twitch clip ${id}`,
    viewCount: Number(item.viewCount ?? item.view_count ?? 0),
    createdAt: item.createdAt || (item.timestamp
      ? new Date(item.timestamp * 1000).toISOString()
      : (item.upload_date
        ? `${item.upload_date.slice(0, 4)}-${item.upload_date.slice(4, 6)}-${item.upload_date.slice(6, 8)}T00:00:00Z`
        : null)),
    thumbnailUrl: item.thumbnailURL || item.thumbnail || null,
    duration: item.durationSeconds ?? item.duration ?? null,
    language: item.language || null,
  };
}

function uniqById(items) {
  const seen = new Set();
  const out = [];
  for (const item of items) {
    if (!item?.id || seen.has(item.id)) continue;
    seen.add(item.id);
    out.push(item);
  }
  return out;
}

function pickRange(lookbackDays) {
  const forced = process.env.TWITCH_CLIPS_RANGE;
  if (forced) return forced;
  if (lookbackDays <= 1) return '24hr';
  if (lookbackDays <= 7) return '7d';
  if (lookbackDays <= 30) return '30d';
  return 'all';
}

function pickPeriod(lookbackDays) {
  const forced = process.env.TWITCH_CLIPS_PERIOD;
  if (forced) return forced;
  if (lookbackDays <= 1) return 'LAST_DAY';
  if (lookbackDays <= 7) return 'LAST_WEEK';
  if (lookbackDays <= 30) return 'LAST_MONTH';
  return 'ALL_TIME';
}

async function getCategoryTopClips({ categoryName, language, first = 5, lookbackDays = 7 }) {
  if (!categoryName) throw new Error('Set TWITCH_CATEGORY (e.g. Just Chatting)');
  const period = pickPeriod(lookbackDays);
  const clientId = process.env.TWITCH_GQL_CLIENT_ID || DEFAULT_CLIENT_ID;
  const languages = String(language || '').split(',').map((s) => s.trim().toUpperCase()).filter(Boolean);

  const query = `
    query ClipsCard__Game($gameName: String!, $limit: Int, $criteria: GameClipsInput) {
      game(name: $gameName) {
        clips(first: $limit, criteria: $criteria) {
          edges {
            node {
              id
              slug
              url
              embedURL
              title
              viewCount
              createdAt
              durationSeconds
              language
              thumbnailURL(width: 480, height: 272)
              broadcaster { id login displayName }
              curator { id login displayName }
            }
          }
        }
      }
    }
  `;

  const body = {
    query,
    variables: {
      gameName: categoryName,
      limit: Math.min(Math.max(Number(first) || 5, 1), 100),
      criteria: {
        period,
        sort: 'VIEWS_DESC',
        ...(languages.length ? { languages } : {}),
      },
    },
  };

  const res = await fetch(TWITCH_GQL, {
    method: 'POST',
    headers: {
      'Client-Id': clientId,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(`Twitch GQL error (${res.status}): ${JSON.stringify(data).slice(0, 500)}`);
  }
  if (data.errors?.length) {
    throw new Error(`Twitch GQL error: ${data.errors.map((e) => e.message).join('; ')}`);
  }

  const edges = data?.data?.game?.clips?.edges || [];
  const clips = uniqById(edges.map((e) => normalizeClip(e?.node || {}, {})).filter(Boolean));
  return { clips, range: period.toLowerCase(), scanned: clips.length, source: `category:${categoryName}` };
}

export async function getBroadcasterTopClips({ broadcasterLogin, startedAt, endedAt, first = 5, lookbackDays = 30 }) {
  if (!broadcasterLogin) {
    throw new Error('Set TWITCH_BROADCASTER_LOGIN (public channel login, e.g. shroud)');
  }
  const ytdlp = bin('YTDLP_PATH', 'yt-dlp');
  const range = pickRange(lookbackDays);
  const source = `https://www.twitch.tv/${encodeURIComponent(broadcasterLogin)}/clips?filter=clips&range=${encodeURIComponent(range)}`;
  const scanLimit = Math.max(Number(process.env.SCAN_CLIPS_LIMIT || 200), Number(first) || 5);

  // --flat-playlist avoids downloading videos; --dump-single-json gives metadata in one JSON payload.
  const { stdout } = await run(ytdlp, [
    '--flat-playlist',
    '--dump-single-json',
    '--playlist-end', String(scanLimit),
    source,
  ]);

  const payload = parseYtDlpJson(stdout);
  const entries = Array.isArray(payload.entries) ? payload.entries : [];
  const startMs = startedAt ? startedAt.getTime() : null;
  const endMs = endedAt ? endedAt.getTime() : null;

  const clips = uniqById(entries.map((entry) => normalizeClip(entry, { broadcasterLogin })).filter(Boolean))
    .filter((clip) => {
      if (!startMs || !endMs || !clip.createdAt) return true; // keep if date unknown
      const t = new Date(clip.createdAt).getTime();
      return Number.isFinite(t) ? (t >= startMs && t <= endMs) : true;
    })
    .sort((a, b) => (b.viewCount - a.viewCount) || String(b.createdAt || '').localeCompare(String(a.createdAt || '')))
    .slice(0, Math.min(Math.max(Number(first) || 5, 1), 100));

  return { clips, range, scanned: entries.length, source: `broadcaster:${broadcasterLogin}` };
}

export async function getTopClips(options = {}) {
  const mode = (process.env.TWITCH_SOURCE_MODE || (process.env.TWITCH_CATEGORY ? 'category' : 'broadcaster')).toLowerCase();
  if (mode === 'category') {
    return getCategoryTopClips({
      categoryName: options.categoryName || process.env.TWITCH_CATEGORY || 'Just Chatting',
      language: options.language ?? process.env.TWITCH_LANGUAGE ?? process.env.CLIP_LANGUAGE ?? '',
      first: options.first,
      lookbackDays: options.lookbackDays,
    });
  }
  return getBroadcasterTopClips(options);
}
