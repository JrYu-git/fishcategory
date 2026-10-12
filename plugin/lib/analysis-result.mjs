const REQUIRED_FIELDS = [
  'implementation_version', 'software_versions', 'method_id', 'design', 'pairing_basis', 'test', 'alternative',
  'before_column', 'after_column', 'pairing_key', 'n_rows', 'n_before', 'n_after', 'n_complete_pairs',
  'mean_before', 'mean_after', 'mean_difference_after_minus_before', 'confidence_level', 'mean_difference_ci',
  'statistic', 'degrees_of_freedom', 'p_value', 'effect_size_name', 'effect_size', 'alpha', 'missing_before',
  'missing_after', 'dropped_incomplete_pairs', 'dropped_before', 'dropped_after', 'non_numeric_before',
  'non_numeric_after', 'notes', 'run_id', 'file_name', 'file_sha256', 'analysis_request', 'analyzed_at',
  'excluded_record_count', 'exclusion_log_file', 'exclusion_log_sha256', 'provenance', 'sensitivity_analyses', 'chart_data',
  'distribution_diagnostics', 'standardized_effect', 'missing_sensitivity',
];
const OPTIONAL_FIELDS = ['input_source', 'group_analysis'];
const ALLOWED_FIELDS = new Set([...REQUIRED_FIELDS, ...OPTIONAL_FIELDS]);
const LEGACY_ADDITION_FIELDS = new Set(['sensitivity_analyses', 'chart_data', 'distribution_diagnostics', 'standardized_effect', 'missing_sensitivity']);
const SENSITIVITY_METHODS = new Set(['wilcoxon_signed_rank_v1', 'paired_sign_test_v1', 'mann_whitney_u_v1']);
const P_VALUE_METHODS = new Set([
  'exact_conditional_sign_permutation', 'normal_approximation_continuity_corrected_tie_aware',
  'not_computable_no_nonzero_differences', 'not_computable_zero_rank_variance',
  'exact_binomial', 'normal_approximation_continuity_corrected', 'exact_permutation_tie_aware',
  'degenerate_all_tied',
]);
const finite = (value) => typeof value === 'number' && Number.isFinite(value);
const integer = (value) => Number.isSafeInteger(value) && value >= 0;
const sameJson = (left, right) => JSON.stringify(left) === JSON.stringify(right);

function invalid(message) {
  throw new Error(`Statistical runner result failed validation: ${message}`);
}

function requireNonEmptyString(value, field) {
  if (typeof value !== 'string' || value.trim() === '') invalid(`${field} must be a non-empty string.`);
}

function requireCount(value, field, minimum = 0) {
  if (!Number.isSafeInteger(value) || value < minimum) invalid(`${field} must be an integer of at least ${minimum}.`);
}

function validateGroupAnalysis(groupAnalysis, request) {
  const keys = ['method_id', 'omnibus', 'groups', 'pairwise_comparisons', 'primary_contrast', 'multiplicity'];
  if (!groupAnalysis || typeof groupAnalysis !== 'object' || Array.isArray(groupAnalysis) || !sameJson(Object.keys(groupAnalysis).sort(), [...keys].sort())) invalid('group_analysis has missing or unexpected fields.');
  if (groupAnalysis.method_id !== 'welch_one_way_anova_holm_v1') invalid('group_analysis method is unsupported.');
  const omnibusFields = ['test', 'statistic', 'df_numerator', 'df_denominator', 'p_value'];
  if (!sameJson(Object.keys(groupAnalysis.omnibus ?? {}).sort(), [...omnibusFields].sort()) || groupAnalysis.omnibus.test !== 'welch_one_way_anova') invalid('group_analysis omnibus result is invalid.');
  for (const field of ['statistic', 'df_numerator', 'df_denominator', 'p_value']) if (!finite(groupAnalysis.omnibus[field])) invalid(`group_analysis omnibus ${field} must be finite.`);
  if (groupAnalysis.omnibus.df_numerator < 1 || groupAnalysis.omnibus.df_denominator <= 0 || groupAnalysis.omnibus.p_value < 0 || groupAnalysis.omnibus.p_value > 1) invalid('group_analysis omnibus values are out of range.');
  const labels = request.group_labels;
  if (!Array.isArray(labels) || labels.length < 3 || labels.length > 8 || new Set(labels).size !== labels.length) invalid('group_analysis requires 3–8 unique saved group labels.');
  if (!Array.isArray(groupAnalysis.groups) || groupAnalysis.groups.length !== labels.length) invalid('group_analysis group summaries do not match group_labels.');
  for (let index = 0; index < labels.length; index += 1) {
    const item = groupAnalysis.groups[index];
    if (!item || !sameJson(Object.keys(item).sort(), ['label', 'n', 'missing', 'mean', 'standard_deviation'].sort()) || item.label !== labels[index]) invalid('group_analysis group order or fields do not match the saved labels.');
    requireCount(item.n, 'group_analysis group n', 2);
    requireCount(item.missing, 'group_analysis group missing count');
    if (!finite(item.mean) || !finite(item.standard_deviation) || item.standard_deviation <= 0) invalid('group_analysis group summaries must have finite mean and positive standard deviation.');
  }
  const expectedPairCount = labels.length * (labels.length - 1) / 2;
  if (!Array.isArray(groupAnalysis.pairwise_comparisons) || groupAnalysis.pairwise_comparisons.length !== expectedPairCount) invalid('group_analysis does not contain every pairwise comparison.');
  const pairFields = ['group_1', 'group_2', 'mean_difference', 'statistic', 'degrees_of_freedom', 'p_value', 'confidence_interval', 'p_value_holm'];
  const seenPairs = new Set();
  for (const item of groupAnalysis.pairwise_comparisons) {
    if (!item || !sameJson(Object.keys(item).sort(), [...pairFields].sort()) || !labels.includes(item.group_1) || !labels.includes(item.group_2) || item.group_1 === item.group_2) invalid('group_analysis contains an invalid pairwise comparison.');
    const pairKey = [item.group_1, item.group_2].sort().join('\u0000');
    if (seenPairs.has(pairKey)) invalid('group_analysis repeats a pairwise comparison.');
    seenPairs.add(pairKey);
    for (const field of ['mean_difference', 'statistic', 'degrees_of_freedom', 'p_value', 'p_value_holm']) if (!finite(item[field])) invalid(`group_analysis pairwise ${field} must be finite.`);
    if (item.degrees_of_freedom <= 0 || item.p_value < 0 || item.p_value > 1 || item.p_value_holm < item.p_value || item.p_value_holm > 1) invalid('group_analysis pairwise values are out of range.');
    if (!Array.isArray(item.confidence_interval) || item.confidence_interval.length !== 2 || !item.confidence_interval.every(finite) || item.confidence_interval[0] > item.confidence_interval[1]) invalid('group_analysis pairwise confidence interval is invalid.');
  }
  const primaryFields = ['reference_group', 'comparison_group', 'mean_difference', 'statistic', 'degrees_of_freedom', 'p_value', 'confidence_interval', 'p_value_holm'];
  const primary = groupAnalysis.primary_contrast;
  if (!primary || !sameJson(Object.keys(primary).sort(), [...primaryFields].sort()) || primary.reference_group !== request.before_column || primary.comparison_group !== request.after_column) invalid('group_analysis primary contrast does not match the saved reference/comparison.');
  for (const field of ['mean_difference', 'statistic', 'degrees_of_freedom', 'p_value', 'p_value_holm']) if (!finite(primary[field])) invalid(`group_analysis primary contrast ${field} must be finite.`);
  if (primary.degrees_of_freedom <= 0 || primary.p_value < 0 || primary.p_value > 1 || primary.p_value_holm < primary.p_value || primary.p_value_holm > 1) invalid('group_analysis primary contrast values are out of range.');
  if (!Array.isArray(primary.confidence_interval) || primary.confidence_interval.length !== 2 || !primary.confidence_interval.every(finite) || primary.confidence_interval[0] > primary.confidence_interval[1]) invalid('group_analysis primary contrast confidence interval is invalid.');
  const reference = groupAnalysis.groups.find((item) => item.label === primary.reference_group);
  const comparison = groupAnalysis.groups.find((item) => item.label === primary.comparison_group);
  const matchedPair = groupAnalysis.pairwise_comparisons.find((item) => item.group_1 === primary.reference_group && item.group_2 === primary.comparison_group);
  const reversePair = groupAnalysis.pairwise_comparisons.find((item) => item.group_1 === primary.comparison_group && item.group_2 === primary.reference_group);
  if (!reference || !comparison || Math.abs(primary.mean_difference - (comparison.mean - reference.mean)) > 1e-9 * Math.max(1, Math.abs(primary.mean_difference))) invalid('group_analysis primary mean difference does not match group means.');
  const matchingContrast = matchedPair ?? (reversePair ? { ...reversePair, mean_difference: -reversePair.mean_difference } : null);
  if (!matchingContrast || primary.p_value !== matchingContrast.p_value || primary.p_value_holm !== matchingContrast.p_value_holm) invalid('group_analysis primary p-values do not match the corresponding all-pairs result.');
  const multiplicityFields = ['p_value_method', 'confidence_interval_method', 'familywise_alpha'];
  if (!groupAnalysis.multiplicity || !sameJson(Object.keys(groupAnalysis.multiplicity).sort(), [...multiplicityFields].sort()) || groupAnalysis.multiplicity.p_value_method !== 'Holm step-down across all pairwise Welch tests' || groupAnalysis.multiplicity.confidence_interval_method !== 'Bonferroni simultaneous intervals across all pairwise Welch contrasts' || !finite(groupAnalysis.multiplicity.familywise_alpha) || groupAnalysis.multiplicity.familywise_alpha <= 0 || groupAnalysis.multiplicity.familywise_alpha >= 1) invalid('group_analysis multiplicity metadata is invalid.');
}

export function validateAnalysisResult(result, { runId, request, profile, inputSummary, allowLegacy = false } = {}) {
  if (!result || typeof result !== 'object' || Array.isArray(result)) invalid('result must be an object.');
  const binaryOutcome = request?.study_suitability?.outcome_type === 'binary';
  const keys = Object.keys(result);
  const missing = REQUIRED_FIELDS.filter((field) => !(allowLegacy && LEGACY_ADDITION_FIELDS.has(field)) && !Object.prototype.hasOwnProperty.call(result, field));
  const extra = keys.filter((field) => !ALLOWED_FIELDS.has(field));
  if (missing.length) invalid(`required fields are missing: ${missing.join(', ')}.`);
  if (extra.length) invalid(`unexpected fields were returned: ${extra.join(', ')}.`);
  if (allowLegacy && (
    Object.hasOwn(result, 'sensitivity_analyses') !== Object.hasOwn(result, 'chart_data') ||
    Object.hasOwn(result, 'distribution_diagnostics') !== Object.hasOwn(result, 'standardized_effect')
  )) {
    invalid('legacy supplementary analysis fields must be present in complete pairs.');
  }

  for (const field of ['implementation_version', 'before_column', 'after_column', 'test', 'alternative', 'effect_size_name', 'run_id', 'file_name', 'file_sha256', 'analyzed_at']) {
    requireNonEmptyString(result[field], field);
  }
  if (!result.software_versions || typeof result.software_versions !== 'object' || Array.isArray(result.software_versions)) invalid('software_versions must be an object.');
  const softwareKeys = ['python', 'numpy', 'pandas', 'scipy'];
  if (!sameJson(Object.keys(result.software_versions).sort(), [...softwareKeys].sort()) || softwareKeys.some((key) => typeof result.software_versions[key] !== 'string')) {
    invalid('software_versions must contain exactly python, numpy, pandas, and scipy strings.');
  }
  if (!Array.isArray(result.notes) || result.notes.some((note) => typeof note !== 'string')) invalid('notes must be an array of strings.');
  if (Object.prototype.hasOwnProperty.call(result, 'input_source') && !['workspace_csv', 'archived_snapshot'].includes(result.input_source)) invalid('input_source is unsupported.');
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u.test(result.run_id)) invalid('run_id is not a UUID.');
  if (!/^[0-9a-f]{64}$/u.test(result.file_sha256)) invalid('file_sha256 is not a SHA-256 digest.');
  if (!Number.isFinite(Date.parse(result.analyzed_at))) invalid('analyzed_at is not a valid date-time.');
  if (result.exclusion_log_file !== 'exclusion-log.json' || !/^[0-9a-f]{64}$/u.test(result.exclusion_log_sha256)) invalid('exclusion-log metadata is invalid.');
  const provenanceFields = ['plugin_version', 'plugin_tree_sha256', 'runner_script_sha256', 'plugin_manifest_sha256', 'statistical_policy_sha256', 'rule_register_sha256', 'skill_sha256'];
  if (!result.provenance || typeof result.provenance !== 'object' || Array.isArray(result.provenance)) invalid('provenance must be an object.');
  if (!sameJson(Object.keys(result.provenance).sort(), [...provenanceFields].sort())) invalid('provenance fields are missing or unexpected.');
  if (typeof result.provenance.plugin_version !== 'string' || !/^\d+\.\d+\.\d+$/u.test(result.provenance.plugin_version)) invalid('provenance plugin_version is invalid.');
  for (const field of provenanceFields.slice(1)) if (!/^[0-9a-f]{64}$/u.test(result.provenance[field])) invalid(`provenance ${field} is not a SHA-256 digest.`);

  for (const field of ['n_rows', 'missing_before', 'missing_after', 'dropped_before', 'dropped_after', 'non_numeric_before', 'non_numeric_after', 'excluded_record_count']) requireCount(result[field], field);
  requireCount(result.n_before, 'n_before', 2);
  requireCount(result.n_after, 'n_after', 2);
  for (const field of ['mean_before', 'mean_after', 'mean_difference_after_minus_before', 'confidence_level', 'alpha']) {
    if (!finite(result[field])) invalid(`${field} must be finite.`);
  }
  for (const field of ['statistic', 'degrees_of_freedom', 'p_value', 'effect_size']) {
    if (result[field] !== null && !finite(result[field])) invalid(`${field} must be finite or null.`);
  }
  if (result.degrees_of_freedom !== null && result.degrees_of_freedom <= 0) invalid('degrees_of_freedom must be positive.');
  if (result.p_value !== null && (result.p_value < 0 || result.p_value > 1)) invalid('p_value must be between 0 and 1.');
  if (!(result.alpha > 0 && result.alpha < 1)) invalid('alpha must be between 0 and 1.');
  if (!(result.confidence_level > 0 && result.confidence_level < 1)) invalid('confidence_level must be between 0 and 1.');
  if (Math.abs(result.confidence_level - (1 - result.alpha)) > 1e-12) invalid('confidence_level does not match alpha.');
  if (!Array.isArray(result.mean_difference_ci) || result.mean_difference_ci.length !== 2) invalid('mean_difference_ci must contain two bounds.');
  const [lower, upper] = result.mean_difference_ci;
  if ((lower !== null && !finite(lower)) || (upper !== null && !finite(upper)) || ((lower === null) !== (upper === null))) invalid('confidence interval bounds must both be finite or both be null.');
  if (lower !== null && lower > upper) invalid('confidence interval bounds are reversed.');
  if (lower !== null) {
    const intervalTolerance = 1e-9 * Math.max(1, Math.abs(result.mean_difference_after_minus_before));
    if (result.mean_difference_after_minus_before < lower - intervalTolerance || result.mean_difference_after_minus_before > upper + intervalTolerance) {
      invalid('the confidence interval does not contain the reported mean difference.');
    }
  }
  if (result.non_numeric_before !== 0 || result.non_numeric_after !== 0) invalid('non-numeric measurement counts must be zero after a ready profile.');
  if (!['paired', 'independent'].includes(result.design) || result.alternative !== 'two-sided') invalid('design or alternative is unsupported.');
  if (!['paired_t_test_mean_difference_v1', 'welch_t_test_mean_difference_v1', 'welch_one_way_anova_holm_v1', 'fisher_exact_risk_difference_newcombe_v1'].includes(result.method_id)) invalid('method_id is unsupported.');
  if (Object.hasOwn(result, 'group_analysis')) {
    if (!request) invalid('group_analysis cannot be verified without the saved request.');
    validateGroupAnalysis(result.group_analysis, request);
    const primary = result.group_analysis.primary_contrast;
    if (result.method_id !== 'welch_one_way_anova_holm_v1' || result.test !== 'welch_one_way_anova_with_holm_pairwise' || result.effect_size_name !== 'glass_delta_reference_group_sd') invalid('multi-group method metadata is inconsistent.');
    if (Math.abs(result.mean_difference_after_minus_before - primary.mean_difference) > 1e-10 || result.p_value !== primary.p_value_holm || result.statistic !== primary.statistic || result.degrees_of_freedom !== primary.degrees_of_freedom || !sameJson(result.mean_difference_ci, primary.confidence_interval)) invalid('primary result fields do not match group_analysis.primary_contrast.');
  } else if (request?.group_labels?.length > 2) {
    invalid('the saved multi-group request has no group_analysis result.');
  }

  if (Object.hasOwn(result, 'sensitivity_analyses')) {
    if (!Array.isArray(result.sensitivity_analyses)) invalid('sensitivity_analyses must be an array.');
    const expectedMethods = result.group_analysis || binaryOutcome ? [] : result.design === 'paired'
      ? ['wilcoxon_signed_rank_v1', 'paired_sign_test_v1']
      : ['mann_whitney_u_v1'];
    if (!sameJson(result.sensitivity_analyses.map((item) => item?.method_id), expectedMethods)) invalid('sensitivity methods do not match the study design.');
    for (const item of result.sensitivity_analyses) {
      const fields = ['method_id', 'label', 'test', 'statistic_name', 'statistic', 'p_value', 'p_value_method', 'n_used', 'effect_size_name', 'effect_size', 'notes'];
      if (!item || typeof item !== 'object' || Array.isArray(item) || !sameJson(Object.keys(item).sort(), [...fields].sort())) invalid('a sensitivity result has missing or unexpected fields.');
      if (!SENSITIVITY_METHODS.has(item.method_id)) invalid('a sensitivity method is unsupported.');
      for (const field of ['label', 'test', 'statistic_name', 'p_value_method', 'effect_size_name']) requireNonEmptyString(item[field], `sensitivity ${field}`);
      if (!P_VALUE_METHODS.has(item.p_value_method)) invalid('a sensitivity p-value method is unsupported.');
      requireCount(item.n_used, 'sensitivity n_used');
      for (const field of ['statistic', 'p_value', 'effect_size']) if (item[field] !== null && !finite(item[field])) invalid(`sensitivity ${field} must be finite or null.`);
      if (item.p_value !== null && (item.p_value < 0 || item.p_value > 1)) invalid('a sensitivity p_value must be between 0 and 1.');
      if (!Array.isArray(item.notes) || item.notes.some((note) => typeof note !== 'string')) invalid('sensitivity notes must be an array of strings.');
    }
  }
  if (Object.hasOwn(result, 'chart_data')) {
    const chart = result.chart_data;
    if (!chart || typeof chart !== 'object' || Array.isArray(chart) || chart.quantile_method !== 'linear_interpolation_r7') invalid('chart_data is invalid.');
    const expectedSeries = result.design === 'paired' ? ['before', 'after', 'difference'] : ['before', 'after'];
    if (!Array.isArray(chart.series_summaries) || !sameJson(chart.series_summaries.map((item) => item?.series_id), expectedSeries)) invalid('chart summary series do not match the study design.');
    for (const item of chart.series_summaries) {
      if (!item || typeof item !== 'object' || !sameJson(Object.keys(item).sort(), ['median', 'n', 'q1', 'q3', 'series_id'].sort())) invalid('a chart summary has missing or unexpected fields.');
      requireCount(item.n, 'chart summary n', 2);
      for (const field of ['q1', 'median', 'q3']) if (!finite(item[field])) invalid(`chart summary ${field} must be finite.`);
      if (item.q1 > item.median || item.median > item.q3) invalid('chart quartiles are not ordered.');
    }
    if (chart.series_summaries[0].n !== result.n_before || chart.series_summaries[1].n !== result.n_after) invalid('chart group counts do not match the analysis counts.');
    if (result.design === 'paired' && chart.series_summaries[2].n !== result.n_complete_pairs) invalid('chart difference count does not match the complete-pair count.');
    const histogram = chart.histogram;
    if (!histogram || typeof histogram !== 'object' || !Array.isArray(histogram.edges) || !Array.isArray(histogram.series)) invalid('chart histogram is invalid.');
    if (histogram.edges.length < 3 || histogram.edges.length > 21 || histogram.edges.some((edge) => !finite(edge))) invalid('chart histogram edges are invalid.');
    for (let index = 1; index < histogram.edges.length; index++) if (histogram.edges[index] <= histogram.edges[index - 1]) invalid('chart histogram edges must be strictly increasing.');
    const expectedHistogramSeries = result.design === 'paired' ? ['difference'] : ['before', 'after'];
    if (!sameJson(histogram.series.map((item) => item?.series_id), expectedHistogramSeries)) invalid('histogram series do not match the study design.');
    for (const item of histogram.series) {
      if (!item || typeof item !== 'object' || !sameJson(Object.keys(item).sort(), ['counts', 'n', 'series_id'].sort())) invalid('a histogram series has missing or unexpected fields.');
      requireCount(item.n, 'histogram n', 2);
      if (!Array.isArray(item.counts) || item.counts.length !== histogram.edges.length - 1 || item.counts.some((count) => !integer(count))) invalid('histogram counts do not match the bin edges.');
      if (item.counts.reduce((sum, count) => sum + count, 0) !== item.n) invalid('histogram counts do not sum to the series sample size.');
    }
  }
  if (Object.hasOwn(result, 'distribution_diagnostics')) {
    const expected = binaryOutcome ? [] : result.design === 'paired' ? ['before', 'after', 'difference'] : ['before', 'after'];
    if (!Array.isArray(result.distribution_diagnostics) ||
        !sameJson(result.distribution_diagnostics.map((item) => item?.series_id), expected)) {
      invalid('distribution diagnostic series do not match the design.');
    }
    for (const item of result.distribution_diagnostics) {
      const fields = ['series_id', 'n', 'minimum', 'maximum', 'iqr_lower_fence', 'iqr_upper_fence', 'outlier_count', 'moment_skewness'];
      if (!item || !sameJson(Object.keys(item).sort(), fields.sort())) invalid('a distribution diagnostic has missing or unexpected fields.');
      requireCount(item.n, 'diagnostic n', 2);
      requireCount(item.outlier_count, 'diagnostic outlier_count');
      if (item.outlier_count > item.n) invalid('diagnostic outlier count exceeds n.');
      for (const field of ['minimum', 'maximum', 'iqr_lower_fence', 'iqr_upper_fence']) if (!finite(item[field])) invalid(`diagnostic ${field} must be finite.`);
      if (item.minimum > item.maximum || item.iqr_lower_fence > item.iqr_upper_fence) invalid('diagnostic bounds are reversed.');
      if (item.moment_skewness !== null && !finite(item.moment_skewness)) invalid('diagnostic skewness must be finite or null.');
    }
    if (!binaryOutcome && (result.distribution_diagnostics[0].n !== result.n_before ||
        result.distribution_diagnostics[1].n !== result.n_after)) invalid('diagnostic sample counts differ from the analysis.');
  }
  if (Object.hasOwn(result, 'standardized_effect')) {
    const item = result.standardized_effect;
    if (item === null) {
      if (!Object.hasOwn(result, 'group_analysis') && request?.study_suitability?.outcome_type !== 'binary') invalid('standardized effect may be omitted only for a multi-group or binary analysis.');
    } else if (!item || !sameJson(Object.keys(item).sort(), ['hedges_g', 'confidence_interval', 'method'].sort()) ||
        !['hedges_g_normal_approximation', 'undefined_zero_standardizer', 'not_estimable_small_df'].includes(item.method)) {
      invalid('standardized effect summary is invalid.');
    }
    if (item !== null) {
      if (item.hedges_g !== null && !finite(item.hedges_g)) invalid('Hedges g must be finite or null.');
      if (!Array.isArray(item.confidence_interval) || item.confidence_interval.length !== 2) invalid('Hedges g interval is invalid.');
      const [low, high] = item.confidence_interval;
      if (item.hedges_g === null ? (low !== null || high !== null) :
        (!finite(low) || !finite(high) || low > item.hedges_g || high < item.hedges_g)) {
        invalid('Hedges g interval is inconsistent.');
      }
    }
  }
  if (Object.hasOwn(result, 'missing_sensitivity')) {
    const item = result.missing_sensitivity;
    if (item !== null) {
      const fields = ['method_id', 'lower_bound', 'upper_bound', 'missing_measurement_count', 'scale_minimum', 'scale_maximum', 'interpretation'];
      if (!sameJson(Object.keys(item).sort(), fields.sort()) || item.method_id !== 'outcome_range_worst_case_mean_bounds_v1') invalid('missing sensitivity has invalid fields.');
      for (const field of ['lower_bound', 'upper_bound', 'scale_minimum', 'scale_maximum']) if (!finite(item[field])) invalid(`missing sensitivity ${field} must be finite.`);
      if (item.lower_bound > item.upper_bound || item.scale_minimum >= item.scale_maximum) invalid('missing sensitivity bounds are reversed.');
      requireCount(item.missing_measurement_count, 'missing sensitivity missing count');
      requireNonEmptyString(item.interpretation, 'missing sensitivity interpretation');
    }
  }

  if (request && profile && inputSummary) {
    if (result.run_id !== runId || profile.run_id !== runId || inputSummary.run_id !== runId || request.run_id !== runId) invalid('artifacts do not share the requested run_id.');
    if (!profile.ready_for_analysis) invalid('the saved profile is not ready for analysis.');
    if (result.design !== request.design || result.design !== profile.design) invalid('design differs from the saved request or profile.');
    if ((request.data_layout ?? 'wide') !== (profile.data_layout ?? 'wide') ||
        (request.group_column ?? null) !== (profile.group_column ?? null) ||
        (request.value_column ?? null) !== (profile.value_column ?? null) ||
        !sameJson(request.group_labels ?? null, profile.group_labels ?? null)) invalid('data layout or group labels differ from the saved profile.');
    const multiGroup = request.design === 'independent' && (request.group_labels?.length ?? 0) > 2;
    if (binaryOutcome && (request.design !== 'independent' || multiGroup || request.missing_sensitivity_policy === 'scale_bounds' || request.outcome_range)) invalid('binary outcomes require exactly two independent groups without continuous-scale missing-data bounds.');
    const expectedMethod = binaryOutcome ? 'fisher_exact_risk_difference_newcombe_v1' : multiGroup ? 'welch_one_way_anova_holm_v1' : request.design === 'paired' ? 'paired_t_test_mean_difference_v1' : 'welch_t_test_mean_difference_v1';
    const expectedTest = binaryOutcome ? 'fisher_exact_test' : multiGroup ? 'welch_one_way_anova_with_holm_pairwise' : request.design === 'paired' ? 'paired_t_test' : 'welch_independent_t_test';
    const expectedEffect = binaryOutcome ? 'risk_difference' : multiGroup ? 'glass_delta_reference_group_sd' : request.design === 'paired' ? 'cohens_dz' : 'cohens_d';
    if (result.method_id !== expectedMethod || result.test !== expectedTest || result.effect_size_name !== expectedEffect) invalid('method, test, or effect-size name does not match the design.');
    if (binaryOutcome) {
      if (result.statistic !== null || result.degrees_of_freedom !== null || result.standardized_effect !== null || result.sensitivity_analyses.length !== 0) invalid('binary results must omit a single test statistic, degrees of freedom, Hedges g, and continuous-outcome rank sensitivities.');
      if (Math.abs(result.mean_before - Math.round(result.mean_before * result.n_before) / result.n_before) > 1e-10 || Math.abs(result.mean_after - Math.round(result.mean_after * result.n_after) / result.n_after) > 1e-10) invalid('binary event proportions do not correspond to integer event counts.');
      if (result.mean_before < 0 || result.mean_before > 1 || result.mean_after < 0 || result.mean_after > 1 || result.mean_difference_ci[0] < -1 || result.mean_difference_ci[1] > 1) invalid('binary proportions or risk-difference bounds are outside their valid ranges.');
      if (!finite(result.effect_size) || Math.abs(result.effect_size - result.mean_difference_after_minus_before) > 1e-10) invalid('binary risk-difference effect size does not match the reported event-rate difference.');
      if (request.meaningful_improvement_threshold > 1) invalid('binary risk-difference threshold exceeds 1.');
    }
    if (result.pairing_basis !== request.pairing_basis || result.pairing_basis !== profile.pairing_basis) invalid('pairing basis differs from the saved request or profile.');
    if (result.before_column !== request.before_column || result.before_column !== profile.before_column || result.after_column !== request.after_column || result.after_column !== profile.after_column) invalid('measurement columns differ from the saved request or profile.');
    if ((result.pairing_key ?? null) !== (request.pairing_key ?? null) || (result.pairing_key ?? null) !== (profile.pairing_key ?? null)) invalid('pairing key differs from the saved request or profile.');
    if (Math.abs(result.alpha - request.alpha) > 1e-12) invalid('alpha differs from the saved analysis plan.');
    if ((request.missing_sensitivity_policy ?? 'none') === 'scale_bounds') {
      if (!result.missing_sensitivity || !request.outcome_range ||
          result.missing_sensitivity.scale_minimum !== request.outcome_range.minimum ||
          result.missing_sensitivity.scale_maximum !== request.outcome_range.maximum ||
          result.missing_sensitivity.missing_measurement_count !== result.missing_before + result.missing_after) {
        invalid('missing sensitivity does not match the saved range and missing counts.');
      }
    } else if (result.missing_sensitivity !== null && Object.hasOwn(result, 'missing_sensitivity')) {
      invalid('unplanned missing sensitivity was returned.');
    }
    if (!sameJson(result.analysis_request, request)) invalid('embedded analysis_request differs from the saved plan.');
    if (result.file_sha256 !== request.file_sha256 || result.file_sha256 !== profile.file_sha256 || result.file_sha256 !== inputSummary.file_sha256) invalid('file hash differs across the request, profile, and input summary.');
    if (result.file_name !== inputSummary.file_name || inputSummary.source_csv_copied !== false) invalid('file identity differs from the input summary.');
    if (result.n_rows !== profile.row_count || result.n_rows !== inputSummary.row_count) invalid('row counts differ across the runner, profile, and input summary.');
    if (result.missing_before !== profile.before_missing_count || result.missing_after !== profile.after_missing_count) invalid('missing-value counts differ from the profile.');
    if (result.non_numeric_before !== profile.before_non_numeric_count || result.non_numeric_after !== profile.after_non_numeric_count) invalid('non-numeric counts differ from the profile.');
    if (request.design === 'paired') {
      if (result.n_complete_pairs !== profile.complete_pair_count || result.n_before !== result.n_complete_pairs || result.n_after !== result.n_complete_pairs) invalid('paired sample counts differ from the profile.');
      if (result.dropped_incomplete_pairs !== profile.dropped_incomplete_pairs || result.dropped_before !== profile.dropped_incomplete_pairs || result.dropped_after !== profile.dropped_incomplete_pairs) invalid('paired exclusion counts differ from the profile.');
      if (result.n_rows !== result.n_complete_pairs + result.dropped_incomplete_pairs) invalid('paired included and excluded counts do not sum to the profiled row count.');
      if (result.dropped_incomplete_pairs < Math.max(result.missing_before, result.missing_after) || result.dropped_incomplete_pairs > result.missing_before + result.missing_after) invalid('paired missing-value and excluded-pair counts are inconsistent.');
      if (result.excluded_record_count !== result.dropped_incomplete_pairs) invalid('paired exclusion-log count does not match dropped pairs.');
      if (result.degrees_of_freedom !== result.n_complete_pairs - 1) invalid('paired degrees of freedom do not match the number of complete pairs.');
    } else {
      if (result.n_complete_pairs !== null || result.dropped_incomplete_pairs !== null) invalid('independent results must not report paired counts.');
      if (result.n_before !== profile.available_before_count || result.n_after !== profile.available_after_count) invalid('independent sample counts differ from the profile.');
      if (result.dropped_before !== profile.before_missing_count || result.dropped_after !== profile.after_missing_count) invalid('independent exclusion counts differ from the profile.');
      if ((request.data_layout ?? 'wide') === 'long') {
        if (multiGroup) {
          const profileGroups = profile.group_summaries;
          if (!Array.isArray(profileGroups) || profileGroups.length !== request.group_labels.length || !Array.isArray(result.group_analysis?.groups)) invalid('multi-group summaries are missing from the profile or result.');
          const totalRows = profileGroups.reduce((sum, group) => sum + group.numeric_count + group.missing_count, 0);
          const totalMissing = profileGroups.reduce((sum, group) => sum + group.missing_count, 0);
          if (totalRows !== result.n_rows || result.excluded_record_count !== totalMissing) invalid('multi-group row or missing counts do not match the data profile.');
          for (let index = 0; index < profileGroups.length; index += 1) {
            const profiled = profileGroups[index];
            const analyzed = result.group_analysis.groups[index];
            if (profiled.label !== analyzed.label || profiled.numeric_count !== analyzed.n || profiled.missing_count !== analyzed.missing) invalid('multi-group counts differ from the data profile.');
          }
          const reference = result.group_analysis.groups.find((group) => group.label === request.before_column);
          const comparison = result.group_analysis.groups.find((group) => group.label === request.after_column);
          if (!reference || !comparison || result.n_before !== reference.n || result.n_after !== comparison.n || result.missing_before !== reference.missing || result.missing_after !== comparison.missing) invalid('primary contrast sample counts differ from multi-group summaries.');
          if (Math.abs(result.mean_before - reference.mean) > 1e-10 * Math.max(1, Math.abs(reference.mean)) || Math.abs(result.mean_after - comparison.mean) > 1e-10 * Math.max(1, Math.abs(comparison.mean))) invalid('primary contrast means differ from multi-group summaries.');
          const expectedGlassDelta = (comparison.mean - reference.mean) / reference.standard_deviation;
          if (Math.abs(result.effect_size - expectedGlassDelta) > 1e-10 * Math.max(1, Math.abs(expectedGlassDelta))) invalid('Glass delta does not match the reference-group standard deviation.');
          if (Math.abs(result.group_analysis.multiplicity.familywise_alpha - request.alpha) > 1e-12) invalid('multi-group multiplicity alpha differs from the saved analysis plan.');
        } else if (result.n_before + result.dropped_before + result.n_after + result.dropped_after !== result.n_rows) {
          invalid('long-layout group counts do not sum to the profiled row count.');
        }
      } else if (result.n_before + result.dropped_before !== result.n_rows || result.n_after + result.dropped_after !== result.n_rows) {
        invalid('independent included and excluded counts do not match the profiled row count.');
      }
      if (!multiGroup && (result.excluded_record_count < Math.max(result.missing_before, result.missing_after) || result.excluded_record_count > result.missing_before + result.missing_after)) invalid('independent exclusion-log count is inconsistent with missing-value counts.');
    }
    const differenceTolerance = 1e-9 * Math.max(1, Math.abs(result.mean_difference_after_minus_before), Math.abs(result.mean_before), Math.abs(result.mean_after));
    if (Math.abs((result.mean_after - result.mean_before) - result.mean_difference_after_minus_before) > differenceTolerance) invalid('mean difference does not match the reported means.');
  }
  return result;
}
