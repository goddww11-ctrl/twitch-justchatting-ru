import http from 'node:http';
import { run } from './src/run.mjs';

const port = Number(process.env.PORT || 8080);
let running = false;

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
  });
  res.end(body);
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || '/', `http://localhost:${port}`);

  if (req.method === 'GET' && url.pathname === '/health') {
    sendJson(res, 200, { ok: true, running });
    return;
  }

  const dryRun =
    url.searchParams.get('dryRun') === 'true' ||
    process.env.DRY_RUN === 'true';

  if (running) {
    sendJson(res, 409, { ok: false, error: 'Run already in progress' });
    return;
  }

  running = true;
  try {
    const result = await run({ dryRun });
    sendJson(res, 200, { ok: true, dryRun, result });
  } catch (err) {
    console.error(err);
    sendJson(res, 500, { ok: false, error: err?.message || String(err) });
  } finally {
    running = false;
  }
});

server.listen(port, () => {
  console.log(`twitch-justchatting-ru listening on :${port}`);
});
