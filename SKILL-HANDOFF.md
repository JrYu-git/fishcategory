# Skill 交接说明(给负责合并与数据处理的同学)

> 这份文档的目的是:**让 Skill 的合并优化不会把已经跑通的东西弄坏。**
> 合并前请完整读一遍,特别是第二节「不能改的东西」和第五节「验证方法」。

---

## 一、当前状态(已验证可用)

Skill `evidence-arbiter` 已经**实测跑通**:

- 启用状态:`trust=trusted desired=enabled actual=ready winner`
- 实测会话中,模型**自动加载并遵守**了 SKILL.md 的格式与判定顺序(无需点名 Skill)
- 配套插件三个工具全部可用,离线自检 **64 项全过**

**证据**:AGH 诊断包 `agh-diagnostics-*.zip` 中的 `trace.json`,能看到完整工具调用链。

---

## 二、不能改的东西 ⚠️

以下内容**改了就坏**,合并时请保留:

### 1. 判定状态必须用这四个字符串

```
real-change          真提升 / 真退化
no-difference        没区别
insufficient-data    数据不够
assumptions-violated 检验不能用
```

这四个是**裁决的标识符**,改了会导致:与其他文档/演示不一致、无法对照测试样例验证。

### 2. 判定顺序不能调换

```
① assumptions-violated   (前提不成立,最先排除)
② insufficient-data      (功效不足)
③ no-difference          (没区别)
④ real-change            (真提升/真退化)
```

**顺序是有理由的**:如果前提不成立,后面算出来的 p 值本身就是无效的,必须最先排除。

### 3. 「没区别」必须保留两个子条件

这是**统计上正确**的做法,不是冗余:

| 子条件 | 判据 |
|---|---|
| 确认等价 | p ≥ α **且** 功效 ≥ 0.8 |
| 效应可忽略 | p ≥ α **且** \|d\| < 0.2 |

**理由**:当效应量本身小到可忽略时,低功效**不再是问题** —— "测不出差异"恰恰是因为差异小到不值得关心。如果只保留"功效 ≥ 0.8"这一条,会把大量正确的"没区别"误判成"数据不够"。

### 4. 「数据不够」必须要求 \|d\| ≥ 0.2

否则会让"效应可忽略"的数据错误地落进"数据不够"。

---

## 三、工具的真实字段(只能引用这些)

**写判定规则时,只能引用工具实际返回的字段。** 不要推测字段名。

### `evidence_load_data`

```
ok, path, format, rowCount, groupCount, groups[{name, n, preview}], skippedRows?
```

### `evidence_summarize`

```
ok, alpha
groupA / groupB: { name, n, mean, median, stdev, standardError, variance,
                   min, max, coefficientOfVariation, outliers[] }
test:            { test, t, df, p, meanA, meanB, diff, se, nA, nB, varA, varB }
effectSize:      { value, kind, magnitude }     magnitude ∈ negligible|small|medium|large
confidenceInterval: { low, high, level, tCrit }
power:           { nPerGroup, achieved, target, sufficient }
requiredSampleSize: number(可能为 Infinity)
significance:    { pValue, df, isSignificant, direction }   direction ∈ A-higher|B-higher|no-difference
assumptionsTestable: boolean                     ← 关键
sources:         { pathA, pathB, formatA, formatB }
error?:          { code, message, ... }          仅在某类失败时出现
```

### `evidence_assumptions`

```
ok, alpha, allPassed, hasFailure
checks[]: { id, status, pass, detail, ... }
```

- `id` 取值:`sample-size` / `equal-variance` / `symmetry`
- **`status` 是三态字符串:`pass` / `warn` / `fail`** ← 最容易写错的地方
  - `pass` 前提成立
  - `warn` 前提可疑但不致命
  - `fail` 该检验无法进行(只有这种情况才判「检验不能用」)

---

## 四、几个容易写错的地方

| 错误写法 | 正确写法 | 为什么 |
| --- | --- | --- |
| `if (checks[].status === false)` | `status === 'fail'` | status 是字符串三态,不是布尔 |
| 用"样本量小"判「数据不够」 | 用 `power.achieved < 0.8` 判 | 3 个样本若差异巨大,d≈11,功效是 1.000。**"数据不够"看功效,不看样本量** |
| 用"均值差小"判"效应量小" | 看 `effectSize.value` | 效应量 = 均值差 ÷ 标准差,两者都要算 |
| 忽略 `assumptionsTestable` | 它为 `false` 时直接判「检验不能用」 | 此时工具**故意不返回 p 值和功效**(每组 < 3 时方差自由度只有 1,那数字不可信) |

---

## 五、改了之后必须做的验证

**每次修改 SKILL.md 后,至少跑这两条:**

```powershell
cd D:\AgnesU039\code-review-agent

# 1. 插件没被弄坏(64 项)
node plugins/evidence-arbiter/tools/selfcheck.mjs

# 2. 四组样例的实测数值(应与 samples/README.md 一致)
node plugins/evidence-arbiter/tools/probe-samples.mjs
```

然后在 AGH 里**新开一轮会话**(改动对进行中的轮次不生效,活动轮次持有不可变快照),发:

```
用 evidence_summarize 对比 samples/03_insufficient_data/group_a.csv 和 group_b.csv,
这个差异能下结论吗?
```

**验收标准:回答中出现 `## 裁决` 标题,且裁决为「数据不够」。**

四组样例的期望裁决见 [`samples/README.md`](samples/README.md)。

---

## 六、关于数据部分

如果负责补充测试数据,请遵守两个原则:

1. **每组样例必须预先知道正确答案** —— 否则无法验证 Agent 判得对不对
2. **造"数据不够"样例时,要同时满足**:效应量 |d| ≥ 0.2(不可忽略)且功效 < 0.8
   —— 只满足其中一条会落到别的裁决去

已有的四组样例覆盖了四种裁决,**新增样例应避免与它们重复**。可以补充的方向:

- 方差严重不齐(应触发 `warn` + 建议 Welch)
- 强偏态分布
- 配对设计(同一批对象前后测)
- 大样本真无差异(功效 ≥ 0.8 而非靠效应量可忽略)

---

## 七、需要我复核的话

合并完成后,**把新的 SKILL.md 发回来**,我可以:

- 检查是否引用了工具不存在的字段
- 检查四态判定是否仍然互斥且无遗漏
- 用四组样例核对判定结果是否与预期一致

**建议合并后一定做这一步** —— Skill 是自然语言规则,错误不会像代码那样报错,只会让判定悄悄变错。
