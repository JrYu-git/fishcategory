#!/usr/bin/env node
/**
 * Generate CHANGELOG.md from git tags.
 *
 * Each entry lists what changed versus the previous tag: added / modified /
 * deleted files and line counts. The newest tag is written manually at the top
 * (see MANUAL_ENTRIES) because "what it means" is not derivable from a diff.
 *
 * Usage: node scripts/gen-changelog.mjs
 */

import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';

const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';

/** Hand-written summaries for releases where the intent matters. */
const MANUAL_ENTRIES = {
  'v0.10.0': `**新增 MCP 适配器**：任何支持 Model Context Protocol 的客户端都能直接调用这 7 个工具。

- 新增 \`mcp/\`：stdio 服务、工具映射、资源分页、参数补全、请求取消
- 新增 \`ARCHITECTURE.md\`，说明「一份核心 + 两个适配器」
- 新增 GitHub Actions，覆盖 ubuntu/windows × Node 20/22/24，共 6 组
- 工具描述抽到 \`TOOL_DESCRIPTIONS\`，AGH 与 MCP 共用，杜绝两边措辞漂移
- 端到端断言 39 项`,
};

function git(args) {
  return execFileSync('git', args, { encoding: 'utf8' }).trim();
}

const tags = git(['tag', '--sort=v:refname']).split('\n').filter(Boolean);

const entries = [];
for (let i = 0; i < tags.length; i += 1) {
  const tag = tags[i];
  const prev = i > 0 ? tags[i - 1] : null;
  const date = git(['log', '-1', '--format=%ad', '--date=short', tag]);

  const range = prev ? [`${prev}..${tag}`] : [EMPTY_TREE, tag];
  const shortstat = git(['diff', '--shortstat', ...range]) || '0 files changed';
  const names = git(['diff', '--name-status', ...range]);
  const files = names
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const [status, ...rest] = line.split('\t');
      return { status: status[0], path: rest.join('\t') };
    });

  entries.push({ tag, date, shortstat, files });
}

const lines = [];
lines.push('# 变更日志');
lines.push('');
lines.push('每个版本相对上一版的改动。条目由 `git diff` 生成：');
lines.push('');
lines.push('- `+N / -M` 是增删行数');
lines.push('- 文件前缀 `A` 新增、`M` 修改、`D` 删除');
lines.push('');
lines.push('完整的版本索引与对应发布包见 [VERSIONS.md](VERSIONS.md)，架构说明见 [ARCHITECTURE.md](ARCHITECTURE.md)。');
lines.push('');

for (const entry of [...entries].reverse()) {
  lines.push(`## ${entry.tag} — ${entry.date}`);
  lines.push('');
  const manual = MANUAL_ENTRIES[entry.tag];
  if (manual) {
    lines.push(manual);
    lines.push('');
  }
  const added = entry.files.filter((f) => f.status === 'A');
  const modified = entry.files.filter((f) => f.status === 'M');
  const deleted = entry.files.filter((f) => f.status === 'D');
  lines.push(`\`${entry.shortstat}\``);
  if (added.length) {
    const shown = added.slice(0, 6).map((f) => `\`${f.path}\``).join('、');
    lines.push(`- 新增 ${added.length} 个：${shown}${added.length > 6 ? ' 等' : ''}`);
  }
  if (modified.length) {
    const shown = modified.slice(0, 6).map((f) => `\`${f.path}\``).join('、');
    lines.push(`- 修改 ${modified.length} 个：${shown}${modified.length > 6 ? ' 等' : ''}`);
  }
  if (deleted.length) {
    const shown = deleted.slice(0, 6).map((f) => `\`${f.path}\``).join('、');
    lines.push(`- 删除 ${deleted.length} 个：${shown}${deleted.length > 6 ? ' 等' : ''}`);
  }
  lines.push('');
}

writeFileSync('CHANGELOG.md', `${lines.join('\n').trimEnd()}\n`, 'utf8');
console.log(`wrote CHANGELOG.md with ${entries.length} entries`);
