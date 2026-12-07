import fs from 'node:fs/promises';

const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const UPLOAD_URL = 'https://www.googleapis.com/upload/youtube/v3/videos';
const THUMB_URL = 'https://www.googleapis.com/upload/youtube/v3/thumbnails/set';

export async function getAccessToken({ clientId, clientSecret, refreshToken }) {
  const body = new URLSearchParams({
    client_id: clientId,
    client_secret: clientSecret,
    refresh_token: refreshToken,
    grant_type: 'refresh_token',
  });
  const res = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(`YouTube token refresh failed (${res.status}): ${data.error_description || data.error || JSON.stringify(data)}`);
  }
  return data.access_token;
}

function renderTemplate(template, clip) {
  const date = (clip.createdAt || '').slice(0, 10);
  return template
    .replaceAll('{title}', clip.title || 'Twitch clip')
    .replaceAll('{creator}', clip.creatorName || 'unknown')
    .replaceAll('{broadcaster}', clip.broadcasterName || 'unknown')
    .replaceAll('{date}', date)
    .replaceAll('{views}', String(clip.viewCount ?? ''))
    .replaceAll('{url}', clip.url || '');
}

function hashtags(clip) {
  const base = ['#Shorts', '#Twitch', '#TwitchClips'];
  const extra = [clip.broadcasterName, clip.creatorName]
    .filter(Boolean)
    .map((s) => '#' + String(s).replace(/[^a-zA-Z0-9_]/g, ''))
    .filter((s) => s.length > 1);
  return [...new Set([...base, ...extra])].slice(0, 12).join(' ');
}

function buildDescription(clip) {
  return [
    clip.title || 'Twitch clip',
    '',
    `Streamer: ${clip.broadcasterName || 'unknown'}`,
    `Clip creator: ${clip.creatorName || 'unknown'}`,
    `Original clip: ${clip.url || ''}`,
    `Created at: ${clip.createdAt || ''}`,
    `Views at import: ${clip.viewCount ?? ''}`,
    '',
    hashtags(clip),
    '',
    'Uploaded automatically from Twitch clip metadata.',
  ].join('\n');
}

export async function uploadVideo({ accessToken, filePath, clip, privacyStatus, titleTemplate }) {
  const renderedTitle = renderTemplate(titleTemplate, clip).slice(0, 100);
  const metadata = {
    snippet: {
      title: renderedTitle.includes('#Shorts') ? renderedTitle : `${renderedTitle} #Shorts`.slice(0, 100),
      description: buildDescription(clip).slice(0, 5000),
      tags: ['shorts', 'twitch', 'clip', clip.broadcasterName, clip.creatorName].filter(Boolean).slice(0, 30),
      categoryId: '20', // Gaming; adjust if needed
      defaultLanguage: clip.language || undefined,
    },
    status: {
      privacyStatus: privacyStatus || 'private',
      selfDeclaredMadeForKids: false,
    },
  };

  const stat = await fs.stat(filePath);
  const bytes = await fs.readFile(filePath);

  // Simple single-request resumable-style upload. Good enough for short clips.
  const startRes = await fetch(`${UPLOAD_URL}?uploadType=resumable&part=snippet,status`, {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${accessToken}`,
      'Content-Type': 'application/json; charset=UTF-8',
      'X-Upload-Content-Length': String(stat.size),
      'X-Upload-Content-Type': 'video/mp4',
    },
    body: JSON.stringify(metadata),
  });

  if (!startRes.ok) {
    const text = await startRes.text().catch(() => '');
    throw new Error(`YouTube upload init failed (${startRes.status}): ${text}`);
  }
  const location = startRes.headers.get('location');
  if (!location) throw new Error('YouTube upload init did not return a Location header');

  const uploadRes = await fetch(location, {
    method: 'PUT',
    headers: {
      'Content-Type': 'video/mp4',
      'Content-Length': String(stat.size),
    },
    body: bytes,
  });
  const data = await uploadRes.json().catch(() => ({}));
  if (!uploadRes.ok) {
    throw new Error(`YouTube upload failed (${uploadRes.status}): ${data.error?.message || JSON.stringify(data)}`);
  }
  return {
    videoId: data.id,
    url: data.id ? `https://www.youtube.com/watch?v=${data.id}` : null,
    title: data.snippet?.title,
  };
}

export async function uploadThumbnail({ accessToken, videoId, thumbnailPath }) {
  const bytes = await fs.readFile(thumbnailPath);
  const res = await fetch(`${THUMB_URL}?videoId=${encodeURIComponent(videoId)}&uploadType=media`, {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${accessToken}`,
      'Content-Type': 'image/jpeg',
      'Content-Length': String(bytes.length),
    },
    body: bytes,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(`Thumbnail upload failed (${res.status}): ${data.error?.message || JSON.stringify(data)}`);
  }
  return data;
}
