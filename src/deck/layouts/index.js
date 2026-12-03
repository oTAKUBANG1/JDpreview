// 版式注册表：page.layout → 渲染函数。
//
// 加新版式 = 加一个文件 + 在 LAYOUTS 里登记。渲染层（pptx 导出、网页预览）都只认这张表。
import cover from './cover.js';
import titleOnly from './title-only.js';
import bulletList from './bullet-list.js';
import toc from './toc.js';
import twoCol from './two-col.js';
import bigNumber, { metricsFromBullets } from './big-number.js';
import timeline, { stepsFromBullets } from './timeline.js';
import imageRight from './image-right.js';
import table from './table.js';
import quote from './quote.js';

export const LAYOUTS = {
  cover,
  toc,
  'title-only': titleOnly,
  'bullet-list': bulletList,
  'two-col': twoCol,
  'big-number': bigNumber,
  timeline,
  'image-right': imageRight,
  table,
  quote,
};

export const LAYOUT_IDS = Object.keys(LAYOUTS);

/** 用户能手动选的版式（cover/toc 由页面类型决定，不让人乱换） */
export const SELECTABLE_LAYOUTS = [
  'title-only',
  'bullet-list',
  'two-col',
  'big-number',
  'timeline',
  'image-right',
  'quote',
  'table',
];

export const LAYOUT_LABELS = {
  cover: '封面',
  toc: '目录',
  'title-only': '大标题',
  'bullet-list': '标题 + 要点',
  'two-col': '两栏对照',
  'big-number': '大数字',
  timeline: '时间线',
  'image-right': '左文右图',
  table: '表格',
  quote: '引用',
};

/**
 * 页面该用哪个版式：
 * - `layoutMode === 'manual'` 且给了合法 layout → 听用户的，哪怕内容不适合（用户可能就是想那样排）
 * - `layoutMode === 'auto'`（默认）→ 按内容推断
 * - 页面类型优先于推断：封面/目录/章节/结尾有自己的固定用法
 * 未知 id 一律退回 bullet-list —— 渲染不出东西比渲染错更难查。
 */
export function resolveLayout(page) {
  if (!page) return 'bullet-list';
  if (page.type === 'cover') return 'cover';
  if (page.type === 'toc') return 'toc';
  if (page.type === 'section' || page.type === 'end') return 'title-only';

  if (page.layoutMode === 'manual' && page.layout && LAYOUTS[page.layout]) return page.layout;
  if (page.layoutMode === 'manual') return 'bullet-list';
  return inferLayout(page);
}

/**
 * 按内容推断版式。原则：**只在明显更合适时才换**。
 * 拿不准就 bullet-list —— 猜错比不猜更难看。
 */
export function inferLayout(page) {
  const bullets = (Array.isArray(page.bullets) ? page.bullets : []).map((b) => String(b ?? '').trim()).filter(Boolean);
  const metrics = Array.isArray(page.metrics) && page.metrics.length ? page.metrics : metricsFromBullets(bullets);
  const steps = Array.isArray(page.steps) && page.steps.length ? page.steps : stepsFromBullets(bullets);

  // 判定顺序有讲究：日期本身也是数字，先判时间线，否则「2024-12 设备进场」会被拆成大数字卡片
  if (page.table?.rows?.length) return 'table';
  if (page.quote?.text) return 'quote';
  if (steps.length >= 2) return 'timeline';
  if (metrics.length >= 2) return 'big-number';
  if (page.imageAlt != null && String(page.imageAlt).trim()) return 'image-right';
  return 'bullet-list';
}

/**
 * 渲染一页。
 * @returns {{layout:string, bg:string, shapes:Array}} 与格式无关的结构描述
 */
export function renderPage(page, ctx) {
  const id = resolveLayout(page);
  const fn = LAYOUTS[id] ?? LAYOUTS['bullet-list'];
  const out = fn(page, ctx) ?? { bg: ctx.colors.bg, shapes: [] };
  // 版式可能因为「数据不够」退回别的版式，此时要如实报实际用的那个
  return { layout: out.layout ?? id, bg: out.bg ?? ctx.colors.bg, shapes: out.shapes ?? [] };
}
