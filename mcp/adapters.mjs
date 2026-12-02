/**
 * Adapter layer: maps the seven host-agnostic tools onto MCP tool definitions.
 *
 * The tool implementations and their JSON Schemas are imported unchanged from
 * ../plugin. Nothing here re-implements statistical or file logic.
 */

import {
  profileParameters,
  normalizeParameters,
  analysisRequestParameters,
  runParameters,
  recentRunsParameters,
  controlledPrepostParameters,
  verdictParameters,
} from '../plugin/index.mjs';

import { profileData } from '../plugin/tools/profile_data.mjs';
import { listRecentRuns } from '../plugin/tools/list_recent_runs.mjs';
import { saveAnalysisRequest } from '../plugin/tools/save_analysis_request.mjs';
import { runStats } from '../plugin/tools/run_stats.mjs';
import { saveVerdict } from '../plugin/tools/save_verdict.mjs';
import { normalizeIndependentCsv } from '../plugin/tools/normalize_independent_csv.mjs';
import { normalizeControlledPrepost } from '../plugin/tools/normalize_controlled_prepost.mjs';
import { resolveWorkspaceRoot } from '../plugin/lib/workspace.mjs';

const TOOLS = [
  {
    name: 'profile_data',
    description:
      'Create a data-quality profile for a CSV inside the active workspace. Supports paired/wide data and long independent groups. For 3-8 groups, list every exact label in group_labels and use before_column/after_column for the reference and scientific primary comparison. Prefer a workspace-relative path; a successful result returns the run_id required by later tools.',
    inputSchema: profileParameters,
    handler: profileData,
  },
  {
    name: 'normalize_independent_csv',
    description:
      'Convert a wide two-group CSV or two separate group CSV files into an auditable long-layout CSV. Preserves interior missing cells, records both source hashes, and treats trailing blanks as structural only with explicit user confirmation. Pass the returned mapping to profile_data.',
    inputSchema: normalizeParameters,
    handler: normalizeIndependentCsv,
  },
  {
    name: 'normalize_controlled_prepost',
    description:
      'Convert a four-cell long-format two-group/two-time continuous study into one change score per experimental unit. Validates unique unit/group/time keys, preserves missing change scores, and records the source hash, exact transformation, and causal assumptions. The resulting independent comparison estimates the difference in mean changes; it does not prove causation.',
    inputSchema: controlledPrepostParameters,
    handler: normalizeControlledPrepost,
  },
  {
    name: 'list_recent_runs',
    description:
      'Recover run IDs from saved analysis artifacts in the active workspace when a previous tool result was lost. Returns paginated summaries (default 10, max 100 per page), a total count, and a next offset; it does not read CSV contents.',
    inputSchema: recentRunsParameters,
    handler: listRecentRuns,
  },
  {
    name: 'save_analysis_request',
    description:
      'Record the user-confirmed outcome, practical threshold, missing-case policy, study suitability checks, group labels, and test alpha. CSV archival is opt-in and requires explicit user consent. Call only with the exact UUID returned by a successful profile_data result.',
    inputSchema: analysisRequestParameters,
    handler: saveAnalysisRequest,
  },
  {
    name: 'run_stats',
    description:
      'Run a design-appropriate analysis: paired/Welch t-test, multi-group Welch ANOVA, or (for two independent groups with 0/1 coding only) Fisher exact test with a Newcombe-Wilson risk-difference interval. Produces aggregate-only chart summaries from the unchanged profiled CSV. Sensitivity p-values do not replace the estimate-interval threshold analysis. Call only with the exact UUID returned by a successful profile_data result.',
    inputSchema: runParameters,
    handler: runStats,
  },
  {
    name: 'save_verdict',
    description:
      'Save a structured evidence verdict; the tool checks the recorded confidence interval against the recorded practical threshold. Call only with the exact UUID returned by a successful profile_data result.',
    inputSchema: verdictParameters,
    handler: saveVerdict,
  },
];

export const TOOL_NAMES = TOOLS.map((tool) => tool.name);

export function listTools() {
  return TOOLS.map((tool) => ({
    name: tool.name,
    description: tool.description,
    inputSchema: stripSymbols(tool.inputSchema),
  }));
}

export function findTool(name) {
  return TOOLS.find((tool) => tool.name === name);
}

/**
 * JSON does not serialize Symbol-keyed properties, but explicit cloning keeps
 * the payload clean even when a caller serializes with a custom replacer.
 */
function stripSymbols(value) {
  return JSON.parse(JSON.stringify(value));
}

export function resolveRoot(explicitRoot) {
  return resolveWorkspaceRoot(explicitRoot ?? process.env.FISHCATEGORY_ROOT ?? process.cwd());
}

/**
 * Execute one tool and normalize the outcome into an MCP tool result.
 * Errors are returned as isError results, not protocol errors, so the model can
 * read the failure reason and correct its arguments.
 */
export async function callTool(name, args, { workspaceRoot } = {}) {
  const tool = findTool(name);
  if (!tool) {
    return { isError: true, text: `Unknown tool: ${name}. Available: ${TOOL_NAMES.join(', ')}` };
  }
  try {
    const root = await resolveRoot(workspaceRoot);
    const payload = await tool.handler(args ?? {}, { workspaceRoot: root });
    return { isError: false, text: JSON.stringify(payload, null, 2) };
  } catch (err) {
    const code = err && err.code ? `${err.code}: ` : '';
    const message = err && err.message ? err.message : String(err);
    return { isError: true, text: `${code}${message}` };
  }
}
