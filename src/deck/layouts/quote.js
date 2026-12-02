import { TYPE_SCALE, SPACING, contentBox, PT, IN } from '../design/tokens.js';
import { text, para } from './primitives.js';

/**
 * 引用页：一句大字放在中间，出处小字跟在下面。
 *
 * 数据：page.quote = { text, source }，没给就把 page.title 当引用。
 * 引号用文本字符（「」），不依赖字体里的装饰字形 —— 换字体不会变成方块。
 */
export default function quote(page, ctx) {
  const { size, colors } = ctx;
  const box = contentBox(size);

  const q = page.quote ?? {};
  const body = String(q.text ?? page.title ?? '').trim();
  const source = String(q.source ?? '').trim();

  // 居中一段大字；行高用 1.4，太挤会显得像正文
  const quoteCy = 2.6 * IN;
  const y = Math.round(size.cy / 2 - quoteCy / 2);
  const shapes = [];

  if (body) {
    shapes.push(
      text({
        name: 'Quote Text',
        box: { x: box.x, y, cx: box.cx, cy: quoteCy },
        align: 'ctr',
        anchor: 'ctr',
        paragraphs: [para(`「${body}」`, { size: TYPE_SCALE.sectionTitle.size, bold: false, color: colors.text })],
      }),
    );
  }

  if (source) {
    shapes.push(
      text({
        name: 'Quote Source',
        box: { x: box.x, y: y + quoteCy + SPACING.md, cx: box.cx, cy: 0.5 * IN },
        align: 'ctr',
        anchor: 't',
        paragraphs: [para(`—— ${source}`, { size: TYPE_SCALE.caption.size, color: colors.muted })],
      }),
    );
  }

  return { bg: colors.surface, shapes };
}
