// 用 AGH 自己的协议校验器,实测哪些 package source 写法是合法的。
// 目的是找出能指向 "agnes-harness 上一级" 那个插件的写法。
//
// 用法: node D:\AgnesU039\code-review-agent\plugins\evidence-arbiter\tools\probe-source.mjs

import { createRequire } from 'node:module'

// 从 agnes-harness 的构建产物里借用协议校验器
const HARNESS = 'D:/AgnesU039/agnes-harness/packages/cli/dist/local/agnes.mjs'

let validatePackageAdminData
try {
  const mod = await import(HARNESS)
  validatePackageAdminData = mod.validatePackageAdminData
} catch (error) {
  console.log('无法直接 import 构建产物:', error.message)
}

if (typeof validatePackageAdminData !== 'function') {
  // 退而求其次:自己按 Schema 里的正则复刻判断
  console.log('构建产物没有导出校验器,改为按 Schema 正则逐条复刻判断。')
  console.log('')

  const patterns = {
    file: /^file:\.\/(?!\.{1,2}(?:\/|$))[^/\\\x00:]+(?:\/(?!\.{1,2}(?:\/|$))[^/\\\x00:]+)*$/,
    workspace: /^workspace:extensions\/(?!\.{1,2}(?:\/|$))[^/\\\x00:]+(?:\/(?!\.{1,2}(?:\/|$))[^/\\\x00:]+)*$/,
    npm: /^npm:/,
    git: /^git:/,
  }

  const candidates = [
    ['file', 'file:../code-review-agent/plugins/evidence-arbiter', '相对路径,向上跳一级(我们原来的写法)'],
    ['file', 'file:./code-review-agent/plugins/evidence-arbiter', '假设 cwd = D:\\AgnesU039'],
    ['file', 'file:./plugins/evidence-arbiter', '假设插件在 cwd 下的 plugins\\'],
    ['file', 'file:./evidence-arbiter', '假设 cwd 就是插件父目录'],
    ['file', 'file:./examples/packages/hot-tool-plugin', '参考:官方示例(已知可用)'],
    ['file', 'file:D:/AgnesU039/code-review-agent/plugins/evidence-arbiter', '绝对路径(带盘符)'],
    ['file', 'file:/D:/AgnesU039/code-review-agent/plugins/evidence-arbiter', '绝对路径(斜杠开头)'],
    ['file', 'file:./a/../b', '含 .. 中间段'],
    ['workspace', 'workspace:extensions/evidence-arbiter', 'workspace 前缀'],
  ]

  for (const [type, ref, label] of candidates) {
    const re = patterns[type]
    const ok = re.test(ref)
    console.log(`  ${ok ? '✓ 合法  ' : '✗ 非法  '} ${ref}`)
    console.log(`           ${label}`)
  }
  console.log('')
  console.log('=== 合法写法必须同时满足 ===')
  console.log('  file: 以 "file:./" 开头,之后每一段都不能是 "." 或 "..",不能含反斜杠或冒号')
  console.log('  ⇒ 无法指向上一级目录;只能指向 cwd 之下的路径')
  process.exit(0)
}

console.log('用 AGH 校验器实测:')
console.log('')
const candidates = [
  { type: 'file', ref: 'file:../code-review-agent/plugins/evidence-arbiter' },
  { type: 'file', ref: 'file:./code-review-agent/plugins/evidence-arbiter' },
  { type: 'file', ref: 'file:./plugins/evidence-arbiter' },
  { type: 'file', ref: 'file:./examples/packages/hot-tool-plugin' },
  { type: 'file', ref: 'file:D:/AgnesU039/code-review-agent/plugins/evidence-arbiter' },
  { type: 'file', ref: 'file:/D:/AgnesU039/code-review-agent/plugins/evidence-arbiter' },
  { type: 'workspace', ref: 'workspace:extensions/evidence-arbiter' },
]
for (const source of candidates) {
  const result = validatePackageAdminData('PackageSource', source)
  console.log(`  ${result.ok ? '✓ 合法' : '✗ 非法'}  ${JSON.stringify(source)}`)
}
