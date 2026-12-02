import { TYPE_SCALE, SPACING, contentBox, PT, IN } from '../design/tokens.js';
import { text, para } from './primitives.js';
import bulletList from './bullet-list.js';

/**
 * 时间线：3–5 个节点横排，一条横线串起来。
 *
 * 数据来源 page.steps（[{ when, what }]）；没有就退回「标题 + 要点」。
 * 节点用矩形画（圆点在 OOXML 里要 ellipse，这里刻意用方块：形状少一种，兼容面就小一点）。
 */
export default function timeline(page, ctx) {
  const { size, colors } = ctx;
  const box = contentBox(size);

  const given = (Array.isArray(page.steps) ? page.steps : [])
    .map((s) => ({ when: String(s?.when ?? '').trim(), what: String(s?.what ?? '').trim() }))
    .filter((s) => s.when || s.what)
    .slice(0, 5);
  const steps = given.length >= 2 ? given : stepsFromBullets(page.bullets);

  if (steps.length < 2) return { ...bulletList(page, ctx), layout: 'bullet-list' };

  const titleBoxCy = Math.round(TYPE_SCALE.pageTitle.size * 1.5 * PT);
  const bodyY = box.y + titleBoxCy + SPACING.lg;
  const bodyCy = box.cy - titleBoxCy - SPACING.lg;

  const shapes = [
    text({
      name: 'Title',
      box: { x: box.x, y: box.y, cx: box.cx, cy: titleBoxCy },
      align: 'l',
      anchor: 'b',
      paragraphs: [para(page.title || '', { size: TYPE_SCALE.pageTitle.size, bold: true, color: colors.text })],
    }),
  ];

  // 横线：放在节点中线上，两端各收进半个节点宽
  const lineY = bodyY + Math.round(bodyCy * 0.42);
  const nodeW = Math.floor(box.cx / steps.length);
  const radius = Math.round(0.06 * IN);
  const lineX = box.x + Math.round(nodeW / 2);
  const lineCx = box.cx - nodeW;
  shapes.push({
    kind: 'rect',
    name: 'Timeline Axis',
    box: { x: lineX, y: lineY - Math.round(0.015 * IN), cx: lineCx, cy: Math.round(0.03 * IN) },
    fill: colors.border,
  });

  steps.forEach((s, i) => {
    const centerX = box.x + nodeW * i + Math.round(nodeW / 2);
    // 节点方块压在横线上
    shapes.push({
      kind: 'rect',
      name: `Timeline Node ${i + 1}`,
      box: { x: centerX - radius, y: lineY - radius, cx: radius * 2, cy: radius * 2 },
      fill: colors.accent,
    });
    if (s.when) {
      shapes.push(
        text({
          name: `Timeline When ${i + 1}`,
          box: { x: centerX - Math.round(nodeW / 2), y: lineY - radius - SPACING.xl - Math.round(0.3 * IN), cx: nodeW, cy: Math.round(0.5 * IN) },
          align: 'ctr',
          anchor: 'b',
          paragraphs: [para(s.when, { size: TYPE_SCALE.caption.size, bold: true, color: colors.accent })],
        }),
      );
    }
    if (s.what) {
      shapes.push(
        text({
          name: `Timeline What ${i + 1}`,
          box: { x: centerX - Math.round(nodeW / 2), y: lineY + radius + SPACING.sm, cx: nodeW, cy: Math.round(0.9 * IN) },
          align: 'ctr',
          anchor: 't',
          paragraphs: [para(s.what, { size: TYPE_SCALE.caption.size, color: colors.muted })],
        }),
      );
    }
  });

  return { bg: colors.bg, shapes };
}

/** 从要点里拆「时间 + 事情」。只认明显的日期开头，否则不拆 */
export function stepsFromBullets(bullets) {
  const list = (Array.isArray(bullets) ? bullets : []).map((b) => String(b ?? '').trim()).filter(Boolean);
  if (list.length < 2 || list.length > 5) return [];
  const RE = /^(\d{4}[-/.年]\s?\d{1,2}月?|\d{1,2}月|第?[一二三四1-4]季度|Q[1-4])[\s:：，,]*/i;
  if (!list.every((b) => RE.test(b))) return [];
  return list.map((b) => {
    const m = b.match(RE);
    return { when: m[1].replace(/\s+/g, ''), what: b.slice(m[0].length).trim() };
  });
}
