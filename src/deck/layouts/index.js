// 版式注册表：page.layout → 渲染函数。
//
// 加新版式 = 加一个文件 + 在 LAYOUTS 里登记。渲染层（pptx 导出、网页预览）都只认这张表。
import cover from './cover.js';
import titleOnly from './title-only.js';
import bulletList from './bullet-list.js';
import toc from './toc.js';
import twoCol from './two-col.js';

export const LAYOUTS = {
  cover,
  toc,
  'title-only': titleOnly,
  'bullet-list': bulletList,
  'two-col': twoCol,
};

export const LAYOUT_IDS = Object.keys(LAYOUTS);

/** 用户能手动选的版式（cover/toc 由页面类型决定，不让人乱换） */
export const SELECTABLE_LAYOUTS = ['title-only', 'bullet-list', 'two-col'];

export const LAYOUT_LABELS = {
  cover: '封面',
  toc: '目录',
  'title-only': '大标题',
  'bullet-list': '标题 + 要点',
  'two-col': '两栏对照',
};

/**
 * 页面该用哪个版式：
 * - page.layout 显式指定就用它（必须是已注册的）
 * - 否则按页面类型给默认值
 * 未知 id 一律退回 bullet-list —— 渲染不出东西比渲染错更难查。
 */
export function resolveLayout(page) {
  if (page?.layout && LAYOUTS[page.layout]) return page.layout;
  switch (page?.type) {
    case 'cover':
      return 'cover';
    case 'toc':
      return 'toc';
    case 'section':
    case 'end':
      return 'title-only';
    default:
      return 'bullet-list';
  }
}

/**
 * 渲染一页。
 * @returns {{layout:string, bg:string, shapes:Array}} 与格式无关的结构描述
 */
export function renderPage(page, ctx) {
  const id = resolveLayout(page);
  const fn = LAYOUTS[id];
  const out = fn(page, ctx) ?? { bg: ctx.colors.bg, shapes: [] };
  return { layout: id, bg: out.bg ?? ctx.colors.bg, shapes: out.shapes ?? [] };
}
