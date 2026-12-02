# MCP 适配器

把 research-evidence-agent 的 7 个确定性工具暴露成 **MCP（Model Context Protocol）** 服务，
让任何支持 MCP 的 AI 客户端都能直接调用。

零 npm 依赖，只用 Node 标准库实现 JSON-RPC over stdio。

## 快速接入

### Claude Desktop

编辑 `claude_desktop_config.json`（Windows: `%APPDATA%\Claude\claude_desktop_config.json`）：

```json
{
  "mcpServers": {
    "fishcategory": {
      "command": "node",
      "args": ["/path/to/fishcategory/mcp/server.mjs"],
      "env": {
        "FISHCATEGORY_ROOT": "/path/to/fishcategory",
        "RESEARCH_EVIDENCE_PYTHON": "python"
      }
    }
  }
}
```

### Cline / Continue / Zed

同样填 command + args + env，三者配置格式基本一致，都是启动一个 stdio 进程。

### Claude Code / Codex CLI

```bash
claude mcp add fishcategory -- node /path/to/fishcategory/mcp/server.mjs
```

或写入项目根的 `.mcp.json`：

```json
{
  "mcpServers": {
    "fishcategory": {
      "command": "node",
      "args": ["mcp/server.mjs"],
      "env": { "FISHCATEGORY_ROOT": "/path/to/fishcategory" }
    }
  }
}
```

## 环境变量

| 变量 | 作用 | 默认 |
|---|---|---|
| `FISHCATEGORY_ROOT` | **必填**。工作区根目录；所有 CSV 与 `work/` 产物都被限制在此目录内 | 无默认值，未设置则拒绝启动 |
| `RESEARCH_EVIDENCE_PYTHON` | Python 解释器 | Windows `python`，其他 `python3` |
| `RESEARCH_EVIDENCE_STATS_SCRIPT` | 统计脚本路径 | `scripts/run_stats.py`（需要 numpy/scipy）。想零依赖请指向 `scripts/run_stats_portable.py` |
| `FISHCATEGORY_MCP_DEBUG` | 设为 `1` 时把诊断信息打到 stderr | 关闭 |

## 提供的工具

| 工具 | 用途 |
|---|---|
| `profile_data` | 生成数据质量画像，返回后续工具所需的 `run_id` |
| `normalize_independent_csv` | 宽表/双文件 → 可审计的长表 |
| `normalize_controlled_prepost` | 四格长表 → 每个实验单位一个变化值 |
| `list_recent_runs` | 从已落盘产物里找回 `run_id` |
| `save_analysis_request` | 落盘用户确认的阈值与设计，之后才允许统计 |
| `run_stats` | 配对 t / Welch t / Welch ANOVA / Fisher 精确检验 |
| `save_verdict` | 三档裁决，并机械校验置信区间与预设阈值的关系 |

另外提供一个 prompt `evidence-adjudication`，内容即 `skills/evidence-adjudication/SKILL.md`，
客户端可用它作为分析流程的指令模板。

## 推荐调用顺序

```
profile_data
  -> save_analysis_request   (必须用上一步返回的 run_id)
  -> run_stats
  -> save_verdict
```

`run_stats` 只读取已落盘的请求，**不会**读取未确认的阈值——这是该项目的核心约束：
阈值必须在看到结果之前写死。

## 安全边界

- 所有路径都必须在 `FISHCATEGORY_ROOT` 内，越界（如 `../../etc/passwd`）会被拒绝
- 只写 `work/run-<uuid>/` 下的产物，不提供任意文件写入
- stdio 单进程，不监听端口，不发起网络请求
- stdout 只用于协议帧，诊断信息一律走 stderr

## 自测

```bash
node mcp/smoke-test.mjs
```

会完整跑一遍握手 → 工具清单 → 四步分析链路 → 越界拦截，共 15 项断言。

## 启动守卫

`FISHCATEGORY_ROOT` 未设置或指向不存在的目录时，服务会**直接退出并返回码 1**，不会退回到当前工作目录。

这是刻意的：MCP 客户端启动子进程时的工作目录不可预测，若默认使用它，
工具会往系统目录里创建 `work/`，并可能读取非预期的文件。启动即失败比静默出错安全。

## 协议版本

支持 `2024-11-05`、`2025-03-26`、`2025-06-18`，按客户端请求回显；请求了不认识的版本时回落到 `2024-11-05`。

所有工具结果都是纯文本 content，不含 `structuredContent`，因此三个版本下的行为一致。

## serverInfo.instructions

`initialize` 会在 `serverInfo.instructions` 里返回一段工作流约定，多数客户端会把它注入模型上下文：

> 必须按 profile_data → save_analysis_request → run_stats → save_verdict 顺序调用；
> 阈值必须在统计前落盘，事后不得修改；结论要看置信区间与阈值的关系，不能只看 p 值。

这样模型在第一次调用前就知道规矩，不必由用户每次复述。
## 限制

- 只实现 stdio 传输，不含 HTTP/SSE
- 不实现 resources、sampling、roots
- `run_stats` 依赖本机 Python；需要 numpy/scipy 时请改用默认脚本并装依赖，
  或指向 `scripts/run_stats_portable.py` 走纯标准库实现
