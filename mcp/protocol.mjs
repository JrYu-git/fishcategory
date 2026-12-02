/**
 * MCP stdio transport primitives and server metadata.
 *
 * The transport is newline-delimited JSON-RPC 2.0 over stdin/stdout.
 * stdout carries protocol messages only; diagnostics go to stderr.
 */

export const PROTOCOL_VERSION = '2024-11-05';

/**
 * Versions this server can speak. The tool surface is identical across them and
 * every result is plain text content, so no version-specific branch is needed.
 */
export const SUPPORTED_PROTOCOLS = Object.freeze(['2024-11-05', '2025-03-26', '2025-06-18']);

export const SERVER_INFO = { name: 'fishcategory-mcp', version: '0.10.0' };

/**
 * Sent as serverInfo.instructions. Clients surface this to the model before the
 * first tool call, which keeps the mandatory ordering and the no-post-hoc-
 * thresholds rule visible without the user having to restate it.
 */
export const SERVER_INSTRUCTIONS = [
  'Evidence adjudication for before/after research data.',
  'Required order: profile_data -> save_analysis_request -> run_stats -> save_verdict.',
  'Every step after profiling needs the run_id returned by profile_data; never invent one (list_recent_runs recovers a lost one).',
  'Record the practical threshold in save_analysis_request BEFORE running statistics. The tools refuse to revise it afterwards.',
  'Interpret results through the confidence interval versus the recorded threshold; a p-value alone is not a verdict.',
  'All file paths are relative to the configured workspace root; paths outside it are rejected.',
].join(' ');

export const RPC = Object.freeze({
  PARSE_ERROR: -32700,
  INVALID_REQUEST: -32600,
  METHOD_NOT_FOUND: -32601,
  INVALID_PARAMS: -32602,
  INTERNAL_ERROR: -32603,
});

export function result(id, payload) {
  return { jsonrpc: '2.0', id, result: payload };
}

export function error(id, code, message, data) {
  const payload = { code, message };
  if (data !== undefined) payload.data = data;
  return { jsonrpc: '2.0', id, error: payload };
}

export function isNotification(message) {
  return message.id === undefined || message.id === null;
}

/**
 * Largest single frame accepted from a client. A well-formed tools/call is far
 * smaller; the cap only exists so a broken or hostile client cannot grow the
 * read buffer without bound.
 */
export const MAX_FRAME_BYTES = 8 * 1024 * 1024;

/**
 * Split a stdout byte stream into complete JSON-RPC frames.
 * MCP stdio frames are single-line JSON objects.
 *
 * @param {(line: string) => void} onMessage
 * @param {{ onOverflow?: () => void, maxBytes?: number }} [options]
 */
export function createLineReader(onMessage, options = {}) {
  const maxBytes = options.maxBytes ?? MAX_FRAME_BYTES;
  const onOverflow = options.onOverflow ?? (() => {});
  let buffer = '';
  let skipping = false;
  return {
    push(chunk) {
      buffer += chunk;
      let index;
      while ((index = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, index).trim();
        buffer = buffer.slice(index + 1);
        if (skipping) {
          skipping = false;
          continue;
        }
        if (line) onMessage(line);
      }
      if (!skipping && buffer.length > maxBytes) {
        // Drop the oversized fragment and ignore the rest of that line.
        buffer = '';
        skipping = true;
        onOverflow();
      }
    },
    flush() {
      if (!skipping) {
        const line = buffer.trim();
        if (line) onMessage(line);
      }
      buffer = '';
      skipping = false;
    },
  };
}
