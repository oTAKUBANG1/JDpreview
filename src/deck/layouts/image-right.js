import { TYPE_SCALE, SPACING, contentBox, column, PT } from '../design/tokens.js';
import { text, para } from './primitives.js';

/**
 * 左文右图位：左边标题 + 要点，右边一个虚线占位框。
 *
 * 占位框是**矩形形状**，不是图片 —— 用户可以在 PowerPoint 里右键「更改图片」替换，
 * 也可以直接删掉。这里不处理真实图片（压缩、裁剪、DPI 都是另一条线）。
 */
export default function imageRight(page, ctx) {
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

  // 左 6 栏放文字，右 5 栏放图位，中间留 1 栏
  const left = column(size, 0, 6);
  const right = column(size, 7, 5);

  const bullets = (Array.isArray(page.bullets) ? page.bullets : []).filter(Boolean).slice(0, 5);
  if (bullets.length) {
    shapes.push(
      text({
        name: 'Body',
        box: { x: left.x, y: bodyY, cx: left.cx, cy: bodyCy },
        align: 'l',
        anchor: 't',
        paragraphs: bullets.map((b) => para(b, { size: TYPE_SCALE.body.size, color: colors.muted, bullet: true })),
      }),
    );
  }

  // 图位：有真图就放图，没有就还是占位框
  const frameH = Math.min(bodyCy, Math.round(left.cx * 0.62));
  const frameY = bodyY + Math.round((bodyCy - frameH) / 2);
  const imageId = String(page.image?.mediaId ?? '').trim();
  if (imageId) {
    shapes.push({
      kind: 'image',
      name: 'Image',
      box: { x: right.x, y: frameY, cx: right.cx, cy: frameH },
      mediaId: imageId,
      alt: String(page.image?.alt ?? page.imageAlt ?? '').trim(),
    });
    return { bg: colors.bg, shapes };
  }

  shapes.push({
    kind: 'rect',
    name: 'Image Placeholder',
    box: { x: right.x, y: frameY, cx: right.cx, cy: frameH },
    fill: colors.surface,
    line: { color: colors.border, width: 2 },
  });
  shapes.push(
    text({
      name: 'Image Hint',
      box: { x: right.x, y: frameY + Math.round(frameH / 2) - Math.round(0.25 * 914400), cx: right.cx, cy: 0.5 * 914400 },
      align: 'ctr',
      anchor: 'ctr',
      paragraphs: [
        para(String(page.imageAlt ?? '').trim() || '图片占位（在 PowerPoint 里右键「更改图片」替换）', {
          size: TYPE_SCALE.caption.size,
          color: colors.muted,
        }),
      ],
    }),
  );

  return { bg: colors.bg, shapes };
}
