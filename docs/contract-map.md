# 版本与契约来源

插件中的版本字段各自描述不同对象，不要求使用相同数字。运行结果中的哈希用于确认某次分析实际使用的文件内容。

| 字段或文件 | 管理对象 | 权威用途 |
|---|---|---|
| `package.json` 的 `version` | 可安装插件版本 | 发布与同步插件副本、锁文件的版本号；发行版 `VERSION.json` 另记录整包版本。 |
| `skills/evidence-adjudication/SKILL.md` 的 `version` | Agent 的解释与沟通指引 | 标记 Skill 自身的语义版本，不代表插件或整包版本。 |
| `workflow/workflow.yaml` 的 `version` | 工作流描述格式 | 标记 workflow 文件结构版本，不是插件版本。 |
| `schemas/*.schema.json` | 输入和产物结构 | 规定字段、类型、枚举和可表达的跨字段约束。 |
| `plugin/lib/analysis-result.mjs` 与各工具入口 | 运行时结构和适用性校验 | 执行需要检查数据画像或研究设计才能判定的约束；必须与 schemas 和 Skill 支持范围一致。 |
| `docs/rule-register.json` 的 `version` 与各规则 `id` | 统计方法与裁决规则登记 | 记录方法适用条件、实现入口、输出字段、限制和依据；该 `version` 标记登记格式，主分析规则 ID 与统计产物的 `method_id` 对应。 |
| `scripts/run_stats.py`、`scripts/run_stats_portable.py` 的实现版本 | 统计计算程序 | 标记执行计算的 runner 版本；每份结果的 provenance 同时记录 runner 文件哈希。 |
| `plugin/lib/provenance.mjs` 写入的哈希 | 某次分析实际使用的插件和规则内容 | 记录插件树、runner、包清单、统计政策、规则登记和 Skill 的 SHA-256，供事后核对具体版本内容。 |

## 发布前一致性原则

1. Skill、workflow、规则登记不得声称统计实现不支持的方法，也不得漏写已对用户开放的方法。
2. 每个主分析 `method_id` 必须同时出现在统计 runner 输出、`analysis-result.schema.json`、运行时结果校验器和规则登记中；各处的适用条件及输出字段应一致。数据转换的 `transformation.method_id` 也应在规则登记中单独注明，不能与主统计方法混为一谈。
3. `analysis-request.schema.json` 表达可静态检查的字段组合；工具入口负责校验需要画像、组标签或用户确认才能判断的约束。schema 放宽时不能被解释为运行时绕过。
4. package、Skill、workflow、schema 和 runner 版本各自递增；分析产物的 provenance 哈希用于锁定实际文件内容，不用“版本号相同”代替内容核验。
## 自动漂移检查

维护者可在插件目录运行 node scripts/check-contract-drift.mjs，无需安装第三方依赖。检查器比对主方法、敏感性方法、缺失数据边界和数据转换在规则登记、schema、runner 与校验器中的标识，并核对缺失数据边界的输出字段。它只检查结构化契约是否相互一致，不能验证自然语言说明、科学适用性或统计方法选择是否恰当。
