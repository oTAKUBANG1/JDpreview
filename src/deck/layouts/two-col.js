import { TYPE_SCALE, SPACING, contentBox, column, PT } from '../design/tokens.js';
import { text, para } from './primitives.js';

/**
 * 两栏对照：标题 + 左右两块内容。
 *
 * 内容怎么分：`page.columns` 由调用方给（[{ title, bullets }, ...]），没给就按要点数对半分。
 * 这里刻意不做"语义分组"——不知道内容含义就不该瞎分，对半分至少可预测。
 */
export default function twoCol(page, ctx) {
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
      paragraphs: [para(page.title || '', { size: TYPE_SCALE.pageTitle.size, bold: true, color: colors.text })],
    }),
  ];

  // 两栏各占 5 栏宽（12 栏里留 2 栏做间隔），左 0-4，右 7-11
  const left = column(size, 0, 5);
  const right = column(size, 7, 5);

  let cols = page.columns;
  if (!Array.isArray(cols) || cols.length < 2) {
    const bullets = Array.isArray(page.bullets) ? page.bullets.filter(Boolean) : [];
    const half = Math.ceil(bullets.length / 2);
    cols = [{ bullets: bullets.slice(0, half) }, { bullets: bullets.slice(half) }];
  }

  const [l, r] = cols;
  for (const [side, col, def] of [
    ['Left', left, l],
    ['Right', right, r],
  ]) {
    const lines = (def?.bullets ?? []).filter(Boolean);
    const paragraphs = [];
    if (String(def?.title ?? '').trim()) {
      paragraphs.push(para(def.title, { size: TYPE_SCALE.subtitle.size, bold: true, color: colors.text }));
    }
    for (const line of lines) {
      paragraphs.push(para(line, { size: TYPE_SCALE.body.size, color: colors.muted, bullet: true }));
    }
    if (!paragraphs.length) continue;
    shapes.push(
      text({
        name: `Column ${side}`,
        box: { x: col.x, y: bodyY, cx: col.cx, cy: bodyCy },
        align: 'l',
        anchor: 't',
        paragraphs,
      }),
    );
  }

  return { bg: colors.bg, shapes };
}
