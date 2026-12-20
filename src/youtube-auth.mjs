import http from 'node:http';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { env, loadEnvFile, required } from './env.mjs';

export async function authorizeYouTube({ openBrowser = true } = {}) {
  loadEnvFile();

  const clientId = required('YOUTUBE_CLIENT_ID');
  const clientSecret = required('YOUTUBE_CLIENT_SECRET');
  const redirectUri = env('YOUTUBE_REDIRECT_URI', 'http://127.0.0.1:8765/oauth2callback');
  const scope = 'https://www.googleapis.com/auth/youtube.upload';

  const authUrl = new URL('https://accounts.google.com/o/oauth2/v2/auth');
  authUrl.searchParams.set('client_id', clientId);
  authUrl.searchParams.set('redirect_uri', redirectUri);
  authUrl.searchParams.set('response_type', 'code');
  authUrl.searchParams.set('scope', scope);
  authUrl.searchParams.set('access_type', 'offline');
  authUrl.searchParams.set('prompt', 'consent');

  console.log('Open this URL in a browser and authorize access:\n');
  console.log(authUrl.toString());
  console.log('\nWaiting for OAuth callback on', redirectUri);

  if (openBrowser) {
    try {
      if (process.platform === 'win32') {
        // Use rundll32 to avoid cmd.exe parsing "&" in the URL.
        spawn('rundll32', ['url.dll,FileProtocolHandler', authUrl.toString()], {
          stdio: 'ignore',
          detached: true,
        }).unref();
      } else {
        const cmd = process.platform === 'darwin' ? 'open' : 'xdg-open';
        spawn(cmd, [authUrl.toString()], { stdio: 'ignore', detached: true }).unref();
      }
    } catch {
      // ignore; user can open URL manually
    }
  }

  const code = await new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const url = new URL(req.url, redirectUri);
      if (url.pathname !== new URL(redirectUri).pathname) {
        res.statusCode = 404;
        res.end('Not found');
        return;
      }
      const err = url.searchParams.get('error');
      if (err) {
        res.statusCode = 400;
        res.end('OAuth error: ' + err);
        server.close();
        reject(new Error(`OAuth error: ${err}`));
        return;
      }
      const codeValue = url.searchParams.get('code');
      if (!codeValue) {
        res.statusCode = 400;
        res.end('Missing code');
        return;
      }
      res.end('YouTube authorization received. You can close this tab.');
      server.close();
      resolve(codeValue);
    });
    server.listen(new URL(redirectUri).port || 8765, '127.0.0.1');
  });

  const body = new URLSearchParams({
    code,
    client_id: clientId,
    client_secret: clientSecret,
    redirect_uri: redirectUri,
    grant_type: 'authorization_code',
  });

  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(`Token exchange failed (${res.status}): ${data.error_description || data.error || JSON.stringify(data)}`);
  }

  if (!data.refresh_token) {
    throw new Error('No refresh_token returned. Remove app access in Google Account and retry with prompt=consent.');
  }

  return data.refresh_token;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const refreshToken = await authorizeYouTube();
  console.log('\nYOUTUBE_REFRESH_TOKEN=' + refreshToken);
  console.log('\nAdd it to .env. Keep it secret.');
}
