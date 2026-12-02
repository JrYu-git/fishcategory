/**
 * MCP resources: read-only exposure of saved run artifacts.
 *
 * Every run directory is work/run-<uuid>/ inside the workspace root. Only a
 * fixed allowlist of artifact names is exposed, and every resolved path is
 * checked to stay inside the run directory.
 */

import { readdir, stat, readFile, realpath } from 'node:fs/promises';
import path from 'node:path';
import { RUN_ID_PATTERN, pathIsWithin } from '../plugin/lib/workspace.mjs';

export const URI_SCHEME = 'fishcategory://runs';

/** Artifacts a run can contain, in the order a reader usually wants them. */
const ARTIFACTS = [
  'input-summary.json',
  'data-profile.json',
  'analysis-request.json',
  'analysis.json',
  'verdict.json',
  'exclusion-log.json',
  'input-snapshot.json',
];

const MAX_RUNS = 50;
export const PAGE_SIZE = 50;

export const RESOURCE_TEMPLATE = {
  uriTemplate: `${URI_SCHEME}/{run_id}/{artifact}`,
  name: 'run-artifact',
  description:
    'A saved artifact of one adjudication run. artifact is one of: ' + ARTIFACTS.join(', ') + '.',
  mimeType: 'application/json',
};

function runIdFromDirectory(name) {
  if (!name.startsWith('run-')) return null;
  const id = name.slice(4);
  if (!RUN_ID_PATTERN.test(id)) return null;
  return id;
}

export function parseUri(uri) {
  const prefix = `${URI_SCHEME}/`;
  if (typeof uri !== 'string' || !uri.startsWith(prefix)) {
    throw Object.assign(new Error(`Unsupported resource URI: ${uri}`), { code: 'BAD_URI' });
  }
  const rest = uri.slice(prefix.length);
  const slash = rest.indexOf('/');
  if (slash <= 0) throw Object.assign(new Error(`Malformed resource URI: ${uri}`), { code: 'BAD_URI' });
  const runId = rest.slice(0, slash);
  const artifact = rest.slice(slash + 1);
  if (!RUN_ID_PATTERN.test(runId)) {
    throw Object.assign(new Error(`Invalid run id in URI: ${runId}`), { code: 'BAD_URI' });
  }
  if (!ARTIFACTS.includes(artifact)) {
    throw Object.assign(
      new Error(`Unknown artifact "${artifact}". Allowed: ${ARTIFACTS.join(', ')}`),
      { code: 'BAD_URI' },
    );
  }
  return { runId, artifact };
}

/** Newest runs first, capped so a huge workspace cannot stall the listing. */
async function listRunDirectories(workspaceRoot) {
  const workDir = path.join(workspaceRoot, 'work');
  let entries;
  try {
    entries = await readdir(workDir, { withFileTypes: true });
  } catch {
    return [];
  }
  const runs = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const runId = runIdFromDirectory(entry.name);
    if (!runId) continue;
    const full = path.join(workDir, entry.name);
    let mtime = 0;
    try {
      mtime = (await stat(full)).mtimeMs;
    } catch {
      continue;
    }
    runs.push({ runId, full, mtime });
  }
  runs.sort((a, b) => b.mtime - a.mtime);
  return runs.slice(0, MAX_RUNS);
}

export async function listRunIds(workspaceRoot) {
  const runs = await listRunDirectories(workspaceRoot);
  return runs.map((run) => run.runId);
}

export function encodeCursor(offset) {
  return Buffer.from(JSON.stringify({ o: offset }), 'utf8').toString('base64url');
}

function decodeCursor(cursor) {
  if (typeof cursor !== 'string' || cursor.length === 0) return 0;
  try {
    const parsed = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
    return Number.isInteger(parsed.o) && parsed.o >= 0 ? parsed.o : 0;
  } catch {
    return 0;
  }
}

/**
 * One directory listing per run (not one stat per artifact), then flatten in a
 * stable order so the cursor stays meaningful across pages.
 */
async function flattenArtifacts(workspaceRoot) {
  const runs = await listRunDirectories(workspaceRoot);
  const flat = [];
  for (const run of runs) {
    const names = await readdir(run.full).catch(() => []);
    const present = new Set(names);
    for (const artifact of ARTIFACTS) {
      if (!present.has(artifact)) continue;
      flat.push({
        uri: `${URI_SCHEME}/${run.runId}/${artifact}`,
        name: `${run.runId.slice(0, 8)}/${artifact}`,
        description: `Run ${run.runId} — ${artifact}`,
        mimeType: 'application/json',
      });
    }
  }
  return flat;
}

export async function listResources(workspaceRoot, { cursor, pageSize = PAGE_SIZE } = {}) {
  const flat = await flattenArtifacts(workspaceRoot);
  const offset = decodeCursor(cursor);
  const page = flat.slice(offset, offset + pageSize);
  const nextOffset = offset + pageSize;
  const result = { resources: page, total: flat.length };
  if (nextOffset < flat.length) result.nextCursor = encodeCursor(nextOffset);
  return result;
}

export async function readResource(uri, workspaceRoot) {
  const { runId, artifact } = parseUri(uri);
  const runDir = path.join(workspaceRoot, 'work', `run-${runId}`);
  const target = path.join(runDir, artifact);

  // First gate: the requested path must be structurally inside the run directory.
  if (!pathIsWithin(workspaceRoot, runDir) || !pathIsWithin(runDir, target) || path.basename(target) !== artifact) {
    throw Object.assign(new Error('Resource path escapes the run directory'), { code: 'BAD_URI' });
  }

  // Second gate: resolve symlinks and re-check. path.relative does not follow
  // links, so a symlinked artifact or a junctioned run directory could
  // otherwise point outside the workspace.
  let canonicalRun;
  let canonicalTarget;
  let canonicalRoot;
  try {
    canonicalRoot = await realpath(workspaceRoot);
    canonicalRun = await realpath(runDir);
    canonicalTarget = await realpath(target);
  } catch {
    throw Object.assign(new Error(`Artifact not found: ${uri}`), { code: 'NOT_FOUND' });
  }
  // Compare canonical paths only. Comparing a canonical path against the
  // requested one is unreliable on Windows, where short (8.3) paths and drive
  // letter casing can differ without any link being involved.
  if (!pathIsWithin(canonicalRoot, canonicalRun) || !pathIsWithin(canonicalRun, canonicalTarget)) {
    throw Object.assign(new Error('Resource path escapes the run directory'), { code: 'BAD_URI' });
  }

  let text;
  try {
    text = await readFile(canonicalTarget, 'utf8');
  } catch {
    throw Object.assign(new Error(`Artifact not found: ${uri}`), { code: 'NOT_FOUND' });
  }
  return { uri, mimeType: 'application/json', text };
}

export const ARTIFACT_NAMES = ARTIFACTS;
