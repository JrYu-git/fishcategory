#!/usr/bin/env node
/**
 * fishcategory MCP server (stdio).
 *
 * Exposes the research-evidence-agent tools over the Model Context Protocol so
 * any MCP-capable client can use them: Claude Desktop, Claude Code, Cline,
 * Continue, Zed, Codex CLI and others.
 *
 * Configuration (environment variables):
 *   FISHCATEGORY_ROOT                  workspace root for every CSV and artifact
 *   RESEARCH_EVIDENCE_PYTHON           Python interpreter for run_stats
 *   RESEARCH_EVIDENCE_STATS_SCRIPT     statistical runner to execute
 *   FISHCATEGORY_MCP_DEBUG=1           verbose diagnostics on stderr
 *
 * stdout is reserved for protocol frames; all diagnostics go to stderr.
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  PROTOCOL_VERSION,
  SERVER_INFO,
  RPC,
  result,
  error,
  isNotification,
  createLineReader,
} from './protocol.mjs';
import { listTools, callTool, TOOL_NAMES } from './adapters.mjs';

const DEBUG = process.env.FISHCATEGORY_MCP_DEBUG === '1';

function log(...parts) {
  if (DEBUG) process.stderr.write(`[fishcategory-mcp] ${parts.join(' ')}\n`);
}

function send(payload) {
  process.stdout.write(`${JSON.stringify(payload)}\n`);
}

/** Minimal YAML front-matter reader for SKILL.md (name/description only). */
function readSkillDefinition(markdown) {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/u.exec(markdown);
  if (!match) return { name: 'evidence-adjudication', description: '', body: markdown };
  const front = match[1];
  const body = match[2];
  const read = (key) => {
    const line = new RegExp(`^${key}:\\s*(.+)$`, 'mu').exec(front);
    if (!line) return '';
    return line[1].trim().replace(/^["']|["']$/gu, '');
  };
  return {
    name: read('name') || 'evidence-adjudication',
    description: read('description'),
    body,
  };
}

function loadSkill() {
  try {
    const path = fileURLToPath(new URL('../skills/evidence-adjudication/SKILL.md', import.meta.url));
    return readSkillDefinition(readFileSync(path, 'utf8'));
  } catch (err) {
    log('skill load failed:', err.message);
    return { name: 'evidence-adjudication', description: '', body: '' };
  }
}

const SKILL = loadSkill();

const HANDLERS = {
  initialize(params) {
    const requested = params && params.protocolVersion;
    log('initialize from', params && params.clientInfo ? params.clientInfo.name : 'unknown', 'requested', requested);
    return {
      protocolVersion: PROTOCOL_VERSION,
      capabilities: { tools: { listChanged: false }, prompts: { listChanged: false } },
      serverInfo: SERVER_INFO,
    };
  },

  ping() {
    return {};
  },

  'tools/list'() {
    return { tools: listTools() };
  },

  async 'tools/call'(params) {
    const name = params && params.name;
    if (!name) throw Object.assign(new Error('tools/call requires a tool name'), { rpcCode: RPC.INVALID_PARAMS });
    const outcome = await callTool(name, params.arguments, {});
    const payload = {
      content: [{ type: 'text', text: outcome.text }],
    };
    if (outcome.isError) payload.isError = true;
    return payload;
  },

  'prompts/list'() {
    if (!SKILL.body) return { prompts: [] };
    return {
      prompts: [
        {
          name: SKILL.name,
          description: SKILL.description || 'Evidence adjudication workflow for before/after research data.',
        },
      ],
    };
  },

  'prompts/get'(params) {
    const name = params && params.name;
    if (name && name !== SKILL.name) {
      throw Object.assign(new Error(`Unknown prompt: ${name}`), { rpcCode: RPC.INVALID_PARAMS });
    }
    return {
      description: SKILL.description || 'Evidence adjudication workflow',
      messages: [{ role: 'user', content: { type: 'text', text: SKILL.body } }],
    };
  },
};

async function dispatch(message) {
  const { id, method, params } = message;

  if (!method || typeof method !== 'string') {
    return error(id ?? null, RPC.INVALID_REQUEST, 'Missing method');
  }

  // Notifications (no id) never receive a response.
  if (isNotification(message)) {
    log('notification', method);
    return null;
  }

  const handler = HANDLERS[method];
  if (!handler) {
    return error(id, RPC.METHOD_NOT_FOUND, `Method not found: ${method}`);
  }

  try {
    const payload = await handler(params);
    return result(id, payload);
  } catch (err) {
    const code = err && err.rpcCode ? err.rpcCode : RPC.INTERNAL_ERROR;
    log('handler error', method, err && err.message);
    return error(id, code, err && err.message ? err.message : 'Internal error');
  }
}

const reader = createLineReader((line) => {
  let message;
  try {
    message = JSON.parse(line);
  } catch {
    send(error(null, RPC.PARSE_ERROR, 'Parse error'));
    return;
  }

  if (Array.isArray(message)) {
    // Batched requests are not part of MCP stdio, but reject them clearly.
    send(error(null, RPC.INVALID_REQUEST, 'Batch requests are not supported'));
    return;
  }

  dispatch(message).then((response) => {
    if (response) send(response);
  });
});

process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => reader.push(chunk));
process.stdin.on('end', () => {
  reader.flush();
  log('stdin closed, exiting');
});

process.on('uncaughtException', (err) => {
  process.stderr.write(`[fishcategory-mcp] uncaught: ${err && err.stack ? err.stack : err}\n`);
  process.exit(1);
});

log('ready', `tools=${TOOL_NAMES.length}`, `root=${process.env.FISHCATEGORY_ROOT || process.cwd()}`);
