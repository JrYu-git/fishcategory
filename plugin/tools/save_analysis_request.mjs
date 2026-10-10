import {
  RUN_ID_PATTERN,
  readJsonArtifact,
  resolveRunDirectory,
  writeJsonArtifact,
} from '../lib/workspace.mjs';

function validateArgs(args) {
  if (!args || typeof args !== 'object') throw new TypeError('Tool arguments must be an object.');
  if (typeof args.run_id !== 'string') throw new Error('run_id is required; use the UUID returned by profile_data.');
  for (const field of ['outcome_name', 'outcome_unit']) {
    if (typeof args[field] !== 'string' || args[field].trim() === '') throw new Error(`${field} must be a non-empty string.`);
  }
  if (typeof args.meaningful_improvement_threshold !== 'number' || !Number.isFinite(args.meaningful_improvement_threshold) || args.meaningful_improvement_threshold <= 0) {
    throw new Error('meaningful_improvement_threshold must be a positive number in the outcome units.');
  }
  if (!['increase', 'decrease'].includes(args.improvement_direction)) throw new Error('improvement_direction must be increase or decrease.');
  if (typeof args.threshold_predeclared !== 'boolean') throw new Error('threshold_predeclared must be true or false.');
  if (typeof args.allow_incomplete_cases !== 'boolean') throw new Error('allow_incomplete_cases must be true or false.');
  if (typeof args.alpha !== 'number' || !Number.isFinite(args.alpha) || args.alpha <= 0 || args.alpha >= 1) {
    throw new Error('alpha must be a number greater than 0 and less than 1.');
  }
}

function sameRequest(left, right) {
  return JSON.stringify(left) === JSON.stringify(right);
}

async function readOptionalArtifact(runDirectory, fileName) {
  try {
    return await readJsonArtifact(runDirectory, fileName);
  } catch (error) {
    if (error?.code === 'ENOENT') return null;
    throw error;
  }
}

export async function saveAnalysisRequest(args, { workspaceRoot } = {}) {
  validateArgs(args);
  if (!RUN_ID_PATTERN.test(args.run_id)) throw new Error('run_id must be the exact UUID returned by a successful profile_data result.');
  const run = await resolveRunDirectory(args.run_id, workspaceRoot);
  const profile = await readJsonArtifact(run.runDirectory, 'data-profile.json');
  const inputSummary = await readJsonArtifact(run.runDirectory, 'input-summary.json');
  if (profile.run_id !== args.run_id || inputSummary.run_id !== args.run_id) {
    throw new Error('Run artifacts do not share the requested run_id.');
  }
  if (profile.file_sha256 !== inputSummary.file_sha256) {
    throw new Error('The input summary and data profile do not agree. Profile the data again before saving an analysis request.');
  }

  const request = {
    run_id: args.run_id,
    file_path: inputSummary.workspace_relative_path,
    file_sha256: inputSummary.file_sha256,
    before_column: profile.before_column,
    after_column: profile.after_column,
    design: profile.design,
    pairing_key: profile.pairing_key,
    pairing_basis: profile.pairing_basis,
    row_order_confirmed: profile.row_order_confirmed,
    outcome_name: args.outcome_name.trim(),
    outcome_unit: args.outcome_unit.trim(),
    meaningful_improvement_threshold: args.meaningful_improvement_threshold,
    improvement_direction: args.improvement_direction,
    threshold_predeclared: args.threshold_predeclared,
    allow_incomplete_cases: args.allow_incomplete_cases,
    alpha: args.alpha,
    warnings: args.threshold_predeclared ? [] : ['The practical improvement threshold was not declared before results were viewed; interpret threshold-based evidence cautiously.'],
    saved_at: new Date().toISOString(),
  };

  const existing = await readOptionalArtifact(run.runDirectory, 'analysis-request.json');
  if (existing) {
    const comparable = { ...request, saved_at: existing.saved_at };
    if (!sameRequest(existing, comparable)) {
      throw new Error('A different analysis request is already saved for this run. Profile the data again to start a new run with a revised plan.');
    }
    return { ...existing, artifact_directory: run.relativeDirectory, artifact_file: `${run.relativeDirectory}/analysis-request.json`, reused_saved_request: true };
  }

  await writeJsonArtifact(run.runDirectory, 'analysis-request.json', request);
  return { ...request, artifact_directory: run.relativeDirectory, artifact_file: `${run.relativeDirectory}/analysis-request.json`, reused_saved_request: false };
}
