// 版式的公共约定。
//
// 一个版式 = 纯函数 `(page, ctx) => { bg, shapes[] }`。
// 它只描述「页面上有哪些元素、在哪、写什么」，不关心这些元素最终变成 XML 还是 DOM。
// 这是为了让 PPTX 导出和网页预览读同一份结构（PLAN 的 T501/T503）。

/**
 * 一段文字。size 用 pt（渲染层负责换算）。
 * @typedef {{ size:number, bold?:boolean, color:string, text:string, bullet?:boolean, align?:string }} Para
 */

/** 生成一个文本框 */
export function text({ name, box, align = 'l', anchor = 't', paragraphs }) {
  return { kind: 'text', name, box, align, anchor, paragraphs };
}

/** 生成一个矩形（装饰条、色块、占位框） */
export function rect({ name, box, fill, line = null }) {
  return { kind: 'rect', name, box, fill, line };
}

/** 单段文字的工具函数：省得到处写 paragraphs 数组 */
export function para(text, { size, color, bold = false, bullet = false, align } = {}) {
  return { text, size, color, bold, bullet, align };
}
