// 统计算法自检 —— 对拍公开的已知真值。
//
// 用法:  node plugins/evidence-arbiter/tools/verify-stats.mjs
//
// 这些期望值都是教科书/标准表里公开的数字,不是我们自己算出来的。
// 任何一项对不上,说明算法有 bug,必须先修再往下走。

import {
  mean,
  variance,
  stdev,
  logGamma,
  incompleteBeta,
  normalCdf,
  normalQuantile,
  studentTCdf,
  studentTQuantile,
  tTestPValue,
  twoSamplePower,
  requiredSampleSize,
  independentTTest,
  pairedTTest,
  cohensD,
  meanDifferenceCI,
} from '../lib/stats.mjs'

let passed = 0
let failed = 0

function closeTo(actual, expected, tolerance, label) {
  const ok = Number.isFinite(actual) && Math.abs(actual - expected) <= tolerance
  if (ok) {
    passed += 1
    console.log(`  ✓ ${label}: ${actual}`)
  } else {
    failed += 1
    console.log(`  ✗ ${label}: 得到 ${actual},期望 ${expected} (容差 ${tolerance})`)
  }
}

console.log('=== 1. 描述统计 ===')
closeTo(mean([1, 2, 3, 4, 5]), 3, 0, 'mean([1..5]) = 3')
// 样本方差(除以 n-1):数据 2,4,4,4,5,5,7,9 → 均值5,离差平方和32,32/7≈4.5714
closeTo(variance([2, 4, 4, 4, 5, 5, 7, 9]), 32 / 7, 1e-12, 'variance 已知数据集 = 32/7')
closeTo(stdev([2, 4, 4, 4, 5, 5, 7, 9]), Math.sqrt(32 / 7), 1e-12, 'stdev = sqrt(32/7)')

console.log('')
console.log('=== 2. 对数伽马函数 ln Γ(z) ===')
// 已知精确值:Γ(5)=24 → ln24≈3.1780538303479458
closeTo(logGamma(5), Math.log(24), 1e-12, 'ln Γ(5) = ln 24')
// Γ(0.5)=√π → ln√π≈0.5723649429247001
closeTo(logGamma(0.5), Math.log(Math.sqrt(Math.PI)), 1e-12, 'ln Γ(0.5) = ln √π')
// Γ(1)=1 → ln1=0
closeTo(logGamma(1), 0, 1e-12, 'ln Γ(1) = 0')
// Γ(10)=362880 → ln362880≈12.801827480081469
closeTo(logGamma(10), Math.log(362880), 1e-11, 'ln Γ(10) = ln 9!')

console.log('')
console.log('=== 3. 标准正态分布 ===')
closeTo(normalCdf(0), 0.5, 1e-7, 'Φ(0) = 0.5')
closeTo(normalCdf(1), 0.8413447460685429, 1e-6, 'Φ(1) = 0.8413447')
closeTo(normalCdf(1.96), 0.9750021048517795, 1e-6, 'Φ(1.96) = 0.9750021')
closeTo(normalCdf(-1.96), 0.0249978951482205, 1e-6, 'Φ(-1.96) = 0.0249979')
closeTo(normalCdf(2.5758), 0.995, 1e-6, 'Φ(2.5758) ≈ 0.995')
// 逆函数往返。修掉牛顿精修的 bug 后,这里可以收紧到 1e-9。
closeTo(normalQuantile(0.975), 1.959963984540054, 1e-9, 'Φ⁻¹(0.975) = 1.959964')
closeTo(normalQuantile(0.8), 0.8416212335729143, 1e-9, 'Φ⁻¹(0.8) = 0.8416212')
closeTo(normalQuantile(0.5), 0, 1e-12, 'Φ⁻¹(0.5) = 0')
// 往返一致性:Φ⁻¹ 与 Φ 必须互为逆函数
for (const p of [0.001, 0.025, 0.5, 0.9, 0.999]) {
  const roundTrip = normalCdf(normalQuantile(p))
  closeTo(roundTrip, p, 1e-9, `Φ(Φ⁻¹(${p})) = ${p}`)
}

console.log('')
console.log('=== 4. 学生 t 分布(对照标准 t 表) ===')
// 容差说明:studentTCdf 依赖的误差函数用的是 Abramowitz & Stegun 7.1.26 有理逼近,
// 自身绝对误差约 1e-7,所以下游 p 值的精度上限就在这里。容差取 1e-5:
// 既覆盖近似误差,又紧到能发现真正的回归(之前写 1e-4 太松,实际误差只有 ~6e-6)。
closeTo(studentTCdf(2.228, 10), 0.975, 1e-5, 'df=10 t=2.228 → CDF=0.975')
// t 表:df=1,双侧 0.05 → 临界值 12.706
closeTo(studentTCdf(12.706, 1), 0.975, 1e-5, 'df=1 t=12.706 → CDF=0.975')
// t 表:df=30,双侧 0.05 → 临界值 2.042
closeTo(studentTCdf(2.042, 30), 0.975, 1e-5, 'df=30 t=2.042 → CDF=0.975')
// t 表:df=100,双侧 0.05 → 临界值 1.984
closeTo(studentTCdf(1.984, 100), 0.975, 1e-5, 'df=100 t=1.984 → CDF=0.975')
// 对称性
closeTo(studentTCdf(0, 5), 0.5, 1e-12, 'df=5 t=0 → CDF=0.5')
// 逆函数往返
closeTo(studentTQuantile(0.975, 10), 2.2281388519649385, 1e-6, 'df=10 CDF⁻¹(0.975)=2.228139')
closeTo(studentTQuantile(0.975, 30), 2.0422724563012373, 1e-6, 'df=30 CDF⁻¹(0.975)=2.042272')

console.log('')
console.log('=== 5. p 值 ===')
// t=2.228, df=10 双侧 p 应为 0.05
closeTo(tTestPValue(2.2281388519649385, 10), 0.05, 1e-9, 'df=10 t=2.228139 → p=0.05')
closeTo(tTestPValue(0, 10), 1, 1e-12, 't=0 → p=1')
// t=1.812461, df=10 双侧 p=0.1
closeTo(tTestPValue(1.8124611228107335, 10), 0.1, 1e-8, 'df=10 t=1.812461 → p=0.1')

console.log('')
console.log('=== 6. 不完全贝塔函数 ===')
// I_0.5(1,1) = 0.5(均匀分布)
closeTo(incompleteBeta(1, 1, 0.5), 0.5, 1e-12, 'I_0.5(1,1) = 0.5')
// I_x(a,b) 在 x=1 时为 1
closeTo(incompleteBeta(2, 3, 1), 1, 1e-12, 'I_1(2,3) = 1')
// 边界
closeTo(incompleteBeta(2, 3, 0), 0, 1e-12, 'I_0(2,3) = 0')

console.log('')
console.log('=== 7. 统计功效与样本量 ===')
// 已知基准:d=0.5,每组 64 时功效约 0.80(经典样本量公式结果)
const p64 = twoSamplePower(64, 0.5)
const powerOk = p64 > 0.78 && p64 < 0.82
if (powerOk) {
  passed += 1
  console.log(`  ✓ 每组64、d=0.5 → 功效 ${p64.toFixed(4)} (应在 0.80 附近)`)
} else {
  failed += 1
  console.log(`  ✗ 每组64、d=0.5 → 功效 ${p64},期望约 0.80`)
}
// 样本量互逆:d=0.5 需要约 64 例
const nNeeded = requiredSampleSize(0.5, 0.8)
closeTo(nNeeded, 64, 4, 'd=0.5 达 0.8 功效所需每组样本量 ≈ 64')
// 效应量越大,所需样本越少
const nBig = requiredSampleSize(1.0, 0.8)
const nSmall = requiredSampleSize(0.2, 0.8)
if (nBig < nNeeded && nNeeded < nSmall) {
  passed += 1
  console.log(`  ✓ 单调性:d=1.0 需 ${nBig} < d=0.5 需 ${nNeeded} < d=0.2 需 ${nSmall}`)
} else {
  failed += 1
  console.log(`  ✗ 单调性异常: ${nBig}, ${nNeeded}, ${nSmall}`)
}

console.log('')
console.log('=== 8. 端到端:完整检验 ===')

// 案例一:两组明显不同,应判为显著
const a1 = [100, 120, 90, 110, 105, 115, 95, 125]
const b1 = [128, 143, 119, 151, 110, 139, 122, 145]
const r1 = independentTTest(a1, b1, false)
console.log(`  Welch 检验: t=${r1.t.toFixed(4)}, df=${r1.df.toFixed(2)}, p=${r1.p.toFixed(6)}`)
if (r1.p < 0.05) {
  passed += 1
  console.log('  ✓ 明显差异 → p < 0.05')
} else {
  failed += 1
  console.log('  ✗ 明显差异却判为不显著')
}
const d1 = cohensD(a1, b1)
console.log(`  Cohen's d = ${d1.d.toFixed(4)} (${d1.kind})`)

// 案例二:两组同分布,应判为不显著
// 注意:这是真实随机数据的近似同分布案例
const a2 = [10, 12, 11, 13, 9, 14, 10, 12]
const b2 = [11, 10, 13, 12, 12, 11, 9, 14]
const r2 = independentTTest(a2, b2, false)
console.log(`  同分布案例: t=${r2.t.toFixed(4)}, p=${r2.p.toFixed(4)}`)
if (r2.p >= 0.05) {
  passed += 1
  console.log('  ✓ 近似同分布 → p ≥ 0.05')
} else {
  failed += 1
  console.log('  ✗ 近似同分布却判为显著')
}

// 案例三:配对检验
const before = [100, 102, 98, 105, 99, 101, 103, 97]
const after = [104, 106, 102, 109, 103, 105, 107, 101]
const r3 = pairedTTest(before, after)
console.log(`  配对检验: t=${r3.t.toFixed(4)}, df=${r3.df}, p=${r3.p.toFixed(6)}, 均值差=${r3.meanDiff}`)
if (r3.p < 0.05 && Math.abs(r3.meanDiff - 4) < 1e-12) {
  passed += 1
  console.log('  ✓ 配对差恒为 +4 → 高度显著,均值差正确')
} else {
  failed += 1
  console.log('  ✗ 配对检验结果异常')
}

console.log('')
console.log('=== 9. 零方差边界(回归测试) ===')
// 所有差值完全相同 → 标准差为 0 → t 为 Infinity。
// 旧代码里 diff - t*0 会算出 NaN,把「完全确定」报成无意义区间。这里锁住修复。
const flatBefore = [10, 20, 30, 40, 50, 60, 70, 80]
const flatAfter = [14, 24, 34, 44, 54, 64, 74, 84] // 每个都 +4
const rFlat = pairedTTest(flatBefore, flatAfter)
const ciFlat = meanDifferenceCI(rFlat)
console.log(`  零方差配对: t=${rFlat.t}, se=${rFlat.se}, 均值差=${rFlat.meanDiff}`)
console.log(`  置信区间: [${ciFlat.low}, ${ciFlat.high}], degenerate=${Boolean(ciFlat.degenerate)}`)
if (
  rFlat.t === Number.POSITIVE_INFINITY &&
  rFlat.p === 0 &&
  ciFlat.low === 4 &&
  ciFlat.high === 4 &&
  ciFlat.degenerate === true
) {
  passed += 1
  console.log('  ✓ 零方差 → t=∞、p=0、区间退化为 [4,4],不再产生 NaN')
} else {
  failed += 1
  console.log('  ✗ 零方差处理异常,置信区间出现 NaN 或非退化值')
}

// 标准误为 NaN 的情形必须如实报告,不能假装有区间
const ciBad = meanDifferenceCI({ diff: 1, se: Number.NaN, df: 10 })
if (Number.isNaN(ciBad.low) && Number.isNaN(ciBad.high)) {
  passed += 1
  console.log('  ✓ se=NaN → 区间返回 NaN,不编造数字')
} else {
  failed += 1
  console.log('  ✗ se=NaN 时未返回 NaN')
}

console.log('')
console.log('========================================')
console.log(`通过 ${passed} 项,失败 ${failed} 项`)
console.log('========================================')
if (failed > 0) {
  console.log('')
  console.log('有失败项 —— 统计算法必须修好才能继续。')
  process.exitCode = 1
} else {
  console.log('')
  console.log('全部通过,统计算法可用于后续工具。')
}
