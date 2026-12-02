import { readFileSync } from 'node:fs';
import path from 'node:path';
import { profileData } from './tools/profile_data.mjs';
import { listRecentRuns } from './tools/list_recent_runs.mjs';
import { saveAnalysisRequest } from './tools/save_analysis_request.mjs';
import { runStats } from './tools/run_stats.mjs';
import { saveVerdict } from './tools/save_verdict.mjs';
import { normalizeIndependentCsv } from './tools/normalize_independent_csv.mjs';
import { normalizeControlledPrepost } from './tools/normalize_controlled_prepost.mjs';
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

export const profileParameters = object({
  file_path: string('CSV path relative to the active workspace; absolute paths are accepted only when they resolve inside that workspace.', { maxLength: 4096 }),
  before_column: string('Exact CSV header for paired/wide data; for long independent data, the exact reference-group label used in the primary contrast.', { maxLength: 256 }),
  after_column: string('Exact CSV header for paired/wide data; for long independent data, the exact comparison-group label used in the primary contrast.', { maxLength: 256 }),
  design: string('Study design confirmed by the user.', { enum: ['paired', 'independent'] }),
  pairing_key: string('For paired data, the unique ID column; use an empty string only when the user confirmed row-order pairing or for independent data.', { maxLength: 256 }),
  row_order_confirmed: boolean('True only when the user explicitly confirms that CSV row order maps the same experimental units; false for ID-keyed paired data and independent groups.'),
  data_layout: string('wide for two measurement columns; long for independent group/value rows.', { enum: ['wide', 'long'] }),
  group_column: string('Exact group header for long layout; leave absent for wide layout.', { maxLength: 256 }),
  value_column: string('Exact numeric outcome header for long layout; leave absent for wide layout.', { maxLength: 256 }),
  group_labels: stringArray('For 3–8 long-layout independent groups, list every exact observed label. before_column is the reference and after_column is the prespecified primary comparison; all pairwise comparisons receive multiplicity correction.'),
}, ['file_path', 'before_column', 'after_column', 'design', 'pairing_key', 'row_order_confirmed']);

export const normalizeParameters = object({
  input_mode: string('wide for a two-column CSV, or two_files for one column in each of two CSV files.', { enum: ['wide', 'two_files'] }),
  file_path: string('First source CSV inside the active workspace.', { maxLength: 4096 }),
  second_file_path: string('Second source CSV for two_files mode.', { maxLength: 4096 }),
  before_column: string('Exact header for the first group measurement.', { maxLength: 256 }),
  after_column: string('Exact header for the second group measurement.', { maxLength: 256 }),
  before_group: string('User-confirmed label for the first independent group.', { maxLength: 128 }),
  after_group: string('User-confirmed label for the second independent group.', { maxLength: 128 }),
  trailing_blanks_are_structural: boolean('True only when the user confirms trailing blank cells are padding rather than missing measurements. Interior blanks are always preserved as missing.'),
}, ['input_mode', 'file_path', 'before_column', 'after_column', 'before_group', 'after_group', 'trailing_blanks_are_structural']);

export const analysisRequestParameters = object({
  run_id: string('Exact UUID returned by a successful profile_data result. Do not create or guess a run ID.', { maxLength: 36, pattern: RUN_ID_PATTERN }),
  outcome_name: string('User-confirmed name of the primary outcome.', { maxLength: 256 }),
  outcome_unit: string('User-confirmed outcome and practical threshold unit.', { maxLength: 128 }),
  outcome_min: number('Optional lower bound of the valid outcome scale. Provide both outcome_min and outcome_max before analysis.'),
  outcome_max: number('Optional upper bound of the valid outcome scale. Provide both outcome_min and outcome_max before analysis.'),
  meaningful_improvement_threshold: number('Smallest practically meaningful improvement, as a positive number in outcome units.', { exclusiveMinimum: 0 }),
  improvement_direction: string('Which direction is an improvement.', { enum: ['increase', 'decrease'] }),
  threshold_predeclared: boolean('Whether the threshold was fixed before results were viewed.'),
  allow_incomplete_cases: boolean('True only after the user explicitly agrees that incomplete observations may be excluded.'),
  missing_sensitivity_policy: string('Optional prespecified missing-data sensitivity analysis. scale_bounds requires outcome_min and outcome_max.', { enum: ['none', 'scale_bounds'] }),
  alpha: number('Two-sided test alpha in [1e-12, 1); default to 0.05 unless the user specified another value.', { minimum: 1e-12, exclusiveMaximum: 1 }),
  study_suitability: object({
    outcome_type: string('User-confirmed scale of the primary outcome. Binary support is limited to independent two-group 0/1 outcomes; paired binary data remain unsupported.', { enum: ['continuous', 'binary'] }),
    experimental_unit: string('User-confirmed independent experimental unit, such as participant, clinic, or classroom.', { maxLength: 256 }),
    independent_units_confirmed: boolean('True only when the experimental units required by the selected analysis method are plausibly independent.'),
    no_unmodeled_clustering_confirmed: boolean('True only when no unmodeled cluster structure (for example, students nested in classrooms) affects the measurements.'),
    no_additional_repeated_measures_confirmed: boolean('True only when the CSV does not contain additional repeated measurements beyond the selected two conditions/time points.'),
  }),
  archive_input_snapshot: boolean('True only when the user explicitly agrees to retain an exact copy of this CSV in the local run artifacts for later recovery and reproducibility. Default false.'),
}, ['run_id', 'outcome_name', 'outcome_unit', 'meaningful_improvement_threshold', 'improvement_direction', 'threshold_predeclared', 'allow_incomplete_cases', 'alpha', 'study_suitability', 'archive_input_snapshot']);

export const runParameters = object({
  run_id: string('Exact UUID returned by a successful profile_data result and linked to a saved analysis request.', { maxLength: 36, pattern: RUN_ID_PATTERN }),
});

export const recentRunsParameters = object({
  limit: { [KIND]: 'Integer', type: 'integer', description: 'Maximum number of recent run summaries to return (1–100; default 10).', minimum: 1, maximum: 100 },
  offset: { [KIND]: 'Integer', type: 'integer', description: 'Zero-based page offset; use next_offset from the previous response. Maximum 10,000.', minimum: 0, maximum: 10000 },
}, []);

export const controlledPrepostParameters = object({
  file_path: string('Long-format source CSV inside the active workspace.', { maxLength: 4096 }),
  unit_column: string('Participant or experimental-unit ID column.', { maxLength: 256 }),
  group_column: string('Two-level control/intervention group column.', { maxLength: 256 }),
  time_column: string('Two-level baseline/follow-up time column.', { maxLength: 256 }),
  value_column: string('Continuous outcome column.', { maxLength: 256 }),
  control_group: string('Exact control-group label.', { maxLength: 128 }),
  intervention_group: string('Exact intervention-group label.', { maxLength: 128 }),
  baseline_time: string('Exact baseline-time label.', { maxLength: 128 }),
  followup_time: string('Exact follow-up-time label.', { maxLength: 128 }),
});

export const verdictParameters = object({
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
  'CONFLICT', 'INCOMPLETE_RUN', 'VERDICT_MISMATCH', 'TOOL_EXECUTION_FAILED',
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
  VERDICT_MISMATCH: '根据统计结果中的置信区间和已确认阈值重新选择裁决类别；区间未完全越过阈值时，应选择“证据不足”。',
  TOOL_EXECUTION_FAILED: '请记录工具名和错误码；若便携包日志中有对应记录，请一并交给维护者。不要把失败当作成功结果。',
};

const ERROR_MESSAGES = {
  WORKSPACE: '无法访问当前工作区或指定文件。',
  DATA: '数据文件或记录不符合当前分析流程的要求。',
  PARAMETER: '工具输入缺少必需信息，或参数组合不受支持。',
  RUNNER_TIMEOUT: '统计计算超时，未生成可用结果。',
  DEPENDENCY: '统计环境缺少运行所需的依赖。',
  RUNNER_OUTPUT_LIMIT: '统计程序的输出超过支持上限。',
  RUNNER_FAILED: '统计程序运行失败，未生成可用结果。',
  RUNNER_EXIT: '统计程序异常退出，未生成可用结果。',
  INVALID_RUNNER_OUTPUT: '统计程序返回的结果未通过完整性检查。',
  CONFLICT: '这条运行记录已有不同内容，系统没有覆盖原记录。',
  INCOMPLETE_RUN: '这条分析记录缺少必需阶段，当前操作无法继续。',
  VERDICT_MISMATCH: '请求保存的裁决类别与统计区间和实际意义阈值不一致。',
  TOOL_EXECUTION_FAILED: '工具操作未完成，原因无法自动分类。',
};

function classifyToolError(message, rawCode) {
  const candidate = ERROR_CODE_ALIASES[rawCode] ?? rawCode;
  if (STABLE_ERROR_CODES.has(candidate) && candidate !== 'TOOL_EXECUTION_FAILED') return candidate;
  if (/confidence interval.*(?:threshold|practical)|practical threshold/iu.test(message)) return 'VERDICT_MISMATCH';
  if (/selected CSV path|file not found|no such file/iu.test(message)) return 'WORKSPACE';
  if (/workspace|file path|directory|ENOENT|EACCES|EPERM|ENOTDIR|EISDIR|ENOSPC/iu.test(message)) return 'WORKSPACE';
  if (/already exists|already saved|conflict|concurrent|does not match|do not match|changed after|SHA-?256|different .*record/iu.test(message)) return 'CONFLICT';
  if (/incomplete|missing (?:a |the |required )?(?:analysis|profile|request|statistical|verdict|stage)|must first|before (?:saving|running|using)/iu.test(message)) return 'INCOMPLETE_RUN';
  if (/must be|is required|are required|must contain|must name|choose either|provide both|only supports|supports .* only|not supported|unsupported|invalid (?:argument|parameter|run_id)|run_id/iu.test(message)) return 'PARAMETER';
  if (/CSV|column|header|row|group|observation|numeric|measurement|pairing|statistical result|confidence interval|effect size|missing value/iu.test(message)) return 'DATA';
  return STABLE_ERROR_CODES.has(candidate) ? candidate : 'TOOL_EXECUTION_FAILED';
}

function translateToolError(message, code) {
  const missingColumn = message.match(/(?:column|group column|value column|pairing key column)\s+"([^"]{1,120})"\s+was not found/iu);
  if (missingColumn) return `在 CSV 中找不到“${missingColumn[1]}”列。请核对表头拼写，并确认选择了正确的宽表或长表布局。`;
  if (/before_column and after_column must be different/iu.test(message)) return '比较列不能相同；请选择两列不同的测量值。';
  if (/pairing key.*(?:unique|duplicate)|duplicate.*pairing/iu.test(message)) return '配对编号存在重复或无法唯一识别。请检查每个研究对象是否只有一条匹配记录。';
  if (/different number of cells than (?:its )?header|different number of cells than the header/iu.test(message)) return 'CSV 中有些数据行的字段数与表头不一致。请检查逗号、引号和每行列数。';
  if (/Unexpected quote|Unclosed quoted field|Unexpected character after a quoted field/iu.test(message)) return 'CSV 的引号或分隔符格式有误。请用电子表格软件重新导出为 CSV，再创建数据画像。';
  if (/exceeds the .*?(?:row|column|cell|size).*?limit|supported .*?limit/iu.test(message)) return 'CSV 超出当前支持的数据规模。请检查文件大小、行数和列数；不要为了通过分析而无记录地删改观测。';
  if (code === 'VERDICT_MISMATCH') return '裁决类别与置信区间和预设实际意义阈值不一致。';
  if (/active Agnes workspace could not be determined|workspace-bound session/iu.test(message)) return '没有识别到当前工作区。请从便携包启动 AGH，并在工作区会话中重试。';
  if (/run_id must be the (?:exact )?UUID|run_id is required/iu.test(message)) return '运行编号无效或缺失。请使用数据画像工具刚返回的完整 UUID，不要自行编造或截短。';
  if (/CSV changed after profiling|source file changed after conversion/iu.test(message)) return 'CSV 在创建数据画像后发生了变化。请重新创建数据画像，并基于新画像确认分析计划。';
  if (/path or contents changed while the file was being opened/iu.test(message)) return '文件在校验或读取期间发生了变化。请关闭正在编辑该文件的程序后重试；如果仍失败，请重新选择该文件。';
  if (/existing .*?(?:does not match|failed its SHA-256)|artifacts do not share/iu.test(message)) return '已保存的分析文件与当前运行编号或数据不一致。请重新创建数据画像以生成新的运行编号。';
  if (code === 'WORKSPACE') return '当前工作区或文件不可访问。请确认文件仍位于工作区内、名称正确且文件夹未被移动。';
  if (code === 'DATA') return '请核对 CSV 表头、数据值、配对编号和组别标签；修正源文件后重新创建数据画像。';
  if (code === 'PARAMETER') return '请核对必填参数、运行编号、设计类型、列名和用户已确认的分析计划。';
  if (code === 'CONFLICT') return '当前请求与已保存的运行记录不一致。请重新创建数据画像以开始一条新记录。';
  if (code === 'INCOMPLETE_RUN') return '请先完成数据画像和分析计划，再继续当前统计或裁决步骤。';
  return ERROR_MESSAGES[code] || '操作未完成，请检查输入并稍后重试。';
}

function toolErrorResult(toolName, error) {
  const rawMessage = error && typeof error.message === 'string' ? error.message : String(error);
  const rawCode = error && typeof error.code === 'string' ? error.code : 'TOOL_EXECUTION_FAILED';
  const code = classifyToolError(rawMessage, rawCode);
  const message = translateToolError(rawMessage, code);
  const action = ERROR_ACTIONS[code];
  const structured = { error: { tool: toolName, code, message, action } };
  return {
    content: [{ type: 'text', text: `工具 ${toolName} 执行未完成（${code}）：${message}\n下一步：${action}` }],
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
              data_layout: { enum: ['wide', 'long'] },
              group_column: { type: ['string', 'null'] },
              value_column: { type: ['string', 'null'] },
              group_labels: { type: ['array', 'null'], items: { type: 'string', maxLength: 128 }, maxItems: 8 },
              group_summaries: { type: 'array', items: { type: 'object' } },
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
            required: ['design', 'data_layout', 'group_column', 'value_column', 'group_labels', 'group_summaries', 'before_column', 'after_column', 'pairing_basis', 'pairing_key', 'row_order_confirmed', 'ready_for_analysis', 'row_count', 'before_missing_count', 'after_missing_count', 'before_non_numeric_count', 'after_non_numeric_count', 'complete_pair_count', 'available_before_count', 'available_after_count', 'issues', 'warnings'],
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
              outcome_range: { type: ['object', 'null'] },
              import_provenance: { type: ['object', 'null'] },
              group_labels: { type: ['array', 'null'], items: { type: 'string', maxLength: 128 }, maxItems: 8 },
              meaningful_improvement_threshold: { type: 'number' },
              improvement_direction: { enum: ['increase', 'decrease'] },
              threshold_predeclared: { type: 'boolean' },
              allow_incomplete_cases: { type: 'boolean' },
              missing_sensitivity_policy: { enum: ['none', 'scale_bounds'] },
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
              required: ['outcome_name', 'outcome_unit', 'outcome_range', 'import_provenance', 'group_labels', 'meaningful_improvement_threshold', 'improvement_direction', 'threshold_predeclared', 'allow_incomplete_cases', 'missing_sensitivity_policy', 'alpha', 'study_suitability', 'archive_input_snapshot'],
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
              group_analysis: { type: ['object', 'null'] },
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
              distribution_diagnostics: { type: 'array', items: { type: 'object' } },
              standardized_effect: { type: ['object', 'null'] },
              missing_sensitivity: { type: ['object', 'null'] },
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
            required: ['design', 'method_id', 'before_column', 'after_column', 'file_name', 'file_sha256', 'input_source', 'mean_before', 'mean_after', 'mean_difference_after_minus_before', 'mean_difference_ci', 'confidence_level', 'statistic', 'degrees_of_freedom', 'p_value', 'effect_size_name', 'effect_size', 'alpha', 'n_rows', 'n_before', 'n_after', 'n_complete_pairs', 'missing_before', 'missing_after', 'dropped_incomplete_pairs', 'dropped_before', 'dropped_after', 'excluded_record_count', 'exclusion_log_artifact', 'exclusion_log_sha256', 'exclusion_preview', 'notes', 'sensitivity_analyses', 'chart_data', 'distribution_diagnostics', 'standardized_effect', 'missing_sensitivity', 'provenance'],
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
              effect_direction: { enum: ['increase', 'decrease', 'no_change', null] },
              meaningful_worsening_supported: { type: 'boolean' },
              summary: { type: 'string' },
              reasons: { type: 'array', items: { type: 'string' } },
              limitations: { type: 'array', items: { type: 'string' } },
              next_step: { type: 'string' },
              saved_at: { type: 'string' },
            },
            required: ['category', 'effect_direction', 'meaningful_worsening_supported', 'summary', 'reasons', 'limitations', 'next_step', 'saved_at'],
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
const HISTORY_SERVICE = 'evidence.recentruns';
const DASHBOARD_SERVICE = 'evidence.dashboard';
const DASHBOARD_SERVICE_SCHEMA = {
  inputSchema: { type: 'object', properties: {}, required: [], additionalProperties: false },
  outputSchema: {
    type: 'object',
    properties: {
      available: { type: 'boolean' },
      url: { type: 'string', maxLength: 64 },
      message: { type: 'string', maxLength: 160 },
    },
    required: ['available', 'url', 'message'],
    additionalProperties: false,
  },
};
const HISTORY_SERVICE_SCHEMA = {
  inputSchema: { type: 'object', properties: {}, required: [], additionalProperties: false },
  outputSchema: {
    type: 'object',
    properties: {
      runs: { type: 'array', maxItems: 10, items: {
        type: 'object',
        properties: {
          run_id: { type: 'string', pattern: RUN_ID_PATTERN },
          state: { type: 'string' },
          file_name: { type: ['string', 'null'] },
          updated_at: { type: 'string' },
        },
        required: ['run_id', 'state', 'file_name', 'updated_at'],
        additionalProperties: false,
      } },
    },
    required: ['runs'],
    additionalProperties: false,
  },
};
const UPLOAD_SERVICE_SCHEMA = {
  inputSchema: {
    type: 'object',
    properties: {
      file_name: { type: 'string', minLength: 1, maxLength: 255 },
      content_base64: { type: 'string', minLength: 1, maxLength: Math.ceil(MAX_BROWSER_UPLOAD_BYTES / 3) * 4 },
      source_encoding: { enum: ['utf-8', 'gb18030', 'utf-16le'] },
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
      source_encoding: { type: 'string' },
      source_sha256: { type: 'string', pattern: '^[0-9a-f]{64}$' },
      stored_sha256: { type: 'string', pattern: '^[0-9a-f]{64}$' },
      preview: {
        type: 'object',
        properties: {
          headers: { type: 'array', items: { type: 'string' } },
          rows: { type: 'array', items: { type: 'array', items: { type: 'string' } } },
          header_count: { type: 'integer' },
          error: { type: ['string', 'null'] },
        },
        required: ['headers', 'rows', 'header_count', 'error'],
        additionalProperties: false,
      },
    },
    required: ['file_name', 'relative_path', 'size_bytes', 'encoding', 'source_encoding', 'source_sha256', 'stored_sha256', 'preview'],
    additionalProperties: false,
  },
};
/**
 * Single source of truth for tool descriptions.
 * Both the Agnes Harness adapter below and the MCP adapter in mcp/ read this map,
 * so a wording change never drifts between the two.
 */
export const TOOL_DESCRIPTIONS = {
  profile_data: 'Create a data-quality profile for a CSV inside the active workspace. Supports paired/wide data and long independent groups. For 3–8 groups, list every exact label in group_labels and use before_column/after_column for the reference and scientific primary comparison. Prefer a workspace-relative path; a successful result returns the run_id required by later tools.',
  normalize_independent_csv: 'Convert a wide two-group CSV or two separate group CSV files into an auditable long-layout CSV. Preserves interior missing cells, records both source hashes, and treats trailing blanks as structural only with explicit user confirmation. Pass the returned mapping to profile_data.',
  normalize_controlled_prepost: 'Convert a four-cell long-format two-group/two-time continuous study into one change score per experimental unit. Validates unique unit/group/time keys, preserves missing change scores, and records the source hash, exact transformation, and causal assumptions. The resulting independent comparison estimates the difference in mean changes; it does not prove causation.',
  list_recent_runs: 'Recover run IDs from saved analysis artifacts in the active workspace when a previous tool result was lost. Returns paginated summaries (default 10, max 100 per page), a total count, and a next offset; it does not read CSV contents.',
  save_analysis_request: 'Record the user-confirmed outcome, practical threshold, missing-case policy, study suitability checks, group labels, and test alpha. CSV archival is opt-in and requires explicit user consent. Call only with the exact UUID returned by a successful profile_data result.',
  run_stats: 'Run a design-appropriate analysis: paired/Welch t-test, multi-group Welch ANOVA, or (for two independent groups with 0/1 coding only) Fisher exact test with a Newcombe-Wilson risk-difference interval. Produces aggregate-only chart summaries from the unchanged profiled CSV. Sensitivity p-values do not replace the estimate-interval threshold analysis. Call only with the exact UUID returned by a successful profile_data result.',
  save_verdict: 'Save a structured evidence verdict; the tool checks the recorded confidence interval against the recorded practical threshold. Call only with the exact UUID returned by a successful profile_data result.',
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
      description: TOOL_DESCRIPTIONS.profile_data,
      parameters: profileParameters,
      meta: toolMeta('never'),
      async execute(args) {
        return executeTool('profile_data', () => profileData(args, { workspaceRoot: agnes.ctx.info.cwd }));
      },
    });

    agnes.registerTool({
      name: 'normalize_independent_csv',
      description: TOOL_DESCRIPTIONS.normalize_independent_csv,
      parameters: normalizeParameters,
      meta: toolMeta('never'),
      async execute(args) {
        return executeTool('normalize_independent_csv', () => normalizeIndependentCsv(args, { workspaceRoot: agnes.ctx.info.cwd }));
      },
    });

    agnes.registerTool({
      name: 'normalize_controlled_prepost',
      description: TOOL_DESCRIPTIONS.normalize_controlled_prepost,
      parameters: controlledPrepostParameters,
      meta: toolMeta('never'),
      async execute(args) {
        return executeTool('normalize_controlled_prepost', () => normalizeControlledPrepost(args, { workspaceRoot: agnes.ctx.info.cwd }));
      },
    });

    agnes.registerTool({
      name: 'list_recent_runs',
      description: TOOL_DESCRIPTIONS.list_recent_runs,
      parameters: recentRunsParameters,
      meta: toolMeta('never'),
      async execute(args) {
        return executeTool('list_recent_runs', () => listRecentRuns(args, { workspaceRoot: agnes.ctx.info.cwd }));
      },
    });

    agnes.registerTool({
      name: 'save_analysis_request',
      description: TOOL_DESCRIPTIONS.save_analysis_request,
      parameters: analysisRequestParameters,
      meta: toolMeta('idempotent'),
      async execute(args) {
        return executeTool('save_analysis_request', () => saveAnalysisRequest(args, { workspaceRoot: agnes.ctx.info.cwd }));
      },
    });

    agnes.registerTool({
      name: 'run_stats',
      description: TOOL_DESCRIPTIONS.run_stats,
      parameters: runParameters,
      meta: toolMeta('idempotent'),
      async execute(args) {
        return executeTool('run_stats', () => runStats(args, { workspaceRoot: agnes.ctx.info.cwd }));
      },
    });

    agnes.registerTool({
      name: 'save_verdict',
      description: TOOL_DESCRIPTIONS.save_verdict,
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
      name: HISTORY_SERVICE,
      kind: 'query',
      inputSchema: HISTORY_SERVICE_SCHEMA.inputSchema,
      outputSchema: HISTORY_SERVICE_SCHEMA.outputSchema,
      timeoutMs: 5000,
      maxResultBytes: 16 * 1024,
      async handler(_input, serviceContext) {
        const history = await listRecentRuns({}, { workspaceRoot: serviceContext.cwd });
        return { runs: history.runs.map(({ run_id, state, file_name, updated_at }) => ({ run_id, state, file_name, updated_at })) };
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

    ctx.services.register({
      name: DASHBOARD_SERVICE,
      kind: 'query',
      inputSchema: DASHBOARD_SERVICE_SCHEMA.inputSchema,
      outputSchema: DASHBOARD_SERVICE_SCHEMA.outputSchema,
      timeoutMs: 3000,
      maxResultBytes: 1024,
      async handler(_input, serviceContext) {
        const configuredHome = process.env.AGH_HOME;
        const home = typeof configuredHome === 'string' && path.isAbsolute(configuredHome)
          ? path.resolve(configuredHome)
          : typeof serviceContext?.cwd === 'string' && path.isAbsolute(serviceContext.cwd)
            ? path.resolve(serviceContext.cwd, '..', '..', 'home')
            : '';
        if (!home) return { available: false, url: '', message: '本地工作台未启动。请从便携包运行 start.bat。' };
        let state;
        try {
          state = JSON.parse(readFileSync(path.join(home, 'data', 'research-evidence-dashboard.json'), 'utf8'));
        } catch {
          return { available: false, url: '', message: '本地工作台未启动。请从便携包运行 start.bat。' };
        }
        if (!Number.isInteger(state?.port) || state.port < 1024 || state.port > 65535 || !Number.isInteger(state?.pid) || state.pid < 1) {
          return { available: false, url: '', message: '本地工作台状态无效。请重新启动便携包。' };
        }
        const url = `http://127.0.0.1:${state.port}/`;
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 1200);
        try {
          const response = await fetch(`${url}health`, { signal: controller.signal, cache: 'no-store' });
          const health = await response.json();
          if (!response.ok || health?.name !== 'research-evidence-dashboard' || health?.pid !== state.pid) {
            return { available: false, url: '', message: '本地工作台没有响应。请重新启动便携包。' };
          }
          return { available: true, url, message: '裁决结果会在独立网页中自动刷新。' };
        } catch {
          return { available: false, url: '', message: '本地工作台没有响应。请重新启动便携包。' };
        } finally {
          clearTimeout(timeout);
        }
      },
    });
  },
};
