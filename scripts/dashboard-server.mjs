import { createServer } from 'node:http';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { RUN_ID_PATTERN } from '../plugin/lib/workspace.mjs';
import { readAdjudicationSnapshot } from '../plugin/services/adjudication.mjs';
import { listRecentRuns } from '../plugin/tools/list_recent_runs.mjs';

const MAX_URL_LENGTH = 2048;
const rootDirectory = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dashboardDirectory = path.join(rootDirectory, 'dashboard');

function readArguments(argv) {
  const values = new Map();
  for (let index = 0; index < argv.length; index += 2) {
    const key = argv[index];
    const value = argv[index + 1];
    if (!['--workspace', '--data-dir'].includes(key) || typeof value !== 'string' || !value) {
      throw new Error('Usage: dashboard-server.mjs --workspace <absolute path> --data-dir <absolute path>');
    }
    if (values.has(key)) throw new Error(`Duplicate argument: ${key}`);
    values.set(key, value);
  }
  const workspace = values.get('--workspace');
  const dataDirectory = values.get('--data-dir');
  if (!workspace || !dataDirectory || !path.isAbsolute(workspace) || !path.isAbsolute(dataDirectory)) {
    throw new Error('Workspace and data directory must be absolute paths.');
  }
  return { workspace: path.resolve(workspace), dataDirectory: path.resolve(dataDirectory) };
}

function sendJson(response, status, value) {
  const body = Buffer.from(JSON.stringify(value));
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': body.length,
    'cache-control': 'no-store',
  });
  response.end(body);
}

function setSecurityHeaders(response) {
  response.setHeader('x-content-type-options', 'nosniff');
  response.setHeader('referrer-policy', 'no-referrer');
  response.setHeader('permissions-policy', 'camera=(), microphone=(), geolocation=()');
  response.setHeader('content-security-policy', "default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'");
}

async function main() {
  const { workspace, dataDirectory } = readArguments(process.argv.slice(2));
  const assets = new Map([
    ['/', { file: 'index.html', type: 'text/html; charset=utf-8' }],
    ['/dashboard.js', { file: 'dashboard.js', type: 'text/javascript; charset=utf-8' }],
    ['/dashboard.css', { file: 'dashboard.css', type: 'text/css; charset=utf-8' }],
  ]);
  const assetBodies = new Map();
  for (const [route, asset] of assets) {
    assetBodies.set(route, await readFile(path.join(dashboardDirectory, asset.file)));
  }

  const server = createServer(async (request, response) => {
    setSecurityHeaders(response);
    const host = request.headers.host;
    const origin = `http://127.0.0.1:${server.address()?.port}`;
    if (host !== `127.0.0.1:${server.address()?.port}` || (request.headers.origin && request.headers.origin !== origin)) {
      sendJson(response, 403, { error: 'This local dashboard accepts requests from its own page only.' });
      return;
    }
    if (typeof request.url !== 'string' || request.url.length > MAX_URL_LENGTH) {
      sendJson(response, 414, { error: 'Request URL is too long.' });
      return;
    }
    if (request.method !== 'GET') {
      response.setHeader('allow', 'GET');
      sendJson(response, 405, { error: 'Only GET requests are supported.' });
      return;
    }
    let url;
    try { url = new URL(request.url, origin); }
    catch { sendJson(response, 400, { error: 'Invalid request URL.' }); return; }

    if (url.pathname === '/health') {
      sendJson(response, 200, { name: 'research-evidence-dashboard', pid: process.pid, ready: true });
      return;
    }
    if (url.pathname === '/api/runs') {
      const limitRaw = url.searchParams.get('limit') ?? '50';
      const offsetRaw = url.searchParams.get('offset') ?? '0';
      if (!/^\d{1,3}$/u.test(limitRaw) || !/^\d{1,5}$/u.test(offsetRaw)) {
        sendJson(response, 400, { error: 'Pagination values must be whole numbers.' });
        return;
      }
      const limit = Number(limitRaw);
      const offset = Number(offsetRaw);
      if (limit < 1 || limit > 100 || offset > 10_000) {
        sendJson(response, 400, { error: 'Pagination values are outside the supported range.' });
        return;
      }
      try {
        const result = await listRecentRuns({ limit, offset }, { workspaceRoot: workspace });
        sendJson(response, 200, result);
      } catch {
        sendJson(response, 500, { error: 'Could not load saved run summaries.' });
      }
      return;
    }
    const runMatch = /^\/api\/runs\/([0-9a-f-]{36})$/u.exec(url.pathname);
    if (runMatch) {
      if (!RUN_ID_PATTERN.test(runMatch[1])) {
        sendJson(response, 400, { error: 'Run ID must be a UUID.' });
        return;
      }
      try {
        const snapshot = await readAdjudicationSnapshot(runMatch[1], workspace);
        sendJson(response, 200, snapshot);
      } catch {
        sendJson(response, 500, { error: 'Could not load this saved adjudication.' });
      }
      return;
    }
    const asset = assets.get(url.pathname);
    if (!asset || (url.search && url.pathname !== '/') || url.hash) {
      sendJson(response, 404, { error: 'Page not found.' });
      return;
    }
    const body = assetBodies.get(url.pathname);
    response.writeHead(200, {
      'content-type': asset.type,
      'content-length': body.length,
      'cache-control': 'no-cache',
    });
    response.end(body);
  });

  server.on('clientError', (_error, socket) => socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n'));
  server.listen(0, '127.0.0.1');
  await new Promise((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
  });
  const port = server.address().port;
  await mkdir(dataDirectory, { recursive: true });
  const statePath = path.join(dataDirectory, 'research-evidence-dashboard.json');
  const tempPath = `${statePath}.${process.pid}.tmp`;
  const state = { port, pid: process.pid, workspace, started_at: new Date().toISOString() };
  await writeFile(tempPath, `${JSON.stringify(state)}\n`, { encoding: 'utf8' });
  await rm(statePath, { force: true });
  await rename(tempPath, statePath);
  process.stdout.write(`Research Evidence Dashboard ready: http://127.0.0.1:${port}/\n`);

  let shuttingDown = false;
  const shutdown = async () => {
    if (shuttingDown) return;
    shuttingDown = true;
    server.close();
    try {
      const current = JSON.parse(await readFile(statePath, 'utf8'));
      if (current.pid === process.pid) await rm(statePath, { force: true });
    } catch { /* The state file may already be gone or replaced by a newer instance. */ }
    process.exitCode = 0;
  };
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
}

main().catch((error) => {
  process.stderr.write(`${String(error?.message ?? 'Dashboard startup failed.').slice(0, 300)}\n`);
  process.exitCode = 1;
});
