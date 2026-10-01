// TypeBox 标记与工具返回格式 —— 插件内的共享辅助。
//
// AGH 的工具参数是「带 TypeBox kind 标记的 JSON Schema」:未打标记的普通 JSON Schema
// 会在模型调用时被判为参数不合法(见 agnes-harness/examples/packages/hot-tool-plugin)。
// 手写 Symbol.for('TypeBox.Kind') 完全不依赖 @sinclair/typebox,让安装后的快照
// 无需解析任何 import —— 这是本插件保持「零外部依赖」的关键。
//
// 注意:这里**故意不提供** Object / String / Number / Boolean 这类同名包装函数。
// 函数声明会提升并遮蔽 JS 内置的全局构造器,导致本文件里 Object.freeze 之类的调用
// 在运行时炸掉。Schema 一律在调用处内联书写,避免这个陷阱。

/** TypeBox 的 kind 标记。AGH 靠它识别 Schema 节点类型。 */
export const TYPEBOX_KIND = Symbol.for('TypeBox.Kind')

/** 构造一个带标记的字符串字段(便捷写法,名字不遮蔽内置类型)。 */
export const stringField = (opts = {}) => ({ [TYPEBOX_KIND]: 'String', type: 'string', ...opts })

/** 构造一个带标记的数字字段。 */
export const numberField = (opts = {}) => ({ [TYPEBOX_KIND]: 'Number', type: 'number', ...opts })

/** 构造一个带标记的布尔字段。 */
export const booleanField = (opts = {}) => ({ [TYPEBOX_KIND]: 'Boolean', type: 'boolean', ...opts })

/**
 * 只读工具的元数据。四项能力声明必须真实:
 * 本插件所有工具都只读、不破坏、可并发、封闭世界,重放安全、无需审批。
 */
export const READ_ONLY_META = Object.freeze({
  isReadOnly: true,
  isDestructive: false,
  isConcurrencySafe: true,
  isOpenWorld: false,
  replay: 'safe',
  costHint: undefined,
  deferLoading: false,
  requiresApproval: 'never',
})

/** 统一成功返回:既有给人看的 text,也有给程序用的 structured。 */
export function ok(structured) {
  return {
    content: [{ type: 'text', text: JSON.stringify(structured) }],
    structured,
  }
}

/** 统一失败返回:不抛异常,让 Agent 读到原因后自行决定下一步。 */
export function fail(code, message, extra = {}) {
  const structured = { ok: false, error: { code, message, ...extra } }
  return {
    content: [{ type: 'text', text: JSON.stringify(structured) }],
    structured,
    isError: true,
  }
}
