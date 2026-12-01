import { TYPE_SCALE, SPACING, contentBox, PT } from '../design/tokens.js';
import { text, para } from './primitives.js';

/**
 * 标题 + 要点。这是最安全、用得最多的一种版式：拿不准就退回它。
 * 标题在上、要点在下，左对齐；要点用项目符号（`•` 由渲染层加，不写进文本里）。
 */
export default function bulletList(page, ctx) {
  const { size, colors } = ctx;
  const box = contentBox(size);
  // 标题框给 1.5 行高：一行也放得下，长标题换行也不至于压到正文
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

  const bullets = Array.isArray(page.bullets) ? page.bullets.filter(Boolean) : [];
  if (bullets.length) {
    shapes.push(
      text({
        name: 'Body',
        box: { x: box.x, y: bodyY, cx: box.cx, cy: bodyCy },
        align: 'l',
        anchor: 't',
        paragraphs: bullets.map((b) =>
          para(b, { size: TYPE_SCALE.body.size, color: colors.muted, bullet: true }),
        ),
      }),
    );
  }

  return { bg: colors.bg, shapes };
}
