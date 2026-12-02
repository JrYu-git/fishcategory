# 架构

本仓库只有一份业务实现，两个宿主适配器。换宿主时不需要改核心逻辑。

```
                        ┌──────────────────────────┐
      Agnes Harness ───▶│  plugin/index.mjs        │  (AGH 适配器)
      (原宿主)          │  ctx.extension / register │
                        └───────────┬──────────────┘
                                    │
                        ┌───────────▼──────────────┐
   任意 MCP 客户端 ────▶│  mcp/server.mjs          │  (MCP 适配器)
   Claude / Cline /     │  stdio + JSON-RPC        │
   Codex / Zed ...      └───────────┬──────────────┘
                                    │
                        ┌───────────▼──────────────┐
                        │  plugin/tool-definitions  │  工具描述（单一来源）
                        │  plugin/tools/*.mjs       │  7 个工具实现
                        │  plugin/lib/*.mjs         │  工作区、CSV、结果模型
                        │  plugin/services/*.mjs    │  只读查询服务
                        └───────────┬──────────────┘
                                    │
                        ┌───────────▼──────────────┐
                        │  scripts/*.py            │  确定性统计
                        │  schemas/*.json          │  数据契约
                        │  skills/*/SKILL.md       │  给模型的流程说明
                        └──────────────────────────┘
```

## 职责边界

| 层 | 负责 | 不负责 |
|---|---|---|
| `plugin/tools` | 参数校验、落盘、调用统计脚本、生成结果 | 不知道谁是宿主 |
| `plugin/lib` | 工作区路径解析与越界校验、CSV 解析、结果模型 | 不做业务判断 |
| `scripts/*.py` | 精确统计（t 检验、ANOVA、Fisher、区间） | 不读宿主状态 |
| `plugin/index.mjs` | 把工具注册到 AGH 的 extension API | 不含算法 |
| `mcp/server.mjs` | stdio 协议、工具/资源/提示词/补全、取消 | 不含算法 |

核心层不认识任何宿主 API。新增宿主 = 新增一个适配器文件，不改动下面三层。

## 一次分析的调用链

```
profile_data          读 CSV → 生成 input-summary / data-profile → 返回 run_id
save_analysis_request 把用户确认的阈值写入 analysis-request.json
run_stats             子进程调用 Python，读 analysis-request + 原 CSV → analysis.json
save_verdict          校验置信区间与阈值的关系 → verdict.json
```

四步之间靠 `work/run-<uuid>/` 下的文件传递状态，不靠内存，所以进程重启后仍可继续，
也允许客户端在任意两步之间断开再连。

## 数据契约

工具输入参数用 TypeBox 风格对象描述，但**类型标记放在 Symbol 键上**，
`JSON.stringify` 会丢弃它们，因此序列化后就是标准 JSON Schema：

- AGH 适配器直接把它交给 `registerTool`
- MCP 适配器直接把它作为 `inputSchema`

两边因此共用同一份定义，不会出现「改了 A 忘了 B」。

工具描述同理，统一放在 `plugin/index.mjs` 的 `TOOL_DESCRIPTIONS`。

## 工作区与安全

- 所有路径都必须落在配置的根目录内（AGH 用宿主注入的 cwd，MCP 用 `FISHCATEGORY_ROOT`）
- 资源读取先 `realpath` 再比对规范化路径，符号链接与目录联接都不能越界
- 工具只写 `work/run-<uuid>/`，不提供任意文件写入能力
- MCP 侧限制单帧 8 MB，超限直接拒绝

## 新增一个工具

1. 在 `plugin/tools/` 写实现，签名固定为 `(args, { workspaceRoot }) => Promise<object>`
2. 在 `plugin/index.mjs` 定义参数常量（加 `export`），并在 `TOOL_DESCRIPTIONS` 加一条描述
3. 在 `plugin/index.mjs` 的 `researchEvidenceAgent.apply` 里 `registerTool`
4. 在 `mcp/adapters.mjs` 的 `TOOLS` 数组加一行
5. 在 `mcp/smoke-test.mjs` 加断言

前两步做完，两个适配器就同时具备该工具。

## 测试策略

`mcp/smoke-test.mjs` 以外部客户端身份驱动真实进程，覆盖协议握手、工具清单、
四步链路、资源读取、取消、越界与超限拒绝。CI 在 Ubuntu 与 Windows 上各跑
Node 20/22/24，同时校验 `npm pack` 的产物内容。
