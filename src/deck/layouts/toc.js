import { TYPE_SCALE, SPACING, contentBox, PT } from '../design/tokens.js';
import { text, para } from './primitives.js';

/**
 * 目录页：标题 + 条目列表。
 * 条目里自带序号（`1. 背景`），所以不再加项目符号 —— 两个编号叠在一起很难看。
 * 条目之间用较大行距拉开，让目录看起来是「结构」而不是「一段话」。
 */
export default function toc(page, ctx) {
  const { size, colors } = ctx;
  const box = contentBox(size);
  const titleBoxCy = Math.round(TYPE_SCALE.pageTitle.size * 1.5 * PT);
  const bodyY = box.y + titleBoxCy + SPACING.md;
  const bodyCy = box.cy - titleBoxCy - SPACING.md;

  const shapes = [
    text({
      name: 'Title',
      box: { x: box.x, y: box.y, cx: box.cx, cy: titleBoxCy },
      align: 'l',
      anchor: 'b',
      paragraphs: [para(page.title || '目录', { size: TYPE_SCALE.pageTitle.size, bold: true, color: colors.text })],
    }),
  ];

  const items = Array.isArray(page.bullets) ? page.bullets.filter(Boolean) : [];
  if (items.length) {
    shapes.push(
      text({
        name: 'Toc List',
        box: { x: box.x, y: bodyY, cx: box.cx, cy: bodyCy },
        align: 'l',
        anchor: 't',
        paragraphs: items.map((t) => para(t, { size: TYPE_SCALE.subtitle.size, color: colors.muted })),
      }),
    );
  }

  return { bg: colors.bg, shapes };
}
