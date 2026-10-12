import { readFileSync } from 'node:fs';
import { profileData } from './tools/profile_data.mjs';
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

function toolErrorResult(toolName, error) {
  const rawMessage = error && typeof error.message === 'string' ? error.message : String(error);
  const message = rawMessage.slice(0, 2000);
  const rawCode = error && typeof error.code === 'string' ? error.code : 'TOOL_EXECUTION_FAILED';
  const code = /^[A-Za-z0-9_.:-]{1,64}$/u.test(rawCode) ? rawCode : 'TOOL_EXECUTION_FAILED';
  const structured = { error: { tool: toolName, code, message } };
  return {
    content: [{ type: 'text', text: `${toolName} failed (${code}): ${message}` }],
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
    properties: { run_id: { type: 'string', pattern: '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' } },
    required: ['run_id'],
    additionalProperties: false,
  },
  outputSchema: {
    type: 'object',
    properties: {
      run_id: { type: 'string' },
      profile: {
        anyOf: [
          { type: 'null' },
          {
            type: 'object',
            properties: {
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
            required: ['ready_for_analysis', 'row_count', 'before_missing_count', 'after_missing_count', 'before_non_numeric_count', 'after_non_numeric_count', 'complete_pair_count', 'available_before_count', 'available_after_count', 'issues', 'warnings'],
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
              improvement_direction: { type: 'string' },
              threshold_predeclared: { type: 'boolean' },
            },
            required: ['outcome_name', 'outcome_unit', 'meaningful_improvement_threshold', 'improvement_direction', 'threshold_predeclared'],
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
              method_id: { type: 'string' },
              mean_difference_after_minus_before: { type: 'number' },
              mean_difference_ci: { type: 'array', items: { type: ['number', 'null'] }, minItems: 2, maxItems: 2 },
              confidence_level: { type: 'number' },
              p_value: { type: ['number', 'null'] },
              effect_size_name: { type: 'string' },
              effect_size: { type: ['number', 'null'] },
              n_before: { type: 'integer' },
              n_after: { type: 'integer' },
            },
            required: ['method_id', 'mean_difference_after_minus_before', 'mean_difference_ci', 'confidence_level', 'p_value', 'effect_size_name', 'effect_size', 'n_before', 'n_after'],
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
              saved_at: { type: 'string' },
            },
            required: ['category', 'summary', 'saved_at'],
            additionalProperties: false,
          },
        ],
      },
    },
    required: ['run_id', 'profile', 'request', 'analysis', 'verdict'],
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
      name: 'save_analysis_request',
      description: 'Record the user-confirmed outcome, practical threshold, missing-case policy, and test alpha. Call only with the exact UUID returned by a successful profile_data result.',
      parameters: analysisRequestParameters,
      meta: toolMeta('idempotent'),
      async execute(args) {
        return executeTool('save_analysis_request', () => saveAnalysisRequest(args, { workspaceRoot: agnes.ctx.info.cwd }));
      },
    });

    agnes.registerTool({
      name: 'run_stats',
      description: 'Run the deterministic paired t-test or Welch independent t-test using a saved request and unchanged profiled CSV. Call only with the exact UUID returned by a successful profile_data result.',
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
