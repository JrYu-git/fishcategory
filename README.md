# 科研证据裁决 Agent

比较改动前后的连续型实验指标。Agent 负责澄清研究计划、编排步骤和解释证据；确定性工具负责数据画像、请求保存、统计计算和结论的机械校验。

## 工具

- `profile_data` 只接收 CSV 路径、比较列、设计和配对依据；生成不含原始单元格的输入摘要与数据画像。
- `save_analysis_request` 把用户确认的主要指标、单位、实际意义阈值、方向、阈值预先确定状态、缺失政策和 alpha 独立保存。
- `run_stats` 按已保存请求运行配对 t 检验或 Welch 独立样本 t 检验。源码默认使用 `scripts/run_stats.py` 和 `requirements.txt`；Windows 自包含包通过 `RESEARCH_EVIDENCE_STATS_SCRIPT` 选择 `scripts/run_stats_portable.py`，用 Python 标准库计算相同方法。
- `save_verdict` 保存三档裁决，检查置信区间与记录阈值的机械关系，并拒绝对退化结果作肯定裁决。
- 浏览器工作台面板通过只读 `services.query` 展示数据画像、统计区间、p 值、效应量和已保存裁决。面板只接受运行 ID 查询，不提供写入操作，也不替换内置导航侧栏。

数据画像的 `ready_for_analysis` 只反映数据质量。缺失测量由画像计数和警告；完整案例排除的批准保存在分析请求中，最终由 Python 统计脚本执行门控，默认拒绝排除。阈值是否预先确定会记录在请求警告中，由 Agent 按 Skill 判断如何解释，不会被工具当作硬性拦截。

这是窄范围的 MVP，不处理复杂重复测量、多指标校正、缺失机制建模、稳健/非参数检验、因果推断或等效性检验。流程不能替代领域统计人员对实验设计和模型假设的审查。

## 目录

- `plugin/`：AGH 后端插件、只读服务、客户端面板、CSV 与工作区工具。
- `package.json`：AGH 后端行、客户端描述和工具扩展入口。
- `skills/evidence-adjudication/SKILL.md`：裁决标准和需要向用户确认的问题。
- `workflow/`：Agent 编排说明与阶段交接约定。
- `scripts/run_stats.py`：统计计算；本轮未更改统计公式、CI 计算、退化处理或方法 ID。
- `requirements.txt`：Python 统计依赖。
- `schemas/`：输入摘要、用户请求、数据画像、分析结果和裁决产物格式。
- `examples/`：公开合成数据，配对案例均含显式 `unit` ID。
- `evals/`：固定行为评测用例。
- `work/`：每次运行的产物；不保存原始 CSV，也不要提交真实用户数据。
- `docs/`：统计策略、规则登记和演示脚本。

## Agnes Harness 接入

当前代码按 AGH 后端插件、前端模块与服务文档接入：[插件开发](https://github.com/AgnesAI-Labs/agnes-harness/blob/main/docs/develop/plugins.zh-CN.md)、[后端工具](https://github.com/AgnesAI-Labs/agnes-harness/blob/main/docs/develop/backend.zh-CN.md)、[前后端服务](https://github.com/AgnesAI-Labs/agnes-harness/blob/main/docs/develop/fullstack.zh-CN.md)和[前端模块](https://github.com/AgnesAI-Labs/agnes-harness/blob/main/docs/develop/frontend.zh-CN.md)。`package.json` 用同一行 ID 绑定后端插件和浏览器描述；后端通过 `ctx.extension().registerTool()` 注册工具、`ctx.services.register()` 注册只读查询服务。

Skill 内容以 `SKILL.md` 为唯一文本来源。插件从 frontmatter 读取 `name`、`description` 和 `version`，向 `ctx.skills.register()` 传入接口支持的 `name`、`description`、`body`。当前运行时 API 不接收独立版本字段；运行时 `revision` 根据注册内容生成，frontmatter 的 `version` 用于维护 Skill 源文件版本。

按照当前 [Skill 候选优先级和运行时贡献说明](https://github.com/AgnesAI-Labs/agnes-harness/blob/main/docs/guide/skills.zh-CN.md)，运行时 Skill 默认优先级为 450，工作区 `.agh/skills/evidence-adjudication/SKILL.md` 默认优先级为 500；同名工作区 Skill 在下一轮生效时会覆盖运行时版本，这是用户本地调整判断标准的入口。运行时贡献会随插件行生命周期撤下，与磁盘 Skill 的信任和删除管理分开。

服务 `evidence.adjudication` 只能通过当前行声明的浏览器 allow-list 和 AGH 同源服务中继调用。默认开发 profile 不一定含 `services` 能力；需要时只在独立实验 home 的 profile 中添加，并按本机 AGH 版本完成插件审查、信任与启用。项目代码不会修改日常 profile，也不会自行授予服务能力。

工具使用 AGH 活动工作区的 `cwd`。如果宿主未提供工作区，数据工具会停止，不会退回宿主进程目录。插件接口仍可能随 AGH 版本变化，部署前应核对实例随附的开发指南。

## 运行准备

1. 将 `research-evidence-agent` 作为 AGH 插件包安装、审查、信任并启用。受信插件以宿主进程权限运行；先审阅代码及其写入 `work/` 的范围。
2. 源码运行需安装 `requirements.txt` 中的依赖；自包含包已内置 Python 和标准库统计运行器。若默认 `python` 命令不可用，可通过 `RESEARCH_EVIDENCE_PYTHON` 指定解释器绝对路径。
3. 把 CSV 放入当前 AGH 工作区。工具只接受工作区内部的 `.csv` 文件，最大 25 MB、最多 250,000 条数据记录。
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

输入摘要记录工作区相对路径、文件名、大小和 SHA-256，不包含 CSV 单元格内容。统计前会重新计算哈希；若画像后输入发生变化，统计会停止并要求重新画像。运行目录使用排他创建，`work/**` 已加入 `.gitignore`。

插件内部可捕获的文件、参数或产物错误会以带错误码和说明的工具结果返回；若故障发生在宿主派发或结果传递链路，仍可能显示“派发后结果未知”。后续步骤必须使用成功画像返回的原始 UUID；画像未成功时不得猜测 `run_id`。若宿主报告派发后结果未知，应停止依赖调用并检查 `work/run-<UUID>/data-profile.json`；不能确认画像是否完整时，应明确报告状态不确定。

AGH 会话记录也保留工具调用序列和返回结果。用户可显式导出原生会话，例如 `agnes.mjs export SESSION_ID --format agnes -o session.jsonl`；不会自动导出。导出文件可能含提示、工具参数、工作区路径和研究数据，分享前应先审阅。[会话导出说明](https://github.com/AgnesAI-Labs/agnes-harness/blob/main/docs/guide/sessions.zh-CN.md)

## 方法与裁决

差异定义为“改动后 − 改动前”。使用双侧 t 检验和对应置信区间；p 值检验均值差为零，不能替代对实际意义阈值的判断。

- 支持有实际意义的提升：目标方向上的置信区间整体超过用户记录的阈值。
- 未发现有实际意义的提升：置信区间排除了目标方向上超过阈值的提升。这不等于证明无效果或证明等效。
- 还不能下结论：区间仍容许有意义提升和较小/无提升，统计结果退化，或数据与设计限制妨碍解释。

统计规则、适用条件和已知限制见 [`docs/statistical-policy.md`](docs/statistical-policy.md)。
