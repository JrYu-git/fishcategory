/**
 * MCP stdio transport primitives.
 *
 * The transport is newline-delimited JSON-RPC 2.0 over stdin/stdout.
 * stdout carries protocol messages only; diagnostics go to stderr.
 */

export const PROTOCOL_VERSION = '2024-11-05';
export const SERVER_INFO = { name: 'fishcategory-mcp', version: '0.9.22' };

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
 * Split a stdout byte stream into complete JSON-RPC frames.
 * MCP stdio frames are single-line JSON objects.
 */
export function createLineReader(onMessage) {
  let buffer = '';
  return {
    push(chunk) {
      buffer += chunk;
      let index;
      while ((index = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, index).trim();
        buffer = buffer.slice(index + 1);
        if (line) onMessage(line);
      }
    },
    flush() {
      const line = buffer.trim();
      if (line) onMessage(line);
      buffer = '';
    },
  };
}
