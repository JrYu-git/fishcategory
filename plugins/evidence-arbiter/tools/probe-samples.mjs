// 四组样例的实测数值 —— 用来核对 Skill 改动后判定依据有没有被弄坏。
//
// 用法: node plugins/evidence-arbiter/tools/probe-samples.mjs
//
// 输出应与 samples/README.md 的表格一致。
// 数值本身不受 SKILL.md 影响(Skill 只影响模型的判断,不影响工具计算),
// 所以这个脚本验证的是【插件代码】没被改坏 —— 判定规则的正确性要靠实际会话验证。

import { createTools } from '../lib/tools.mjs'

const CASES = [
  {
    name: '01 真提升',
    a: 'samples/01_real_improvement/before.csv',
    b: 'samples/01_real_improvement/after.csv',
    expect: '真提升',
  },
  {
    name: '02 没区别',
    a: 'samples/02_no_difference/control.csv',
    b: 'samples/02_no_difference/treatment.csv',
    expect: '没区别',
  },
  {
    name: '03 数据不够',
    a: 'samples/03_insufficient_data/group_a.csv',
    b: 'samples/03_insufficient_data/group_b.csv',
    expect: '数据不够',
  },
  {
    name: '04 检验不能用',
    a: 'samples/04_assumptions_violated/group_a.csv',
    b: 'samples/04_assumptions_violated/group_b.csv',
    expect: '检验不能用',
  },
]

const tools = Object.fromEntries(createTools().map((t) => [t.name, t]))

console.log('样例               n(A/B)      均值 A→B            p        效应量 d   功效     前提      期望裁决')
console.log('─'.repeat(112))

let failures = 0

for (const c of CASES) {
  const sum = (await tools.evidence_summarize.execute({ pathA: c.a, pathB: c.b })).structured
  const asm = (await tools.evidence_assumptions.execute({ pathA: c.a, pathB: c.b })).structured

  if (!sum?.ok) {
    console.log(`${c.name.padEnd(18)} 读取失败: ${JSON.stringify(sum?.error)}`)
    failures += 1
    continue
  }

  const n = `${sum.groupA.n}/${sum.groupB.n}`
  const means = `${sum.groupA.mean.toFixed(2)} → ${sum.groupB.mean.toFixed(2)}`
  const pre = asm.checks.map((x) => x.status[0]).join('')

  let stats
  if (sum.assumptionsTestable === false) {
    stats = '拒绝给出 p 值(前提不可检验)'
  } else {
    stats =
      `p=${sum.significance.pValue.toExponential(2)}`.padEnd(11) +
      `d=${sum.effectSize.value.toFixed(3)}`.padEnd(12) +
      `功效=${sum.power.achieved.toFixed(3)}`
  }

  console.log(
    `${c.name.padEnd(18)} ${n.padEnd(12)} ${means.padEnd(20)} ${stats.padEnd(42)} ${pre.padEnd(9)} ${c.expect}`,
  )
}

console.log('─'.repeat(112))
console.log('')
console.log('前提栏说明:三态取首字母 —— p=pass(成立) / w=warn(可疑) / f=fail(无法检验)')
console.log('')
console.log('对照 samples/README.md 的表格:数值应完全一致。')
console.log('若数值变化了,说明【插件代码】被改动过 —— 那会影响所有判定,需要先确认改动是否有意。')
console.log('')
console.log('注意:本脚本只验证工具计算,不验证 Skill 判定规则。')
console.log('判定规则的正确性必须在 AGH 里开新会话实测(见 SKILL-HANDOFF.md 第五节)。')

if (failures > 0) {
  console.log('')
  console.log(`有 ${failures} 组样例读取失败。`)
  process.exitCode = 1
}
