import { lstat, readdir, realpath } from 'node:fs/promises';
import path from 'node:path';
import {
  readJsonArtifact,
  pathIsWithin,
  resolveWorkspaceRoot,
  RUN_ID_PATTERN,
} from '../lib/workspace.mjs';

const ARTIFACTS = ['data-profile.json', 'input-summary.json', 'analysis-request.json', 'analysis.json', 'verdict.json', 'input-snapshot.json', 'input-snapshot.csv'];
const DEFAULT_LIMIT = 10;
const MAX_LIMIT = 100;
const MAX_OFFSET = 10_000;

async function readOptional(runDirectory, name) {
  try {
    if (!(await lstat(path.join(runDirectory, name))).isFile()) return { __invalid_artifact: true };
    return await readJsonArtifact(runDirectory, name);
  } catch (error) {
    if (error?.code === 'ENOENT') return null;
    return { __invalid_artifact: true };
  }
}

async function existsAsFile(directory, name) {
  try {
    return (await lstat(path.join(directory, name))).isFile();
  } catch (error) {
    if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') return false;
    throw error;
  }
}

function pagination(args) {
  const limit = args?.limit ?? DEFAULT_LIMIT;
  const offset = args?.offset ?? 0;
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) {
    throw new Error(`limit must be an integer from 1 to ${MAX_LIMIT}.`);
  }
  if (!Number.isInteger(offset) || offset < 0 || offset > MAX_OFFSET) {
    throw new Error(`offset must be an integer from 0 to ${MAX_OFFSET}.`);
  }
  return { limit, offset };
}

function pageMetadata(totalCount, limit, offset) {
  const hasMore = offset + limit < totalCount;
  return {
    total_count: totalCount,
    limit,
    offset,
    has_more: hasMore,
    next_offset: hasMore ? offset + limit : null,
  };
}

export async function listRecentRuns(args = {}, { workspaceRoot } = {}) {
  const { limit, offset } = pagination(args);
  const root = await resolveWorkspaceRoot(workspaceRoot);
  const requestedWorkDirectory = path.join(root, 'work');
  let workDirectory;
  let entries;
  try {
    workDirectory = await realpath(requestedWorkDirectory);
    if (!pathIsWithin(root, workDirectory)) throw new Error('The work directory resolves outside the active workspace.');
    entries = await readdir(workDirectory, { withFileTypes: true });
  } catch (error) {
    if (error?.code === 'ENOENT') return { runs: [], ...pageMetadata(0, limit, offset) };
    throw error;
  }

  const candidates = [];
  for (const entry of entries) {
    const match = /^run-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/u.exec(entry.name);
    if (!entry.isDirectory() || entry.isSymbolicLink() || !match || !RUN_ID_PATTERN.test(match[1])) continue;
    const runDirectory = path.join(workDirectory, entry.name);
    const runStat = await lstat(runDirectory);
    if (!runStat.isDirectory()) continue;
    candidates.push({ runId: match[1], runDirectory, updatedAt: runStat.mtime.toISOString() });
  }
  candidates.sort((left, right) => Date.parse(right.updatedAt) - Date.parse(left.updatedAt) || left.runId.localeCompare(right.runId));

  const totalCount = candidates.length;
  const selectedCandidates = candidates.slice(offset, offset + limit);
  const runs = [];
  for (const candidate of selectedCandidates) {
    const { runId, runDirectory, updatedAt } = candidate;
    const artifactFiles = Object.fromEntries(await Promise.all(ARTIFACTS.map(async (name) => [name, await existsAsFile(runDirectory, name)])));
    const profile = await readOptional(runDirectory, 'data-profile.json');
    const input = await readOptional(runDirectory, 'input-summary.json');
    const request = await readOptional(runDirectory, 'analysis-request.json');
    const analysis = await readOptional(runDirectory, 'analysis.json');
    const verdict = await readOptional(runDirectory, 'verdict.json');
    const snapshotInfo = await readOptional(runDirectory, 'input-snapshot.json');
    const artifacts = {
      'data-profile.json': profile,
      'input-summary.json': input,
      'analysis-request.json': request,
      'analysis.json': analysis,
      'verdict.json': verdict,
      'input-snapshot.json': snapshotInfo,
    };
    const invalidArtifacts = Object.entries(artifacts)
      .filter(([, artifact]) => artifact?.__invalid_artifact || (artifact && artifact.run_id !== runId))
      .map(([name]) => name);
    const state = invalidArtifacts.length ? 'invalid_artifact' : !profile ? 'incomplete' : !request ? 'profiled' : !analysis ? 'planned' : !verdict ? 'analyzed' : 'complete';

    runs.push({
      run_id: runId,
      state,
      updated_at: updatedAt,
      file_name: input?.file_name ?? profile?.file_name ?? null,
      workspace_relative_path: input?.workspace_relative_path ?? null,
      file_sha256: input?.file_sha256 ?? profile?.file_sha256 ?? null,
      design: profile?.design ?? null,
      before_column: profile?.before_column ?? null,
      after_column: profile?.after_column ?? null,
      pairing_basis: profile?.pairing_basis ?? null,
      pairing_key: profile?.pairing_key ?? null,
      ready_for_analysis: profile?.ready_for_analysis ?? null,
      archived_input_snapshot: Boolean(snapshotInfo && !snapshotInfo.__invalid_artifact && artifactFiles['input-snapshot.csv']),
      invalid_artifacts: invalidArtifacts,
      artifacts: artifactFiles,
    });
  }

  return { runs, ...pageMetadata(totalCount, limit, offset) };
}
