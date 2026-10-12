import { lstat, readFile } from 'node:fs/promises';
import path from 'node:path';
import {
  RUN_ID_PATTERN,
  readJsonArtifact,
  resolveRunDirectory,
  resolveWorkspaceCsv,
  readUtf8File,
  sha256,
  writeBytesArtifact,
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
  if (args.missing_sensitivity_policy !== undefined && !['none', 'scale_bounds'].includes(args.missing_sensitivity_policy)) {
    throw new Error('missing_sensitivity_policy must be none or scale_bounds.');
  }
  if (args.missing_sensitivity_policy === 'scale_bounds' && (args.outcome_min === undefined || args.outcome_max === undefined)) {
    throw new Error('scale_bounds sensitivity requires an explicitly confirmed outcome range.');
  }
  if (typeof args.alpha !== 'number' || !Number.isFinite(args.alpha) || args.alpha < 1e-12 || args.alpha >= 1) {
    throw new Error('alpha must be between 1e-12 (inclusive) and 1 (exclusive) for stable confidence-interval quantiles.');
  }
  if (typeof args.archive_input_snapshot !== 'boolean') throw new Error('archive_input_snapshot must be true or false; true requires explicit user consent to retain the CSV.');
  if ((args.outcome_min !== undefined || args.outcome_max !== undefined) &&
      (!Number.isFinite(args.outcome_min) || !Number.isFinite(args.outcome_max) || args.outcome_min >= args.outcome_max)) {
    throw new Error('Provide both finite outcome_min and outcome_max with outcome_min < outcome_max.');
  }
  const suitability = args.study_suitability;
  if (!suitability || typeof suitability !== 'object' || Array.isArray(suitability)) throw new Error('study_suitability must contain the user-confirmed analysis assumptions.');
  if (!['continuous', 'binary'].includes(suitability.outcome_type)) throw new Error('outcome_type must be continuous or binary.');
  if (suitability.outcome_type === 'binary' && args.meaningful_improvement_threshold > 1) throw new Error('A binary risk-difference threshold must be greater than 0 and at most 1 (proportion units).');
  if (typeof suitability.experimental_unit !== 'string' || suitability.experimental_unit.trim() === '') throw new Error('study_suitability.experimental_unit must name the experimental unit.');
  for (const field of ['independent_units_confirmed', 'no_unmodeled_clustering_confirmed', 'no_additional_repeated_measures_confirmed']) {
    if (suitability[field] !== true) throw new Error(`The selected-method suitability gate requires explicit confirmation that ${field} is true. If this assumption is false or unknown, stop and choose a model that represents the study design.`);
  }
}

async function ensureInputSnapshot(run, request, workspaceRoot) {
  let metadata = await readOptionalArtifact(run.runDirectory, 'input-snapshot.json');
  let bytes = await (async () => {
    try {
      const snapshotPath = path.join(run.runDirectory, 'input-snapshot.csv');
      if (!(await lstat(snapshotPath)).isFile()) throw new Error('The existing input snapshot is not a regular file.');
      return await readFile(snapshotPath);
    } catch (error) {
      if (error?.code === 'ENOENT') return null;
      throw error;
    }
  })();
  if (metadata && (metadata.run_id !== request.run_id || metadata.file_sha256 !== request.file_sha256)) {
    throw new Error('An existing input snapshot does not match this run and will not be replaced. Profile the CSV again to create a new run.');
  }
  if (bytes && sha256(bytes) !== request.file_sha256) {
    throw new Error('An existing input snapshot failed its SHA-256 check and will not be replaced. Profile the CSV again to create a new run.');
  }

  let fileName = metadata?.file_name;
  if (!bytes) {
    const file = await resolveWorkspaceCsv(request.file_path, workspaceRoot);
    const source = await readUtf8File(file.absolutePath);
    if (sha256(source.bytes) !== request.file_sha256) throw new Error('The CSV changed after profiling. Create a new data profile before archiving it.');
    fileName = file.fileName;
    try {
      await writeBytesArtifact(run.runDirectory, 'input-snapshot.csv', source.bytes);
      bytes = source.bytes;
    } catch (error) {
      if (error?.code !== 'EEXIST') throw error;
      bytes = await readFile(path.join(run.runDirectory, 'input-snapshot.csv'));
      if (sha256(bytes) !== request.file_sha256) throw new Error('A concurrent input snapshot did not match this run and will not be used.');
    }
  }
  if (metadata && (metadata.file_size_bytes !== bytes.length || metadata.workspace_relative_path !== request.file_path)) {
    throw new Error('The archived CSV metadata does not match this run and will not be used. Profile the CSV again to create a new run.');
  }
  const newMetadata = {
    run_id: request.run_id,
    file_name: fileName || request.file_path.split(/[\\/]/u).pop(),
    workspace_relative_path: request.file_path,
    file_size_bytes: bytes.length,
    file_sha256: request.file_sha256,
    archived_at: new Date().toISOString(),
  };
  if (!metadata) {
    try {
      await writeJsonArtifact(run.runDirectory, 'input-snapshot.json', newMetadata);
      metadata = newMetadata;
    } catch (error) {
      if (error?.code !== 'EEXIST') throw error;
      metadata = await readJsonArtifact(run.runDirectory, 'input-snapshot.json');
      if (metadata.run_id !== request.run_id || metadata.file_sha256 !== request.file_sha256) throw new Error('A concurrent input snapshot record did not match this run.');
    }
  }
  return metadata;
}

function sameRequest(left, right) {
  return JSON.stringify(left) === JSON.stringify(right);
}

async function reuseSavedRequest(run, existing, request, workspaceRoot) {
  const comparable = { ...request, saved_at: existing.saved_at };
  if (!sameRequest(existing, comparable)) {
    throw new Error('A different analysis request is already saved for this run. Profile the data again to start a new run with a revised plan.');
  }
  if (existing.archive_input_snapshot) await ensureInputSnapshot(run, existing, workspaceRoot);
  return { ...existing, artifact_directory: run.relativeDirectory, artifact_file: `${run.relativeDirectory}/analysis-request.json`, reused_saved_request: true };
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
  if (args.study_suitability.outcome_type === 'binary') {
    if (profile.design !== 'independent' || (profile.group_labels?.length ?? 2) !== 2) {
      throw new Error('Binary analysis currently supports only two independent groups. Paired binary outcomes need a dedicated McNemar workflow and are not supported here.');
    }
    if ((args.missing_sensitivity_policy ?? 'none') !== 'none' || args.outcome_min !== undefined || args.outcome_max !== undefined) {
      throw new Error('Binary risk-difference analysis does not accept continuous-scale bounds or scale_bounds sensitivity.');
    }
  }
  if ((profile.group_labels?.length ?? 0) > 2 && (args.missing_sensitivity_policy ?? 'none') === 'scale_bounds') {
    throw new Error('Outcome-range missing-data sensitivity is not yet supported for multi-group analyses. Choose missing_sensitivity_policy="none" or use a supported two-group analysis.');
  }

  const request = {
    run_id: args.run_id,
    file_path: inputSummary.workspace_relative_path,
    file_sha256: inputSummary.file_sha256,
    import_provenance: profile.import_provenance ?? null,
    before_column: profile.before_column,
    after_column: profile.after_column,
    design: profile.design,
    data_layout: profile.data_layout ?? 'wide',
    group_column: profile.group_column ?? null,
    value_column: profile.value_column ?? null,
    group_labels: profile.group_labels ?? null,
    pairing_key: profile.pairing_key,
    pairing_basis: profile.pairing_basis,
    row_order_confirmed: profile.row_order_confirmed,
    outcome_name: args.outcome_name.trim(),
    outcome_unit: args.outcome_unit.trim(),
    outcome_range: args.outcome_min === undefined ? null : { minimum: args.outcome_min, maximum: args.outcome_max },
    meaningful_improvement_threshold: args.meaningful_improvement_threshold,
    improvement_direction: args.improvement_direction,
    threshold_predeclared: args.threshold_predeclared,
    allow_incomplete_cases: args.allow_incomplete_cases,
    missing_sensitivity_policy: args.missing_sensitivity_policy ?? 'none',
    alpha: args.alpha,
    study_suitability: {
      outcome_type: args.study_suitability.outcome_type,
      experimental_unit: args.study_suitability.experimental_unit.trim(),
      independent_units_confirmed: args.study_suitability.independent_units_confirmed,
      no_unmodeled_clustering_confirmed: args.study_suitability.no_unmodeled_clustering_confirmed,
      no_additional_repeated_measures_confirmed: args.study_suitability.no_additional_repeated_measures_confirmed,
    },
    archive_input_snapshot: args.archive_input_snapshot,
    warnings: args.threshold_predeclared ? [] : ['The practical improvement threshold was not declared before results were viewed; interpret threshold-based evidence cautiously.'],
    saved_at: new Date().toISOString(),
  };

  const existing = await readOptionalArtifact(run.runDirectory, 'analysis-request.json');
  if (existing) {
    return reuseSavedRequest(run, existing, request, workspaceRoot);
  }

  try {
    await writeJsonArtifact(run.runDirectory, 'analysis-request.json', request);
  } catch (error) {
    if (error?.code !== 'EEXIST') throw error;
    const raced = await readOptionalArtifact(run.runDirectory, 'analysis-request.json');
    if (!raced) throw error;
    return reuseSavedRequest(run, raced, request, workspaceRoot);
  }
  // Publish the user's immutable plan before creating an optional raw-data copy.
  // A losing concurrent request must not leave a snapshot behind if the saved
  // request did not authorize retaining the CSV.
  if (request.archive_input_snapshot) await ensureInputSnapshot(run, request, workspaceRoot);
  return { ...request, artifact_directory: run.relativeDirectory, artifact_file: `${run.relativeDirectory}/analysis-request.json`, reused_saved_request: false };
}
