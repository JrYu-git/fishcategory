import { readJsonArtifact, resolveRunDirectory, RUN_ID_PATTERN } from '../lib/workspace.mjs';

export const SNAPSHOT_SERVICE = 'evidence.adjudication';

const EMPTY_SNAPSHOT = (runId) => ({ run_id: runId, profile: null, request: null, analysis: null, verdict: null });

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
    meaningful_improvement_threshold: request.meaningful_improvement_threshold,
    improvement_direction: request.improvement_direction,
    threshold_predeclared: request.threshold_predeclared,
  };
}
function projectAnalysis(analysis) {
  if (!analysis) return null;
  return {
    method_id: analysis.method_id,
    mean_difference_after_minus_before: analysis.mean_difference_after_minus_before,
    mean_difference_ci: analysis.mean_difference_ci,
    confidence_level: analysis.confidence_level,
    p_value: analysis.p_value,
    effect_size_name: analysis.effect_size_name,
    effect_size: analysis.effect_size,
    n_before: analysis.n_before,
    n_after: analysis.n_after,
  };
}

function projectVerdict(verdict) {
  if (!verdict) return null;
  return {
    category: verdict.category,
    summary: verdict.summary,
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
  return {
    run_id: runId,
    profile: projectProfile(profile),
    request: projectRequest(request),
    analysis: projectAnalysis(analysis),
    verdict: projectVerdict(verdict),
  };
}
