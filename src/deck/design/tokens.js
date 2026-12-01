// 设计 token：字号、间距、语义色、栅格。
//
// 为什么要有这一层：v1.7 之前，坐标和字号是散在 pptx.js 各分支里的魔数（pad=838200、titleH=1188720）。
// 加一套版式就要抄一遍数字，改一个间距要搜全场。这里把它们收成一套值，版式函数只允许引用 token。
//
// 单位约定：EMU（1pt = 12700 EMU，1in = 914400 EMU）；字号用 pt。

/** 16:9 与 4:3 的画幅（EMU），和 Office 自己用的是同一组数 */
export const SLIDE_SIZE = {
  '16:9': { cx: 12192000, cy: 6858000 },
  '4:3': { cx: 9144000, cy: 6858000 },
};

const PT = 12700;
const IN = 914400;

/**
 * 字号阶梯（pt）。七级，够表达「封面 / 章节 / 页标题 / 副标题 / 正文 / 注释 / 页码」。
 * 行高用倍数，渲染时按 size * lineHeight 算。
 */
export const TYPE_SCALE = {
  // 16:9（13.33in 宽）下的取值：比 4:3 时代整体大一档，否则投屏时字太小
  coverTitle: { size: 54, lineHeight: 1.2, bold: true },
  sectionTitle: { size: 48, lineHeight: 1.2, bold: true },
  pageTitle: { size: 38, lineHeight: 1.25, bold: true },
  subtitle: { size: 20, lineHeight: 1.4, bold: false },
  body: { size: 20, lineHeight: 1.55, bold: false },
  caption: { size: 12, lineHeight: 1.4, bold: false },
  pageNo: { size: 10, lineHeight: 1.2, bold: false },
};

/** 间距系统：8pt 基准的等比数列 */
export const SPACING = {
  xs: 4 * PT,
  sm: 8 * PT,
  md: 16 * PT,
  lg: 24 * PT,
  xl: 32 * PT,
  /** 页边距 */
  marginX: 0.75 * IN,
  marginY: 0.6 * IN,
};

/** 栅格：16:9 用 12 栏，gutter 固定 0.2in */
export const GRID = {
  columns: 12,
  gutter: 0.2 * IN,
};

/** 可用区域（去掉页边距）。画幅不同时按需重算。 */
export function contentBox(size, spacing = SPACING) {
  return {
    x: spacing.marginX,
    y: spacing.marginY,
    cx: size.cx - spacing.marginX * 2,
    cy: size.cy - spacing.marginY * 2,
  };
}

/** 取第 i 栏（从 0 开始）的 x 与宽度，span 表示跨几栏 */
export function column(size, i, span = 1, spacing = SPACING, grid = GRID) {
  const box = contentBox(size, spacing);
  const totalGutter = grid.gutter * (grid.columns - 1);
  const colW = (box.cx - totalGutter) / grid.columns;
  return {
    x: box.x + i * (colW + grid.gutter),
    cx: colW * span + grid.gutter * (span - 1),
  };
}

/**
 * 语义色。每个主题必须给齐 8 个，缺一个就直接抛错 —— 版式里不接受「颜色没定义就空着」，
 * 那样渲染出来是黑底白字，比报错更难查。
 */
export const PALETTES = {
  plain: {
    bg: 'FFFFFF',
    surface: 'F5F6F8',
    text: '1F2937',
    muted: '4B5563',
    accent: '0F766E',
    accentSoft: 'E6F4F1',
    border: 'E5E7EB',
    onAccent: 'FFFFFF',
  },
  accent: {
    bg: 'FFFFFF',
    surface: 'F0FDFA',
    text: '134E4A',
    muted: '475569',
    accent: '0F766E',
    accentSoft: 'CCFBF1',
    border: 'D1E7E3',
    onAccent: 'FFFFFF',
  },
  cobalt: {
    bg: 'FFFFFF',
    surface: 'EFF6FF',
    text: '1E3A8A',
    muted: '475569',
    accent: '2563EB',
    accentSoft: 'DBEAFE',
    border: 'DBEAFE',
    onAccent: 'FFFFFF',
  },
  forest: {
    bg: 'FFFFFF',
    surface: 'F0FDF4',
    text: '14532D',
    muted: '475569',
    accent: '166534',
    accentSoft: 'DCFCE7',
    border: 'D7E9DC',
    onAccent: 'FFFFFF',
  },
  editorial: {
    bg: 'FFFCF8',
    surface: 'FFF7ED',
    text: '7C2D12',
    muted: '57534E',
    accent: 'C2410C',
    accentSoft: 'FFEDD5',
    border: 'F0E3D6',
    onAccent: 'FFFFFF',
  },
};

const PALETTE_KEYS = ['bg', 'surface', 'text', 'muted', 'accent', 'accentSoft', 'border', 'onAccent'];

/** @returns {object} 8 个语义色，键齐全 */
export function palette(name) {
  const p = PALETTES[name] ?? PALETTES.plain;
  const missing = PALETTE_KEYS.filter((k) => !p[k]);
  if (missing.length) throw new Error(`主题 ${name} 缺少语义色：${missing.join(', ')}`);
  return p;
}

/** 一套主题的完整参数：配色 + 字体 + 版式偏好 */
export const TYPOGRAPHY = {
  latin: 'Calibri',
  eastAsia: '微软雅黑',
};

export { PT, IN };
