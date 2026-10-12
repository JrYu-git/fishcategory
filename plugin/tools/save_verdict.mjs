import { readFile } from 'node:fs/promises';
import {
  readJsonArtifact,
  resolveRunDirectory,
  sha256,
  writeJsonArtifact,
} from '../lib/workspace.mjs';
import { validateAnalysisResult } from '../lib/analysis-result.mjs';
import { readVerifiedExclusionLog } from '../lib/exclusions.mjs';

function validateArgs(args) {
  if (!args || typeof args !== 'object') throw new TypeError('Tool arguments must be an object.');
  if (typeof args.run_id !== 'string') throw new Error('run_id is required.');
  const categories = new Set([
    'meaningful_improvement_supported',
    'no_meaningful_improvement_detected',
    'not_enough_evidence',
  ]);
  if (!categories.has(args.category)) throw new Error('category is not one of the three supported verdicts.');
  if (typeof args.summary !== 'string' || args.summary.trim() === '') throw new Error('summary must be a non-empty string.');
  if (typeof args.next_step !== 'string' || args.next_step.trim() === '') throw new Error('next_step must be a non-empty string.');
  for (const field of ['reasons', 'limitations']) {
    if (!Array.isArray(args[field]) || args[field].some((item) => typeof item !== 'string' || item.trim() === '')) {
      throw new Error(`${field} must be an array of non-empty strings.`);
    }
  }
  if (args.summary.length > 2_000 || args.next_step.length > 2_000 || args.reasons.length > 20 || args.limitations.length > 20) {
    throw new Error('Verdict text exceeds the supported size.');
  }
}

function checkMechanicalRule(category, analysis, request) {
  const interval = analysis.mean_difference_ci;
  const [lower, upper] = Array.isArray(interval) && interval.length === 2 ? interval : [null, null];
  const binaryRiskDifference = analysis.method_id === 'fisher_exact_risk_difference_newcombe_v1';
  const degenerateResult =
    (!binaryRiskDifference && !Number.isFinite(analysis.statistic)) ||
    !Number.isFinite(analysis.p_value) ||
    !Number.isFinite(analysis.effect_size) ||
    !Number.isFinite(lower) ||
    !Number.isFinite(upper) ||
    lower === upper ||
    (Array.isArray(analysis.notes) && analysis.notes.some((note) => String(note).toLowerCase().includes('zero variance')));
  if (category !== 'not_enough_evidence' && degenerateResult) {
    throw new Error('The statistical result is degenerate or lacks a finite effect size; save not_enough_evidence.');
  }

  const threshold = request.meaningful_improvement_threshold;
  const direction = request.improvement_direction;
  if (category === 'meaningful_improvement_supported') {
    const supported = direction === 'increase'
      ? lower > threshold
      : upper < -threshold;
    if (!supported) throw new Error('The confidence interval does not lie beyond the recorded practical threshold; use not_enough_evidence or review the result.');
  }
  if (category === 'no_meaningful_improvement_detected') {
    const excluded = direction === 'increase'
      ? upper < threshold
      : lower > -threshold;
    if (!excluded) throw new Error('The confidence interval still permits a practically meaningful improvement; use not_enough_evidence.');
  }
}

export async function saveVerdict(args, { workspaceRoot } = {}) {
  validateArgs(args);
  const run = await resolveRunDirectory(args.run_id, workspaceRoot);
  const request = await readJsonArtifact(run.runDirectory, 'analysis-request.json');
  const profile = await readJsonArtifact(run.runDirectory, 'data-profile.json');
  const inputSummary = await readJsonArtifact(run.runDirectory, 'input-summary.json');
  const analysis = await readJsonArtifact(run.runDirectory, 'analysis.json');
  if (request.run_id !== args.run_id || inputSummary.run_id !== args.run_id || analysis.run_id !== args.run_id) {
    throw new Error('Run artifacts do not share the requested run_id.');
  }
  if (
    request.file_sha256 !== inputSummary.file_sha256 ||
    analysis.file_sha256 !== inputSummary.file_sha256 ||
    JSON.stringify(analysis.analysis_request) !== JSON.stringify(request)
  ) {
    throw new Error('The saved analysis does not match the profiled input and saved analysis request.');
  }

  validateAnalysisResult(analysis, { runId: args.run_id, request, profile, inputSummary });
  await readVerifiedExclusionLog(run.runDirectory, analysis);
  checkMechanicalRule(args.category, analysis, request);

  const analysisBytes = await readFile(`${run.runDirectory}/analysis.json`);
  const [lower, upper] = analysis.mean_difference_ci;
  const estimate = analysis.mean_difference_after_minus_before;
  const effectDirection = estimate > 0 ? 'increase' : estimate < 0 ? 'decrease' : 'no_change';
  const meaningfulWorseningSupported = Number.isFinite(lower) && Number.isFinite(upper) && lower < upper &&
    (Number.isFinite(analysis.statistic) || analysis.method_id === 'fisher_exact_risk_difference_newcombe_v1') && Number.isFinite(analysis.p_value) &&
    (request.improvement_direction === 'increase'
      ? upper < -request.meaningful_improvement_threshold
      : lower > request.meaningful_improvement_threshold);
  const verdict = {
    run_id: args.run_id,
    category: args.category,
    effect_direction: effectDirection,
    meaningful_worsening_supported: meaningfulWorseningSupported,
    summary: args.summary.trim(),
    reasons: args.reasons.map((item) => item.trim()),
    limitations: args.limitations.map((item) => item.trim()),
    next_step: args.next_step.trim(),
    adjudication_rule: 'confidence_interval_vs_recorded_threshold_v1',
    analysis_sha256: sha256(analysisBytes),
    saved_at: new Date().toISOString(),
  };

  try {
    await writeJsonArtifact(run.runDirectory, 'verdict.json', verdict);
  } catch (error) {
    if (!String(error?.message ?? '').includes('already exists')) throw error;
    const saved = await readJsonArtifact(run.runDirectory, 'verdict.json');
    const sameVerdict = ['run_id', 'category', 'effect_direction', 'meaningful_worsening_supported', 'summary', 'next_step', 'analysis_sha256']
      .every((key) => saved[key] === verdict[key]) &&
      JSON.stringify(saved.reasons) === JSON.stringify(verdict.reasons) &&
      JSON.stringify(saved.limitations) === JSON.stringify(verdict.limitations);
    if (!sameVerdict) throw error;
    return { ...saved, artifact_directory: run.relativeDirectory, artifact_file: `${run.relativeDirectory}/verdict.json`, reused_saved_result: true };
  }

  return { ...verdict, artifact_directory: run.relativeDirectory, artifact_file: `${run.relativeDirectory}/verdict.json`, reused_saved_result: false };
}
