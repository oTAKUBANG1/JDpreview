// 文本度量：估算「这段字放进这个框会不会溢出」。
//
// 为什么要估算而不是精确排版：OOXML 里没有布局引擎，行高和断行规则由 Office 决定。
// 我们只能在导出前给一个**偏保守**的估计，超了就在质检里提示，让人自己判断。
// 所以这里的结论口径是「疑似装不下」，不是「一定溢出了」。
import { PT } from './tokens.js';

/** 全角字符：中文、中文标点、全角符号 */
const WIDE_RE = /[\u2e80-\u9fff\u3000-\u303f\uff00-\uffef\u2018-\u201d]/;

/** 单个字符占几个「字宽」。中文按 1，拉丁/数字按 0.5（经验值，偏保守） */
function charWidth(ch, sizePt) {
  if (ch === '\n') return 0;
  return WIDE_RE.test(ch) ? sizePt : sizePt * 0.5;
}

/**
 * 估算一段文字在给定宽度里会占几行。
 * @param {string} text
 * @param {number} sizePt 字号（pt）
 * @param {number} widthEmu 可用宽度（EMU）
 */
export function estimateLines(text, sizePt, widthEmu) {
  const widthPt = widthEmu / PT;
  if (widthPt <= 0 || sizePt <= 0) return 1;
  let lines = 1;
  let used = 0;
  for (const ch of String(text ?? '')) {
    if (ch === '\n') {
      lines += 1;
      used = 0;
      continue;
    }
    const w = charWidth(ch, sizePt);
    if (used + w > widthPt) {
      lines += 1;
      used = w;
    } else {
      used += w;
    }
  }
  return lines;
}

/** 段落行高倍数（与 TYPE_SCALE 的默认值一致；调用方可覆盖） */
const DEFAULT_LINE_HEIGHT = 1.5;
/** 段落之间额外留白（pt） */
const PARA_GAP_PT = 6;

/**
 * 估算一个文本框需要多高。
 * @returns {{needEmu:number, haveEmu:number, overEmu:number, lines:number}}
 */
export function measureTextBox(shape, opts = {}) {
  const lineHeight = opts.lineHeight ?? DEFAULT_LINE_HEIGHT;
  const gap = (opts.paraGapPt ?? PARA_GAP_PT) * PT;
  let need = 0;
  let lines = 0;
  const paras = (shape.paragraphs ?? []).filter((p) => p && (p.text ?? '') !== '');
  paras.forEach((p, i) => {
    const n = estimateLines(p.text, p.size ?? 18, shape.box.cx);
    lines += n;
    // 段间距只加在段落之间；第一段前面不加，否则单行标题会凭空"超出"
    need += n * (p.size ?? 18) * lineHeight * PT + (i > 0 ? gap : 0);
  });
  const have = shape.box.cy;
  return { needEmu: Math.round(need), haveEmu: have, overEmu: Math.round(need - have), lines };
}

/**
 * 检查一页的所有文本框。
 * @returns {Array<{shape:string, lines:number, overEmu:number, ratio:number}>}
 */
export function findOverflow(shapes, opts = {}) {
  const out = [];
  for (const shape of shapes ?? []) {
    if (shape.kind !== 'text') continue;
    const m = measureTextBox(shape, opts);
    if (m.overEmu > 0) {
      out.push({
        shape: shape.name ?? 'Text',
        lines: m.lines,
        overEmu: m.overEmu,
        // 超出比例：便于分级（略超 vs 严重超）
        ratio: m.haveEmu > 0 ? m.overEmu / m.haveEmu : 1,
      });
    }
  }
  return out;
}
