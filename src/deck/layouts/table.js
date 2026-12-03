import { TYPE_SCALE, SPACING, contentBox, PT } from '../design/tokens.js';
import { text, para } from './primitives.js';
import bulletList from './bullet-list.js';

/**
 * 表格版式：标题 + 一张可编辑的表格。
 *
 * 数据：page.table = { headers: string[], rows: string[][] }
 * - headers 为空时按无表头表格渲染（第一行就是数据）
 * - 单元格用 `p:graphicFrame` + `a:tbl`，Word/PPT 里都能直接改文字、拖列宽
 * - 不依赖 tableStyleId：表头填充、行间分隔、边框全部手写，避免不同 Office 版本观感漂移
 */
export default function table(page, ctx) {
  const { size, colors } = ctx;
  const box = contentBox(size);

  const data = page.table ?? {};
  const headers = (Array.isArray(data.headers) ? data.headers : []).map((h) => String(h ?? '').trim());
  const rows = (Array.isArray(data.rows) ? data.rows : [])
    .map((r) => (Array.isArray(r) ? r : []).map((c) => String(c ?? '').trim()))
    .filter((r) => r.some((c) => c));

  // 没有数据就退回要点版式，不画空表
  if (!rows.length) return { ...bulletList(page, ctx), layout: 'bullet-list' };

  const cols = Math.max(headers.length, ...rows.map((r) => r.length));
  if (cols < 1) return { ...bulletList(page, ctx), layout: 'bullet-list' };

  const titleBoxCy = Math.round(TYPE_SCALE.pageTitle.size * 1.5 * PT);
  const bodyY = box.y + titleBoxCy + SPACING.md;
  const bodyCy = box.cy - titleBoxCy - SPACING.md;

  const shapes = [
    text({
      name: 'Title',
      box: { x: box.x, y: box.y, cx: box.cx, cy: titleBoxCy },
      align: 'l',
      anchor: 'b',
      paragraphs: [para(page.title || '', { size: TYPE_SCALE.pageTitle.size, bold: true, color: colors.text })],
    }),
  ];

  // 列宽：等分。给 data.widths（比例数组）时才按比例
  const ratios = Array.isArray(data.widths) && data.widths.length === cols ? data.widths : Array(cols).fill(1);
  const total = ratios.reduce((a, b) => a + (Number(b) || 0), 0) || 1;
  const widths = ratios.map((r) => Math.round((box.cx * (Number(r) || 0)) / total));

  // 行高：表头 + 数据行均分可用高度，限制在合理区间
  const bodyRows = rows.length + (headers.length ? 1 : 0);
  const rowH = Math.max(Math.round(0.35 * 914400), Math.min(Math.round(0.75 * 914400), Math.floor(bodyCy / bodyRows)));

  shapes.push({
    kind: 'table',
    name: 'Data Table',
    box: { x: box.x, y: bodyY, cx: box.cx, cy: Math.min(bodyCy, rowH * bodyRows) },
    headers,
    rows,
    widths,
    rowH,
  });

  return { bg: colors.bg, shapes };
}
