import { TYPE_SCALE, SPACING, contentBox, PT, IN } from '../design/tokens.js';
import { text, para } from './primitives.js';

/**
 * 只有大标题的页：章节过渡、结尾都在用。
 * 标题垂直居中，不加任何其他元素 —— 过渡页的力气全在留白上。
 */
export default function titleOnly(page, ctx) {
  const { size, colors, variant = 'section' } = ctx;
  const box = contentBox(size);
  // 结尾页标题为空时给一句默认文字：导出文件里一片空白，用户打开会以为是坏页，
  // 而空文本框在 PowerPoint 里又几乎点不到。这句是版式套话，不是事实主张，用户随时可改。
  const raw = String(page.title || '').trim();
  const title = raw || (page.type === 'end' ? '谢谢观看' : '');
  if (page.type === 'end') page = { ...page, title };
  const level = variant === 'end' ? TYPE_SCALE.sectionTitle : TYPE_SCALE.sectionTitle;
  const cy = 1.4 * IN;

  const shapes = title
    ? [
        text({
          name: page.type === 'end' ? 'End Title' : 'Section Title',
          box: { x: box.x, y: Math.round(size.cy / 2 - cy / 2), cx: box.cx, cy },
          align: 'ctr',
          anchor: 'ctr',
          paragraphs: [para(title, { size: level.size, bold: true, color: colors.text })],
        }),
      ]
    : [];

  return { bg: colors.surface, shapes };
}
