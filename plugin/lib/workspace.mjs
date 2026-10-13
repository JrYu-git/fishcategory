import { createHash, randomUUID } from 'node:crypto';
import { link, lstat, mkdir, open, readFile, realpath, stat, unlink } from 'node:fs/promises';
import path from 'node:path';
import { parseCsvAsync } from './csv.mjs';

export const MAX_CSV_BYTES = 25 * 1024 * 1024;
export const MAX_BROWSER_UPLOAD_BYTES = 4 * 1024 * 1024;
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

function configuredWorkspaceRoots() {
  const roots = [];
  const configuredRoot = process.env.RESEARCH_EVIDENCE_WORKSPACE;
  if (typeof configuredRoot === 'string' && configuredRoot.trim() !== '') {
    roots.push(configuredRoot);
  }

  // The portable bundle sets AGH_HOME to <bundle>/home and keeps the active
  // workspace at <bundle>/agh/workspace. This fallback also supports an
  // already-running bundle process that predates RESEARCH_EVIDENCE_WORKSPACE.
  const aghHome = process.env.AGH_HOME;
  if (typeof aghHome === 'string' && path.isAbsolute(aghHome) && path.basename(path.resolve(aghHome)).toLowerCase() === 'home') {
    roots.push(path.resolve(aghHome, '..', 'agh', 'workspace'));
  }

  return roots;
}

export async function resolveWorkspaceRoot(workspaceRoot) {
  const candidates = [workspaceRoot, ...configuredWorkspaceRoots()];
  const seen = new Set();

  for (const candidate of candidates) {
    if (typeof candidate !== 'string' || !path.isAbsolute(candidate) || seen.has(candidate)) continue;
    seen.add(candidate);

    try {
      const canonicalRoot = await realpath(candidate);
      const rootInfo = await stat(canonicalRoot);
      if (rootInfo.isDirectory()) return canonicalRoot;
    } catch (error) {
      if (!['ENOENT', 'ENOTDIR', 'ERR_INVALID_ARG_VALUE'].includes(error?.code)) throw error;
    }
  }

  throw new Error('The active Agnes workspace could not be determined. Open a workspace-bound session or set RESEARCH_EVIDENCE_WORKSPACE to a valid absolute workspace directory. The portable bundle launcher configures this automatically.');
}

export async function uploadWorkspaceCsv({ file_name: fileName, content_base64: contentBase64, source_encoding: sourceEncoding = 'utf-8' } = {}, workspaceRoot) {
  if (typeof fileName !== 'string' || fileName.length < 1 || fileName.length > 255 || /[\\/\u0000-\u001f]/u.test(fileName)) {
    throw new Error('The uploaded file name is invalid.');
  }
  if (path.extname(fileName).toLowerCase() !== '.csv') {
    throw new Error('Only .csv files are supported.');
  }
  if (typeof contentBase64 !== 'string' || contentBase64.length === 0) {
    throw new Error('The uploaded CSV is empty.');
  }
  const maxBase64Length = Math.ceil(MAX_BROWSER_UPLOAD_BYTES / 3) * 4;
  if (contentBase64.length > maxBase64Length) {
    throw new Error('Drag-and-drop uploads are limited to 4 MB. For a larger CSV, copy it into the workspace and reference its relative path.');
  }
  if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/u.test(contentBase64)) {
    throw new Error('The uploaded CSV could not be decoded. Please try selecting it again.');
  }

  const bytes = Buffer.from(contentBase64, 'base64');
  if (bytes.length === 0) throw new Error('The uploaded CSV is empty.');
  if (bytes.length > MAX_BROWSER_UPLOAD_BYTES) {
    throw new Error('Drag-and-drop uploads are limited to 4 MB. For a larger CSV, copy it into the workspace and reference its relative path.');
  }
  if (bytes.toString('base64') !== contentBase64) throw new Error('The uploaded CSV encoding is invalid.');
  if (!['utf-8', 'gb18030', 'utf-16le'].includes(sourceEncoding)) {
    throw new Error('source_encoding must be utf-8, gb18030, or utf-16le.');
  }
  let csvText;
  try {
    csvText = new TextDecoder(sourceEncoding, { fatal: true }).decode(bytes);
  } catch {
    throw new Error('The CSV could not be decoded with the selected source encoding. Choose the correct encoding and try again.');
  }
  if (csvText.includes('\u0000') || csvText.trim() === '') throw new Error('The uploaded file is empty or is not a text CSV.');
  const storedBytes = sourceEncoding === 'utf-8' ? bytes : Buffer.from(csvText, 'utf8');
  if (storedBytes.length > MAX_CSV_BYTES) throw new Error('The converted CSV exceeds the supported 25 MB limit.');
  let preview = { headers: [], rows: [], header_count: 0, error: null };
  try {
    const parsed = await parseCsvAsync(csvText, { maxRows: MAX_CSV_ROWS });
    preview = {
      headers: parsed[0].slice(0, 20).map((cell) => String(cell).slice(0, 80)),
      rows: parsed.slice(1, 4).map((row) => row.slice(0, 20).map((cell) => String(cell).slice(0, 80))),
      header_count: parsed[0].length,
      error: null,
    };
  } catch (error) {
    preview.error = String(error?.message ?? error).slice(0, 240);
  }

  let safeStem = fileName.slice(0, -4).normalize('NFC')
    .replace(/[<>:"|?*\u0000-\u001f]/gu, '_')
    .replace(/[. ]+$/u, '')
    .trim();
  if (!safeStem) safeStem = 'data';
  safeStem = safeStem.slice(0, 140).replace(/[. ]+$/u, '') || 'data';
  if (/^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/iu.test(safeStem)) safeStem = '_' + safeStem;
  const safeName = safeStem + '.csv';

  const root = await resolveWorkspaceRoot(workspaceRoot);
  const storedName = randomUUID() + '-' + safeName;
  const [canonicalFile] = await writeWorkspaceUploadArtifacts(root, [
    { fileName: storedName, bytes: storedBytes },
  ]);

  return {
    file_name: safeName,
    relative_path: path.relative(root, canonicalFile).split(path.sep).join('/'),
    size_bytes: storedBytes.length,
    encoding: 'UTF-8',
    source_encoding: sourceEncoding,
    source_sha256: sha256(bytes),
    stored_sha256: sha256(storedBytes),
    preview,
  };
}

async function resolveWorkspaceFile(filePath, workspaceRoot, { expectedExtension, maxBytes, label }) {
  if (typeof filePath !== 'string' || filePath.trim() === '') {
    throw new Error(`${label} path must name a file inside the active workspace.`);
  }

  const root = await resolveWorkspaceRoot(workspaceRoot);
  const unresolvedPath = path.isAbsolute(filePath)
    ? path.resolve(filePath)
    : path.resolve(root, filePath);
  let canonicalPath;
  try {
    canonicalPath = await realpath(unresolvedPath);
  } catch (error) {
    if (error?.code === 'ENOENT' && expectedExtension === '.csv') {
      throw Object.assign(new Error(`CSV file was not found: "${filePath}". Put it inside the workspace and pass a workspace-relative path, such as "examples/study.csv".`), { code: 'CSV_NOT_FOUND' });
    }
    throw error;
  }

  if (!pathIsWithin(root, canonicalPath)) {
    throw new Error('The CSV path resolves outside the active workspace. Copy the CSV into the workspace and pass its workspace-relative path.');
  }
  if (expectedExtension && path.extname(canonicalPath).toLocaleLowerCase('en-US') !== expectedExtension) {
    if (expectedExtension === '.csv') throw new Error('Only .csv files are supported.');
    throw new Error(`${label} must use the ${expectedExtension} file type.`);
  }

  return {
    root,
    absolutePath: canonicalPath,
    relativePath: path.relative(root, canonicalPath).split(path.sep).join('/'),
    fileName: path.basename(canonicalPath),
  };
}

function sameFileVersion(left, right) {
  const hasFileIdentity = left.ino !== 0n && right.ino !== 0n;
  if (hasFileIdentity && (left.dev !== right.dev || left.ino !== right.ino)) return false;
  return left.size === right.size && left.mtimeNs === right.mtimeNs && left.ctimeNs === right.ctimeNs;
}

function changedWorkspaceFileError(label) {
  return Object.assign(new Error(`${label} path or contents changed while the file was being opened. Retry the operation; if it keeps happening, close programs that are editing the file.`), { code: 'CONFLICT' });
}

export async function readWorkspaceFile(filePath, workspaceRoot, { expectedExtension, maxBytes = MAX_CSV_BYTES, label = 'File' } = {}) {
  const file = await resolveWorkspaceFile(filePath, workspaceRoot, { expectedExtension, maxBytes, label });
  let handle;
  try {
    handle = await open(file.absolutePath, 'r');
    const openedInfo = await handle.stat({ bigint: true });
    if (!openedInfo.isFile()) throw new Error(`${label} path is not a regular file.`);
    if (openedInfo.size > BigInt(maxBytes)) {
      if (expectedExtension === '.csv') throw new Error(`CSV files must be no larger than ${MAX_CSV_BYTES / (1024 * 1024)} MB.`);
      throw new Error(`${label} is larger than the supported ${maxBytes}-byte limit.`);
    }

    let currentPath;
    try {
      currentPath = await realpath(file.absolutePath);
    } catch {
      throw changedWorkspaceFileError(label);
    }
    if (!pathIsWithin(file.root, currentPath) || path.relative(file.absolutePath, currentPath) !== '') {
      throw changedWorkspaceFileError(label);
    }
    const currentInfo = await stat(currentPath, { bigint: true });
    if (!currentInfo.isFile() || !sameFileVersion(openedInfo, currentInfo)) throw changedWorkspaceFileError(label);

    const bytes = await handle.readFile();
    const finalInfo = await handle.stat({ bigint: true });
    if (!sameFileVersion(openedInfo, finalInfo) || BigInt(bytes.length) !== finalInfo.size) {
      throw changedWorkspaceFileError(label);
    }
    if (bytes.length > maxBytes) {
      if (expectedExtension === '.csv') throw new Error(`CSV files must be no larger than ${MAX_CSV_BYTES / (1024 * 1024)} MB.`);
      throw new Error(`${label} is larger than the supported ${maxBytes}-byte limit.`);
    }
    return { ...file, bytes, fileSizeBytes: bytes.length };
  } catch (error) {
    if (error?.code === 'ENOENT' && expectedExtension === '.csv') {
      throw Object.assign(new Error(`CSV file was not found: "${filePath}". Put it inside the workspace and pass a workspace-relative path, such as "examples/study.csv".`), { code: 'CSV_NOT_FOUND' });
    }
    throw error;
  } finally {
    if (handle) {
      try { await handle.close(); } catch {}
    }
  }
}

export async function readWorkspaceCsv(filePath, workspaceRoot) {
  const file = await readWorkspaceFile(filePath, workspaceRoot, {
    expectedExtension: '.csv',
    maxBytes: MAX_CSV_BYTES,
    label: 'CSV',
  });
  let text;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(file.bytes);
  } catch {
    throw new Error('The CSV is not valid UTF-8 text. Export it as UTF-8 and try again.');
  }
  return { ...file, text };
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
  const workInfo = await lstat(workDirectory);
  if (canonicalWork !== workDirectory || !workInfo.isDirectory() || workInfo.isSymbolicLink() ||
      !pathIsWithin(root, canonicalWork)) {
    throw new Error('The work directory must be a regular directory inside the active workspace.');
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
  const workDirectory = path.join(root, 'work');
  const canonicalWork = await realpath(workDirectory);
  const workInfo = await lstat(workDirectory);
  if (canonicalWork !== workDirectory || !workInfo.isDirectory() || workInfo.isSymbolicLink()) {
    throw new Error('The work directory must be a regular directory inside the active workspace.');
  }
  const unresolved = path.join(workDirectory, 'run-' + runId);
  const canonical = await realpath(unresolved);
  const info = await lstat(unresolved);
  if (canonical !== unresolved || !pathIsWithin(root, canonical) || !info.isDirectory() || info.isSymbolicLink()) {
    throw new Error('The run directory is not a regular directory inside the active workspace.');
  }
  return { root, runDirectory: canonical, relativeDirectory: 'work/run-' + runId };
}

function validateArtifactFileName(fileName) {
  if (typeof fileName !== 'string' || fileName === '' || path.basename(fileName) !== fileName || fileName === '.' || fileName === '..') {
    throw new TypeError('Artifact file name must be a single safe path component.');
  }
  return fileName;
}

function sameFileIdentity(left, right) {
  if (left.dev !== right.dev) return false;
  return left.ino === 0n || right.ino === 0n || left.ino === right.ino;
}

function sameArtifactFileVersion(left, right) {
  return sameFileIdentity(left, right) &&
    left.size === right.size &&
    left.mtimeNs === right.mtimeNs &&
    left.ctimeNs === right.ctimeNs;
}

async function captureDirectoryChain(paths) {
  const chain = [];
  for (const directory of paths) {
    const absolute = path.resolve(directory);
    const canonical = await realpath(absolute);
    const info = await lstat(absolute);
    if (canonical !== absolute || !info.isDirectory() || info.isSymbolicLink()) {
      throw new Error('An artifact directory changed or resolves through a link. Retry the operation.');
    }
    chain.push({ path: absolute, identity: await stat(absolute, { bigint: true }) });
  }
  return chain;
}

async function verifyDirectoryChain(chain) {
  for (const expected of chain) {
    let canonical;
    let info;
    try {
      canonical = await realpath(expected.path);
      info = await stat(expected.path, { bigint: true });
    } catch {
      throw new Error('An artifact directory changed during file access. Retry the operation.');
    }
    if (canonical !== expected.path || !info.isDirectory() || !sameFileIdentity(expected.identity, info)) {
      throw new Error('An artifact directory changed during file access. Retry the operation.');
    }
  }
}

async function captureRunDirectory(runDirectory) {
  if (typeof runDirectory !== 'string' || !path.isAbsolute(runDirectory)) {
    throw new TypeError('Run artifact directory must be an absolute path.');
  }
  const absolute = path.resolve(runDirectory);
  const runId = path.basename(absolute).replace(/^run-/u, '');
  if (!RUN_ID_PATTERN.test(runId) || path.basename(path.dirname(absolute)) !== 'work') {
    throw new Error('Run artifact directory has an invalid workspace location.');
  }
  const work = path.dirname(absolute);
  const root = path.dirname(work);
  const chain = await captureDirectoryChain([root, work, absolute]);
  if (!pathIsWithin(root, absolute)) throw new Error('Run artifacts resolve outside the workspace.');
  return { root, directory: absolute, chain };
}

async function captureUploadDirectory(workspaceRoot) {
  const root = await resolveWorkspaceRoot(workspaceRoot);
  const directory = path.join(root, 'uploads');
  await mkdir(directory, { recursive: true });
  const chain = await captureDirectoryChain([root, directory]);
  if (!pathIsWithin(root, directory)) throw new Error('The import directory resolves outside the active workspace.');
  return { root, directory, chain };
}

export async function writeWorkspaceUploadArtifacts(workspaceRoot, artifacts) {
  const snapshot = await captureUploadDirectory(workspaceRoot);
  return writeExclusiveArtifacts(snapshot, artifacts);
}

async function writeExclusiveArtifacts(snapshot, artifacts) {
  if (!Array.isArray(artifacts) || artifacts.length === 0) throw new TypeError('At least one artifact is required.');
  const names = new Set();
  const items = artifacts.map((artifact) => {
    const fileName = validateArtifactFileName(artifact?.fileName);
    if (names.has(fileName)) throw new TypeError('Artifact file names must be unique.');
    names.add(fileName);
    if (!Buffer.isBuffer(artifact.bytes)) throw new TypeError('Artifact content must be a Buffer.');
    return { fileName, bytes: artifact.bytes };
  });
  const temporaryFiles = [];
  const publishedFiles = [];
  try {
    for (const item of items) {
      await verifyDirectoryChain(snapshot.chain);
      const temporaryPath = path.join(snapshot.directory, '.' + item.fileName + '.' + randomUUID() + '.tmp');
      const filePath = path.join(snapshot.directory, item.fileName);
      const temporary = { path: temporaryPath, info: null, destination: filePath };
      temporaryFiles.push(temporary);
      const handle = await open(temporaryPath, 'wx', 0o600);
      try {
        await verifyDirectoryChain(snapshot.chain);
        await handle.writeFile(item.bytes);
        await handle.sync();
        temporary.info = await handle.stat({ bigint: true });
        if (!temporary.info.isFile() || temporary.info.size !== BigInt(item.bytes.length)) {
          throw new Error('A temporary artifact was not fully written.');
        }
      } finally {
        await handle.close();
      }
      await verifyDirectoryChain(snapshot.chain);
      const canonicalTemporary = await realpath(temporaryPath);
      const temporaryInfo = await lstat(temporaryPath, { bigint: true });
      if (canonicalTemporary !== temporaryPath || !temporaryInfo.isFile() ||
          !sameFileIdentity(temporary.info, temporaryInfo)) {
        throw new Error('A temporary artifact path changed before publication.');
      }
    }

    for (const temporary of temporaryFiles) {
      await verifyDirectoryChain(snapshot.chain);
      await link(temporary.path, temporary.destination);
      publishedFiles.push(temporary);
      const canonicalDestination = await realpath(temporary.destination);
      const destinationInfo = await lstat(temporary.destination, { bigint: true });
      if (canonicalDestination !== temporary.destination || !destinationInfo.isFile() ||
          !sameFileIdentity(temporary.info, destinationInfo)) {
        throw new Error('A published artifact path changed during verification.');
      }
      await verifyDirectoryChain(snapshot.chain);
    }
    return temporaryFiles.map((item) => item.destination);
  } catch (error) {
    if (error?.code === 'EEXIST') {
      const conflict = new Error('An artifact with the same name already exists and was not overwritten.');
      conflict.code = 'EEXIST';
      throw conflict;
    }
    for (const published of publishedFiles) {
      try {
        await verifyDirectoryChain(snapshot.chain);
        const info = await lstat(published.destination, { bigint: true });
        if (info.isFile() && sameFileIdentity(published.info, info)) await unlink(published.destination);
      } catch {}
    }
    throw error;
  } finally {
    for (const temporary of temporaryFiles) {
      try {
        await verifyDirectoryChain(snapshot.chain);
        await unlink(temporary.path);
      } catch {}
    }
  }
}

export async function readBytesArtifact(runDirectory, fileName) {
  validateArtifactFileName(fileName);
  const snapshot = await captureRunDirectory(runDirectory);
  const filePath = path.join(snapshot.directory, fileName);
  let handle;
  try {
    await verifyDirectoryChain(snapshot.chain);
    handle = await open(filePath, 'r');
    const openedInfo = await handle.stat({ bigint: true });
    if (!openedInfo.isFile()) throw new Error('Saved artifact is not a regular file.');

    const canonicalPath = await realpath(filePath);
    const pathInfo = await lstat(filePath, { bigint: true });
    if (canonicalPath !== filePath || !pathInfo.isFile() || !sameArtifactFileVersion(openedInfo, pathInfo)) {
      throw new Error('Saved artifact path changed while it was being opened. Retry the operation.');
    }
    await verifyDirectoryChain(snapshot.chain);

    const bytes = await handle.readFile();
    const finalInfo = await handle.stat({ bigint: true });
    const finalPath = await realpath(filePath);
    const finalPathInfo = await lstat(filePath, { bigint: true });
    if (!sameArtifactFileVersion(openedInfo, finalInfo) ||
        !sameArtifactFileVersion(openedInfo, finalPathInfo) ||
        finalPath !== filePath || BigInt(bytes.length) !== finalInfo.size) {
      throw new Error('Saved artifact changed while it was being read. Retry the operation.');
    }
    await verifyDirectoryChain(snapshot.chain);
    return bytes;
  } finally {
    if (handle) {
      try { await handle.close(); } catch {}
    }
  }
}

export async function readJsonArtifactWithBytes(runDirectory, fileName) {
  const bytes = await readBytesArtifact(runDirectory, fileName);
  try {
    return { bytes, value: JSON.parse(bytes.toString('utf8')) };
  } catch {
    throw new Error('Saved artifact ' + fileName + ' is not valid JSON.');
  }
}

export async function readJsonArtifact(runDirectory, fileName) {
  const result = await readJsonArtifactWithBytes(runDirectory, fileName);
  return result.value;
}

export async function writeJsonArtifact(runDirectory, fileName, value) {
  validateArtifactFileName(fileName);
  const snapshot = await captureRunDirectory(runDirectory);
  const bytes = Buffer.from(JSON.stringify(value, null, 2) + '\n', 'utf8');
  await writeExclusiveArtifacts(snapshot, [{ fileName, bytes }]);
}

export async function writeBytesArtifact(runDirectory, fileName, bytes) {
  validateArtifactFileName(fileName);
  if (!Buffer.isBuffer(bytes)) throw new TypeError('Binary artifact content must be a Buffer.');
  const snapshot = await captureRunDirectory(runDirectory);
  await writeExclusiveArtifacts(snapshot, [{ fileName, bytes }]);
}
