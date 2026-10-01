# 实验对照裁判 Agent(Evidence Arbiter)

> 2026 江苏省高校 AI + 科学与工程创新实践黑客松 · 本科生组 · 赛道 B4(科研 Agent 与 Harness 工程)

**给它两组实验数据(改动前 / 改动后),它判断这个差异是真效果还是随机噪声 —— 数据不够时,它会直接说"还不能下结论"。**

---

## 一、它解决什么问题

做实验的人天天撞上一件事:改了参数、换了方法,数字变好了——**这是真变好,还是随机波动?**

常见的翻车方式:

- 只跑一次就下结论
- 反复试不同随机种子,直到出现"显著"
- 只看均值不看置信区间
- 样本量根本不够就宣布"提升 12%"

这个 Agent 不止算一个 p 值,它给出**四态裁决**:

| 裁决 | 含义 |
| --- | --- |
| **真提升 / 真退化** | 差异超出噪声,且幅度有实际意义 |
| **没区别** | 差异落在噪声范围内(或小到不值得关心) |
| **数据不够** | 差异可能真实,但当前样本量无法确认 |
| **检验不能用** | 数据不满足前提,算出来的 p 值本身就不可信 |

后两态是这个项目存在的意义:**普通工具会硬给你一个 p 值,它敢说"不能下结论"。**

---

## 二、架构

```
code-review-agent/
├── .agh/skills/evidence-arbiter/SKILL.md    ← 判定规则(Agent 自动加载)
├── plugins/evidence-arbiter/                ← AGH 插件(三个只读工具)
│   ├── package.json                         ← agnes.plugins 声明入口
│   ├── index.mjs                            ← 插件入口,注册工具
│   ├── lib/stats.mjs                        ← 统计数学核心(纯 JS,零依赖)
│   ├── lib/tools.mjs                        ← 三个工具的实现
│   ├── lib/typebox.mjs                      ← TypeBox 标记与返回格式
│   └── tools/
│       ├── verify-stats.mjs                 ← 统计算法对拍公开真值
│       └── selfcheck.mjs                    ← 插件离线自检(64 项)
└── samples/                                 ← 四类测试样例(答案已知)
```

**三个工具**(全部只读、不写文件、不联网):

| 工具 | 作用 |
| --- | --- |
| `evidence_load_data` | 读取 CSV/TXT/JSON,报告格式、分组、样本量 |
| `evidence_summarize` | 算均值、标准差、t 检验、效应量、置信区间、统计功效 |
| `evidence_assumptions` | 检查前提:样本量、方差齐性、分布对称性 |

**关键设计:工具只算"事实",裁决交给 Skill。** 三个工具返回的都是客观数字;判断"这是不是真提升"由模型依据 Skill 里的规则完成。这样闭环是真实的,而不是工具里写死的 `if-else`。

---

## 三、复现步骤

### 前置

- Node.js >= 24.10(实测 v24.19.0)
- 已按《AGH 环境搭建指南》构建好 AGH,产物在 `agnes-harness/packages/cli/dist/local/agnes.mjs`
- Agnes 模型已配置(赛事要求只允许使用 Agnes 模型)

### 1. 启动守护进程 —— ⚠️ 必须指定工作区

```powershell
cd D:\AgnesU039\agnes-harness
node packages\cli\dist\local\agnes.mjs daemon start --workspace D:\AgnesU039
```

> **这一步最容易出错。** AGH 用 `file:` 引用本地包时,相对路径是相对于**守护进程的工作区**解析的,而不是你敲命令的目录。不指定 `--workspace` 就会报
> `The package source could not be accepted.`

### 2. 检查并安装插件

```powershell
node packages\cli\dist\local\agnes.mjs package inspect file:./code-review-agent/plugins/evidence-arbiter
```

> 抄下输出里的 `integrity` 值(形如 `sha256-...`)。

```powershell
node packages\cli\dist\local\agnes.mjs install file:./code-review-agent/plugins/evidence-arbiter
```

### 3. 信任并启用

```powershell
node packages\cli\dist\local\agnes.mjs package trust @agnes-hackathon/evidence-arbiter <INTEGRITY> e3de4e5f2da4b8aa2650af5c4f822d397c2dadd7a6695e5071c0444d26a22b01
```

```powershell
node packages\cli\dist\local\agnes.mjs package enable @agnes-hackathon/evidence-arbiter
node packages\cli\dist\local\agnes.mjs package status
```

**期望状态**:

```
@agnes-hackathon/evidence-arbiter@0.1.0 desired=enabled actual=running trusted=true
```

> `capabilityHash` 为什么是这个固定值:AGH 的能力摘要只覆盖 `package.json` 里声明的**静态贡献**,本插件不声明静态贡献(工具是在 `apply()` 里运行时注册的),所以摘要等同于空贡献的哈希。这与官方示例 `hot-tool-plugin` 相同。

### 4. 启用 Skill

打开 Web 界面 → **设置 → Skills** → 选择工作区 `D:\AgnesU039\code-review-agent` → 刷新 → 启用 `evidence-arbiter`。

### 5. 验证工具离线可用

不需要 AGH 就能跑,这两条命令**任何人**都能验证算法是否正确:

```powershell
node plugins/evidence-arbiter/tools/selfcheck.mjs        # 插件自检,64 项
node plugins/evidence-arbiter/tools/verify-stats.mjs     # 统计算法对拍公开真值
```

### 6. 发布前清理

仓库里有几个**遗留文件需要手工删除**(生成代码的助手所在沙箱不允许删除工作区文件):

```
samples/before.csv                        与 samples/01_real_improvement/before.csv 内容相同
samples/after.csv                         与 samples/01_real_improvement/after.csv  内容相同
plugins/evidence-arbiter/tools/diagnose*.mjs   一次性诊断脚本,结论已记入 lib/stats.mjs 注释
```

```powershell
Remove-Item samples\before.csv, samples\after.csv -Force
Remove-Item plugins\evidence-arbiter\tools\diagnose*.mjs -Force
```

---

## 四、使用

开启 Web 界面:

```powershell
cd D:\AgnesU039\agnes-harness
node packages\cli\dist\local\agnes.mjs serve
```

**新建会话时把工作目录设为** `D:\AgnesU039\code-review-agent`,否则工具找不到 `samples/` 下的数据文件。

然后直接问:

```
用 evidence_summarize 工具对比 samples/01_real_improvement/before.csv
和 samples/01_real_improvement/after.csv,告诉我改动后的差异是否显著,
以及这个结论可不可信。
```

**四组样例都可以这样试**,期望裁决见第五节和 [`samples/README.md`](samples/README.md):

```
用 evidence_summarize 对比 samples/03_insufficient_data/group_a.csv 和 group_b.csv,
这个差异能下结论吗?
```

期望它回答:**不能下结论** —— 效应量 0.473 不算可忽略,但功效只有 0.185,还需要更多样本。这是这个工具最有价值的一种回答。

---

## 五、四类测试样例

每组样例的正确答案都已预先确定,用来验证 Agent 判得对不对。实测数值见 [`samples/README.md`](samples/README.md)。

| 样例 | 设计意图 | 期望裁决 |
| --- | --- | --- |
| `01_real_improvement` | 差异明显、样本充足 | 真提升 |
| `02_no_difference` | 两组同分布,差异可忽略 | 没区别 |
| `03_insufficient_data` | 有差异但样本量不足以确认 | 数据不够 |
| `04_assumptions_violated` | 每组仅 2 个样本,前提无法检验 | 检验不能用 |

---

## 六、踩过的坑(复现时可能遇到)

| 现象 | 原因 | 处理 |
| --- | --- | --- |
| `Expected union value` | `file:` 路径含 `..` 或为绝对路径 | AGH 禁止向上跳、禁止绝对路径,改用工作区下的相对路径 |
| `The package source could not be accepted.` | 守护进程的工作区不对 | 启动守护进程时加 `--workspace <仓库根>` |
| `daemon discovery file is unavailable or invalid` | 守护进程未运行或指针失效 | 重启守护进程;`daemon status` 确认 `socketReachable: true` |
| 参数校验失败、模型调用报错 | 工具参数的 JSON Schema 缺少 TypeBox kind 标记 | 用 `selfcheck.mjs` 的"参数 Schema 每层都有 TypeBox 标记"检查 |

---

## 七、统计方法说明

- **主检验**:Welch t 检验(不假设等方差,默认),可选 Student t 检验(假设等方差)与配对 t 检验
- **效应量**:Hedges' g(Cohen's d 的小样本校正版)
- **功效**:正态近似,并由 `requiredSampleSize` 向上取整后**复算**一次,避免报出实际达不到的样本量
- **方差齐性**:F 检验,通过不完全贝塔函数计算上尾概率
- **数值方法**:全部手写实现,零外部依赖。对数伽马用 Lanczos 近似,不完全贝塔用连分式(修正 Lentz 算法),正态分位数用 Acklam 近似加牛顿精修

**已知精度边界**:正态 CDF 采用 Abramowitz & Stegun 7.1.26 有理逼近,绝对误差约 `1e-7`。该误差**不影响任何裁决结论**(判定阈值是 p 与 0.05 的比较),但对精度有要求的场景应替换为更高精度的误差函数实现。

---

## 八、成员分工

<!-- 提交前填写真实分工与独立完成声明 -->

| 成员 | 负责 |
| --- | --- |
| (队长) | 选题、四态判定规则、Skill、项目说明、路演主讲 |
| (组员) | 统计算法验证、测试样例设计、准确率统计 |
| (组员) | 证据采集、README、复现脚本、演示视频、PPT |

**AI 辅助说明**:本项目的代码与算法在 AI 编程助手协助下完成,选题、判定标准、验证方案与结论由团队成员确定并负责。
