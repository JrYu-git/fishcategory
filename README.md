# fishcategory

[![CI](https://github.com/JrYu-git/fishcategory/actions/workflows/ci.yml/badge.svg)](https://github.com/JrYu-git/fishcategory/actions/workflows/ci.yml)

实验数据裁决工具——基于 Agnes Harness 平台与 Agnes flash3.0 模型，用于分析变量改变前后实验数据是否改善，并给出优化建议。

本仓库收录该项目从 `v0.1.0` 到 `v0.9.22` 共 34 个版本的完整开发史。项目最初名为 **evidence-arbiter**，`v0.3.0` 起更名为 research-evidence-agent。版本索引见 [VERSIONS.md](VERSIONS.md)。

**已提供 MCP 适配器**：任何支持 Model Context Protocol 的客户端都能直接调用这 7 个工具，接入方式见 [mcp/README.md](mcp/README.md)。架构说明见 [ARCHITECTURE.md](ARCHITECTURE.md)——一份核心实现，两个宿主适配器；逐版改动见 [CHANGELOG.md](CHANGELOG.md)。

> 插件包名仍为 `research-evidence-agent`，其 Agnes 标识 `ext:research-evidence-agent/evidence-adjudication` 保持不变。

---
# 科研证据裁决 Agent

比较配对连续测量、两组或 3–8 组独立连续结局，以及范围受限的两独立组 0/1 二分类结局。Agent 负责澄清研究计划、编排步骤和解释证据；确定性工具负责数据画像、请求保存、统计计算和结论的机械校验。

## 工具

- `profile_data` 只接收 CSV 路径、比较列、设计和配对依据；生成不含原始单元格的输入摘要与数据画像。
- `save_analysis_request` 把用户确认的主要指标、单位、实际意义阈值、方向、阈值预先确定状态、缺失政策、所选方法的适用性确认和 alpha 独立保存。
- 主分析支持连续结局的配对 t 检验、两独立组 Welch t 检验、3–8 组长表连续结局 Welch 单因素方差分析（全部两两比较，Holm 校正 p 值及 Bonferroni 同时区间），以及两独立组 0/1 二分类结局的 Fisher 精确检验与 Newcombe–Wilson 风险差区间。连续结局另附与设计相符的秩检验敏感性分析。二分类仅限独立两组，不支持配对二分类、McNemar 或多组二分类。实验单位独立性、无未建模聚类和无额外重复测量必须由用户确认；工具不会从 CSV 自动证明这些判断。另可将两组对照前后测转换为单位级变化值后比较；这不自动证明因果。
- 原始 CSV 默认不归档。只有用户明确同意后，`save_analysis_request` 才将经 SHA-256 核验的输入副本保存到运行目录；原文件丢失时可据此恢复分析，原文件内容改变时仍要求重新画像。
- `list_recent_runs` 可在工具派发结果未知时分页列出已保存运行及真实 UUID（默认 10 条，每页最多 100 条），返回总数和下一页偏移量；按输入文件和哈希唯一匹配后再恢复，不需要猜测或连续重试。
- `run_stats` 按已保存请求运行配对/Welch t 检验、多组 Welch 分析，或两独立组二分类的 Fisher 精确检验与风险差区间；仅连续结局返回秩检验敏感性分析。图表汇总只含分位数/分箱频数。源码默认使用 `scripts/run_stats.py` 和 `requirements.txt`；Windows 自包含包通过 `RESEARCH_EVIDENCE_STATS_SCRIPT` 选择 `scripts/run_stats_portable.py`，用 Python 标准库计算。
- 便携包在启动时运行 `scripts/dashboard-server.mjs`，并在浏览器新标签页提供独立的裁决工作台。页面只读取工作区中已保存的聚合画像、统计与裁决产物，不提供 CSV 下载或原始观测接口；服务只绑定 `127.0.0.1`，随 `stop.bat` 一起停止。启动器会同时打开 AGH 和工作台网页，因此尚未建立对话时也能直接查看工作台。
- `save_verdict` 保存三档裁决，检查置信区间与记录阈值的机械关系，并拒绝对退化结果作肯定裁决。
- 对话框支持拖入 UTF-8 CSV，或通过文件选择器上传；文件保存到工作区的 `uploads/`，并把相对路径放入输入框。上传通过显式的 `services.effect` 执行，AGH 会先请求用户确认。浏览器拖放仅限 4 MB；工作区内手动放置的 CSV 仍可使用工具支持的 25 MB 上限。若当前没有活动会话，文件会暂存于页面；会话出现后必须由用户确认目标会话并点击“上传到当前会话”，切换会话不会自动发送暂存文件。

### 对话框 CSV 上传

- 将一个 UTF-8 编码的 `.csv` 文件拖到聊天输入框，或选择文件。当前没有活动会话时，文件只暂存在页面；建立或切换到目标会话后，先确认会话，再点击“上传到当前会话”。上传完成后，文件名会显示在输入框附近，工作区相对路径会自动附加到提示词；检查提示词后发送即可。
- 文件保存到当前会话工作区的 `uploads/`，使用唯一文件名避免覆盖。只允许 CSV，单文件最大 4 MB；更大的文件可自行复制到工作区，再按相对路径引用（分析工具上限为 25 MB）。
- 上传后即使继续编辑提示词，已上传文件仍会留在附件状态中。若编辑时删掉了提示词里的 CSV 路径，界面会提示文件仍已就绪，并可点击“将 CSV 路径加回提示词”；移除附件按钮才会清除当前消息的文件引用。
- 编码和列映射下拉框使用浅色背景与深色文字，选项在浅色系统主题下保持可读。
- 读取文件时会显示进度，并可取消尚未提交的本地读取。读取完成后 AGH 会弹出确认，说明插件要把文件保存到当前工作区；进入保存确认阶段后，若拒绝保存，文件不会写入工作区。
- 文件必须是 UTF-8 文本。GBK/ANSI 文件请先在表格软件中另存为 UTF-8 CSV。
- 移除输入框中的文件标签只会移除当前消息里的引用，不会删除已上传到工作区的文件。
数据画像的 `ready_for_analysis` 只反映数据质量。缺失测量由画像计数和警告；完整案例排除的批准保存在分析请求中，最终由 Python 统计脚本执行门控，默认拒绝排除。阈值是否预先确定会记录在请求警告中，由 Agent 按 Skill 判断如何解释，不会被工具当作硬性拦截。

这是窄范围的 MVP：连续结局秩检验仅用于辅助敏感性分析；本版本不提供稳健均值估计或非参数效应区间，也未实现跨结局/跨运行多重比较校正、复杂重复测量、缺失机制建模、因果推断或等效性检验。流程不能替代领域统计人员对实验设计和模型假设的审查。

## 目录

- `plugin/`：AGH 后端插件、只读服务、客户端面板、CSV 与工作区工具。
- `dashboard/` 与 `scripts/dashboard-server.mjs`：独立的本地裁决结果网页、运行记录导航和汇总图表。
- `package.json`：AGH 后端行、客户端描述和工具扩展入口。
- `skills/evidence-adjudication/SKILL.md`：裁决标准和需要向用户确认的问题。
- `workflow/`：Agent 编排说明与阶段交接约定。
- `scripts/run_stats.py`、`scripts/run_stats_portable.py` 和 `scripts/statistics_support.py`：主连续/二分类检验、连续结局的设计匹配秩检验敏感性分析及图表汇总。
- `requirements.txt`：Python 统计依赖。
- `schemas/`：输入摘要、用户请求、数据画像、分析结果和裁决产物格式。
- `examples/`：公开合成数据，配对案例均含显式 `unit` ID。
- `evals/`：固定行为评测用例。
- `evals/run_numerical_evals.py`：可执行数值契约检查；不代替 AGH 全流程或浏览器验收。
- `work/`：每次运行的产物；不保存原始 CSV，也不要提交真实用户数据。
- `docs/`：统计策略、规则登记和演示脚本。

## Agnes Harness 接入

当前代码按 AGH 后端插件、前端模块与服务文档接入：[插件开发](https://github.com/AgnesAI-Labs/agnes-harness/blob/main/docs/develop/plugins.zh-CN.md)、[后端工具](https://github.com/AgnesAI-Labs/agnes-harness/blob/main/docs/develop/backend.zh-CN.md)、[前后端服务](https://github.com/AgnesAI-Labs/agnes-harness/blob/main/docs/develop/fullstack.zh-CN.md)和[前端模块](https://github.com/AgnesAI-Labs/agnes-harness/blob/main/docs/develop/frontend.zh-CN.md)。`package.json` 用同一行 ID 绑定后端插件和浏览器描述；后端通过 `ctx.extension().registerTool()` 注册工具、`ctx.services.register()` 注册查询与效果服务；浏览器端通过显式授权的效果调用上传 CSV。

Skill 内容以 `SKILL.md` 为唯一文本来源。插件从 frontmatter 读取 `name`、`description` 和 `version`，向 `ctx.skills.register()` 传入接口支持的 `name`、`description`、`body`。当前运行时 API 不接收独立版本字段；运行时 `revision` 根据注册内容生成，frontmatter 的 `version` 用于维护 Skill 源文件版本。

按照当前 [Skill 候选优先级和运行时贡献说明](https://github.com/AgnesAI-Labs/agnes-harness/blob/main/docs/guide/skills.zh-CN.md)，运行时 Skill 默认优先级为 450，工作区 `.agh/skills/evidence-adjudication/SKILL.md` 默认优先级为 500；同名工作区 Skill 在下一轮生效时会覆盖运行时版本，这是用户本地调整判断标准的入口。运行时贡献会随插件行生命周期撤下，与磁盘 Skill 的信任和删除管理分开。

服务 `evidence.adjudication` 只能通过当前行声明的浏览器 allow-list 和 AGH 同源服务中继调用。默认开发 profile 不一定含 `services` 能力；需要时只在独立实验 home 的 profile 中添加，并按本机 AGH 版本完成插件审查、信任与启用。项目代码不会修改日常 profile，也不会自行授予服务能力。

工具优先使用 AGH 提供的有效绝对工作区 `cwd`。如果宿主没有提供可用路径，插件可以使用显式配置的 `RESEARCH_EVIDENCE_WORKSPACE`；Windows 便携包启动器会将它指向 `agh/workspace`。为兼容已启动的便携包进程，若 `AGH_HOME` 符合 `<bundle>/home` 结构，插件也会尝试对应的 `<bundle>/agh/workspace`。所有候选路径仍须是有效绝对路径和真实目录，CSV 与运行产物仍限制在该工作区内；不会退回进程当前目录。普通安装在宿主和环境变量都未提供工作区时仍会停止。插件接口仍可能随 AGH 版本变化，部署前应核对实例随附的开发指南。

## 运行准备

1. 将 `research-evidence-agent` 作为 AGH 插件包安装、审查、信任并启用。受信插件以宿主进程权限运行；先审阅代码及其写入 `work/` 的范围。
2. 源码运行需安装 `requirements.txt` 中的依赖；自包含包已内置 Python 和标准库统计运行器。若默认 `python` 命令不可用，可通过 `RESEARCH_EVIDENCE_PYTHON` 指定解释器绝对路径。
3. 把 CSV 放入当前 AGH 工作区。工具只接受工作区内部的 `.csv` 文件，最大 25 MB、最多 250,000 条数据记录、512 列和 2,000,000 个单元格；超限时会在解析阶段停止并给出对应限制。
4. 浏览器服务须由当前 profile 的能力上限允许；插件不能自行扩充该上限。开发验证请使用独立实验 home。

具体安装和能力配置以本机 AGH 版本为准。此项目没有声称已经在所有操作系统或 AGH 版本上完成浏览器端到端验收。

## 一次运行会保存什么

```text
work/run-<id>/
├── input-summary.json
├── data-profile.json
├── analysis-request.json
├── analysis.json
└── verdict.json
```

如用户明确同意留存原始输入，运行目录还会包含 `input-snapshot.csv` 与 `input-snapshot.json`；默认不会创建这两个文件。归档副本会保留在本地运行目录，直到用户删除副本或整个运行目录。

输入摘要记录工作区相对路径、文件名、大小和 SHA-256，不包含 CSV 单元格内容。统计前会重新计算哈希；若画像后输入发生变化，统计会停止并要求重新画像。运行目录使用排他创建，`work/**` 已加入 `.gitignore`。

- 插件内部可捕获的文件、参数或产物错误会以带错误码和说明的工具结果返回；若故障发生在宿主派发或结果传递链路，仍可能显示“派发后结果未知”。后续步骤必须使用成功画像返回的原始 UUID；画像未成功时不得猜测 `run_id`。若宿主报告派发后结果未知，应停止依赖调用并调用 `list_recent_runs` 恢复已落盘运行；结果包含总数和 `next_offset`，可分页检索；只有文件路径、设计和 SHA-256 唯一匹配时才能继续。

AGH 会话记录也保留工具调用序列和返回结果。用户可显式导出原生会话，例如 `agnes.mjs export SESSION_ID --format agnes -o session.jsonl`；不会自动导出。导出文件可能含提示、工具参数、工作区路径和研究数据，分享前应先审阅。[会话导出说明](https://github.com/AgnesAI-Labs/agnes-harness/blob/main/docs/guide/sessions.zh-CN.md)

## 方法与裁决

差异定义为“改动后 − 改动前”。使用双侧 t 检验和对应置信区间；p 值检验均值差为零，不能替代对实际意义阈值的判断。

- 支持有实际意义的提升：目标方向上的置信区间整体超过用户记录的阈值。
- 未发现有实际意义的提升：置信区间排除了目标方向上超过阈值的提升。这不等于证明无效果或证明等效。
- 还不能下结论：区间仍容许有意义提升和较小/无提升，统计结果退化，或数据与设计限制妨碍解释。

统计规则、适用条件和已知限制见 [`docs/statistical-policy.md`](docs/statistical-policy.md)。

## 独立两组数据示例

工作区文件 examples/independent_two_groups.csv（插件副本为 examples/independent_two_groups.csv）是一份模拟的宽格式数据：control 与 training 分别是两组互不重叠的研究生，每人只参加一次测验。每行只是为了排成表格，行号不表示同一参与者，也不能据此做配对分析。

可用下面的提示词：

> 请分析工作区 examples/independent_two_groups.csv。它是模拟的两组独立样本研究：control 是常规讲座组，training 是互动培训组，两组由不同研究生组成，每人只测量一次，实验单位互相独立，没有班级聚类或重复测量。结局是循证研究知识测验分数，单位为分。请用 independent 设计，比较 control 与 training；配对键留空，行序不代表配对。最小实际意义差异为 5 分，假设该阈值在查看数据前已确定，改善方向为 training 高于 control，alpha 为 0.05。不排除或改动任何观测。先核对数据画像与分析适用性，再按工作流运行并解释置信区间相对阈值的关系。不要把组间差异单独表述为培训的因果效果。

独立组可使用两列宽格式或长格式。3–8 组长表必须在画像时显式给出所有组标签，并指定参考组和科学问题对应的主比较组；工具报告 Welch 总体检验、全部两两 Welch 比较、Holm 校正 p 值和 Bonferroni 同时区间。每组至少两个有效数值且组内方差非零。多组缺失量程界限敏感性分析尚未实现；未建模重复测量或聚类数据不适用。
