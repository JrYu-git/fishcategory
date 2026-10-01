// AGH 插件入口 —— 把「实验对照裁判」的只读工具交给 Agent。
//
// 这是一个普通 Cordis 对象插件:声明 inject: ['extension'],
// 在 apply 里通过 ctx.extension().registerTool(...) 注册工具。
// 没有任何第三方依赖,安装后的快照不需要解析外部包。

import { createTools } from './lib/tools.mjs'

export const evidenceArbiter = {
  inject: ['extension'],
  apply(ctx) {
    const agnes = ctx.extension()
    const tools = createTools()

    for (const tool of tools) {
      agnes.registerTool(tool)
    }

    // 只读观察钩子:会话开始时记录一行日志,便于人工核查插件是否真的装载
    agnes.on('session_start', () => {
      agnes.ctx.log.info(`evidence-arbiter: 已注册 ${tools.length} 个只读工具`)
    })
  },
}

/** 供离线自检使用:不经过 AGH,直接拿到工具定义。 */
export function listToolDefinitions() {
  return createTools().map((tool) => ({
    name: tool.name,
    description: tool.description,
    parameters: tool.parameters,
    meta: tool.meta,
  }))
}
