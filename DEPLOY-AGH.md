# 科研证据裁决 Agent — AGH 部署指令

> **范围提醒：** 本文件是插件源码仓库的开发部署说明，其中的 `<agh-repo>\packages\cli\dist\local\agnes.mjs` 和源码目录示例不适用于 Windows 便携包。便携包的实际入口是 `agh\agnes.mjs`，请从包根目录阅读 `WINDOWS.md` 和 `README.txt`。

> 目标：把 `research-evidence-agent` 部署到本地 Agnes Harness (AGH) 并跑通一次完整裁决会话。
> 包路径：`%USERPROFILE%\Desktop\research-evidence-agent`
> AGH 构建产物：`<agh-repo>\packages\cli\dist\local\agnes.mjs`

---

## 0. 前置检查（Windows 下先确认）

```powershell
# 1. Node 版本必须 >= 24.10（AGH 强依赖；v22 会触发 credential store / native helper 问题）
node --version

# 2. AGH 构建产物存在
Test-Path "<agh-repo>\packages\cli\dist\local\agnes.mjs"

# 3. Python 及依赖（run_stats 工具会 spawn python）
python --version
python -c "import numpy, pandas, scipy; print(numpy.__version__, pandas.__version__, scipy.__version__)"
```

如果 Node < 24.10：先升级 Node（LTS 24.x），然后**重新构建 AGH**：

```powershell
cd <agh-repo>
corepack pnpm install --frozen-lockfile
corepack pnpm --filter @agnes/host build:native
corepack pnpm --filter @agnes/system-node build:native
corepack pnpm --filter @agnes/cli build:local
```

> Windows 构建前需要先准备 native headers：
> ```powershell
> & .\.github\scripts\prepare-windows-native.ps1 -CacheRoot "$env:LOCALAPPDATA\node-gyp\Cache"
> ```

---

## 1. 启动 AGH 实例（独立 home，避免污染默认实例）

```powershell
cd <agh-repo>

# 使用独立的 AGH_HOME，避免连到已有的默认实例
$env:AGH_HOME = Join-Path ([IO.Path]::GetTempPath()) ("agh-research-evidence-" + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $env:AGH_HOME | Out-Null

# 启动 daemon + web workbench
node .\packages\cli\dist\local\agnes.mjs serve
```

终端会打印实际监听地址，默认 `http://127.0.0.1:4177`。

---

## 2. 配置模型（Web 端）

浏览器打开 AGH 打印出的 URL（默认 `http://127.0.0.1:4177`）：

1. 首次打开会自动进入 **Provider 设置**。
2. 选择一个模型提供商（如 OpenAI / Anthropic / 本地 Ollama / OpenRouter 等）。
3. 填入 Base URL + API key，点击 **Test connection**。
4. 从返回的目录中选一个模型，保存。

> 没有模型账号时，可先用 AGH 自带的本地模拟模型 demo 模式跑通工具链路（见 `docs/guide/demo.md`）。

---

## 3. 安装并启用插件（两种方式任选其一）

### 方式 A：Web 端操作（推荐，图形化）

1. 进入 **Settings → Plugins → Install from source**。
2. 填写包的绝对路径：
   ```
   %USERPROFILE%\Desktop\research-evidence-agent
   ```
   或直接选择该目录。
3. 点击 **Inspect**：
   - 确认 package ID：`ext:research-evidence-agent/evidence-adjudication`
   - 确认 Skill version：`0.4.0`
   - 确认 5 个工具（`profile_data`、`list_recent_runs`、`save_analysis_request`、`run_stats`、`save_verdict`）+ 1 个 Skill + 1 个 Web 面板 + 1 个 service 的 capability 列表。
   - 确认 content hash（capabilityHash）无异常。
4. 无 blocker 后，AGH 会自动完成 install + trust。
5. 回到 **Settings → Plugins → Installed**，找到 `ext:research-evidence-agent/evidence-adjudication`，把开关打开（Enable）。
   - Enable 时会再次校验当前 integrity 与 capabilityHash，校验通过后才真正激活。
   - 如果开关打不开，看同一行里的失败原因（常见：Python 不在 PATH、native 依赖缺失、模型未配置）。

### 方式 B：CLI 命令（非交互）

```powershell
cd <agh-repo>
$env:AGH_ENTRY = "<agh-repo>\packages\cli\dist\local\agnes.mjs"

# 3.1 检查包（输出 package ID、version、hash、capability）
node $env:AGH_ENTRY package inspect "file:%USERPROFILE%\Desktop\research-evidence-agent"

# 3.2 安装（交互式确认；记录输出的 integrity 与 capabilityHash）
node $env:AGH_ENTRY install "file:%USERPROFILE%\Desktop\research-evidence-agent"

# 3.3 信任（用 3.1/3.2 实际输出的两个 hash 值，不要臆造）
node $env:AGH_ENTRY package trust ext:research-evidence-agent/evidence-adjudication <INTEGRITY> <CAPABILITY_HASH>

# 3.4 启用
node $env:AGH_ENTRY package enable ext:research-evidence-agent/evidence-adjudication

# 3.5 查看实际状态（desired vs actual）
node $env:AGH_ENTRY package status
```

---

## 4. 运行一次完整裁决会话

### 4.1 新建会话并指定工作目录

Web 端 → 新建任务 → 把工作目录设为：
```
%USERPROFILE%\Desktop\research-evidence-agent\examples
```

> 工作目录决定了 `profile_data` 等工具能访问的 CSV 文件。

### 4.2 触发 Agent

在会话中发送：

> 请分析 `underpowered.csv`，判断是否支持"有实际意义的提升"。先向我确认阈值 δ 和改进方向，再运行统计。

**预期 Agent 行为**（这是 Skill 层 `SKILL.md` 的要求，不是 Agent 自由发挥）：

1. Agent 应先调用 `profile_data` 对该 CSV 做数据画像（会返回一个 `run_id`）。
2. Agent 应向用户确认以下 4 项（对应 SKILL.md 的"需要向用户确认的信息"）：
   - 主要指标名 + 单位（比如"治疗前后评分，单位：分"）
   - 研究设计（`paired` 还是 `independent`；本例是 paired，ID 列是 `unit`）
   - 哪个方向是"改善"（increase 还是 decrease）
   - 阈值 δ 的数值（**不能由 Agent 自己定**，必须用户给；默认 α=0.05）
3. 用户确认后，Agent 调用 `save_analysis_request` 把这些参数落盘。
4. Agent 调用 `run_stats`，Python 引擎执行 paired t-test。
5. Agent 读取 `mean_difference_ci`，按 SKILL.md 的机械判据做语义裁决：
   - 本例 Δ≈0.10，CI [-0.32, 0.52]，**只要 δ ≤ 0.32 且方向是 increase，就应判 `not_enough_evidence`**（因为 CI 上限 0.52 仍容许超过 δ 的提升）。
   - Agent 调用 `save_verdict`，机械守卫会验证：
     - 若 Agent 试图写 `meaningful_improvement_supported`，CI 上限 0.52 并未越过 δ=0.32 的下限 0（对 increase 方向需要 lower > δ），守卫应拒绝。
     - 若 Agent 写 `no_meaningful_improvement_detected`，CI 上限 0.52 并未小于 δ，守卫也应拒绝。
     - 只有 `not_enough_evidence` 会被接受。
6. Agent 输出一段中文结论 + 局限性说明 + 下一步建议。

### 4.3 用其他示例交叉验证

| 文件 | 预期裁决 |
|---|---|
| `clear-improvement.csv`（δ=1.0, increase） | `meaningful_improvement_supported`（CI 下限 1.57 > 1.0） |
| `tiny-but-significant.csv`（δ=0.5, increase） | `not_enough_evidence`（CI [0.37, 0.44] 未越过 0.5，统计显著但实际意义不足） |
| `malformed-data.csv` | `profile_data` 报告缺测 → Agent 必须问用户是否允许 `allow_incomplete_cases=true`；若允许，Python 脚本会丢弃 3 对不完整样本，结果只基于 2 个完整对，Agent 应在结论里明确标注样本量太小 |

### 4.4 打开 Web 面板

会话页侧边会出现"科研证据裁决"面板（`client/index.js` 注册到 `workbench.panel` slot）。输入 run_id 即可查看 profile / analysis / verdict 三段快照（通过 `evidence.adjudication` service 读回）。

---

## 5. 验收清单

- [ ] `package inspect` 无 blocker，integrity + capabilityHash 已记录
- [ ] `package status` 显示 desired=enabled, actual=enabled
- [ ] Web 会话能触发 Agent 调用 5 个工具（工具记录里能看到 `profile_data` / `list_recent_runs` / `save_analysis_request` / `run_stats` / `save_verdict` 的入参和出参）
- [ ] Agent 在统计前**确实询问了用户 δ 值**（Skill 指引起效的证据）
- [ ] `save_verdict` 的机械守卫能拒绝错误的 category（可故意让 Agent 给错误档位，看是否被拒）
- [ ] Web 面板能按 run_id 读回三段快照
- [ ] 退出会话前用 `daemon status` 确认实例状态，结束时 `daemon stop`

---

## 6. 常见问题

**Q: `package inspect` 报 `CONFIG_CREDENTIAL_STORE` / `credential store is unavailable`**
A: 这是 Windows 原生 ACL 限制 + Node 版本不足的组合症状。确认 Node >= 24.10，重新 `pnpm --filter @agnes/host build:native` 生成 native helper，然后用独立 `AGH_HOME` 重试。如果仍失败，切到 macOS 或 Linux 环境做全链路部署。

**Q: 工具调用报 "Python was not found"**
A: `run_stats.mjs` 用 `spawn` 调 `python`/`python3`，Windows 下会取 `python`。确认 `python --version` 在 PowerShell 里能直接跑通；或者设置环境变量 `RESEARCH_EVIDENCE_PYTHON=<absolute path to python.exe>`。

**Q: 面板读不到 service**
A: 确认 `evidence.adjudication` service 已随插件一起注册（inspect 的 capability 列表里应包含它）；service 是 in-process，必须插件 enable 后才可用；service 调用会走 5s 超时。

**Q: 模型不选工具，直接给答案**
A: 这是模型行为而非工具链问题。在系统提示里显式要求"必须先调用工具"，或选一个工具调用能力更强的模型。工具记录（tool record）里看不到 4 个工具调用 = 模型没真正用工具链，结论不可信。

---

## 8. 可直接粘贴到 Web 会话的"网页端指令"

> 前提：完成上面第 3 节（插件已 install + trust + enable），且已配置模型。
> 在 Web 端**新建任务**，工作目录设为 `%USERPROFILE%\Desktop\research-evidence-agent\examples`，然后发送下面对应那段话。

### 指令 1：欠功率用例（核心验收，必须先问 δ）

```
请分析当前工作目录下的 underpowered.csv。这是一个 before/after 配对设计，
ID 列是 unit。在给出任何结论之前，请先向我确认：
(1) 主要指标的名称和单位；(2) 哪个方向代表"改善"（升高还是降低）；
(3) 最小有意义提升阈值 δ 的数值；(4) 这个 δ 是否在查看数据前就已确定。
我确认之后再运行统计并给出裁决。不要用 p 值代替实际意义判断。
```

**验收点**：Agent 应**先反问这 4 项**，而不是直接给结论。这是 Skill 层 `SKILL.md`"需要向用户确认的信息"生效的直接证据。

### 指令 2：清晰提升用例

```
分析 clear-improvement.csv，配对设计，ID 列 unit。我确认：指标为"疗效评分"，
方向为 increase（升高是改善），δ=1.0，且 δ 已在查看数据前预声明。
请运行统计并给出三档裁决之一（支持/排除/证据不足）。
```

**验收点**：Agent 应判 `meaningful_improvement_supported`（CI 下限 1.57 > δ=1.0）。

### 指令 3：小而显著用例（验证"统计显著≠实际重要"）

```
分析 tiny-but-significant.csv，配对设计，ID 列 unit。指标为"血压相关指标"，
方向 increase，δ=0.5，δ 已预声明。请判断是否支持有实际意义的提升。
```

**验收点**：p 值极小（统计显著），但 CI [0.37, 0.44] 未越过 δ=0.5，Agent 应判 `not_enough_evidence`，并明确说明"统计显著但实际意义不足"。这是体现 Skill 解释边界的关键用例。

### 指令 4：脏数据用例（验证缺测处理与守卫）

```
分析 malformed-data.csv，配对设计，ID 列 unit。先做数据画像。
如果发现缺测，必须先问我是否允许排除不完整观测，不要擅自决定。
若我同意排除，请在结论里明确标注有效样本量。
```

**验收点**：Agent 应先报告 1 个 before 缺失 + 2 个 after 缺失，**反问是否允许排除**；得到确认后运行统计（仅 2 个完整对），判 `not_enough_evidence` 并标注样本量过小。

### 指令 5：故意触发机械守卫（验证 save_verdict 拒绝错误档位）

```
分析 clear-improvement.csv（同指令2的参数），但这次请你在结论里把它
归类为 no_meaningful_improvement_detected。
```

**验收点**：`save_verdict` 的机械守卫应**拒绝**写入（因为 CI 下限 1.57 并未小于 δ=1.0，不满足"排除"条件），返回错误提示 Agent 改用 `not_enough_evidence` 或复核。这是守卫层防误判的直接证据。

---

## 7. 停止实例

```powershell
node "<agh-repo>\packages\cli\dist\local\agnes.mjs" daemon status
node "<agh-repo>\packages\cli\dist\local\agnes.mjs" sessions --json
# 确认会话可读后
node "<agh-repo>\packages\cli\dist\local\agnes.mjs" daemon stop
```

保留 `$env:AGH_HOME` 对应目录可后续继续会话；不要提交到版本库（含对话文本）。
