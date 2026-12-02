# 变更日志

每个版本相对上一版的改动。条目由 `git diff` 生成：

- `+N / -M` 是增删行数
- 文件前缀 `A` 新增、`M` 修改、`D` 删除

完整的版本索引与对应发布包见 [VERSIONS.md](VERSIONS.md)，架构说明见 [ARCHITECTURE.md](ARCHITECTURE.md)。

## v0.10.0 — 2026-12-02

**新增 MCP 适配器**：任何支持 Model Context Protocol 的客户端都能直接调用这 7 个工具。

- 新增 `mcp/`：stdio 服务、工具映射、资源分页、参数补全、请求取消
- 新增 `ARCHITECTURE.md`，说明「一份核心 + 两个适配器」
- 新增 GitHub Actions，覆盖 ubuntu/windows × Node 20/22/24，共 6 组
- 工具描述抽到 `TOOL_DESCRIPTIONS`，AGH 与 MCP 共用，杜绝两边措辞漂移
- 端到端断言 39 项

`16 files changed, 1903 insertions(+), 16 deletions(-)`
- 新增 13 个：`.github/workflows/ci.yml`、`.gitignore`、`ARCHITECTURE.md`、`CHANGELOG.md`、`LICENSE`、`VERSIONS.md` 等
- 修改 3 个：`README.md`、`package.json`、`plugin/index.mjs`

## v0.9.22 — 2026-10-13

`2 files changed, 3 insertions(+), 2 deletions(-)`
- 修改 2 个：`package.json`、`plugin/tools/save_verdict.mjs`

## v0.9.21 — 2026-10-13

`7 files changed, 176 insertions(+), 58 deletions(-)`
- 修改 7 个：`package.json`、`plugin/client/index.js`、`plugin/lib/csv.mjs`、`plugin/lib/exclusions.mjs`、`plugin/tools/normalize_controlled_prepost.mjs`、`plugin/tools/normalize_independent_csv.mjs` 等

## v0.9.20 — 2026-10-13

`8 files changed, 96 insertions(+), 53 deletions(-)`
- 修改 8 个：`package.json`、`plugin/lib/csv.mjs`、`plugin/lib/exclusions.mjs`、`plugin/lib/workspace.mjs`、`plugin/tools/normalize_controlled_prepost.mjs`、`plugin/tools/normalize_independent_csv.mjs` 等

## v0.9.19 — 2026-10-13

`4 files changed, 53 insertions(+), 8 deletions(-)`
- 修改 4 个：`dashboard/dashboard.css`、`dashboard/dashboard.js`、`dashboard/index.html`、`package.json`

## v0.9.18 — 2026-10-13

`2 files changed, 20 insertions(+), 1 deletion(-)`
- 修改 2 个：`dashboard/dashboard.css`、`package.json`

## v0.9.17 — 2026-10-13

`2 files changed, 90 insertions(+), 1 deletion(-)`
- 修改 2 个：`dashboard/dashboard.css`、`package.json`

## v0.9.16 — 2026-10-13

`10 files changed, 300 insertions(+), 119 deletions(-)`
- 修改 10 个：`docs/file-access.md`、`package.json`、`plugin/lib/exclusions.mjs`、`plugin/lib/workspace.mjs`、`plugin/tools/normalize_controlled_prepost.mjs`、`plugin/tools/normalize_independent_csv.mjs` 等

## v0.9.15 — 2026-10-13

`5 files changed, 223 insertions(+), 14 deletions(-)`
- 新增 1 个：`scripts/check-contract-drift.mjs`
- 修改 4 个：`docs/contract-map.md`、`docs/rule-register.json`、`package.json`、`schemas/analysis-result.schema.json`

## v0.9.14 — 2026-10-13

`9 files changed, 117 insertions(+), 35 deletions(-)`
- 新增 1 个：`docs/file-access.md`
- 修改 8 个：`package.json`、`plugin/index.mjs`、`plugin/lib/workspace.mjs`、`plugin/tools/normalize_controlled_prepost.mjs`、`plugin/tools/normalize_independent_csv.mjs`、`plugin/tools/profile_data.mjs` 等

## v0.9.13 — 2026-10-12

`5 files changed, 127 insertions(+), 34 deletions(-)`
- 修改 5 个：`dashboard/dashboard.css`、`dashboard/dashboard.js`、`dashboard/index.html`、`package.json`、`plugin/index.mjs`

## v0.9.12 — 2026-10-12

`2 files changed, 57 insertions(+), 7 deletions(-)`
- 修改 2 个：`package.json`、`plugin/index.mjs`

## v0.9.11 — 2026-10-12

`6 files changed, 98 insertions(+), 7 deletions(-)`
- 修改 6 个：`dashboard/dashboard.css`、`dashboard/dashboard.js`、`dashboard/index.html`、`package.json`、`plugin/client/index.js`、`plugin/client/styles.css`

## v0.9.10 — 2026-10-12

`10 files changed, 1789 insertions(+), 704 deletions(-)`
- 新增 1 个：`docs/contract-map.md`
- 修改 9 个：`DEPLOY-AGH.md`、`README.md`、`docs/rule-register.json`、`package.json`、`schemas/analysis-request.schema.json`、`schemas/analysis-result.schema.json` 等

## v0.9.9 — 2026-10-12

`4 files changed, 52 insertions(+), 23 deletions(-)`
- 修改 4 个：`README.md`、`package.json`、`plugin/client/index.js`、`plugin/client/styles.css`

## v0.9.8 — 2026-10-12

`12 files changed, 102 insertions(+), 29 deletions(-)`
- 修改 12 个：`README.md`、`docs/statistical-policy.md`、`package.json`、`plugin/lib/csv.mjs`、`plugin/lib/exclusions.mjs`、`plugin/lib/workspace.mjs` 等

## v0.9.7 — 2026-10-12

`17 files changed, 373 insertions(+), 144 deletions(-)`
- 修改 17 个：`README.md`、`dashboard/dashboard.js`、`docs/rule-register.json`、`docs/statistical-policy.md`、`package.json`、`plugin/index.mjs` 等

## v0.9.6 — 2026-10-12

`6 files changed, 134 insertions(+), 33 deletions(-)`
- 修改 6 个：`README.md`、`docs/statistical-policy.md`、`package.json`、`plugin/client/index.js`、`plugin/client/styles.css`、`skills/evidence-adjudication/SKILL.md`

## v0.9.5 — 2026-10-12

`3 files changed, 136 insertions(+), 2 deletions(-)`
- 修改 3 个：`dashboard/dashboard.css`、`dashboard/dashboard.js`、`package.json`

## v0.9.4 — 2026-10-12

`3 files changed, 121 insertions(+), 11 deletions(-)`
- 修改 3 个：`dashboard/dashboard.css`、`dashboard/dashboard.js`、`package.json`

## v0.9.3 — 2026-10-12

`20 files changed, 606 insertions(+), 99 deletions(-)`
- 修改 20 个：`README.md`、`dashboard/dashboard.css`、`dashboard/dashboard.js`、`docs/statistical-policy.md`、`evals/run_numerical_evals.py`、`package.json` 等

## v0.9.2 — 2026-10-11

`3 files changed, 17 insertions(+), 9 deletions(-)`
- 修改 3 个：`README.md`、`package.json`、`plugin/client/index.js`

## v0.9.1 — 2026-10-11

`2 files changed, 2 insertions(+), 2 deletions(-)`
- 修改 2 个：`package.json`、`plugin/index.mjs`

## v0.9.0 — 2026-10-11

`10 files changed, 1164 insertions(+), 517 deletions(-)`
- 新增 4 个：`dashboard/dashboard.css`、`dashboard/dashboard.js`、`dashboard/index.html`、`scripts/dashboard-server.mjs`
- 修改 6 个：`README.md`、`package.json`、`plugin/agnes.client.json`、`plugin/client/index.js`、`plugin/client/styles.css`、`plugin/index.mjs`

## v0.8.0 — 2026-10-11

`5 files changed, 46 insertions(+), 12 deletions(-)`
- 修改 5 个：`README.md`、`package.json`、`plugin/index.mjs`、`plugin/tools/list_recent_runs.mjs`、`skills/evidence-adjudication/SKILL.md`

## v0.7.0 — 2026-10-11

`24 files changed, 1128 insertions(+), 109 deletions(-)`
- 新增 2 个：`plugin/tools/normalize_controlled_prepost.mjs`、`plugin/tools/normalize_independent_csv.mjs`
- 修改 22 个：`docs/statistical-policy.md`、`package.json`、`plugin/client/index.js`、`plugin/client/styles.css`、`plugin/index.mjs`、`plugin/lib/analysis-result.mjs` 等

## v0.6.0 — 2026-10-11

`19 files changed, 882 insertions(+), 29 deletions(-)`
- 新增 2 个：`evals/run_numerical_evals.py`、`scripts/statistics_support.py`
- 修改 17 个：`README.md`、`docs/rule-register.json`、`docs/statistical-policy.md`、`evals/README.md`、`package.json`、`plugin/client/index.js` 等

## v0.5.1 — 2026-10-11

`6 files changed, 54 insertions(+), 258 deletions(-)`
- 新增 1 个：`examples/independent_two_groups.csv`
- 修改 5 个：`DEPLOY-AGH.md`、`README.md`、`package.json`、`skills/evidence-adjudication/SKILL.md`、`workflow/README.md`

## v0.5.0 — 2026-10-13

`18 files changed, 371 insertions(+), 35 deletions(-)`
- 新增 1 个：`plugin/tools/list_recent_runs.mjs`
- 修改 17 个：`DEPLOY-AGH.md`、`README.md`、`docs/statistical-policy.md`、`package.json`、`plugin/client/index.js`、`plugin/index.mjs` 等

## v0.4.0 — 2026-10-13

`12 files changed, 743 insertions(+), 96 deletions(-)`
- 新增 2 个：`plugin/lib/exclusions.mjs`、`plugin/lib/provenance.mjs`
- 修改 10 个：`package.json`、`plugin/client/index.js`、`plugin/index.mjs`、`plugin/lib/analysis-result.mjs`、`plugin/services/adjudication.mjs`、`plugin/tools/run_stats.mjs` 等

## v0.3.3 — 2026-10-13

`7 files changed, 225 insertions(+), 17 deletions(-)`
- 新增 1 个：`plugin/lib/analysis-result.mjs`
- 修改 6 个：`package.json`、`plugin/client/index.js`、`plugin/lib/workspace.mjs`、`plugin/tools/run_stats.mjs`、`plugin/tools/save_verdict.mjs`、`scripts/run_stats_portable.py`

## v0.3.2 — 2026-10-13

`10 files changed, 740 insertions(+), 144 deletions(-)`
- 修改 10 个：`DEPLOY-AGH.md`、`README.md`、`package.json`、`plugin/agnes.client.json`、`plugin/client/index.js`、`plugin/client/styles.css` 等

## v0.3.1 — 2026-10-10

`13 files changed, 743 insertions(+), 116 deletions(-)`
- 新增 2 个：`DEPLOY-AGH.md`、`scripts/run_stats_portable.py`
- 修改 10 个：`README.md`、`package.json`、`plugin/client/index.js`、`plugin/index.mjs`、`plugin/lib/workspace.mjs`、`plugin/tools/profile_data.mjs` 等
- 删除 1 个：`"\344\275\277\347\224\250\350\257\264\346\230\216.md"`

## v0.3.0 — 2026-10-09

`54 files changed, 2483 insertions(+), 2420 deletions(-)`
- 新增 33 个：`docs/demo-script.md`、`docs/rule-register.json`、`docs/statistical-policy.md`、`evals/README.md`、`evals/cases.json`、`examples/clear-improvement.csv` 等
- 修改 1 个：`README.md`
- 删除 20 个：`.agh/skills/evidence-arbiter/SKILL.md`、`SKILL-HANDOFF.md`、`plugins/evidence-arbiter/index.mjs`、`plugins/evidence-arbiter/lib/stats.mjs`、`plugins/evidence-arbiter/lib/tools.mjs`、`plugins/evidence-arbiter/lib/typebox.mjs` 等

## v0.1.0 — 2026-10-01

`21 files changed, 2445 insertions(+)`
- 新增 21 个：`.agh/skills/evidence-arbiter/SKILL.md`、`README.md`、`SKILL-HANDOFF.md`、`plugins/evidence-arbiter/index.mjs`、`plugins/evidence-arbiter/lib/stats.mjs`、`plugins/evidence-arbiter/lib/tools.mjs` 等
