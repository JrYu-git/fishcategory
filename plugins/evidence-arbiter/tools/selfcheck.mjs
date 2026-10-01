// 插件离线自检 —— 不需要 AGH,直接验证工具定义与实际行为。
//
// 用法: node D:\AgnesU039\code-review-agent\plugins\evidence-arbiter\tools\selfcheck.mjs
//
// 检查三件事:
//   1. 插件能加载,manifest 与导出的对象一致
//   2. 每个工具的参数是「带 TypeBox 标记的 Schema」—— 这是 AGH 能否调用它的前提
//   3. 工具在真实样例数据上的行为是否符合预期

import { writeFileSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { evidenceArbiter, listToolDefinitions } from '../index.mjs'

let passed = 0
let failed = 0
const check = (condition, label, detail = '') => {
  if (condition) {
    passed += 1
    console.log(`  ✓ ${label}`)
  } else {
    failed += 1
    console.log(`  ✗ ${label}${detail ? ` —— ${detail}` : ''}`)
  }
}

const KIND = Symbol.for('TypeBox.Kind')

/** 递归确认 Schema 每层都带了 TypeBox 标记。 */
function schemaIsTagged(node, path = 'root') {
  if (node === null || typeof node !== 'object') return { ok: true }
  if (Array.isArray(node)) return { ok: true }
  if (typeof node[KIND] !== 'string') return { ok: false, where: path, reason: '缺少 TypeBox kind 标记' }
  if (node.type === 'object' && node.properties) {
    for (const [key, child] of Object.entries(node.properties)) {
      const sub = schemaIsTagged(child, `${path}.properties.${key}`)
      if (!sub.ok) return sub
    }
  }
  if (node.type === 'array' && node.items) {
    const sub = schemaIsTagged(node.items, `${path}.items`)
    if (!sub.ok) return sub
  }
  return { ok: true }
}

console.log('=== 1. 插件加载与清单一致性 ===')
check(typeof evidenceArbiter === 'object' && evidenceArbiter !== null, 'index.mjs 导出了插件对象')
check(Array.isArray(evidenceArbiter.inject) && evidenceArbiter.inject.includes('extension'), "插件声明 inject: ['extension']")
check(typeof evidenceArbiter.apply === 'function', '插件有 apply 方法')

const definitions = listToolDefinitions()
check(definitions.length === 3, `注册了 3 个工具(实际 ${definitions.length})`)

console.log('')
console.log('=== 2. 工具定义合法性 ===')
for (const tool of definitions) {
  console.log(`  工具 ${tool.name}`)
  check(typeof tool.name === 'string' && /^[a-z][a-z0-9_]*$/.test(tool.name), `  名称格式合法`)
  check(typeof tool.description === 'string' && tool.description.length > 20, `  有实质性描述(${tool.description?.length ?? 0} 字)`)

  const tagged = schemaIsTagged(tool.parameters, tool.name)
  check(tagged.ok, `  参数 Schema 每层都有 TypeBox 标记`, tagged.ok ? '' : `${tagged.where}: ${tagged.reason}`)

  check(tool.parameters.type === 'object', `  参数是 object 类型`)
  check(tool.parameters.additionalProperties === false, `  已关闭额外属性`)
  check(Array.isArray(tool.parameters.required) && tool.parameters.required.length > 0, `  声明了必填字段`)

  // 只读声明必须真实:本插件不写文件、不联网
  check(tool.meta?.isReadOnly === true, `  声明只读`)
  check(tool.meta?.isDestructive === false, `  声明非破坏性`)
  check(tool.meta?.isOpenWorld === false, `  声明封闭世界`)
  check(tool.meta?.requiresApproval === 'never', `  声明无需审批`)
}

console.log('')
console.log('=== 3. 真实样例行为 ===')

const dir = mkdtempSync(join(tmpdir(), 'ea-selfcheck-'))

// 样例一:真提升(差异明显,样本足)
const before = [100, 118, 92, 105, 95, 130, 88, 112, 101, 99, 108, 96]
const after = [128, 143, 119, 151, 110, 139, 122, 145, 130, 126, 138, 124]
writeFileSync(join(dir, 'before.csv'), before.join('\n'))
writeFileSync(join(dir, 'after.csv'), after.join('\n'))

// 样例二:近似同分布
const sameA = [10, 12, 11, 13, 9, 14, 10, 12, 11, 13, 12, 10]
const sameB = [11, 10, 13, 12, 12, 11, 9, 14, 10, 12, 13, 11]
writeFileSync(join(dir, 'sameA.csv'), sameA.join('\n'))
writeFileSync(join(dir, 'sameB.csv'), sameB.join('\n'))

// 样例三:样本量极小但差异巨大 —— 注意这种情况功效其实很高
writeFileSync(join(dir, 'tinyA.csv'), '100\n102\n98')
writeFileSync(join(dir, 'tinyB.csv'), '140\n138\n145')

// 样例四:效应量小 + 样本量小 —— 真正的「数据不够」
//
// 设计要点(容易搞错的地方):效应量 = 均值差 / 标准差,两者都要算进去。
// 只把差异缩小、却把方差也弄得极小(比如 10.0/10.1/9.9 这种),效应量反而巨大,
// 5 个样本就够 —— 那不是「数据不够」。
// 这里:B 组恰好比 A 组每个值大 1,标准差约 2,所以 d ≈ 0.5(中等偏小),
// 每组 10 个样本在这种效应下功效不足,所需样本量是几百这个量级。
writeFileSync(join(dir, 'closeA.csv'), ['10', '14', '11', '15', '9', '13', '12', '10', '14', '11'].join('\n'))
writeFileSync(join(dir, 'closeB.csv'), ['11', '15', '12', '16', '10', '14', '13', '11', '15', '12'].join('\n'))

const tools = Object.fromEntries(definitions.map((d) => [d.name, d]))
const { createTools } = await import('../lib/tools.mjs')
const liveTools = Object.fromEntries(createTools().map((t) => [t.name, t]))

// --- load_data ---
const loaded = await liveTools.evidence_load_data.execute({ path: join(dir, 'before.csv') })
check(loaded.structured?.ok === true, 'load_data 读取成功')
check(loaded.structured?.rowCount === 12, `load_data 报告 12 行(实际 ${loaded.structured?.rowCount})`)
check(loaded.structured?.format === 'single-column', `识别为单列格式(实际 ${loaded.structured?.format})`)

const missing = await liveTools.evidence_load_data.execute({ path: join(dir, 'nope.csv') })
check(missing.isError === true && missing.structured?.error?.code === 'file-not-found', 'load_data 对不存在的文件如实报错')

// --- summarize:明显差异 ---
const sig = await liveTools.evidence_summarize.execute({
  pathA: join(dir, 'before.csv'),
  pathB: join(dir, 'after.csv'),
})
const s = sig.structured
check(s?.ok === true, 'summarize 执行成功')
check(s?.significance?.pValue < 0.05, `明显差异 → p < 0.05(p=${s?.significance?.pValue?.toExponential(3)})`)
check(s?.significance?.direction === 'B-higher', `方向判定为 B 更高(实际 ${s?.significance?.direction})`)
check(s?.effectSize?.magnitude === 'large', `效应量为 large(实际 ${s?.effectSize?.magnitude},d=${s?.effectSize?.value?.toFixed(3)})`)
check(s?.confidenceInterval?.low > 0, `置信区间下界 > 0([${s?.confidenceInterval?.low?.toFixed(2)}, ${s?.confidenceInterval?.high?.toFixed(2)}])`)
check(s?.power?.sufficient === true, `功效充足(实际 ${s?.power?.achieved?.toFixed(3)})`)

// --- summarize:近似同分布 ---
const notSig = await liveTools.evidence_summarize.execute({
  pathA: join(dir, 'sameA.csv'),
  pathB: join(dir, 'sameB.csv'),
})
check(notSig.structured?.significance?.pValue >= 0.05, `同分布 → p ≥ 0.05(p=${notSig.structured?.significance?.pValue?.toFixed(4)})`)
check(
  notSig.structured?.confidenceInterval?.low < 0 && notSig.structured?.confidenceInterval?.high > 0,
  `置信区间跨过 0([${notSig.structured?.confidenceInterval?.low?.toFixed(2)}, ${notSig.structured?.confidenceInterval?.high?.toFixed(2)}])`,
)

// --- summarize:样本量极小但差异巨大 ---
// 这一条纠正一个常见误解:样本量小 != 数据不够。
// 3 个样本对「差异巨大」的情形仍然足够,功效很高。
const tiny = await liveTools.evidence_summarize.execute({
  pathA: join(dir, 'tinyA.csv'),
  pathB: join(dir, 'tinyB.csv'),
})
check(tiny.structured?.ok === true, '小样本也能算出结果,不报错')
check(
  tiny.structured?.power?.sufficient === true,
  `小样本但差异巨大 → 功效仍然充足(实际 ${tiny.structured?.power?.achieved?.toFixed(3)},d=${tiny.structured?.effectSize?.value?.toFixed(2)})`,
)

// --- summarize:样本量小且差异微小 ← 真正的「数据不够」 ---
const close = await liveTools.evidence_summarize.execute({
  pathA: join(dir, 'closeA.csv'),
  pathB: join(dir, 'closeB.csv'),
})
check(
  close.structured?.significance?.pValue >= 0.05,
  `微小差异 → p ≥ 0.05(p=${close.structured?.significance?.pValue?.toFixed(4)})`,
)
check(
  close.structured?.effectSize?.value > 0.15 && close.structured?.effectSize?.value < 0.8,
  `效应量为小到中等(实际 ${close.structured?.effectSize?.value?.toFixed(3)},${close.structured?.effectSize?.magnitude})`,
)
check(
  close.structured?.power?.sufficient === false,
  `数据不够的判据成立:功效不足(实际 ${close.structured?.power?.achieved?.toFixed(3)},目标 0.8)`,
)
check(
  Number.isFinite(close.structured?.requiredSampleSize) && close.structured.requiredSampleSize > 30,
  `给出有限的样本量建议:每组还需 ${close.structured?.requiredSampleSize} 个(效应量越小所需样本越多)`,
)

// --- 效应量为零的极端情形:所需样本量是 Infinity,这是数学事实而非缺陷 ---
// 两组数值完全相同 → 均值差为 0 → d 恰好为 0
writeFileSync(join(dir, 'zeroA.csv'), '5\n7\n6\n8\n4')
writeFileSync(join(dir, 'zeroB.csv'), '5\n7\n6\n8\n4')
const zeroEffect = await liveTools.evidence_summarize.execute({
  pathA: join(dir, 'zeroA.csv'),
  pathB: join(dir, 'zeroB.csv'),
})
check(
  !zeroEffect.isError && zeroEffect.structured?.ok === true,
  '效应量为零时不报错,仍然返回完整统计量',
)
check(
  zeroEffect.structured?.requiredSampleSize === Number.POSITIVE_INFINITY,
  `效应量为零 → 所需样本量为 Infinity(数学事实:零效应永远测不出来,实际 ${zeroEffect.structured?.requiredSampleSize})`,
)

// --- assumptions ---
const assumptions = await liveTools.evidence_assumptions.execute({
  pathA: join(dir, 'before.csv'),
  pathB: join(dir, 'after.csv'),
})
check(assumptions.structured?.ok === true, 'assumptions 执行成功')
check(Array.isArray(assumptions.structured?.checks) && assumptions.structured.checks.length === 3, '返回 3 项前提检查')
check(
  assumptions.structured?.checks?.some((c) => c.id === 'equal-variance'),
  '包含方差齐性检查',
)

// 样本量下限必须被前提检查抓到(每组 3 个,低于 4 的下限)
const tinyAssumptions = await liveTools.evidence_assumptions.execute({
  pathA: join(dir, 'tinyA.csv'),
  pathB: join(dir, 'tinyB.csv'),
})
const sizeCheck = tinyAssumptions.structured?.checks?.find((c) => c.id === 'sample-size')
check(
  sizeCheck?.status === 'warn',
  `样本量 3 报 warn(能算但不可靠,非 fail):${sizeCheck?.detail}`,
)

// 样本量充足时应为 pass,验证三态判定不是恒为 warn
const okAssumptions = await liveTools.evidence_assumptions.execute({
  pathA: join(dir, 'before.csv'),
  pathB: join(dir, 'after.csv'),
})
const okSizeCheck = okAssumptions.structured?.checks?.find((c) => c.id === 'sample-size')
check(okSizeCheck?.status === 'pass', `样本量 12 报 pass:${okSizeCheck?.detail}`)

// --- 二列格式 ---
writeFileSync(
  join(dir, 'two-col.csv'),
  ['group,value', ...before.map((v) => `before,${v}`), ...after.map((v) => `after,${v}`)].join('\n'),
)
const twoCol = await liveTools.evidence_load_data.execute({ path: join(dir, 'two-col.csv') })
check(twoCol.structured?.format === 'two-column', `识别二列格式(实际 ${twoCol.structured?.format})`)
check(twoCol.structured?.groupCount === 2, `识别出 2 组(实际 ${twoCol.structured?.groupCount})`)

// --- JSON 格式 ---
writeFileSync(join(dir, 'data.json'), JSON.stringify({ before, after }))
const jsonLoad = await liveTools.evidence_load_data.execute({ path: join(dir, 'data.json') })
check(jsonLoad.structured?.format === 'json-object', `识别 JSON 对象格式(实际 ${jsonLoad.structured?.format})`)
check(jsonLoad.structured?.groupCount === 2, 'JSON 里识别出 2 组')

console.log('')
console.log('=== 4. 工具不写文件(只读声明必须真实) ===')
const { readdirSync } = await import('node:fs')
const filesBefore = readdirSync(dir).sort().join(',')
await liveTools.evidence_summarize.execute({ pathA: join(dir, 'before.csv'), pathB: join(dir, 'after.csv') })
await liveTools.evidence_assumptions.execute({ pathA: join(dir, 'before.csv'), pathB: join(dir, 'after.csv') })
const filesAfter = readdirSync(dir).sort().join(',')
check(filesBefore === filesAfter, '调用工具后目录内容没有变化')

console.log('')
console.log('========================================')
console.log(`通过 ${passed} 项,失败 ${failed} 项`)
console.log('========================================')
console.log('')
console.log(`样例数据目录(可查看):${dir}`)
if (failed > 0) {
  console.log('')
  console.log('有失败项 —— 必须先修好,再装进 AGH。')
  process.exitCode = 1
} else {
  console.log('')
  console.log('全部通过。插件可以装进 AGH 了。')
}
