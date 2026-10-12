import { spawn } from 'node:child_process';
import { lstat, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import {
  readJsonArtifact,
  readUtf8File,
  resolveRunDirectory,
  resolveWorkspaceCsv,
  sha256,
  writeJsonArtifact,
} from '../lib/workspace.mjs';
import { validateAnalysisResult } from '../lib/analysis-result.mjs';
import { buildExclusionLog, saveExclusionLog, readVerifiedExclusionLog } from '../lib/exclusions.mjs';
import { createAnalysisProvenance } from '../lib/provenance.mjs';

const DEFAULT_SCRIPT_PATH = fileURLToPath(new URL('../../scripts/run_stats.py', import.meta.url));
const SCRIPT_PATH = process.env.RESEARCH_EVIDENCE_STATS_SCRIPT
  ? resolve(process.env.RESEARCH_EVIDENCE_STATS_SCRIPT)
  : DEFAULT_SCRIPT_PATH;

function runPython(executable, parameters, inputBytes, cwd) {
  return new Promise((resolve, reject) => {
    const child = spawn(executable, parameters, {
      cwd,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env, PYTHONIOENCODING: 'utf-8' },
    });
    const stdout = [];
    const stderr = [];
    let stdoutBytes = 0;
    let stderrBytes = 0;
    let settled = false;
    const timeout = setTimeout(() => {
      child.kill();
      settleReject(Object.assign(new Error('The statistical runner timed out.'), { code: 'ETIMEDOUT' }));
    }, 30_000);

    const settleResolve = (value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      resolve(value);
    };
    const settleReject = (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      reject(error);
    };
    const append = (target, chunk, currentSize) => {
      const size = currentSize + chunk.length;
      if (size > 1024 * 1024) {
        child.kill();
        settleReject(Object.assign(new Error('The statistical runner returned too much output.'), { code: 'MAX_BUFFER' }));
        return size;
      }
      target.push(chunk);
      return size;
    };

    child.stdout.on('data', (chunk) => { stdoutBytes = append(stdout, chunk, stdoutBytes); });
    child.stderr.on('data', (chunk) => { stderrBytes = append(stderr, chunk, stderrBytes); });
    child.stdin.on('error', () => {});
    child.on('error', (error) => settleReject(Object.assign(error, {
      stdout: Buffer.concat(stdout).toString('utf8'),
      stderr: Buffer.concat(stderr).toString('utf8'),
    })));
    child.on('close', (code, signal) => {
      const result = { stdout: Buffer.concat(stdout).toString('utf8'), stderr: Buffer.concat(stderr).toString('utf8') };
      if (code === 0) settleResolve(result);
      else settleReject(Object.assign(new Error(`Statistical runner exited with code ${code ?? signal ?? 'unknown'}.`), { runnerCode: code, signal, code: 'RUNNER_EXIT', ...result }));
    });
    child.stdin.end(inputBytes);
  });
}

function parseToolJson(text) {
  try {
    return JSON.parse(String(text ?? '').trim());
  } catch {
    return null;
  }
}

async function readArchivedInput(run, inputSummary) {
  const metadata = await readJsonArtifact(run.runDirectory, 'input-snapshot.json');
  const snapshotPath = resolve(run.runDirectory, 'input-snapshot.csv');
  if (!(await lstat(snapshotPath)).isFile()) throw new Error('The archived CSV snapshot is not a regular file. Do not use this copy; profile the source CSV again.');
  const bytes = await readFile(snapshotPath);
  if (
    metadata.run_id !== inputSummary.run_id ||
    metadata.file_sha256 !== inputSummary.file_sha256 ||
    metadata.file_size_bytes !== bytes.length ||
    metadata.workspace_relative_path !== inputSummary.workspace_relative_path ||
    sha256(bytes) !== inputSummary.file_sha256
  ) {
    throw new Error('The archived CSV snapshot failed its run ID or SHA-256 check. Do not use this copy; profile the source CSV again.');
  }
  let text;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw new Error('The archived CSV snapshot is not valid UTF-8 text. Do not use this copy; profile the source CSV again.');
  }
  return { bytes, text };
}

function sameRequest(left, right) {
  return JSON.stringify(left) === JSON.stringify(right);
}

export async function runStats(args, { workspaceRoot, pythonExecutable } = {}) {
  if (!args || typeof args !== 'object' || typeof args.run_id !== 'string') {
    throw new Error('run_id is required; use the UUID returned by profile_data.');
  }

  const run = await resolveRunDirectory(args.run_id, workspaceRoot);
  const request = await readJsonArtifact(run.runDirectory, 'analysis-request.json');
  const profile = await readJsonArtifact(run.runDirectory, 'data-profile.json');
  const inputSummary = await readJsonArtifact(run.runDirectory, 'input-summary.json');
  if (request.run_id !== args.run_id || profile.run_id !== args.run_id || inputSummary.run_id !== args.run_id) {
    throw new Error('Run artifacts do not share the requested run_id.');
  }
  if (
    request.file_path !== inputSummary.workspace_relative_path ||
    request.file_sha256 !== inputSummary.file_sha256 ||
    request.file_sha256 !== profile.file_sha256 ||
    JSON.stringify(request.import_provenance ?? null) !== JSON.stringify(profile.import_provenance ?? null) ||
    JSON.stringify(request.import_provenance ?? null) !== JSON.stringify(inputSummary.import_provenance ?? null) ||
    request.design !== profile.design ||
    (request.data_layout ?? 'wide') !== (profile.data_layout ?? 'wide') ||
    (request.group_column ?? null) !== (profile.group_column ?? null) ||
    (request.value_column ?? null) !== (profile.value_column ?? null) ||
    JSON.stringify(request.group_labels ?? null) !== JSON.stringify(profile.group_labels ?? null) ||
    request.pairing_basis !== profile.pairing_basis ||
    request.before_column !== profile.before_column ||
    request.after_column !== profile.after_column ||
    request.pairing_key !== profile.pairing_key ||
    request.row_order_confirmed !== profile.row_order_confirmed
  ) {
    throw new Error('The saved request, input summary, and data profile do not agree. Profile the data again before running statistics.');
  }
  if (!profile.ready_for_analysis) {
    throw new Error('The data profile reports data-quality issues. Correct the CSV and create a new profile before running statistics.');
  }

  let existing = null;
  try {
    existing = await readJsonArtifact(run.runDirectory, 'analysis.json');
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error;
  }
  if (existing) {
    if (existing.file_sha256 !== inputSummary.file_sha256 || !sameRequest(existing.analysis_request, request)) {
      throw new Error('A different analysis is already saved for this run. Create a new profile run instead of overwriting it.');
    }
    validateAnalysisResult(existing, { runId: args.run_id, request, profile, inputSummary, allowLegacy: true });
    await readVerifiedExclusionLog(run.runDirectory, existing);
    return { ...existing, artifact_directory: run.relativeDirectory, artifact_file: `${run.relativeDirectory}/analysis.json`, reused_saved_result: true, source_file_reverified: false };
  }

  let bytes;
  let text;
  let inputSource = 'workspace_csv';
  try {
    const file = await resolveWorkspaceCsv(request.file_path, run.root);
    ({ bytes, text } = await readUtf8File(file.absolutePath));
  } catch (error) {
    if (error?.code !== 'CSV_NOT_FOUND' || !request.archive_input_snapshot) throw error;
    ({ bytes, text } = await readArchivedInput(run, inputSummary));
    inputSource = 'archived_snapshot';
  }
  const currentHash = sha256(bytes);
  if (currentHash !== inputSummary.file_sha256) {
    throw new Error('The CSV changed after profiling. Create a new data profile before running statistics.');
  }
  const exclusionLog = buildExclusionLog(text, {
    runId: args.run_id,
    fileSha256: currentHash,
    design: request.design,
    dataLayout: request.data_layout ?? 'wide',
    groupColumn: request.group_column ?? null,
    valueColumn: request.value_column ?? null,
    beforeColumn: request.before_column,
    afterColumn: request.after_column,
    groupLabels: request.group_labels ?? null,
  });
  if (exclusionLog.row_count !== profile.row_count) throw new Error('The exclusion-log parser disagrees with the saved data profile. Re-profile the CSV before analysis.');
  const executable = pythonExecutable ?? process.env.RESEARCH_EVIDENCE_PYTHON ?? (process.platform === 'win32' ? 'python' : 'python3');
  const parameters = [
    SCRIPT_PATH,
    '-',
    `--before=${request.before_column}`,
    `--after=${request.after_column}`,
    '--design', request.design,
    '--data-layout', request.data_layout ?? 'wide',
    '--alpha', String(request.alpha),
    '--outcome-type', request.study_suitability?.outcome_type ?? 'continuous',
  ];
  if (request.data_layout === 'long') {
    parameters.push(`--group-column=${request.group_column}`, `--value-column=${request.value_column}`);
    if (Array.isArray(request.group_labels) && request.group_labels.length > 2) parameters.push(`--group-labels-json=${JSON.stringify(request.group_labels)}`);
  }
  if (request.pairing_key) parameters.push(`--pairing-key=${request.pairing_key}`);
  if (request.row_order_confirmed) parameters.push('--row-order-confirmed');
  if (request.allow_incomplete_cases) parameters.push('--allow-incomplete-cases');
  if (request.outcome_range) {
    parameters.push('--outcome-min', String(request.outcome_range.minimum), '--outcome-max', String(request.outcome_range.maximum));
  }
  parameters.push('--missing-sensitivity-policy', request.missing_sensitivity_policy ?? 'none');

  let stdout;
  try {
    ({ stdout } = await runPython(executable, parameters, bytes, run.root));
  } catch (error) {
    const result = parseToolJson(error?.stdout);
    if (result?.error) {
      const runnerMessage = typeof result.error === 'string' ? result.error : result.error.message;
      const runnerCode = typeof result.error === 'object' ? result.error.code : 'DATA';
      throw Object.assign(new Error(String(runnerMessage ?? 'The runner rejected the CSV or analysis parameters.')), { code: runnerCode || 'DATA' });
    }
    if (error?.code === 'ENOENT') {
      throw Object.assign(new Error('Python was not found. Check the bundled Python path or RESEARCH_EVIDENCE_PYTHON setting.'), { code: 'DEPENDENCY' });
    }
    if (error?.code === 'ETIMEDOUT') {
      throw Object.assign(new Error('Statistical analysis exceeded the 30-second limit. Reduce the CSV size or retry on a faster machine.'), { code: 'RUNNER_TIMEOUT' });
    }
    if (error?.code === 'MAX_BUFFER') {
      throw Object.assign(new Error('The statistical runner exceeded the supported output size. Check the CSV row limit and retry.'), { code: 'RUNNER_OUTPUT_LIMIT' });
    }
    if (error?.code === 'RUNNER_EXIT' && /ModuleNotFoundError|ImportError|No module named/u.test(error?.stderr ?? '')) {
      throw Object.assign(new Error('A Python statistical dependency is unavailable. Restore the bundled environment or configure the required packages.'), { code: 'DEPENDENCY' });
    }
    throw Object.assign(new Error(`The statistical runner failed (${error?.runnerCode ?? error?.signal ?? 'unknown exit'}). Check the bundled Python and statistical dependencies.`), { code: 'RUNNER_FAILED' });
  }

  const computed = parseToolJson(stdout);
  if (!computed || typeof computed !== 'object' || computed.error) {
    const runnerMessage = typeof computed?.error === 'string' ? computed.error : computed?.error?.message;
    const runnerCode = typeof computed?.error === 'object' ? computed.error.code : 'INVALID_RUNNER_OUTPUT';
    throw Object.assign(new Error(String(runnerMessage ?? 'The statistical runner returned invalid JSON.')), { code: runnerCode || 'INVALID_RUNNER_OUTPUT' });
  }

  const exclusionArtifact = await saveExclusionLog(run.runDirectory, exclusionLog);
  const provenance = await createAnalysisProvenance(SCRIPT_PATH);
  const analysis = {
    ...computed,
    run_id: args.run_id,
    file_name: inputSummary.file_name,
    file_sha256: currentHash,
    input_source: inputSource,
    analysis_request: request,
    analyzed_at: new Date().toISOString(),
    excluded_record_count: exclusionArtifact.excludedRecordCount,
    exclusion_log_file: exclusionArtifact.file,
    exclusion_log_sha256: exclusionArtifact.sha256,
    provenance,
  };

  validateAnalysisResult(analysis, { runId: args.run_id, request, profile, inputSummary });
  await readVerifiedExclusionLog(run.runDirectory, analysis);

  try {
    await writeJsonArtifact(run.runDirectory, 'analysis.json', analysis);
    return { ...analysis, artifact_directory: run.relativeDirectory, artifact_file: `${run.relativeDirectory}/analysis.json`, reused_saved_result: false };
  } catch (error) {
    if (!String(error?.message ?? '').includes('already exists')) throw error;
    const saved = await readJsonArtifact(run.runDirectory, 'analysis.json');
    if (saved.file_sha256 !== currentHash || !sameRequest(saved.analysis_request, request)) throw error;
    validateAnalysisResult(saved, { runId: args.run_id, request, profile, inputSummary, allowLegacy: true });
    await readVerifiedExclusionLog(run.runDirectory, saved);
    return { ...saved, artifact_directory: run.relativeDirectory, artifact_file: `${run.relativeDirectory}/analysis.json`, reused_saved_result: true };
  }
}
