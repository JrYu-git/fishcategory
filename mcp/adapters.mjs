/**
 * Adapter layer: maps the seven host-agnostic tools onto MCP tool definitions.
 *
 * Tool implementations, JSON Schemas and descriptions are imported unchanged
 * from ../plugin. Nothing here re-implements statistical or file logic.
 */

import {
  TOOL_DESCRIPTIONS,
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
  { name: 'profile_data', inputSchema: profileParameters, handler: profileData },
  { name: 'normalize_independent_csv', inputSchema: normalizeParameters, handler: normalizeIndependentCsv },
  { name: 'normalize_controlled_prepost', inputSchema: controlledPrepostParameters, handler: normalizeControlledPrepost },
  { name: 'list_recent_runs', inputSchema: recentRunsParameters, handler: listRecentRuns },
  { name: 'save_analysis_request', inputSchema: analysisRequestParameters, handler: saveAnalysisRequest },
  { name: 'run_stats', inputSchema: runParameters, handler: runStats },
  { name: 'save_verdict', inputSchema: verdictParameters, handler: saveVerdict },
];

export const TOOL_NAMES = TOOLS.map((tool) => tool.name);

export function listTools() {
  return TOOLS.map((tool) => ({
    name: tool.name,
    description: TOOL_DESCRIPTIONS[tool.name],
    inputSchema: stripSymbols(tool.inputSchema),
  }));
}

export function findTool(name) {
  return TOOLS.find((tool) => tool.name === name);
}

/**
 * JSON does not serialize Symbol-keyed properties, but an explicit clone keeps
 * the payload clean even if a caller serializes with a custom replacer.
 */
function stripSymbols(value) {
  return JSON.parse(JSON.stringify(value));
}

export async function resolveRoot(explicitRoot) {
  try {
    return await resolveWorkspaceRoot(explicitRoot ?? process.env.FISHCATEGORY_ROOT ?? process.cwd());
  } catch {
    throw Object.assign(
      new Error(
        'The workspace root could not be resolved. Set FISHCATEGORY_ROOT to an existing absolute directory.',
      ),
      { code: 'WORKSPACE_ROOT' },
    );
  }
}

/**
 * Execute one tool and normalize the outcome into an MCP tool result.
 * Errors become isError results rather than protocol errors, so the model can
 * read the failure reason and correct its arguments.
 */
export async function callTool(name, args, { workspaceRoot, signal } = {}) {
  const tool = findTool(name);
  if (!tool) {
    return { isError: true, text: `Unknown tool: ${name}. Available: ${TOOL_NAMES.join(', ')}` };
  }
  // Cancellation cannot interrupt work already inside a tool implementation, but
  // it does stop a queued call from starting and discards the reply afterwards.
  if (signal && signal.aborted) return { isError: true, text: 'CANCELLED: the request was cancelled before it started' };
  try {
    const root = await resolveRoot(workspaceRoot);
    if (signal && signal.aborted) return { isError: true, text: 'CANCELLED: the request was cancelled before it started' };
    const payload = await tool.handler(args ?? {}, { workspaceRoot: root });
    return { isError: false, text: JSON.stringify(payload, null, 2) };
  } catch (err) {
    const code = err && err.code ? `${err.code}: ` : '';
    const message = err && err.message ? err.message : String(err);
    return { isError: true, text: `${code}${message}` };
  }
}
