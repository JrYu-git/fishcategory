# Agent 工作流

Agent 负责澄清、编排和语义判断；工具提供数据画像、用户请求记录、确定性统计和机械裁决检查。Skill 只描述判断标准和需要澄清的事项，不规定工具调用顺序。

## 流程

```text
用户提交数据
  → Agent 确认研究设计、指标、改善方向、实际意义阈值和缺失处理
  → profile_data 生成纯数据画像和输入摘要
  → Agent 阅读画像并补齐任何未决的用户确认
  → save_analysis_request 保存确认过的分析请求
  → run_stats 按保存的请求和原始文件哈希运行统计
  → Agent 对照置信区间、阈值、统计结果和限制作出语义裁决
  → save_verdict 机械校验并保存裁决
```

## 阶段和产物

| 阶段 | 负责人 | 输出 | 何时暂停 |
|---|---|---|---|
| 澄清问题 | 主 Agent | 已确认的研究计划 | 设计、配对依据、方向、阈值或缺失处理尚不清楚 |
| 检查数据 | `profile_data` | `input-summary.json`、`data-profile.json` | 文件越界、结构错误、非数值、配对键错误或样本不足 |
| 记录请求 | `save_analysis_request` | `analysis-request.json` | 用户确认的语义参数不完整或格式无效 |
| 计算结果 | `run_stats` / `scripts/run_stats.py` | `analysis.json` | 画像未就绪、输入哈希变化、未获准排除缺失或统计计算错误 |
| 复核结论 | 主 Agent + `save_verdict` | `verdict.json` | 区间仍容许有意义提升、结果退化或研究限制不足以支持确定性结论 |

## 每次运行

```text
work/run-<id>/
├── input-summary.json
├── data-profile.json
├── analysis-request.json
├── analysis.json
└── verdict.json
```

保存输入文件名、工作区相对路径、大小和 SHA-256，不复制单元格数据。运行产物只写在工作区 `work/` 下；如果源 CSV 在画像与统计之间变化，统计工具会停止并要求重新画像。

## 重要约定

- 配对关系必须有唯一 ID，或由用户明确确认行顺序代表相同实验单位。
- 缺失数据不会静默排除；只有用户显式批准后才做完整案例分析，Python 统计脚本执行这项门控并记录排除数量。
- 非数值内容要先修正；不能靠 `to_numeric` 静默转成缺失值。
- 统计脚本是统计数字的唯一来源；Agent 不心算或修改结果。
- 阈值是否预先确定由用户计划记录；未预先确定时由 Agent 说明事后选择风险，工具不将其作为硬拦截。
- 不把 p 值单独当作实际意义判断，也不把未显著等同于无效果。
- 证据不足时选择 `not_enough_evidence`。
- 浏览器侧面板只读并通过 `services.query` 读取裁决产物，不提供写入入口。

## 暂不支持

多指标自动筛选与校正、重复测量模型、缺失机制建模、异常值自动处理、稳健/非参数检验、因果推断、等效性检验，以及独立多 Agent 编排。
