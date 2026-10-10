import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, realpath, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';

export const MAX_CSV_BYTES = 25 * 1024 * 1024;
export const MAX_CSV_ROWS = 250_000;
export const RUN_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;

export function pathIsWithin(rootPath, targetPath) {
  const relative = path.relative(rootPath, targetPath);
  return relative === '' || (
    relative !== '..' &&
    !relative.startsWith(`..${path.sep}`) &&
    !path.isAbsolute(relative)
  );
}

export async function resolveWorkspaceRoot(workspaceRoot) {
  if (typeof workspaceRoot !== 'string' || !path.isAbsolute(workspaceRoot)) {
    throw new Error('The active Agnes workspace could not be determined. Open a workspace-bound session and try again.');
  }

  const canonicalRoot = await realpath(workspaceRoot);
  const rootInfo = await stat(canonicalRoot);
  if (!rootInfo.isDirectory()) throw new Error('The active workspace path is not a directory.');
  return canonicalRoot;
}

export async function resolveWorkspaceCsv(filePath, workspaceRoot) {
  if (typeof filePath !== 'string' || filePath.trim() === '') {
    throw new Error('file_path must name a CSV file inside the active workspace.');
  }

  const root = await resolveWorkspaceRoot(workspaceRoot);
  const unresolvedPath = path.isAbsolute(filePath)
    ? path.resolve(filePath)
    : path.resolve(root, filePath);
  let canonicalPath;
  try {
    canonicalPath = await realpath(unresolvedPath);
  } catch (error) {
    if (error?.code === 'ENOENT') {
      throw new Error(`CSV file was not found: "${filePath}". Put it inside the active workspace and pass a workspace-relative path, such as "examples/study.csv".`);
    }
    throw error;
  }

  if (!pathIsWithin(root, canonicalPath)) {
    throw new Error('The CSV path resolves outside the active workspace. Copy the CSV into the workspace and pass its workspace-relative path.');
  }
  if (path.extname(canonicalPath).toLocaleLowerCase('en-US') !== '.csv') {
    throw new Error('Only .csv files are supported.');
  }

  const fileInfo = await stat(canonicalPath);
  if (!fileInfo.isFile()) throw new Error('The selected CSV path is not a regular file.');
  if (fileInfo.size > MAX_CSV_BYTES) {
    throw new Error(`CSV files must be no larger than ${MAX_CSV_BYTES / (1024 * 1024)} MB.`);
  }

  return {
    root,
    absolutePath: canonicalPath,
    relativePath: path.relative(root, canonicalPath).split(path.sep).join('/'),
    fileName: path.basename(canonicalPath),
    fileSizeBytes: fileInfo.size,
  };
}

export async function readUtf8File(filePath) {
  const bytes = await readFile(filePath);
  if (bytes.length > MAX_CSV_BYTES) {
    throw new Error(`CSV files must be no larger than ${MAX_CSV_BYTES / (1024 * 1024)} MB.`);
  }
  let text;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw new Error('The CSV is not valid UTF-8 text. Export it as UTF-8 and try again.');
  }
  return { bytes, text };
}

export function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

export async function createRunDirectory(workspaceRoot) {
  const root = await resolveWorkspaceRoot(workspaceRoot);
  const workDirectory = path.join(root, 'work');
  await mkdir(workDirectory, { recursive: true });
  const canonicalWork = await realpath(workDirectory);
  if (!pathIsWithin(root, canonicalWork)) {
    throw new Error('The work directory resolves outside the active workspace.');
  }

  for (let attempt = 0; attempt < 3; attempt += 1) {
    const runId = randomUUID();
    const runDirectory = path.join(canonicalWork, `run-${runId}`);
    try {
      await mkdir(runDirectory, { recursive: false });
      return { runId, runDirectory, relativeDirectory: `work/run-${runId}` };
    } catch (error) {
      if (error?.code !== 'EEXIST') throw error;
    }
  }
  throw new Error('Could not allocate a unique run directory.');
}

export async function resolveRunDirectory(runId, workspaceRoot) {
  if (typeof runId !== 'string' || !RUN_ID_PATTERN.test(runId)) {
    throw new Error('run_id must be the UUID returned by profile_data.');
  }

  const root = await resolveWorkspaceRoot(workspaceRoot);
  const unresolved = path.join(root, 'work', `run-${runId}`);
  const canonical = await realpath(unresolved);
  if (!pathIsWithin(root, canonical)) throw new Error('The run directory resolves outside the active workspace.');
  const info = await stat(canonical);
  if (!info.isDirectory()) throw new Error('The run directory is invalid.');
  return { root, runDirectory: canonical, relativeDirectory: `work/run-${runId}` };
}

export async function readJsonArtifact(runDirectory, fileName) {
  const bytes = await readFile(path.join(runDirectory, fileName));
  try {
    return JSON.parse(bytes.toString('utf8'));
  } catch {
    throw new Error(`Saved artifact ${fileName} is not valid JSON.`);
  }
}

export async function writeJsonArtifact(runDirectory, fileName, value) {
  const destination = path.join(runDirectory, fileName);
  const json = `${JSON.stringify(value, null, 2)}\n`;
  try {
    await writeFile(destination, json, { encoding: 'utf8', flag: 'wx' });
  } catch (error) {
    if (error?.code === 'EEXIST') throw new Error(`Artifact ${fileName} already exists and will not be overwritten.`);
    throw error;
  }
}
