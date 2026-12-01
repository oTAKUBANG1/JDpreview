import { TYPE_SCALE, SPACING, contentBox, PT, IN } from '../design/tokens.js';
import { text, para } from './primitives.js';

/**
 * 封面：居中大标题 + 可选副标题。
 * 只放一个标题，不加装饰 —— 封面上的装饰由主题决定（pptx 层的色条），版式负责位置。
 */
export default function cover(page, ctx) {
  const { size, colors, subtitle = '' } = ctx;
  const box = contentBox(size);
  const titleCy = 1.6 * IN;
  const y = Math.round(size.cy * 0.34) - Math.round(titleCy / 2);

  const shapes = [
    text({
      name: 'Cover Title',
      box: { x: box.x, y, cx: box.cx, cy: titleCy },
      align: 'ctr',
      anchor: 'b',
      paragraphs: [para(page.title || '', { size: TYPE_SCALE.coverTitle.size, bold: true, color: colors.text })],
    }),
  ];

  if (String(subtitle).trim()) {
    shapes.push(
      text({
        name: 'Cover Subtitle',
        box: { x: box.x, y: y + titleCy + SPACING.md, cx: box.cx, cy: 0.6 * IN },
        align: 'ctr',
        anchor: 't',
        paragraphs: [para(subtitle, { size: TYPE_SCALE.subtitle.size, color: colors.muted })],
      }),
    );
  }

  return { bg: colors.surface, shapes };
}
