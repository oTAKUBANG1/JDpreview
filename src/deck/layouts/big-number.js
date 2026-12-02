import { TYPE_SCALE, SPACING, contentBox, column, PT, IN } from '../design/tokens.js';
import { text, para } from './primitives.js';
import bulletList from './bullet-list.js';

/**
 * 大数字卡片：2–3 个「数字 + 说明」横排。
 *
 * 数据来源是 page.metrics，不从 bullets 里硬猜 —— 猜数字容易把「30 份问卷」拆成
 * 「30」+「份问卷」这种没意义的卡片。自动推断那一步会负责「能不能拆」，这里只管排。
 */
export default function bigNumber(page, ctx) {
  const { size, colors } = ctx;
  const box = contentBox(size);

  const given = (Array.isArray(page.metrics) ? page.metrics : [])
    .map((m) => ({
      value: String(m?.value ?? '').trim(),
      label: String(m?.label ?? '').trim(),
    }))
    .filter((m) => m.value || m.label)
    .slice(0, 3);
  const metrics = given.length ? given : metricsFromBullets(page.bullets);

  // 一个数字都没有就退回「标题 + 要点」，别硬画空卡片
  if (!metrics.length) return { ...bulletList(page, ctx), layout: 'bullet-list' };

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

  // 横向等距排开：12 栏按张数均分，留 gutter
  const span = Math.floor(12 / metrics.length);
  metrics.forEach((m, i) => {
    const col = column(size, i * span, span - 1);
    const cardH = Math.min(bodyCy, 1.9 * IN);
    const cardY = bodyY + Math.round((bodyCy - cardH) / 2);

    // 卡片底：浅色矩形，让数字有归属感
    shapes.push({
      kind: 'rect',
      name: `Metric Card ${i + 1}`,
      box: { x: col.x, y: cardY, cx: col.cx, cy: cardH },
      fill: colors.accentSoft,
    });

    // 数字框必须容得下 54pt × 1.5 行高（81pt）；给 0.58 是留了余量，
    // 少了会被自己的溢出检查抓出来（v1.8.0 开发时就是这样发现的）
    const pad = SPACING.md;
    // 数字框高度按字号算下限（字号 × 1.6 行），再取卡片比例 —— 单靠比例在不同画幅下会差几 pt
    const valueH = Math.max(Math.round(cardH * 0.58), Math.round(TYPE_SCALE.coverTitle.size * 1.6 * PT));
    shapes.push(
      text({
        name: `Metric Value ${i + 1}`,
        box: { x: col.x + pad, y: cardY + pad, cx: col.cx - pad * 2, cy: valueH },
        align: 'ctr',
        anchor: 'b',
        paragraphs: [para(m.value, { size: TYPE_SCALE.coverTitle.size, bold: true, color: colors.accent })],
      }),
    );
    if (m.label) {
      shapes.push(
        text({
          name: `Metric Label ${i + 1}`,
          box: { x: col.x + pad, y: cardY + pad + valueH, cx: col.cx - pad * 2, cy: Math.round(cardH * 0.34) },
          align: 'ctr',
          anchor: 't',
          paragraphs: [para(m.label, { size: TYPE_SCALE.caption.size, color: colors.muted })],
        }),
      );
    }
  });

  return { bg: colors.bg, shapes };
}


/**
 * 从要点里拆「数字 + 说明」。
 * 只在每条都短、且都含数字时才拆 —— 否则宁可退回要点列表，
 * 也不要把「负责用户访谈」硬拆成一张空卡片。
 */
export function metricsFromBullets(bullets) {
  const list = (Array.isArray(bullets) ? bullets : []).map((b) => String(b ?? '').trim()).filter(Boolean);
  if (list.length < 2 || list.length > 3) return [];
  if (!list.every((b) => b.length <= 22 && /\d/.test(b))) return [];
  return list.map((b) => {
    // 抓第一个「数字 + 单位/百分号」作为大数字，前后文当说明
    const m = b.match(/(\d+(?:\.\d+)?\s*(?:%|万|亿|元|pt|倍|天|小时|人|个|份|条|家|次)?)/);
    if (!m) return { value: b, label: '' };
    const value = m[1].replace(/\s+/g, '');
    const label = (b.slice(0, m.index) + b.slice(m.index + m[1].length)).replace(/[，,。；;：:\s]+/g, ' ').trim();
    return { value, label };
  });
}
