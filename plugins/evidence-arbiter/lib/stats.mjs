// 统计数学核心 —— 纯 JavaScript,零外部依赖。
//
// 为什么不用现成库:
//   AGH 的 Python 代码运行时尚未实现(packages/runtime-python 是空壳),
//   而官方示例插件的形态是「零 import 的自包含 ESM」。
//   所以这里的数学全部手写,保证插件安装后不需要解析任何依赖。
//
// 涉及的特殊函数只有两个:对数伽马函数、正则化不完全贝塔函数。
// 算法是数值分析教科书里的经典做法,注释里写明了来源,方便组员独立验证。

// ---------------------------------------------------------------------------
// 基础描述统计
// ---------------------------------------------------------------------------

/** 算术平均。空数组返回 NaN,调用方必须在更外层拦住空数据。 */
export function mean(values) {
  if (values.length === 0) return Number.NaN
  let sum = 0
  for (const v of values) sum += v
  return sum / values.length
}

/**
 * 样本方差(除以 n-1,即贝塞尔校正)。
 * 用两遍算法:先算均值再算离差平方和,比一遍公式数值更稳。
 */
export function variance(values) {
  const n = values.length
  if (n < 2) return Number.NaN
  const m = mean(values)
  let ss = 0
  for (const v of values) {
    const d = v - m
    ss += d * d
  }
  return ss / (n - 1)
}

/** 样本标准差。 */
export function stdev(values) {
  return Math.sqrt(variance(values))
}

/** 用「学生化极差」近似判断离群点,返回离群值及其 z 分数。 */
export function outliers(values) {
  const n = values.length
  if (n < 3) return []
  const m = mean(values)
  const s = stdev(values)
  if (!(s > 0)) return []
  const found = []
  for (let i = 0; i < n; i += 1) {
    const z = (values[i] - m) / s
    if (Math.abs(z) > 3) found.push({ index: i, value: values[i], z })
  }
  return found
}

// ---------------------------------------------------------------------------
// 特殊函数
// ---------------------------------------------------------------------------

// Lanczos 近似系数(g=7,n=9),数值 Recipes 常用版本,双精度下相对误差约 1e-15。
const LANCZOS_G = 7
const LANCZOS_C = [
  0.99999999999980993, 676.5203681218851, -1259.1392167224028, 771.32342877765313,
  -176.61502916214059, 12.507343278686905, -0.13857109526572012, 9.9843695780195716e-6,
  1.5056327351493116e-7,
]

/** 对数伽马函数 ln Γ(z),用 Lanczos 近似;z < 0.5 时走反射公式。 */
export function logGamma(z) {
  if (z < 0.5) {
    // 反射公式:Γ(z)Γ(1-z) = π / sin(πz)
    return Math.log(Math.PI / Math.abs(Math.sin(Math.PI * z))) - logGamma(1 - z)
  }
  const x = z - 1
  let a = LANCZOS_C[0]
  const t = x + LANCZOS_G + 0.5
  for (let i = 1; i < LANCZOS_C.length; i += 1) a += LANCZOS_C[i] / (x + i)
  return 0.5 * Math.log(2 * Math.PI) + (x + 0.5) * Math.log(t) - t + Math.log(a)
}

/** 贝塔函数的对数形式,避免直接算 Γ 造成溢出。 */
export function logBeta(a, b) {
  return logGamma(a) + logGamma(b) - logGamma(a + b)
}

/**
 * 正则化不完全贝塔函数 I_x(a,b) 的连分式展开。
 * 用修正 Lentz 算法迭代到收敛,或达到 maxIter。
 * 数值 Recipes 6.4 节的 betacf。
 */
function betaContinuedFraction(a, b, x) {
  const tiny = 1e-300
  const qab = a + b
  const qap = a + 1
  const qam = a - 1
  let c = 1
  let d = 1 - (qab * x) / qap
  if (Math.abs(d) < tiny) d = tiny
  d = 1 / d
  let h = d
  const maxIter = 300
  for (let m = 1; m <= maxIter; m += 1) {
    const m2 = 2 * m
    // 偶数步
    let aa = (m * (b - m) * x) / ((qam + m2) * (a + m2))
    d = 1 + aa * d
    if (Math.abs(d) < tiny) d = tiny
    c = 1 + aa / c
    if (Math.abs(c) < tiny) c = tiny
    d = 1 / d
    h *= d * c
    // 奇数步
    aa = (-(a + m) * (qab + m) * x) / ((a + m2) * (qap + m2))
    d = 1 + aa * d
    if (Math.abs(d) < tiny) d = tiny
    c = 1 + aa / c
    if (Math.abs(c) < tiny) c = tiny
    d = 1 / d
    const del = d * c
    h *= del
    if (Math.abs(del - 1) < 1e-14) break
  }
  return h
}

/**
 * 正则化不完全贝塔函数 I_x(a,b),0 ≤ x ≤ 1。
 * x 在 (a+1)/(a+b+2) 左侧用直接展开,右侧用对称变换,保证连分式收敛快。
 */
export function incompleteBeta(a, b, x) {
  if (!(a > 0) || !(b > 0)) return Number.NaN
  if (x <= 0) return 0
  if (x >= 1) return 1
  const front = Math.exp(logGamma(a + b) - logGamma(a) - logGamma(b) + a * Math.log(x) + b * Math.log(1 - x))
  if (x < (a + 1) / (a + b + 2)) return (front * betaContinuedFraction(a, b, x)) / a
  return 1 - (front * betaContinuedFraction(b, a, 1 - x)) / b
}

// ---------------------------------------------------------------------------
// 分布函数
// ---------------------------------------------------------------------------

/** 标准正态分布累积分布函数 Φ(z),用误差函数。 */
export function normalCdf(z) {
  return 0.5 * (1 + erf(z / Math.SQRT2))
}

/** 误差函数,Abramowitz & Stegun 7.1.26 有理逼近,绝对误差 < 1.5e-7。 */
function erf(x) {
  const sign = x < 0 ? -1 : 1
  const ax = Math.abs(x)
  const t = 1 / (1 + 0.3275911 * ax)
  const y =
    1 -
    ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) *
      t *
      Math.exp(-ax * ax)
  return sign * y
}

/** 学生 t 分布累积分布函数 P(T ≤ t),自由度 df。 */
export function studentTCdf(t, df) {
  if (!(df > 0)) return Number.NaN
  if (!Number.isFinite(t)) return t > 0 ? 1 : 0
  const x = df / (df + t * t)
  const ib = incompleteBeta(df / 2, 0.5, x)
  return t > 0 ? 1 - 0.5 * ib : 0.5 * ib
}

/** 双侧 p 值:P(|T| ≥ |t|)。 */
export function tTestPValue(t, df) {
  const cdf = studentTCdf(Math.abs(t), df)
  const p = 2 * (1 - cdf)
  return Math.min(1, Math.max(0, p))
}

/** 单侧 p 值(上尾):P(T ≥ t)。 */
export function tTestPValueOneSided(t, df) {
  const p = 1 - studentTCdf(t, df)
  return Math.min(1, Math.max(0, p))
}

/**
 * t 分布分位数(逆 CDF)。用二分法求解,区间有理论保证,300 次迭代足够精确。
 * 之所以不用查表:表格精度有限,而这里的下游要算置信区间和样本量。
 */
export function studentTQuantile(p, df) {
  if (!(p > 0) || !(p < 1) || !(df > 0)) return Number.NaN
  let lo = -1e6
  let hi = 1e6
  for (let i = 0; i < 300; i += 1) {
    const mid = (lo + hi) / 2
    if (studentTCdf(mid, df) < p) lo = mid
    else hi = mid
  }
  return (lo + hi) / 2
}

/**
 * 标准正态分位数(逆 Φ)。Acklam 有理逼近 + 牛顿精修到双精度。
 */
export function normalQuantile(p) {
  if (!(p > 0) || !(p < 1)) return Number.NaN
  // Acklam 系数
  const a = [-3.969683028665376e1, 2.209460984245205e2, -2.759285104469687e2, 1.38357751867269e2, -3.066479806614716e1, 2.506628277459239]
  const b = [-5.447609879822406e1, 1.615858368580409e2, -1.556989798598866e2, 6.680131188771972e1, -1.328068155288572e1]
  const c = [-7.784894002430293e-3, -3.223964580411365e-1, -2.400758277161838, -2.549732539343734, 4.374664141464968, 2.938163982698783]
  const d = [7.784695709041462e-3, 3.224671290700398e-1, 2.445134137142996, 3.754408661907416]
  const pLow = 0.02425
  const pHigh = 1 - pLow
  let q
  let r
  let x
  if (p < pLow) {
    q = Math.sqrt(-2 * Math.log(p))
    x = (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1)
  } else if (p <= pHigh) {
    q = p - 0.5
    r = q * q
    x = ((((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q) / (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1)
  } else {
    q = Math.sqrt(-2 * Math.log(1 - p))
    x = -(((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1)
  }
  // 牛顿精修:用标准正态密度 φ(x) 做精确牛顿步。
  // 注意:这里曾经用过只保留一阶项的形式 u/(1+xu/2),它会在 p=0.975 处残留约 1e-6 偏差,
  // 而且会把 Acklam 在 p=0.5 处本来精确的 0 推偏到 -1.25e-9。改用密度函数后收敛到双精度。
  for (let i = 0; i < 4; i += 1) {
    const error = normalCdf(x) - p
    const density = Math.exp(-0.5 * x * x) / Math.sqrt(2 * Math.PI)
    if (density === 0) break
    x -= error / density
  }
  return x
}

// ---------------------------------------------------------------------------
// 效应量与检验
// ---------------------------------------------------------------------------

/**
 * Cohen's d(Hedges 校正版)。
 * 分母用合并标准差,小样本时乘校正因子 J,避免高估效应量。
 */
export function cohensD(groupA, groupB) {
  const n1 = groupA.length
  const n2 = groupB.length
  if (n1 < 2 || n2 < 2) return { d: Number.NaN, kind: 'cohens-d' }
  const v1 = variance(groupA)
  const v2 = variance(groupB)
  const df = n1 + n2 - 2
  const pooled = Math.sqrt(((n1 - 1) * v1 + (n2 - 1) * v2) / df)
  if (!(pooled > 0)) return { d: Number.NaN, kind: 'cohens-d' }
  const raw = (mean(groupB) - mean(groupA)) / pooled
  // Hedges 校正因子 J ≈ 1 - 3/(4df-1)
  const J = 1 - 3 / (4 * df - 1)
  return { d: raw * J, kind: 'hedges-g', rawD: raw, corrected: true }
}

/**
 * 独立样本 t 检验。equalVariance=true 用合并方差(Student),
 * false 用 Welch 校正(不假设等方差,实践中更稳)。
 */
export function independentTTest(groupA, groupB, equalVariance = false) {
  const n1 = groupA.length
  const n2 = groupB.length
  const m1 = mean(groupA)
  const m2 = mean(groupB)
  const v1 = variance(groupA)
  const v2 = variance(groupB)
  const diff = m2 - m1
  if (equalVariance) {
    const df = n1 + n2 - 2
    const pooled = ((n1 - 1) * v1 + (n2 - 1) * v2) / df
    const se = Math.sqrt(pooled * (1 / n1 + 1 / n2))
    const t = diff / se
    return { test: 'student-t', t, df, p: tTestPValue(t, df), meanA: m1, meanB: m2, diff, se, nA: n1, nB: n2, varA: v1, varB: v2 }
  }
  const seA = v1 / n1
  const seB = v2 / n2
  const se = Math.sqrt(seA + seB)
  const t = diff / se
  // Welch–Satterthwaite 自由度
  const df = (seA + seB) ** 2 / (seA ** 2 / (n1 - 1) + seB ** 2 / (n2 - 1))
  return { test: 'welch-t', t, df, p: tTestPValue(t, df), meanA: m1, meanB: m2, diff, se, nA: n1, nB: n2, varA: v1, varB: v2 }
}

/** 配对样本 t 检验。两组长度必须相同,检验的是「差值」的均值是否为 0。 */
export function pairedTTest(before, after) {
  const n = Math.min(before.length, after.length)
  if (n < 2) return { test: 'paired-t', t: Number.NaN, df: 0, p: Number.NaN, error: 'too-few-pairs' }
  const diffs = []
  for (let i = 0; i < n; i += 1) diffs.push(after[i] - before[i])
  const md = mean(diffs)
  const sd = stdev(diffs)
  const se = sd / Math.sqrt(n)
  const df = n - 1
  const t = se > 0 ? md / se : md === 0 ? 0 : Number.POSITIVE_INFINITY
  return {
    test: 'paired-t',
    t,
    df,
    p: tTestPValue(t, df),
    meanDiff: md,
    sdDiff: sd,
    se,
    nPairs: n,
    meanBefore: mean(before.slice(0, n)),
    meanAfter: mean(after.slice(0, n)),
  }
}

/**
 * 均值差的置信区间(双侧)。
 * 独立样本用对应检验的 se 与 df;配对样本用差值的 se 与 df。
 *
 * 零方差保护:当标准误为 0(例如所有差值完全相同)时,`diff - t·0` 与 `diff + t·0`
 * 在 diff 本身是 ±Infinity 的情况下会算出 NaN,把一个「完全确定」的情形报成无意义区间。
 * 这种情形下正确的结论是「均值差精确等于 diff,区间宽度为 0」,所以直接返回退化区间。
 */
export function meanDifferenceCI(estimate, confidence = 0.95) {
  const { diff, se, df } = estimate
  if (!Number.isFinite(se) || !(df > 0)) return { low: Number.NaN, high: Number.NaN, level: confidence }
  if (se === 0) {
    if (!Number.isFinite(diff)) return { low: Number.NaN, high: Number.NaN, level: confidence, degenerate: true }
    return { low: diff, high: diff, level: confidence, width: 0, degenerate: true }
  }
  const alpha = 1 - confidence
  const tCrit = studentTQuantile(1 - alpha / 2, df)
  return { low: diff - tCrit * se, high: diff + tCrit * se, level: confidence, tCrit }
}

// ---------------------------------------------------------------------------
// 统计功效与样本量
// ---------------------------------------------------------------------------

/**
 * 两独立样本 t 检验的近似功效。
 * 用正态近似(忽略 t 分布与正态的差异),当每组样本量 ≥ 5 时误差可接受。
 * 主要用于判断「数据够不够」,不需要极致精度。
 */
export function twoSamplePower(nPerGroup, effectSize, alpha = 0.05) {
  if (!(nPerGroup > 1) || !Number.isFinite(effectSize)) return Number.NaN
  const delta = Math.abs(effectSize) * Math.sqrt(nPerGroup / 2)
  const zAlpha = normalQuantile(1 - alpha / 2)
  return normalCdf(delta - zAlpha) + normalCdf(-delta - zAlpha)
}

/**
 * 达到目标功效所需的最小每组样本量。向上取整后**复算一次功效**,
 * 因为正态近似在样本量小时会高估,复算能避免报出一个实际达不到的样本量。
 */
export function requiredSampleSize(effectSize, power = 0.8, alpha = 0.05) {
  if (!Number.isFinite(effectSize) || effectSize === 0) return Number.POSITIVE_INFINITY
  const zAlpha = normalQuantile(1 - alpha / 2)
  const zBeta = normalQuantile(power)
  const approx = (2 * (zAlpha + zBeta) ** 2) / effectSize ** 2
  let n = Math.max(2, Math.ceil(approx))
  // 复算:正态近似偏乐观,必要时继续加样本
  while (twoSamplePower(n, effectSize, alpha) < power && n < 1e7) n += 1
  return n
}

/** 实际达到的功效,以及是否达到目标。 */
export function achievedPower(nPerGroup, effectSize, alpha = 0.05) {
  const power = twoSamplePower(nPerGroup, effectSize, alpha)
  return { power, sufficient: Number.isFinite(power) && power >= 0.8 }
}
