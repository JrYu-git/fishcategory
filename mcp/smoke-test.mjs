#!/usr/bin/env node
/**
 * End-to-end smoke test for the MCP adapter.
 *
 * Drives mcp/server.mjs over stdio exactly like an external client would:
 * initialize -> tools/list -> prompts/list -> profile_data -> save_analysis_request
 * -> run_stats -> save_verdict, then checks protocol negotiation, the mandatory
 * workspace root, and refusal of path escapes.
 *
 * Exit code 0 means every assertion passed.
 */

import { spawn, execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { mkdtemp, cp, readdir, rm, writeFile, symlink, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { promisify } from 'node:util';
import { randomUUID } from 'node:crypto';
import path from 'node:path';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '..');
const SERVER = path.join(HERE, 'server.mjs');
const PYTHON = process.env.RESEARCH_EVIDENCE_PYTHON || (process.platform === 'win32' ? 'python' : 'python3');
const STATS_SCRIPT = path.join(REPO, 'scripts', 'run_stats_portable.py');
const execFileAsync = promisify(execFile);

const results = [];
function check(name, ok, detail = '') {
  results.push({ name, ok, detail });
  process.stdout.write(`  [${ok ? 'PASS' : 'FAIL'}] ${name}${detail ? ` — ${detail}` : ''}\n`);
}

function skip(name, reason) {
  results.push({ name, ok: true, detail: `SKIP: ${reason}` });
  process.stdout.write(`  [SKIP] ${name} — ${reason}\n`);
}

class Client {
  constructor(child) {
    this.child = child;
    this.nextId = 1;
    this.pending = new Map();
    this.buffer = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      this.buffer += chunk;
      let index;
      while ((index = this.buffer.indexOf('\n')) >= 0) {
        const line = this.buffer.slice(0, index).trim();
        this.buffer = this.buffer.slice(index + 1);
        if (!line) continue;
        let message;
        try {
          message = JSON.parse(line);
        } catch {
          process.stderr.write(`non-JSON output: ${line}\n`);
          continue;
        }
        const resolver = this.pending.get(message.id);
        if (resolver) {
          this.pending.delete(message.id);
          resolver(message);
        }
      }
    });
  }

  request(method, params) {
    const id = this.nextId++;
    const payload = { jsonrpc: '2.0', id, method };
    if (params !== undefined) payload.params = params;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`timeout waiting for ${method}`));
      }, 60_000);
      this.pending.set(id, (message) => {
        clearTimeout(timer);
        resolve(message);
      });
      this.child.stdin.write(`${JSON.stringify(payload)}\n`);
    });
  }

  notify(method, params) {
    const payload = { jsonrpc: '2.0', method };
    if (params !== undefined) payload.params = params;
    this.child.stdin.write(`${JSON.stringify(payload)}\n`);
  }
}

function parseToolPayload(response) {
  const text = response?.result?.content?.[0]?.text ?? '';
  try {
    return { data: JSON.parse(text), isError: response?.result?.isError === true, text };
  } catch {
    return { data: null, isError: response?.result?.isError === true, text };
  }
}

function startServer(env) {
  return spawn(process.execPath, [SERVER], {
    cwd: REPO,
    stdio: ['pipe', 'pipe', 'pipe'],
    env: {
      ...process.env,
      RESEARCH_EVIDENCE_PYTHON: PYTHON,
      RESEARCH_EVIDENCE_STATS_SCRIPT: STATS_SCRIPT,
      PYTHONDONTWRITEBYTECODE: '1',
      ...env,
    },
  });
}

/** The server must refuse to start without an explicit workspace root. */
async function checkStartupGuard() {
  process.stdout.write('\n0. 启动守卫\n');
  const child = await new Promise((resolve) => {
    const proc = startServer({ FISHCATEGORY_ROOT: '' });
    let stderr = '';
    proc.stderr.setEncoding('utf8');
    proc.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    proc.on('exit', (code) => resolve({ code, stderr }));
    setTimeout(() => {
      proc.kill();
      resolve({ code: null, stderr });
    }, 10_000);
  });
  check('缺少 FISHCATEGORY_ROOT 时拒绝启动', child.code === 1, `退出码 ${child.code}`);
  check('拒绝时给出配置提示', /FISHCATEGORY_ROOT/.test(child.stderr));
}

/** The frame reader must reject an oversized line instead of buffering it. */
async function checkOversizedFrame() {
  process.stdout.write('\n0b. 资源限制\n');
  const { createLineReader, MAX_FRAME_BYTES } = await import('./protocol.mjs');
  let overflowed = false;
  const received = [];
  const reader = createLineReader((line) => received.push(line), {
    onOverflow: () => {
      overflowed = true;
    },
  });
  // Feed one oversized fragment, then a normal frame that must still be handled.
  reader.push(`{"x":"${'a'.repeat(MAX_FRAME_BYTES + 1024)}`);
  reader.push('}\n');
  reader.push('{"jsonrpc":"2.0","id":9,"method":"ping"}\n');
  check('超大帧触发溢出处理', overflowed);
  check('溢出后恢复解析后续帧', received.length === 1 && received[0].includes('"ping"'), `收到 ${received.length} 帧`);
}

async function main() {
  await checkStartupGuard();
  await checkOversizedFrame();

  const workspace = await mkdtemp(path.join(tmpdir(), 'fishcategory-mcp-'));
  await cp(path.join(REPO, 'examples'), path.join(workspace, 'examples'), { recursive: true });

  const child = startServer({ FISHCATEGORY_ROOT: workspace });
  let stderr = '';
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk) => {
    stderr += chunk;
  });

  const client = new Client(child);

  try {
    process.stdout.write('\n1. 协议握手与工具清单\n');
    const init = await client.request('initialize', {
      protocolVersion: '2024-11-05',
      capabilities: {},
      clientInfo: { name: 'smoke-test', version: '0.0.1' },
    });
    check('initialize 返回 protocolVersion', init.result?.protocolVersion === '2024-11-05', init.result?.protocolVersion);
    check('initialize 声明 tools 能力', Boolean(init.result?.capabilities?.tools));
    check('initialize 声明 resources 能力', Boolean(init.result?.capabilities?.resources));
    const instructions = init.result?.serverInfo?.instructions ?? '';
    check('serverInfo 携带工作流指令', instructions.includes('profile_data') && instructions.includes('save_verdict'));
    client.notify('notifications/initialized');

    const newer = await client.request('initialize', { protocolVersion: '2025-06-18', capabilities: {} });
    check('客户端请求新版本时回显', newer.result?.protocolVersion === '2025-06-18', newer.result?.protocolVersion);

    const bogus = await client.request('initialize', { protocolVersion: '1999-01-01', capabilities: {} });
    check('未知版本回落到基线版本', bogus.result?.protocolVersion === '2024-11-05', bogus.result?.protocolVersion);

    const list = await client.request('tools/list');
    const tools = list.result?.tools ?? [];
    check('tools/list 返回 7 个工具', tools.length === 7, `实际 ${tools.length}`);
    const expected = [
      'profile_data',
      'normalize_independent_csv',
      'normalize_controlled_prepost',
      'list_recent_runs',
      'save_analysis_request',
      'run_stats',
      'save_verdict',
    ];
    const gotNames = tools.map((tool) => tool.name);
    check('工具名完全匹配', expected.every((name) => gotNames.includes(name)), gotNames.join(', '));
    const schemasOk = tools.every(
      (tool) => tool.inputSchema && tool.inputSchema.type === 'object' && tool.inputSchema.properties,
    );
    check('每个工具都有 JSON Schema inputSchema', schemasOk);
    const noSymbolLeak = tools.every((tool) => !JSON.stringify(tool.inputSchema).includes('Symbol('));
    check('inputSchema 无 Symbol 残留', noSymbolLeak);
    const descriptionsOk = tools.every((tool) => typeof tool.description === 'string' && tool.description.length > 40);
    check('工具描述非空且来自统一来源', descriptionsOk);

    const prompts = await client.request('prompts/list');
    check('prompts/list 返回技能提示词', (prompts.result?.prompts ?? []).length >= 1);

    process.stdout.write('\n2. 完整分析链路\n');
    const profile = await client.request('tools/call', {
      name: 'profile_data',
      arguments: {
        file_path: 'examples/clear-improvement.csv',
        before_column: 'before',
        after_column: 'after',
        design: 'paired',
        pairing_key: 'unit',
        row_order_confirmed: false,
        data_layout: 'wide',
      },
    });
    const profiled = parseToolPayload(profile);
    const runId = profiled.data?.run_id;
    check('profile_data 成功', !profiled.isError && Boolean(runId), profiled.isError ? profiled.text.slice(0, 160) : runId);
    if (!runId) throw new Error('no run_id, cannot continue');

    const request = await client.request('tools/call', {
      name: 'save_analysis_request',
      arguments: {
        run_id: runId,
        outcome_name: '测试指标',
        outcome_unit: '分',
        meaningful_improvement_threshold: 0.5,
        improvement_direction: 'increase',
        threshold_predeclared: true,
        allow_incomplete_cases: false,
        alpha: 0.05,
        study_suitability: {
          outcome_type: 'continuous',
          experimental_unit: '受试者',
          independent_units_confirmed: true,
          no_unmodeled_clustering_confirmed: true,
          no_additional_repeated_measures_confirmed: true,
        },
        archive_input_snapshot: false,
      },
    });
    const requested = parseToolPayload(request);
    check('save_analysis_request 成功', !requested.isError, requested.isError ? requested.text.slice(0, 160) : 'ok');

    const stats = await client.request('tools/call', { name: 'run_stats', arguments: { run_id: runId } });
    const statsOut = parseToolPayload(stats);
    check('run_stats 成功（Python 子进程）', !statsOut.isError, statsOut.isError ? statsOut.text.slice(0, 200) : 'ok');

    const verdict = await client.request('tools/call', {
      name: 'save_verdict',
      arguments: {
        run_id: runId,
        category: 'meaningful_improvement_supported',
        summary: '改动后指标出现超过实务阈值的提升。',
        reasons: ['配对检验区间下界高于预设阈值'],
        limitations: ['样本量有限'],
        next_step: '扩大样本复核',
      },
    });
    const verdictOut = parseToolPayload(verdict);
    check('save_verdict 成功', !verdictOut.isError, verdictOut.isError ? verdictOut.text.slice(0, 200) : 'ok');

    const workEntries = await readdir(path.join(workspace, 'work')).catch(() => []);
    check('产物落在 work/ 目录', workEntries.length > 0, `${workEntries.length} 个 run 目录`);

    process.stdout.write('\n3. 资源读取\n');
    const resList = await client.request('resources/list');
    const resources = resList.result?.resources ?? [];
    check('resources/list 列出产物', resources.length >= 4, `${resources.length} 个资源`);
    const verdictUri = resources.find((item) => item.uri.endsWith('/verdict.json'))?.uri;
    check('资源列表包含 verdict.json', Boolean(verdictUri), verdictUri || '');
    if (verdictUri) {
      const read = await client.request('resources/read', { uri: verdictUri });
      const text = read.result?.contents?.[0]?.text ?? '';
      check('resources/read 返回裁决内容', text.includes('meaningful_improvement_supported'), text ? text.slice(0, 120) : ('无内容: ' + JSON.stringify(read).slice(0, 160)));
    }
    const templates = await client.request('resources/templates/list');
    check('提供 URI 模板', (templates.result?.resourceTemplates ?? []).length === 1);
    const traversal = await client.request('resources/read', {
      uri: 'fishcategory://runs/../../etc/passwd',
    });
    check('越界资源 URI 被拒绝', Boolean(traversal.error), traversal.error?.message?.slice(0, 80) || '');
    const notFound = await client.request('resources/read', {
      uri: 'fishcategory://runs/00000000-0000-0000-0000-000000000000/verdict.json',
    });
    check('不存在的产物返回错误', Boolean(notFound.error), notFound.error?.message?.slice(0, 80) || '');

    // A symlinked artifact must not be followed outside the run directory.
    const outsideSecret = path.join(workspace, '..', `secret-${Date.now()}.json`);
    await writeFile(outsideSecret, '{"leak":"should-not-be-readable"}', 'utf8');
    const linkPath = path.join(workspace, 'work', `run-${runId}`, 'exclusion-log.json');
    let linked = false;
    try {
      await symlink(outsideSecret, linkPath);
      linked = true;
    } catch {
      linked = false;
    }
    if (linked) {
      const followed = await client.request('resources/read', {
        uri: `fishcategory://runs/${runId}/exclusion-log.json`,
      });
      const leaked = JSON.stringify(followed).includes('should-not-be-readable');
      check('符号链接不被跟随', Boolean(followed.error) && !leaked, followed.error?.message?.slice(0, 80) || '');
      await rm(linkPath, { force: true }).catch(() => {});
    } else {
      skip('符号链接不被跟随', '当前环境无创建符号链接权限');
    }
    await rm(outsideSecret, { force: true }).catch(() => {});

    // A directory junction/symlink standing in for a run directory must also be refused.
    const fakeRunId = '11111111-1111-4111-8111-111111111111';
    const outsideDir = path.join(workspace, '..', `outside-run-${Date.now()}`);
    await mkdir(outsideDir, { recursive: true });
    await writeFile(path.join(outsideDir, 'verdict.json'), '{"leak":"junction"}', 'utf8');
    const junctionPath = path.join(workspace, 'work', `run-${fakeRunId}`);
    let junctionOk = false;
    try {
      if (process.platform === 'win32') {
        await execFileAsync('cmd', ['/c', 'mklink', '/J', junctionPath, outsideDir]);
      } else {
        await symlink(outsideDir, junctionPath, 'dir');
      }
      junctionOk = true;
    } catch {
      junctionOk = false;
    }
    if (junctionOk) {
      const viaJunction = await client.request('resources/read', {
        uri: `fishcategory://runs/${fakeRunId}/verdict.json`,
      });
      const leakedViaJunction = JSON.stringify(viaJunction).includes('junction');
      check('目录联接不被跟随', Boolean(viaJunction.error) && !leakedViaJunction, viaJunction.error?.message?.slice(0, 80) || '');
      if (process.platform === 'win32') {
        await execFileAsync('cmd', ['/c', 'rmdir', junctionPath]).catch(() => {});
      } else {
        await rm(junctionPath, { force: true }).catch(() => {});
      }
    } else {
      skip('目录联接不被跟随', '当前环境无法创建目录联接');
    }
    await rm(outsideDir, { recursive: true, force: true }).catch(() => {});

    process.stdout.write('\n4. 安全边界\n');
    const escaped = await client.request('tools/call', {
      name: 'profile_data',
      arguments: {
        file_path: '../../etc/passwd',
        before_column: 'a',
        after_column: 'b',
        design: 'paired',
        pairing_key: '',
        row_order_confirmed: true,
        data_layout: 'wide',
      },
    });
    const escapedOut = parseToolPayload(escaped);
    check('越界路径被拒绝', escapedOut.isError, escapedOut.isError ? escapedOut.text.slice(0, 100) : '竟然通过了');

    const unknown = await client.request('tools/call', { name: 'no_such_tool', arguments: {} });
    check('未知工具被拒绝', parseToolPayload(unknown).isError);

    const bad = await client.request('some/unknown/method');
    check('未知方法返回 -32601', bad.error?.code === -32601, String(bad.error?.code));
    process.stdout.write('\n5. 分页、补全与取消\n');
    const { listResources } = await import('./resources.mjs');
    const pageWorkspace = await mkdtemp(path.join(tmpdir(), 'fishcategory-page-'));
    for (let n = 0; n < 3; n += 1) {
      const id = randomUUID();
      const dir = path.join(pageWorkspace, 'work', `run-${id}`);
      await mkdir(dir, { recursive: true });
      await writeFile(path.join(dir, 'verdict.json'), '{"k":1}', 'utf8');
      await writeFile(path.join(dir, 'analysis.json'), '{"k":2}', 'utf8');
    }
    const firstPage = await listResources(pageWorkspace, { pageSize: 2 });
    check('分页返回游标', firstPage.resources.length === 2 && Boolean(firstPage.nextCursor), `共 ${firstPage.total} 个`);
    const secondPage = await listResources(pageWorkspace, { pageSize: 2, cursor: firstPage.nextCursor });
    check(
      '游标取到下一页',
      secondPage.resources.length === 2 && secondPage.resources[0].uri !== firstPage.resources[0].uri,
    );
    const lastPage = await listResources(pageWorkspace, { pageSize: 2, cursor: secondPage.nextCursor });
    check('末页不再返回游标', lastPage.resources.length === 2 && !lastPage.nextCursor);
    check('坏游标回退到第一页', (await listResources(pageWorkspace, { pageSize: 2, cursor: 'not-a-cursor' })).resources.length === 2);
    await rm(pageWorkspace, { recursive: true, force: true }).catch(() => {});

    const completeRun = await client.request('completion/complete', {
      ref: { type: 'ref/resource', uri: 'fishcategory://runs/{run_id}/{artifact}' },
      argument: { name: 'run_id', value: runId.slice(0, 4) },
    });
    check('run_id 补全命中', (completeRun.result?.completion?.values ?? []).includes(runId));
    const completeArtifact = await client.request('completion/complete', {
      ref: { type: 'ref/resource', uri: 'fishcategory://runs/{run_id}/{artifact}' },
      argument: { name: 'artifact', value: 'verdict' },
    });
    check('artifact 补全命中', (completeArtifact.result?.completion?.values ?? []).includes('verdict.json'));

    client.notify('notifications/cancelled', { requestId: 987654 });
    const afterCancel = await client.request('ping');
    check('取消未知请求后服务仍可用', Boolean(afterCancel.result));
  } finally {
    child.stdin.end();
    child.kill();
    await rm(workspace, { recursive: true, force: true }).catch(() => {});
  }

  const failed = results.filter((item) => !item.ok);
  process.stdout.write(`\n合计 ${results.length} 项，通过 ${results.length - failed.length} 项，失败 ${failed.length} 项\n`);
  if (stderr && process.env.FISHCATEGORY_MCP_DEBUG === '1') {
    process.stdout.write(`\n--- server stderr ---\n${stderr}\n`);
  }
  if (failed.length) process.exitCode = 1;
}

main().catch((err) => {
  process.stderr.write(`smoke test crashed: ${err && err.stack ? err.stack : err}\n`);
  process.exitCode = 1;
});
