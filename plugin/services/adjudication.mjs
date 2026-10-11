import { readJsonArtifact, resolveRunDirectory, RUN_ID_PATTERN } from '../lib/workspace.mjs';
import { readVerifiedExclusionLog } from '../lib/exclusions.mjs';

export const SNAPSHOT_SERVICE = 'evidence.adjudication';

const EMPTY_SNAPSHOT = (runId) => ({ run_id: runId, state: 'not_found', profile: null, request: null, analysis: null, verdict: null });

async function readOptionalArtifact(runDirectory, fileName) {
  try {
    return await readJsonArtifact(runDirectory, fileName);
  } catch (error) {
    if (error?.code === 'ENOENT') return null;
    throw error;
  }
}

function projectProfile(profile) {
  if (!profile) return null;
  return {
    design: profile.design,
    data_layout: profile.data_layout ?? 'wide',
    group_column: profile.group_column ?? null,
    value_column: profile.value_column ?? null,
    group_labels: profile.group_labels ?? null,
    group_summaries: profile.group_summaries ?? [],
    before_column: profile.before_column,
    after_column: profile.after_column,
    pairing_basis: profile.pairing_basis,
    pairing_key: profile.pairing_key ?? null,
    row_order_confirmed: profile.row_order_confirmed,
    ready_for_analysis: profile.ready_for_analysis,
    row_count: profile.row_count,
    before_missing_count: profile.before_missing_count,
    after_missing_count: profile.after_missing_count,
    before_non_numeric_count: profile.before_non_numeric_count,
    after_non_numeric_count: profile.after_non_numeric_count,
    complete_pair_count: profile.complete_pair_count,
    available_before_count: profile.available_before_count,
    available_after_count: profile.available_after_count,
    issues: profile.issues,
    warnings: profile.warnings,
  };
}

function projectRequest(request) {
  if (!request) return null;
  return {
    outcome_name: request.outcome_name,
    outcome_unit: request.outcome_unit,
    outcome_range: request.outcome_range ?? null,
    import_provenance: request.import_provenance ?? null,
    group_labels: request.group_labels ?? null,
    meaningful_improvement_threshold: request.meaningful_improvement_threshold,
    improvement_direction: request.improvement_direction,
    threshold_predeclared: request.threshold_predeclared,
    allow_incomplete_cases: request.allow_incomplete_cases,
    missing_sensitivity_policy: request.missing_sensitivity_policy ?? 'none',
    alpha: request.alpha,
    study_suitability: request.study_suitability ?? null,
    archive_input_snapshot: request.archive_input_snapshot ?? false,
  };
}

async function projectAnalysis(analysis, runDirectory, relativeDirectory) {
  if (!analysis) return null;
  const exclusionLog = await readVerifiedExclusionLog(runDirectory, analysis);
  return {
    design: analysis.design,
    method_id: analysis.method_id,
    group_analysis: analysis.group_analysis ?? null,
    before_column: analysis.before_column,
    after_column: analysis.after_column,
    file_name: analysis.file_name,
    file_sha256: analysis.file_sha256,
    input_source: analysis.input_source ?? 'workspace_csv',
    mean_before: analysis.mean_before,
    mean_after: analysis.mean_after,
    mean_difference_after_minus_before: analysis.mean_difference_after_minus_before,
    mean_difference_ci: analysis.mean_difference_ci,
    confidence_level: analysis.confidence_level,
    statistic: analysis.statistic,
    degrees_of_freedom: analysis.degrees_of_freedom,
    p_value: analysis.p_value,
    effect_size_name: analysis.effect_size_name,
    effect_size: analysis.effect_size,
    alpha: analysis.alpha,
    n_rows: analysis.n_rows,
    n_before: analysis.n_before,
    n_after: analysis.n_after,
    n_complete_pairs: analysis.n_complete_pairs,
    missing_before: analysis.missing_before,
    missing_after: analysis.missing_after,
    dropped_incomplete_pairs: analysis.dropped_incomplete_pairs,
    dropped_before: analysis.dropped_before,
    dropped_after: analysis.dropped_after,
    excluded_record_count: analysis.excluded_record_count,
    exclusion_log_artifact: `${relativeDirectory}/${analysis.exclusion_log_file}`,
    exclusion_log_sha256: analysis.exclusion_log_sha256,
    exclusion_preview: exclusionLog.records.slice(0, 20).map((record) => ({
      data_row_number: record.data_row_number,
      missing_columns: record.missing_columns,
      reason: record.reason,
    })),
    notes: analysis.notes,
    sensitivity_analyses: analysis.sensitivity_analyses ?? [],
    chart_data: analysis.chart_data ?? null,
    distribution_diagnostics: analysis.distribution_diagnostics ?? [],
    standardized_effect: analysis.standardized_effect ?? null,
    missing_sensitivity: analysis.missing_sensitivity ?? null,
    provenance: analysis.provenance,
  };
}

function projectVerdict(verdict) {
  if (!verdict) return null;
  return {
    category: verdict.category,
    effect_direction: verdict.effect_direction ?? null,
    meaningful_worsening_supported: verdict.meaningful_worsening_supported ?? false,
    summary: verdict.summary,
    reasons: verdict.reasons,
    limitations: verdict.limitations,
    next_step: verdict.next_step,
    saved_at: verdict.saved_at,
  };
}

export async function readAdjudicationSnapshot(runId, workspaceRoot) {
  if (typeof runId !== 'string' || !RUN_ID_PATTERN.test(runId)) throw new Error('run_id must be a UUID returned by profile_data.');

  let run;
  try {
    run = await resolveRunDirectory(runId, workspaceRoot);
  } catch (error) {
    if (error?.code === 'ENOENT') return EMPTY_SNAPSHOT(runId);
    throw error;
  }

  const [profile, request, analysis, verdict] = await Promise.all([
    readOptionalArtifact(run.runDirectory, 'data-profile.json'),
    readOptionalArtifact(run.runDirectory, 'analysis-request.json'),
    readOptionalArtifact(run.runDirectory, 'analysis.json'),
    readOptionalArtifact(run.runDirectory, 'verdict.json'),
  ]);
  const state = !profile ? 'incomplete' : !request ? 'profiled' : !analysis ? 'planned' : !verdict ? 'analyzed' : 'complete';
  return {
    run_id: runId,
    state,
    profile: projectProfile(profile),
    request: projectRequest(request),
    analysis: await projectAnalysis(analysis, run.runDirectory, run.relativeDirectory),
    verdict: projectVerdict(verdict),
  };
}
