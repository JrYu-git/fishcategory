# AGH 部署与使用说明

本文适用于本 Windows 便携包内的插件副本。

## 便携包用户

请先阅读便携包根目录中的 README.txt 和 WINDOWS.md。它们描述当前实际目录、启动、停止、模型配置和故障排查流程。

- 从便携包根目录运行 start.bat；停止时运行 stop.bat。
- 包内已附带 AGH、Node.js、Python 和本插件，不要求另行安装 Node 或 Python。
- 当前工作区插件来源为 agh/workspace/extensions/research-evidence-agent；安装镜像位于 agh/plugins/research-evidence-agent 与 home/data/profiles/local-dev/packages/research-evidence-agent。
- 不要照搬旧版开发机路径、源码构建命令或外置 Python 依赖说明。它们不属于这个便携包。

## 其他 AGH 开发环境

如果把此插件移植到便携包之外的 AGH 实例，请先核对目标 AGH 版本随附的插件开发文档、能力配置和 Python 运行方式。插件通过 AGH 插件 API 注册工具、Skill 和只读结果面板；宿主接口变化时需要重新检查兼容性。不要假定某个 AGH 仓库路径、Node/Python 版本或安装命令适用于所有部署。

## 当前分析设计边界

- 连续结局支持配对 t 检验、两独立组 Welch t 检验、3–8 组长表 Welch 单因素方差分析及全部两两比较的 Holm/Bonferroni 校正；两独立组 0/1 二分类结局支持双侧 Fisher 精确检验和 Newcombe–Wilson 风险差区间。连续结局另有设计匹配的秩检验敏感性结果。
- 配对设计需要唯一配对 ID，或由用户确认行顺序对应相同实验单位。
- 独立两组可用宽表或长表；行号不表示配对。多组长表必须明确全部精确组标签、参考组和预先指定的主比较。
- 两组对照前后测可先用 `normalize_controlled_prepost` 计算单位级变化，再比较两组变化；这不自动证明因果。
- 配对二分类、三组以上二分类、等级/计数结局、重复测量模型和复杂聚类仍不受支持。
- 原始 CSV 默认不归档；仅在用户明确同意后才保存本地原始副本。

便携包用户应优先使用工作区内随附的 CSV 示例与科研证据裁决工作流。