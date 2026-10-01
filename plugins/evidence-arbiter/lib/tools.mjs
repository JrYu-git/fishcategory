// 工具层 —— 把统计核心包装成 AGH 可调用的 Agent 工具。
//
// 设计原则:工具只算「事实」,不下「结论」。
//   工具返回:均值、标准差、p 值、效应量、功效……这些是客观数字。
//   判定留给 Skill:由模型按判定规则给出四态裁决。
// 这样四态裁决是模型的判断结果,而不是工具里写死的 if-else,闭环才成立。

import { readFileSync, statSync } from 'node:fs'
import { resolve } from 'node:path'
import {
  mean,
  variance,
  stdev,
  outliers,
  independentTTest,
  pairedTTest,
  cohensD,
  meanDifferenceCI,
  achievedPower,
  requiredSampleSize,
  incompleteBeta,
} from './stats.mjs'
import { TYPEBOX_KIND, READ_ONLY_META, ok, fail } from './typebox.mjs'

const MAX_FILE_BYTES = 4 * 1024 * 1024
const MAX_ROWS = 200000

// ---------------------------------------------------------------------------
// 数据读取
// ---------------------------------------------------------------------------

/** 从一行文本里挑出所有数字,支持逗号、制表符、空格、分号分隔。 */
function numbersIn(line) {
  const found = line.match(/-?\d+(?:\.\d+)?(?:[eE][-+]?\d+)?/g)
  if (!found) return []
  return found.map(Number).filter((v) => Number.isFinite(v))
}

/**
 * 解析数据文件。支持两种格式:
 *   CSV:  每行一个数字;或两列「组名,数值」;或表头 + 两列
 *   JSON: {"before":[...], "after":[...]}  或  {"A":[...], "B":[...]}
 */
function parseData(path) {
  const absolute = resolve(path)
  let stat
  try {
    stat = statSync(absolute)
  } catch {
    return { ok: false, code: 'file-not-found', path: absolute }
  }
  if (!stat.isFile()) return { ok: false, code: 'not-a-file', path: absolute }
  if (stat.size > MAX_FILE_BYTES) return { ok: false, code: 'file-too-large', path: absolute, size: stat.size }

  let text
  try {
    text = readFileSync(absolute, 'utf8')
  } catch {
    return { ok: false, code: 'file-unreadable', path: absolute }
  }

  const trimmed = text.trim()
  if (trimmed === '') return { ok: false, code: 'empty-file', path: absolute }

  // JSON 分支
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    let data
    try {
      data = JSON.parse(trimmed)
    } catch {
      return { ok: false, code: 'invalid-json', path: absolute }
    }
    if (Array.isArray(data)) {
      const values = data.filter((v) => typeof v === 'number' && Number.isFinite(v))
      if (values.length === 0) return { ok: false, code: 'no-numbers', path: absolute }
      return {
        ok: true,
        path: absolute,
        format: 'json-array',
        groups: [{ name: 'values', values }],
        rowCount: values.length,
      }
    }
    if (data && typeof data === 'object') {
      const groups = []
      for (const [name, value] of Object.entries(data)) {
        if (!Array.isArray(value)) continue
        const values = value.filter((v) => typeof v === 'number' && Number.isFinite(v))
        if (values.length > 0) groups.push({ name, values })
      }
      if (groups.length === 0) return { ok: false, code: 'no-numeric-groups', path: absolute }
      return {
        ok: true,
        path: absolute,
        format: 'json-object',
        groups,
        rowCount: groups.reduce((sum, g) => sum + g.values.length, 0),
      }
    }
    return { ok: false, code: 'unsupported-json-shape', path: absolute }
  }

  // 文本分支:按行分析
  const lines = trimmed.split(/\r?\n/).filter((line) => line.trim() !== '')
  if (lines.length > MAX_ROWS) return { ok: false, code: 'too-many-rows', path: absolute, rowCount: lines.length }

  // 判断是不是「组名,数值」的两列格式
  const twoColumnPattern = /^\s*[^,;\t]+\s*[,;\t]\s*-?\d/
  const twoColumn = lines.filter((line) => twoColumnPattern.test(line)).length
  const isTwoColumn = twoColumn >= Math.max(2, lines.length * 0.8)

  if (isTwoColumn) {
    const byGroup = new Map()
    let skipped = 0
    for (const line of lines) {
      const parts = line.split(/[,;\t]/)
      if (parts.length < 2) {
        skipped += 1
        continue
      }
      const name = parts[0].trim()
      const value = Number(parts[1].trim())
      if (!Number.isFinite(value)) {
        skipped += 1
        continue
      }
      if (!byGroup.has(name)) byGroup.set(name, [])
      byGroup.get(name).push(value)
    }
    const groups = [...byGroup.entries()].map(([name, values]) => ({ name, values }))
    if (groups.length === 0) return { ok: false, code: 'no-numbers', path: absolute, skippedRows: skipped }
    return {
      ok: true,
      path: absolute,
      format: 'two-column',
      groups,
      rowCount: groups.reduce((sum, g) => sum + g.values.length, 0),
      ...(skipped ? { skippedRows: skipped } : {}),
    }
  }

  // 单列格式
  const values = []
  let skipped = 0
  for (const line of lines) {
    const nums = numbersIn(line)
    if (nums.length === 1) values.push(nums[0])
    else if (nums.length === 0) skipped += 1
    else values.push(...nums)
  }
  if (values.length === 0) return { ok: false, code: 'no-numbers', path: absolute, skippedRows: skipped }
  return {
    ok: true,
    path: absolute,
    format: 'single-column',
    groups: [{ name: 'values', values }],
    rowCount: values.length,
    ...(skipped ? { skippedRows: skipped } : {}),
  }
}

// ---------------------------------------------------------------------------
// 统计摘要
// ---------------------------------------------------------------------------

function describeGroup(group) {
  const v = group.values
  const n = v.length
  const sorted = [...v].sort((a, b) => a - b)
  const m = mean(v)
  const s = n >= 2 ? stdev(v) : Number.NaN
  const se = n >= 2 ? s / Math.sqrt(n) : Number.NaN
  return {
    name: group.name,
    n,
    mean: m,
    median: n % 2 === 1 ? sorted[(n - 1) / 2] : (sorted[n / 2 - 1] + sorted[n / 2]) / 2,
    stdev: s,
    standardError: se,
    variance: n >= 2 ? variance(v) : Number.NaN,
    min: sorted[0],
    max: sorted[n - 1],
    // 变异系数:标准差相对均值的大小,用来粗略看数据是否稳定
    coefficientOfVariation: m !== 0 && Number.isFinite(s) ? s / Math.abs(m) : Number.NaN,
    outliers: outliers(v),
  }
}

/** 推荐的效应量门槛:0.2 小 / 0.5 中 / 0.8 大(Cohen 惯例)。 */
function effectSizeLabel(d) {
  const a = Math.abs(d)
  if (!Number.isFinite(a)) return 'unknown'
  if (a < 0.2) return 'negligible'
  if (a < 0.5) return 'small'
  if (a < 0.8) return 'medium'
  return 'large'
}

function analyze(groupA, groupB, options) {
  const { alpha = 0.05, equalVariance = false, paired = false } = options ?? {}
  const result = {
    alpha,
    groupA: describeGroup(groupA),
    groupB: describeGroup(groupB),
  }

  const nA = groupA.values.length
  const nB = groupB.values.length
  const pairedPossible = nA === nB
  const usePaired = paired === true

  // 样本量不足以检验前提时(每组 < 3),拒绝给出推断统计量。
  //
  // 理由:此时方差估计的自由度只有 1,方差齐性检验在数学上不成立,
  // 硬算出来的 p 值和功效是「看似精确的垃圾」。工具必须与 evidence_assumptions
  // 的结论保持一致,否则会出现「前提说不能用,却照样给了 p 值」的自相矛盾。
  const ASSUMPTION_MINIMUM = 3
  if (nA < ASSUMPTION_MINIMUM || nB < ASSUMPTION_MINIMUM) {
    result.assumptionsTestable = false
    result.error = {
      code: 'insufficient-for-inference',
      message:
        `每组至少需要 ${ASSUMPTION_MINIMUM} 个样本才能检验 t 检验的前提假设,` +
        `当前为 ${nA} 与 ${nB}。因此不给出 p 值与统计功效 —— 此前提下它们不可信。` +
        `请先用 evidence_assumptions 查看前提状态,并考虑增加样本量。`,
      nA,
      nB,
    }
    return result
  }

  result.assumptionsTestable = true

  if (usePaired && !pairedPossible) {
    result.error = {
      code: 'paired-requires-equal-length',
      message: `配对检验要求两组长度相同,当前为 ${nA} 与 ${nB}`,
    }
    return result
  }

  const estimate = usePaired
    ? pairedTTest(groupA.values, groupB.values)
    : independentTTest(groupA.values, groupB.values, equalVariance)

  result.test = estimate

  // 效应量
  const effect = cohensD(groupA.values, groupB.values)
  result.effectSize = {
    value: effect.d,
    kind: effect.kind,
    magnitude: effectSizeLabel(effect.d),
  }

  // 置信区间
  result.confidenceInterval = meanDifferenceCI(estimate, 1 - alpha)

  // 统计功效
  const nPerGroup = usePaired
    ? groupA.values.length
    : Math.min(groupA.values.length, groupB.values.length)
  const power = achievedPower(nPerGroup, effect.d, alpha)
  result.power = {
    nPerGroup,
    achieved: power.power,
    target: 0.8,
    sufficient: power.sufficient,
  }
  result.requiredSampleSize = requiredSampleSize(effect.d, 0.8, alpha)

  // 一个便于阅读的判断提示(不是裁决,裁决在 Skill 里做)
  result.significance = {
    pValue: estimate.p,
    df: estimate.df,
    isSignificant: Number.isFinite(estimate.p) && estimate.p < alpha,
    direction: estimate.diff !== undefined ? (estimate.diff > 0 ? 'B-higher' : estimate.diff < 0 ? 'A-higher' : 'no-difference') : (estimate.meanDiff > 0 ? 'B-higher' : estimate.meanDiff < 0 ? 'A-higher' : 'no-difference'),
  }

  return result
}

// ---------------------------------------------------------------------------
// 工具定义
// ---------------------------------------------------------------------------

export function createTools() {
  return [
    {
      name: 'evidence_load_data',
      description:
        '读取一个 CSV/TXT/JSON 数据文件,报告它的格式、分组和每组的样本量。只读取,不修改任何文件。用它来确认数据能被正确解析,并拿到分组名称供后续工具使用。',
      parameters: {
        [TYPEBOX_KIND]: 'Object',
        type: 'object',
        properties: {
          path: { [TYPEBOX_KIND]: 'String', type: 'string', minLength: 1, description: '数据文件路径' },
        },
        required: ['path'],
        additionalProperties: false,
      },
      meta: READ_ONLY_META,
      async execute({ path }) {
        const parsed = parseData(path)
        if (!parsed.ok) return fail(parsed.code, `无法读取数据文件:${parsed.code}`, { path: parsed.path })
        return ok({
          ok: true,
          path: parsed.path,
          format: parsed.format,
          rowCount: parsed.rowCount,
          groupCount: parsed.groups.length,
          groups: parsed.groups.map((g) => ({ name: g.name, n: g.values.length, preview: g.values.slice(0, 8) })),
          ...(parsed.skippedRows ? { skippedRows: parsed.skippedRows } : {}),
        })
      },
    },

    {
      name: 'evidence_summarize',
      description:
        '对两个数据文件做完整统计对比:每组的均值、标准差、样本量,两组差异的 t 检验(t 值、自由度、p 值)、效应量 Cohen d、均值差置信区间、统计功效,以及达到 80% 功效所需的样本量。工具只返回客观数字,不下结论。',
      parameters: {
        [TYPEBOX_KIND]: 'Object',
        type: 'object',
        properties: {
          pathA: { [TYPEBOX_KIND]: 'String', type: 'string', minLength: 1, description: 'A 组(改动前/对照组)数据文件路径' },
          pathB: { [TYPEBOX_KIND]: 'String', type: 'string', minLength: 1, description: 'B 组(改动后/实验组)数据文件路径' },
          alpha: { [TYPEBOX_KIND]: 'Number', type: 'number', minimum: 0.000001, maximum: 0.5, description: '显著性水平,默认 0.05' },
          paired: { [TYPEBOX_KIND]: 'Boolean', type: 'boolean', description: '是否为配对样本(同一对象改动前后各测一次)。为 true 时两组长度必须相同。默认 false。' },
          equalVariance: { [TYPEBOX_KIND]: 'Boolean', type: 'boolean', description: '是否假设两组方差相等(Student t 检验)。默认 false,即使用更稳健的 Welch 校正。' },
        },
        required: ['pathA', 'pathB'],
        additionalProperties: false,
      },
      meta: READ_ONLY_META,
      async execute({ pathA, pathB, alpha, paired, equalVariance }) {
        const a = parseData(pathA)
        if (!a.ok) return fail(a.code, `A 组数据无法读取:${a.code}`, { path: a.path })
        const b = parseData(pathB)
        if (!b.ok) return fail(b.code, `B 组数据无法读取:${b.code}`, { path: b.path })

        // 多组数据时优先用命名线索挑选,否则取第一组
        const pick = (parsed, fallbackName) => {
          if (parsed.groups.length === 1) {
            const only = parsed.groups[0]
            return { ...only, name: only.name || fallbackName }
          }
          const byName =
            parsed.groups.find((g) => /before|control|pre|对照|改前/i.test(g.name)) ??
            parsed.groups.find((g) => /after|treat|exp|post|实验|改后/i.test(g.name))
          const chosen = byName ?? parsed.groups[0]
          return { ...chosen, name: chosen.name || fallbackName }
        }

        const groupA = pick(a, 'A')
        const groupB = pick(b, 'B')

        if (groupA.values.length < 2 || groupB.values.length < 2)
          return fail('too-few-samples', '每组至少需要 2 个样本才能做统计检验', {
            nA: groupA.values.length,
            nB: groupB.values.length,
          })

        return ok({
          ok: true,
          ...analyze(groupA, groupB, {
            alpha: alpha ?? 0.05,
            paired: paired ?? false,
            equalVariance: equalVariance ?? false,
          }),
          sources: { pathA: a.path, pathB: b.path, formatA: a.format, formatB: b.format },
        })
      },
    },

    {
      name: 'evidence_assumptions',
      description:
        '检查两组数据是否满足 t 检验的前提假设:样本量下限、方差齐性(F 检验)、以及分布对称性(偏度)。返回每项检查是否通过。如果前提不满足,调用方应当选择不假设等方差的检验,或判定为「检验不能用」。',
      parameters: {
        [TYPEBOX_KIND]: 'Object',
        type: 'object',
        properties: {
          pathA: { [TYPEBOX_KIND]: 'String', type: 'string', minLength: 1, description: 'A 组数据文件路径' },
          pathB: { [TYPEBOX_KIND]: 'String', type: 'string', minLength: 1, description: 'B 组数据文件路径' },
          alpha: { [TYPEBOX_KIND]: 'Number', type: 'number', minimum: 0.000001, maximum: 0.5, description: '方差齐性检验的显著性水平,默认 0.05' },
        },
        required: ['pathA', 'pathB'],
        additionalProperties: false,
      },
      meta: READ_ONLY_META,
      async execute({ pathA, pathB, alpha }) {
        const a = parseData(pathA)
        if (!a.ok) return fail(a.code, `A 组数据无法读取:${a.code}`)
        const b = parseData(pathB)
        if (!b.ok) return fail(b.code, `B 组数据无法读取:${b.code}`)
        const groupA = a.groups[0]
        const groupB = b.groups[0]
        const level = alpha ?? 0.05
        const nA = groupA.values.length
        const nB = groupB.values.length

        // 样本量下限分三档,把「能不能算」「算得准不准」「能不能检验前提」分开:
        //   n < 3   → fail:方差估计的自由度只有 1,方差齐性检验在数学上无意义,
        //             整个 t 检验的前提无法成立 —— 这是「检验不能用」而非「功效低」
        //   3 ≤ n < 5 → warn:能算,但功效低,结论不可靠
        //   n ≥ 5   → pass
        const assumptionMinimum = 3
        const reliableMinimum = 5
        const canTestAssumptions = nA >= assumptionMinimum && nB >= assumptionMinimum
        const reliable = nA >= reliableMinimum && nB >= reliableMinimum
        const sampleSizeStatus = !canTestAssumptions ? 'fail' : reliable ? 'pass' : 'warn'

        // 方差齐性:F 检验 = 较大方差 / 较小方差,查 F 分布尾概率。
        // 每组自由度 = n-1,所以 n=2 时自由度只有 1,检验不可靠 —— 此时不报数值,只报无法检验。
        let varianceRatio = Number.NaN
        let varianceTestP = Number.NaN
        let equalVarianceStatus = 'fail'
        let varianceDetail = '样本量不足(每组至少 3 个),方差齐性检验在数学上不成立'
        if (canTestAssumptions) {
          const vA = variance(groupA.values)
          const vB = variance(groupB.values)
          if (vA > 0 && vB > 0) {
            const ratio = vA >= vB ? vA / vB : vB / vA
            varianceRatio = ratio
            const df1 = vA >= vB ? nA - 1 : nB - 1
            const df2 = vA >= vB ? nB - 1 : nA - 1
            // F 分布上尾概率 = 1 - I_{df1*x/(df1*x+df2)}(df1/2, df2/2)
            varianceTestP = fUpperTail(ratio, df1, df2)
            const equalVariancePass = varianceTestP >= level
            equalVarianceStatus = equalVariancePass ? 'pass' : 'warn'
            varianceDetail = `方差比 = ${ratio.toFixed(4)},F 检验 p = ${varianceTestP.toFixed(6)}(p < ${level} 表示方差不齐)`
          } else {
            varianceDetail = '无法计算方差比(某组方差为 0,所有观测值相同)'
          }
        }

        // 偏度:衡量分布对称性。|偏度| > 2 时正态假设值得怀疑
        const skewA = skewness(groupA.values)
        const skewB = skewness(groupB.values)
        const symmetryOk = Math.abs(skewA) <= 2 && Math.abs(skewB) <= 2

        const checks = [
          {
            id: 'sample-size',
            status: sampleSizeStatus,
            pass: sampleSizeStatus !== 'fail',
            detail: !canTestAssumptions
              ? `A 组 n=${nA},B 组 n=${nB};每组至少需要 ${assumptionMinimum} 个样本,方差齐性检验才成立(当前前提无法检验,整个 t 检验不可用)`
              : reliable
                ? `A 组 n=${nA},B 组 n=${nB};样本量足够`
                : `A 组 n=${nA},B 组 n=${nB};可以计算,但每组少于 ${reliableMinimum} 个时功效很低,结论不可靠,请结合功效与所需样本量一并判断`,
            nA,
            nB,
          },
          {
            id: 'equal-variance',
            status: equalVarianceStatus,
            pass: equalVarianceStatus !== 'fail',
            detail: varianceDetail,
            varianceRatio,
            pValue: varianceTestP,
            recommendation:
              equalVarianceStatus === 'fail'
                ? '样本量不足以检验方差齐性,无法判断该用哪种 t 检验'
                : equalVarianceStatus === 'pass'
                  ? '可使用 Student t 检验'
                  : '建议使用 Welch t 检验(不假设等方差)',
          },
          {
            id: 'symmetry',
            status: canTestAssumptions ? (symmetryOk ? 'pass' : 'warn') : 'fail',
            pass: canTestAssumptions && symmetryOk,
            detail: canTestAssumptions
              ? `偏度 A=${skewA.toFixed(4)},B=${skewB.toFixed(4)};|偏度| > 2 时正态假设可疑`
              : '样本量过小,偏度估计不可靠',
            skewnessA: skewA,
            skewnessB: skewB,
          },
        ]

        return ok({
          ok: true,
          alpha: level,
          allPassed: checks.every((c) => c.status === 'pass'),
          hasFailure: checks.some((c) => c.status === 'fail'),
          checks,
          note: 'status 为 warn 表示前提可疑但不致命;为 fail 表示当前数据无法进行该检验。结论请结合判定规则与功效一并判断。',
        })
      },
    },
  ]
}

/** F 分布上尾概率 P(F > x),用不完全贝塔函数表达。 */
function fUpperTail(x, df1, df2) {
  if (!(x > 0) || !(df1 > 0) || !(df2 > 0)) return Number.NaN
  const z = (df1 * x) / (df1 * x + df2)
  return 1 - incompleteBeta(df1 / 2, df2 / 2, z)
}

/** 偏度(样本三阶标准化矩)。 */
function skewness(values) {
  const n = values.length
  if (n < 3) return Number.NaN
  const m = mean(values)
  const s = stdev(values)
  if (!(s > 0)) return 0
  let sum = 0
  for (const v of values) sum += ((v - m) / s) ** 3
  // 样本偏度的有偏估计,小样本下用 n/((n-1)(n-2)) 校正
  return (n / ((n - 1) * (n - 2))) * sum
}

export { parseData, analyze, describeGroup }
