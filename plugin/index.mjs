import { readFileSync } from 'node:fs';
import { profileData } from './tools/profile_data.mjs';
import { listRecentRuns } from './tools/list_recent_runs.mjs';
import { saveAnalysisRequest } from './tools/save_analysis_request.mjs';
import { runStats } from './tools/run_stats.mjs';
import { saveVerdict } from './tools/save_verdict.mjs';
import { readAdjudicationSnapshot, SNAPSHOT_SERVICE } from './services/adjudication.mjs';
import { uploadWorkspaceCsv, MAX_BROWSER_UPLOAD_BYTES } from './lib/workspace.mjs';

const KIND = Symbol.for('TypeBox.Kind');

const string = (description, options = {}) => ({
  [KIND]: 'String',
  type: 'string',
  description,
  ...(options.maxLength === undefined ? {} : { maxLength: options.maxLength }),
  ...(options.pattern === undefined ? {} : { pattern: options.pattern }),
  ...(options.enum === undefined ? {} : { enum: options.enum }),
});

const number = (description, options = {}) => ({
  [KIND]: 'Number',
  type: 'number',
  description,
  ...(options.minimum === undefined ? {} : { minimum: options.minimum }),
  ...(options.maximum === undefined ? {} : { maximum: options.maximum }),
  ...(options.exclusiveMinimum === undefined ? {} : { exclusiveMinimum: options.exclusiveMinimum }),
  ...(options.exclusiveMaximum === undefined ? {} : { exclusiveMaximum: options.exclusiveMaximum }),
});

const boolean = (description) => ({ [KIND]: 'Boolean', type: 'boolean', description });

const RUN_ID_PATTERN = '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';

const stringArray = (description) => ({
  [KIND]: 'Array',
  type: 'array',
  description,
  items: { [KIND]: 'String', type: 'string' },
  maxItems: 20,
});

const object = (properties, required = Object.keys(properties)) => ({
  [KIND]: 'Object',
  type: 'object',
  properties,
  required,
  additionalProperties: false,
});

const profileParameters = object({
  file_path: string('CSV path relative to the active workspace; absolute paths are accepted only when they resolve inside that workspace.', { maxLength: 4096 }),
  before_column: string('Exact CSV header for the before/control measurements.', { maxLength: 256 }),
  after_column: string('Exact CSV header for the after/treatment measurements.', { maxLength: 256 }),
  design: string('Study design confirmed by the user.', { enum: ['paired', 'independent'] }),
  pairing_key: string('For paired data, the unique ID column; use an empty string only when the user confirmed row-order pairing or for independent data.', { maxLength: 256 }),
  row_order_confirmed: boolean('True only when the user explicitly confirms that CSV row order maps the same experimental units; false for ID-keyed paired data and independent groups.'),
});

const analysisRequestParameters = object({
  run_id: string('Exact UUID returned by a successful profile_data result. Do not create or guess a run ID.', { maxLength: 36, pattern: RUN_ID_PATTERN }),
  outcome_name: string('User-confirmed name of the primary outcome.', { maxLength: 256 }),
  outcome_unit: string('User-confirmed outcome and practical threshold unit.', { maxLength: 128 }),
  meaningful_improvement_threshold: number('Smallest practically meaningful improvement, as a positive number in outcome units.', { exclusiveMinimum: 0 }),
  improvement_direction: string('Which direction is an improvement.', { enum: ['increase', 'decrease'] }),
  threshold_predeclared: boolean('Whether the threshold was fixed before results were viewed.'),
  allow_incomplete_cases: boolean('True only after the user explicitly agrees that incomplete observations may be excluded.'),
  alpha: number('Two-sided test alpha; default to 0.05 unless the user specified another value.', { exclusiveMinimum: 0, exclusiveMaximum: 1 }),
  study_suitability: object({
    outcome_type: string('User-confirmed scale of the primary outcome. This workflow supports continuous numeric outcomes only.', { enum: ['continuous'] }),
    experimental_unit: string('User-confirmed independent experimental unit, such as participant, clinic, or classroom.', { maxLength: 256 }),
    independent_units_confirmed: boolean('True only when the independent units required by the selected paired or independent t-test are plausibly independent.'),
    no_unmodeled_clustering_confirmed: boolean('True only when no unmodeled cluster structure (for example, students nested in classrooms) affects the measurements.'),
    no_additional_repeated_measures_confirmed: boolean('True only when the CSV does not contain additional repeated measurements beyond the selected two conditions/time points.'),
  }),
  archive_input_snapshot: boolean('True only when the user explicitly agrees to retain an exact copy of this CSV in the local run artifacts for later recovery and reproducibility. Default false.'),
});

const runParameters = object({
  run_id: string('Exact UUID returned by a successful profile_data result and linked to a saved analysis request.', { maxLength: 36, pattern: RUN_ID_PATTERN }),
});

const verdictParameters = object({
  run_id: string('Exact UUID returned by a successful profile_data result. Do not create or guess a run ID.', { maxLength: 36, pattern: RUN_ID_PATTERN }),
  category: string('Evidence verdict category.', { enum: [
    'meaningful_improvement_supported',
    'no_meaningful_improvement_detected',
    'not_enough_evidence',
  ] }),
  summary: string('One-sentence user-facing conclusion.', { maxLength: 2000 }),
  reasons: stringArray('Evidence supporting the conclusion.'),
  limitations: stringArray('Material design, data, and method limitations.'),
  next_step: string('Most useful next action for the researcher.', { maxLength: 2000 }),
});

function toolResult(structured) {
  return {
    content: [{ type: 'text', text: JSON.stringify(structured, null, 2) }],
    structured,
  };
}

const STABLE_ERROR_CODES = new Set([
  'WORKSPACE', 'DATA', 'PARAMETER', 'RUNNER_TIMEOUT', 'DEPENDENCY',
  'RUNNER_OUTPUT_LIMIT', 'RUNNER_FAILED', 'RUNNER_EXIT', 'INVALID_RUNNER_OUTPUT',
  'CONFLICT', 'INCOMPLETE_RUN', 'TOOL_EXECUTION_FAILED',
]);
const ERROR_CODE_ALIASES = {
  EACCES: 'WORKSPACE',
  EPERM: 'WORKSPACE',
  ENOENT: 'WORKSPACE',
  ENOTDIR: 'WORKSPACE',
  EISDIR: 'WORKSPACE',
  EEXIST: 'CONFLICT',
  EINVAL: 'PARAMETER',
};
const ERROR_ACTIONS = {
  WORKSPACE: '确认 CSV 位于当前工作区且路径可访问；文件已移动时，请重新创建数据画像。',
  DATA: '核对 CSV 表头、所选测量列和缺失/非数值记录；修正数据后重新创建画像。',
  PARAMETER: '核对 run_id、设计、列名和预先确认的计划参数；run_id 必须使用画像工具返回的 UUID。',
  RUNNER_TIMEOUT: '统计未完成。检查数据行数和机器负载后重试；不要为了通过分析而擅自删改观测。',
  DEPENDENCY: '检查便携包自带的 Python、统计依赖和 runner 路径是否完整，再重试。',
  RUNNER_OUTPUT_LIMIT: '统计输出超过支持上限。检查数据规模和 runner 日志；不要无记录地删除观测。',
  RUNNER_FAILED: '统计未完成。保留错误信息，检查便携解释器与依赖后再重试。',
  RUNNER_EXIT: '统计程序异常退出。检查错误信息与运行日志；不要将失败当作已保存结果。',
  INVALID_RUNNER_OUTPUT: '统计程序没有返回可验证的结果。请检查 runner 版本和日志，不要手工补造正式产物。',
  CONFLICT: '此 run_id 已有不同内容的正式产物。请重新画像以创建新 run_id，不要覆盖或混用产物。',
  INCOMPLETE_RUN: '运行记录缺少必需阶段。先查询该 run_id 的状态，再从最后一个完整阶段恢复。',
  TOOL_EXECUTION_FAILED: '操作未完成。保留工具名称、错误码和日志，确认输入及工作区后再重试。',
};

function toolErrorResult(toolName, error) {
  const rawMessage = error && typeof error.message === 'string' ? error.message : String(error);
  const message = rawMessage.slice(0, 2000);
  const rawCode = error && typeof error.code === 'string' ? error.code : 'TOOL_EXECUTION_FAILED';
  const candidate = ERROR_CODE_ALIASES[rawCode] ?? rawCode;
  const code = STABLE_ERROR_CODES.has(candidate) ? candidate : 'TOOL_EXECUTION_FAILED';
  const action = ERROR_ACTIONS[code];
  const structured = { error: { tool: toolName, code, message, action } };
  return {
    content: [{ type: 'text', text: `${toolName} failed (${code}): ${message}\n建议：${action}` }],
    isError: true,
    structured,
  };
}

async function executeTool(toolName, action) {
  try {
    return toolResult(await action());
  } catch (error) {
    return toolErrorResult(toolName, error);
  }
}

function toolMeta(replay) {
  return {
    isReadOnly: false,
    isDestructive: false,
    isConcurrencySafe: false,
    isOpenWorld: false,
    replay,
    costHint: undefined,
    deferLoading: false,
    requiresApproval: 'never',
  };
}

function unquote(value) {
  const text = value.trim();
  if (text.length >= 2 && ((text.startsWith('"') && text.endsWith('"')) || (text.startsWith("'") && text.endsWith("'")))) {
    return text.slice(1, -1);
  }
  return text;
}

function readSkillDefinition(markdown) {
  const lines = markdown.split(/\r?\n/u);
  if (lines[0]?.trim() !== '---') throw new Error('The evidence-adjudication Skill is missing YAML frontmatter.');
  const end = lines.findIndex((line, index) => index > 0 && line.trim() === '---');
  if (end < 0) throw new Error('The evidence-adjudication Skill frontmatter is not closed.');

  const fields = {};
  for (const line of lines.slice(1, end)) {
    if (line.trim() === '') continue;
    const separator = line.indexOf(':');
    if (separator < 1) throw new Error('The evidence-adjudication Skill frontmatter contains an invalid field.');
    const key = line.slice(0, separator).trim();
    if (Object.hasOwn(fields, key)) throw new Error(`The evidence-adjudication Skill repeats frontmatter field "${key}".`);
    fields[key] = unquote(line.slice(separator + 1));
  }

  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(fields.name ?? '')) throw new Error('The evidence-adjudication Skill name must be kebab-case.');
  if (!fields.description) throw new Error('The evidence-adjudication Skill needs a description.');
  if (!/^\d+\.\d+\.\d+$/u.test(fields.version ?? '')) throw new Error('The evidence-adjudication Skill needs a semantic version.');
  const body = lines.slice(end + 1).join('\n').trim();
  if (!body) throw new Error('The evidence-adjudication Skill body is empty.');
  return { name: fields.name, description: fields.description, version: fields.version, body };
}

const SERVICE_SCHEMA = {
  inputSchema: {
    type: 'object',
    properties: { run_id: { type: 'string', pattern: RUN_ID_PATTERN } },
    required: ['run_id'],
    additionalProperties: false,
  },
  outputSchema: {
    type: 'object',
    properties: {
      run_id: { type: 'string' },
      state: { enum: ['not_found', 'incomplete', 'invalid_artifact', 'profiled', 'planned', 'analyzed', 'complete'] },
      profile: {
        anyOf: [
          { type: 'null' },
          {
            type: 'object',
            properties: {
              design: { enum: ['paired', 'independent'] },
              before_column: { type: 'string' },
              after_column: { type: 'string' },
              pairing_basis: { enum: ['id_column', 'user_confirmed_row_order', 'not_applicable'] },
              pairing_key: { type: ['string', 'null'] },
              row_order_confirmed: { type: 'boolean' },
              ready_for_analysis: { type: 'boolean' },
              row_count: { type: 'integer' },
              before_missing_count: { type: 'integer' },
              after_missing_count: { type: 'integer' },
              before_non_numeric_count: { type: 'integer' },
              after_non_numeric_count: { type: 'integer' },
              complete_pair_count: { type: ['integer', 'null'] },
              available_before_count: { type: 'integer' },
              available_after_count: { type: 'integer' },
              issues: { type: 'array', items: { type: 'string' } },
              warnings: { type: 'array', items: { type: 'string' } },
            },
            required: ['design', 'before_column', 'after_column', 'pairing_basis', 'pairing_key', 'row_order_confirmed', 'ready_for_analysis', 'row_count', 'before_missing_count', 'after_missing_count', 'before_non_numeric_count', 'after_non_numeric_count', 'complete_pair_count', 'available_before_count', 'available_after_count', 'issues', 'warnings'],
            additionalProperties: false,
          },
        ],
      },
      request: {
        anyOf: [
          { type: 'null' },
          {
            type: 'object',
            properties: {
              outcome_name: { type: 'string' },
              outcome_unit: { type: 'string' },
              meaningful_improvement_threshold: { type: 'number' },
              improvement_direction: { enum: ['increase', 'decrease'] },
              threshold_predeclared: { type: 'boolean' },
              allow_incomplete_cases: { type: 'boolean' },
              alpha: { type: 'number' },
              study_suitability: {
                anyOf: [
                  { type: 'null' },
                  {
                    type: 'object',
                    properties: {
                      outcome_type: { type: 'string' },
                      experimental_unit: { type: 'string' },
                      independent_units_confirmed: { type: 'boolean' },
                      no_unmodeled_clustering_confirmed: { type: 'boolean' },
                      no_additional_repeated_measures_confirmed: { type: 'boolean' },
                    },
                    required: ['outcome_type', 'experimental_unit', 'independent_units_confirmed', 'no_unmodeled_clustering_confirmed', 'no_additional_repeated_measures_confirmed'],
                    additionalProperties: false,
                  },
                ],
              },
              archive_input_snapshot: { type: 'boolean' },
            },
            required: ['outcome_name', 'outcome_unit', 'meaningful_improvement_threshold', 'improvement_direction', 'threshold_predeclared', 'allow_incomplete_cases', 'alpha', 'study_suitability', 'archive_input_snapshot'],
            additionalProperties: false,
          },
        ],
      },
      analysis: {
        anyOf: [
          { type: 'null' },
          {
            type: 'object',
            properties: {
              design: { enum: ['paired', 'independent'] },
              method_id: { type: 'string' },
              before_column: { type: 'string' },
              after_column: { type: 'string' },
              file_name: { type: 'string' },
              file_sha256: { type: 'string', pattern: '^[0-9a-f]{64}$' },
              input_source: { enum: ['workspace_csv', 'archived_snapshot'] },
              mean_before: { type: 'number' },
              mean_after: { type: 'number' },
              mean_difference_after_minus_before: { type: 'number' },
              mean_difference_ci: { type: 'array', items: { type: ['number', 'null'] }, minItems: 2, maxItems: 2 },
              confidence_level: { type: 'number' },
              statistic: { type: ['number', 'null'] },
              degrees_of_freedom: { type: ['number', 'null'] },
              p_value: { type: ['number', 'null'] },
              effect_size_name: { type: 'string' },
              effect_size: { type: ['number', 'null'] },
              alpha: { type: 'number' },
              n_rows: { type: 'integer' },
              n_before: { type: 'integer' },
              n_after: { type: 'integer' },
              n_complete_pairs: { type: ['integer', 'null'] },
              missing_before: { type: 'integer' },
              missing_after: { type: 'integer' },
              dropped_incomplete_pairs: { type: ['integer', 'null'] },
              dropped_before: { type: 'integer' },
              dropped_after: { type: 'integer' },
              excluded_record_count: { type: 'integer' },
              exclusion_log_artifact: { type: 'string' },
              exclusion_log_sha256: { type: 'string', pattern: '^[0-9a-f]{64}$' },
              exclusion_preview: {
                type: 'array', maxItems: 20,
                items: {
                  type: 'object',
                  properties: {
                    data_row_number: { type: 'integer' },
                    missing_columns: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 2 },
                    reason: { enum: ['incomplete_pair', 'missing_measurement'] },
                  },
                  required: ['data_row_number', 'missing_columns', 'reason'],
                  additionalProperties: false,
                },
              },
              notes: { type: 'array', items: { type: 'string' } },
              sensitivity_analyses: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    method_id: { enum: ['wilcoxon_signed_rank_v1', 'paired_sign_test_v1', 'mann_whitney_u_v1'] },
                    label: { type: 'string' },
                    test: { enum: ['wilcoxon_signed_rank', 'paired_sign_test', 'mann_whitney_u'] },
                    statistic_name: { type: 'string' },
                    statistic: { type: ['number', 'null'] },
                    p_value: { type: ['number', 'null'] },
                    p_value_method: { type: 'string' },
                    n_used: { type: 'integer' },
                    effect_size_name: { type: 'string' },
                    effect_size: { type: ['number', 'null'] },
                    notes: { type: 'array', items: { type: 'string' } },
                  },
                  required: ['method_id', 'label', 'test', 'statistic_name', 'statistic', 'p_value', 'p_value_method', 'n_used', 'effect_size_name', 'effect_size', 'notes'],
                  additionalProperties: false,
                },
              },
              chart_data: {
                anyOf: [
                  { type: 'null' },
                  {
                    type: 'object',
                    properties: {
                      quantile_method: { const: 'linear_interpolation_r7' },
                      series_summaries: { type: 'array', items: { type: 'object' } },
                      histogram: {
                        type: 'object',
                        properties: {
                          edges: { type: 'array', items: { type: 'number' } },
                          series: { type: 'array', items: { type: 'object' } },
                        },
                        required: ['edges', 'series'],
                        additionalProperties: false,
                      },
                    },
                    required: ['quantile_method', 'series_summaries', 'histogram'],
                    additionalProperties: false,
                  },
                ],
              },
              provenance: {
                type: 'object',
                properties: {
                  plugin_version: { type: 'string' },
                  plugin_tree_sha256: { type: 'string', pattern: '^[0-9a-f]{64}$' },
                  runner_script_sha256: { type: 'string', pattern: '^[0-9a-f]{64}$' },
                  plugin_manifest_sha256: { type: 'string', pattern: '^[0-9a-f]{64}$' },
                  statistical_policy_sha256: { type: 'string', pattern: '^[0-9a-f]{64}$' },
                  rule_register_sha256: { type: 'string', pattern: '^[0-9a-f]{64}$' },
                  skill_sha256: { type: 'string', pattern: '^[0-9a-f]{64}$' },
                },
                required: ['plugin_version', 'plugin_tree_sha256', 'runner_script_sha256', 'plugin_manifest_sha256', 'statistical_policy_sha256', 'rule_register_sha256', 'skill_sha256'],
                additionalProperties: false,
              },
            },
            required: ['design', 'method_id', 'before_column', 'after_column', 'file_name', 'file_sha256', 'input_source', 'mean_before', 'mean_after', 'mean_difference_after_minus_before', 'mean_difference_ci', 'confidence_level', 'statistic', 'degrees_of_freedom', 'p_value', 'effect_size_name', 'effect_size', 'alpha', 'n_rows', 'n_before', 'n_after', 'n_complete_pairs', 'missing_before', 'missing_after', 'dropped_incomplete_pairs', 'dropped_before', 'dropped_after', 'excluded_record_count', 'exclusion_log_artifact', 'exclusion_log_sha256', 'exclusion_preview', 'notes', 'sensitivity_analyses', 'chart_data', 'provenance'],
            additionalProperties: false,
          },
        ],
      },
      verdict: {
        anyOf: [
          { type: 'null' },
          {
            type: 'object',
            properties: {
              category: { enum: ['meaningful_improvement_supported', 'no_meaningful_improvement_detected', 'not_enough_evidence'] },
              summary: { type: 'string' },
              reasons: { type: 'array', items: { type: 'string' } },
              limitations: { type: 'array', items: { type: 'string' } },
              next_step: { type: 'string' },
              saved_at: { type: 'string' },
            },
            required: ['category', 'summary', 'reasons', 'limitations', 'next_step', 'saved_at'],
            additionalProperties: false,
          },
        ],
      },
    },
    required: ['run_id', 'state', 'profile', 'request', 'analysis', 'verdict'],
    additionalProperties: false,
  },
};

const UPLOAD_SERVICE = 'evidence.uploadcsv';
const UPLOAD_SERVICE_SCHEMA = {
  inputSchema: {
    type: 'object',
    properties: {
      file_name: { type: 'string', minLength: 1, maxLength: 255 },
      content_base64: { type: 'string', minLength: 1, maxLength: Math.ceil(MAX_BROWSER_UPLOAD_BYTES / 3) * 4 },
    },
    required: ['file_name', 'content_base64'],
    additionalProperties: false,
  },
  outputSchema: {
    type: 'object',
    properties: {
      file_name: { type: 'string' },
      relative_path: { type: 'string' },
      size_bytes: { type: 'integer' },
      encoding: { type: 'string' },
    },
    required: ['file_name', 'relative_path', 'size_bytes', 'encoding'],
    additionalProperties: false,
  },
};
export const researchEvidenceAgent = {
  inject: ['extension', 'skills'],
  apply(ctx) {
    const agnes = ctx.extension();
    const skillMarkdown = readFileSync(new URL('../skills/evidence-adjudication/SKILL.md', import.meta.url), 'utf8');
    const skill = readSkillDefinition(skillMarkdown);

    ctx.skills.register({ name: skill.name, description: skill.description, body: skill.body });

    agnes.registerTool({
      name: 'profile_data',
      description: 'Create a data-quality profile for a CSV inside the active workspace. Prefer a workspace-relative path; absolute paths outside the active workspace are rejected. A successful result returns the run_id required by every later tool.',
      parameters: profileParameters,
      meta: toolMeta('never'),
      async execute(args) {
        return executeTool('profile_data', () => profileData(args, { workspaceRoot: agnes.ctx.info.cwd }));
      },
    });

    agnes.registerTool({
      name: 'list_recent_runs',
      description: 'Recover run IDs from the latest saved analysis artifacts in the active workspace when a previous tool result was lost. Returns at most 10 run summaries and does not read CSV contents.',
      parameters: object({}),
      meta: toolMeta('never'),
      async execute(args) {
        return executeTool('list_recent_runs', () => listRecentRuns(args, { workspaceRoot: agnes.ctx.info.cwd }));
      },
    });

    agnes.registerTool({
      name: 'save_analysis_request',
      description: 'Record the user-confirmed outcome, practical threshold, missing-case policy, study suitability checks, and test alpha. CSV archival is opt-in and requires explicit user consent. Call only with the exact UUID returned by a successful profile_data result.',
      parameters: analysisRequestParameters,
      meta: toolMeta('idempotent'),
      async execute(args) {
        return executeTool('save_analysis_request', () => saveAnalysisRequest(args, { workspaceRoot: agnes.ctx.info.cwd }));
      },
    });

    agnes.registerTool({
      name: 'run_stats',
      description: 'Run the design-appropriate primary t-test and rank-based sensitivity analyses, producing aggregate-only chart summaries, using a saved request and unchanged profiled CSV. Sensitivity p-values do not replace the mean-difference threshold analysis. Call only with the exact UUID returned by a successful profile_data result.',
      parameters: runParameters,
      meta: toolMeta('idempotent'),
      async execute(args) {
        return executeTool('run_stats', () => runStats(args, { workspaceRoot: agnes.ctx.info.cwd }));
      },
    });

    agnes.registerTool({
      name: 'save_verdict',
      description: 'Save a structured evidence verdict; the tool checks the recorded confidence interval against the recorded practical threshold. Call only with the exact UUID returned by a successful profile_data result.',
      parameters: verdictParameters,
      meta: toolMeta('idempotent'),
      async execute(args) {
        return executeTool('save_verdict', () => saveVerdict(args, { workspaceRoot: agnes.ctx.info.cwd }));
      },
    });

    ctx.services.register({
      name: SNAPSHOT_SERVICE,
      kind: 'query',
      inputSchema: SERVICE_SCHEMA.inputSchema,
      outputSchema: SERVICE_SCHEMA.outputSchema,
      timeoutMs: 5000,
      maxResultBytes: 256 * 1024,
      async handler(input, serviceContext) {
        return readAdjudicationSnapshot(input.run_id, serviceContext.cwd);
      },
    });

    ctx.services.register({
      name: UPLOAD_SERVICE,
      kind: 'effect',
      inputSchema: UPLOAD_SERVICE_SCHEMA.inputSchema,
      outputSchema: UPLOAD_SERVICE_SCHEMA.outputSchema,
      timeoutMs: 15000,
      maxResultBytes: 8192,
      async handler(input, serviceContext) {
        return uploadWorkspaceCsv(input, serviceContext.cwd);
      },
    });
  },
};
