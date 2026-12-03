// 版式系统与溢出检查（PLAN T601 / T602）。
// 两条主线：版式能正确渲染；装不下的内容会被报出来，且不误报。
import test from 'node:test';
import assert from 'node:assert/strict';
import { renderPage, resolveLayout, inferLayout, LAYOUTS, LAYOUT_IDS, SELECTABLE_LAYOUTS } from '../src/deck/layouts/index.js';
import { palette, SLIDE_SIZE, TYPE_SCALE, column, PALETTES } from '../src/deck/design/tokens.js';
import { estimateLines, measureTextBox, findOverflow } from '../src/deck/design/measure.js';
import { normalizeDeck, qualityCheck } from '../src/deck/outline.js';

const SIZE = SLIDE_SIZE['16:9'];
const ctx = (template = 'plain', subtitle = '') => ({
  size: SIZE,
  colors: palette(template),
  template,
  subtitle,
});

// 测版式渲染时一律显式指定 layout，避免被自动推断改掉；
// 推断本身在「版式自动推断」那组用例里单独测。
const page = (over = {}) => ({
  id: 'P1',
  type: 'content',
  title: '上季度增长复盘',
  bullets: ['新客成本 120 元', '跳出率 62%', '转化率 3.2% → 4.1%'],
  section_title: '背景',
  layoutMode: 'manual',
  layout: 'bullet-list',
  ...over,
});

test('每个注册的版式都能渲染出结构，且带背景色', () => {
  for (const id of LAYOUT_IDS) {
    const out = renderPage(page({ layout: id }), ctx());
    assert.ok(Array.isArray(out.shapes), `${id} 应返回 shapes 数组`);
    assert.match(out.bg, /^[0-9A-F]{6}$/i, `${id} 背景应是 6 位色值`);
  }
});

test('页面类型映射到默认版式：封面/目录/章节/结尾/内容', () => {
  assert.equal(resolveLayout({ type: 'cover' }), 'cover');
  assert.equal(resolveLayout({ type: 'toc' }), 'toc');
  assert.equal(resolveLayout({ type: 'section' }), 'title-only');
  assert.equal(resolveLayout({ type: 'end' }), 'title-only');
  assert.equal(resolveLayout({ type: 'content' }), 'bullet-list');
});

test('未知版式退回 bullet-list，不抛错', () => {
  // 手动模式下给了不存在的版式：退回最安全的那个
  assert.equal(resolveLayout({ type: 'content', layout: 'nonexistent', layoutMode: 'manual' }), 'bullet-list');
  const out = renderPage(page({ layout: 'nope' }), ctx());
  assert.equal(out.layout, 'bullet-list');
});

test('每种版式的元素构成符合预期', () => {
  const cover = renderPage(page({ type: 'cover', layout: 'cover', title: '标题' }), ctx('plain', '副标题'));
  assert.equal(cover.shapes.length, 2, '封面 = 标题 + 副标题');
  assert.equal(cover.shapes[0].name, 'Cover Title');
  assert.equal(cover.shapes[1].name, 'Cover Subtitle');

  const only = renderPage(page({ layout: 'title-only', title: '章节' }), ctx());
  assert.equal(only.shapes.length, 1);

  const bullets = renderPage(page({ layout: 'bullet-list' }), ctx());
  assert.deepEqual(bullets.shapes.map((s) => s.name), ['Title', 'Body']);

  const toc = renderPage(page({ type: 'toc', layout: 'toc', bullets: ['1. 背景'] }), ctx());
  assert.deepEqual(toc.shapes.map((s) => s.name), ['Title', 'Toc List']);
});

test('两栏版式左右分栏，右栏严格在左栏右边', () => {
  const out = renderPage(
    page({ layout: 'two-col', columns: [{ title: 'A', bullets: ['a1'] }, { title: 'B', bullets: ['b1'] }] }),
    ctx(),
  );
  const left = out.shapes.find((s) => s.name === 'Column Left');
  const right = out.shapes.find((s) => s.name === 'Column Right');
  assert.ok(left && right);
  assert.ok(right.box.x > left.box.x + left.box.cx, '右栏起点必须在左栏结束之后');
  assert.equal(left.box.cx, right.box.cx, '两栏等宽');
});

test('两栏版式没给 columns 时按要点对半分，且不丢条目', () => {
  const bullets = ['a', 'b', 'c', 'd'];
  const out = renderPage(page({ layout: 'two-col', bullets }), ctx());
  const got = out.shapes
    .filter((s) => s.name.startsWith('Column'))
    .flatMap((s) => s.paragraphs.filter((p) => p.bullet).map((p) => p.text));
  assert.deepEqual(got.sort(), bullets.sort());
});

test('所有字号都在 OOXML 允许范围内（100–400000）', () => {
  // 这条防的是 v1.8 开发中踩过的坑：版式层传 EMU、渲染层又乘 100，sz 变成 55880000 直接判文件损坏
  for (const id of LAYOUT_IDS) {
    const out = renderPage(page({ layout: id }), ctx('cobalt'));
    for (const s of out.shapes) {
      for (const p of s.paragraphs ?? []) {
        const sz = Math.round(p.size * 100);
        assert.ok(sz >= 100 && sz <= 400000, `${id} 的 ${p.size}pt 换算后 ${sz} 越界`);
      }
    }
  }
  for (const [name, v] of Object.entries(TYPE_SCALE)) {
    assert.ok(v.size > 0 && v.size < 200, `${name} 的字号不合理`);
  }
});

test('每套主题都给齐 8 个语义色', () => {
  for (const name of Object.keys(PALETTES)) {
    const p = palette(name);
    for (const key of ['bg', 'surface', 'text', 'muted', 'accent', 'accentSoft', 'border', 'onAccent']) {
      assert.match(p[key], /^[0-9A-F]{6}$/i, `${name}.${key} 不是合法色值`);
    }
  }
});

test('12 栏栅格：相邻栏不重叠，最后一栏不越界', () => {
  let prev = null;
  for (let i = 0; i < 12; i += 1) {
    const c = column(SIZE, i);
    assert.ok(c.cx > 0);
    if (prev) assert.ok(c.x >= prev.x + prev.cx, `第 ${i} 栏与第 ${i - 1} 栏重叠`);
    prev = c;
  }
  assert.ok(prev.x + prev.cx <= SIZE.cx, '最后一栏超出画幅');
});

test('文本度量：中文按字宽、英文按半宽', () => {
  const wide = 10820400; // 16:9 可用宽 ≈ 852pt
  assert.equal(estimateLines('一二三', 20, wide), 1);
  assert.equal(estimateLines('中'.repeat(100), 20, wide), 3, '100 字 20pt 在 852pt 宽里约 3 行');
  // 同样"字数"，英文占宽更小 → 行数不多于中文
  assert.ok(estimateLines('a'.repeat(100), 20, wide) <= estimateLines('中'.repeat(100), 20, wide));
});

test('溢出：装得下的不报，装不下的报且带量化', () => {
  const okShape = {
    kind: 'text',
    name: 'Body',
    box: { x: 0, y: 0, cx: 10820400, cy: 3000000 },
    paragraphs: [{ text: '一句话', size: 20 }],
  };
  assert.deepEqual(findOverflow([okShape]), [], '一句话不该报溢出');

  const badShape = {
    kind: 'text',
    name: 'Body',
    box: { x: 0, y: 0, cx: 3000000, cy: 400000 },
    paragraphs: [{ text: '中'.repeat(200), size: 20 }],
  };
  const list = findOverflow([badShape]);
  assert.equal(list.length, 1);
  assert.equal(list[0].shape, 'Body');
  assert.ok(list[0].overEmu > 0 && list[0].ratio > 0, '要给出超出量和比例');
});

test('质检：正常内容不报溢出，超量内容报 fatal', () => {
  const good = normalizeDeck({
    title: '正常',
    pages: [{ type: 'content', title: '背景', bullets: ['一句话背景'], section_title: '背景' }],
  });
  const goodReport = qualityCheck(good);
  assert.equal(goodReport.issues.filter((i) => i.code === 'content_overflow').length, 0);

  const long = '这是一条非常长的要点内容'.repeat(16);
  const bad = normalizeDeck({
    title: '溢出',
    pages: [{ type: 'content', title: '背景', bullets: Array(6).fill(long), section_title: '背景' }],
  });
  const badReport = qualityCheck(bad);
  const overflow = badReport.issues.filter((i) => i.code === 'content_overflow');
  assert.ok(overflow.length > 0, '应该有 content_overflow');
  assert.ok(overflow.some((i) => i.level === 'fatal'), '严重超出要判 fatal');
  assert.match(overflow[0].message, /约 \d+ 行/, '提示里要有量化的行数');
});

test('可手动选的版式不包含封面/目录（那两个由页面类型决定）', () => {
  assert.ok(SELECTABLE_LAYOUTS.includes('bullet-list'));
  assert.ok(SELECTABLE_LAYOUTS.includes('two-col'));
  assert.equal(SELECTABLE_LAYOUTS.includes('cover'), false);
  assert.equal(SELECTABLE_LAYOUTS.includes('toc'), false);
  for (const id of SELECTABLE_LAYOUTS) assert.ok(LAYOUTS[id], `${id} 未注册`);
});

test('指标数值里的「4.1%」不会被当成行首编号剥掉', () => {
  // cleanLine 会把行首的「4.」当编号去掉，所以 metrics 不能走它 —— 这条是 v1.8 真机发现的 bug
  const deck = normalizeDeck({
    title: 'x',
    pages: [{ type: 'content', title: 'T', metrics: [{ value: '4.1%', label: '转化率' }], layout: 'big-number', layoutMode: 'manual' }],
  });
  assert.equal(deck.pages[0].metrics[0].value, '4.1%');
  assert.equal(deck.pages[0].metrics[0].label, '转化率');
});

test('版式自动推断：数字页 → big-number，日期页 → timeline，普通页 → bullet-list', () => {
  assert.equal(inferLayout({ type: 'content', bullets: ['成本 120 元', '跳出率 62%'] }), 'big-number');
  assert.equal(
    inferLayout({ type: 'content', bullets: ['2024-12 设备进场', '2025-03 完成调测', '2025-06 入网交付'] }),
    'timeline',
  );
  assert.equal(inferLayout({ type: 'content', bullets: ['一句话', '两句话', '三句话', '四句话'] }), 'bullet-list');
  // 单条含数字不够，不能硬拆成大数字
  assert.equal(inferLayout({ type: 'content', bullets: ['成本 120 元'] }), 'bullet-list');
});

test('手动指定版式优先于推断，哪怕内容不适合', () => {
  const p = { type: 'content', bullets: ['成本 120 元', '跳出率 62%'], layout: 'bullet-list', layoutMode: 'manual' };
  assert.equal(resolveLayout(p), 'bullet-list', '用户选了要点版式就必须听');
});

test('四种新版式在缺数据时退回要点列表，不画空卡片', () => {
  for (const layout of ['big-number', 'timeline']) {
    const out = renderPage({ type: 'content', title: 'T', bullets: ['a', 'b'], layout, layoutMode: 'manual' }, ctx());
    assert.equal(out.layout, 'bullet-list', `${layout} 没数据时应退回 bullet-list`);
  }
});

test('大数字版式：每个指标一张卡，文字框容得下 54pt 数字', () => {
  const out = renderPage(
    { type: 'content', title: 'T', layout: 'big-number', layoutMode: 'manual', bullets: [],
      metrics: [{ value: '120 元', label: '成本' }, { value: '62%', label: '跳出率' }] },
    ctx(),
  );
  const values = out.shapes.filter((s) => s.name.startsWith('Metric Value'));
  assert.equal(values.length, 2);
  for (const v of values) {
    // 54pt × 1.5 行高 = 81pt，框必须不小于这个，否则会被自己的溢出检查抓出来
    assert.ok(v.box.cy >= 54 * 1.5 * 12700 * 0.95, '数字框高度不够');
  }
  assert.deepEqual(findOverflow(out.shapes), [], '大数字版式不该自己溢出');
});

test('引用与左文右图版式的基本结构', () => {
  const q = renderPage({ type: 'content', layout: 'quote', layoutMode: 'manual', quote: { text: '一句结论', source: '复盘会' } }, ctx());
  assert.ok(q.shapes.some((s) => s.name === 'Quote Text'));
  assert.ok(q.shapes.some((s) => s.name === 'Quote Source'));

  const img = renderPage({ type: 'content', title: 'T', bullets: ['a'], layout: 'image-right', layoutMode: 'manual' }, ctx());
  assert.ok(img.shapes.some((s) => s.name === 'Image Placeholder'), '要有图位占位框');
  assert.ok(img.shapes.some((s) => s.name === 'Body'));
});

test('给了 layout 就该用它：不能被默认 auto 吞掉', () => {
  // v1.9 QA 的 P1：样稿写了 layout:'two-col'，但 layoutMode 默认 auto，
  // inferLayout 把空要点推成 bullet-list，两栏数据白给，页面只剩标题。
  const deck = normalizeDeck({
    title: 'x',
    pages: [
      {
        type: 'content',
        layout: 'two-col',
        title: '两栏',
        bullets: [],
        columns: [{ title: 'A', bullets: ['a1'] }, { title: 'B', bullets: ['b1'] }],
      },
    ],
  });
  assert.equal(deck.pages[0].layoutMode, 'manual', '给了 layout 默认按手动');
  assert.equal(resolveLayout(deck.pages[0]), 'two-col');
  // 两栏数据也必须活下来
  assert.equal(deck.pages[0].columns.length, 2);
  const out = renderPage(deck.pages[0], ctx());
  const cols = out.shapes.filter((s2) => s2.name.startsWith('Column'));
  assert.equal(cols.length, 2, '两栏都要渲染出来');
  assert.ok(cols[0].paragraphs.some((p2) => p2.text === 'a1'));
});

test('显式 auto 仍然优先：不会被 layout 绑死', () => {
  const deck = normalizeDeck({
    title: 'x',
    pages: [{ type: 'content', layout: 'two-col', layoutMode: 'auto', title: 'T', bullets: ['成本 120 元', '跳出率 62%'] }],
  });
  assert.equal(deck.pages[0].layoutMode, 'auto');
  assert.equal(resolveLayout(deck.pages[0]), 'big-number', 'auto 模式下按内容推断');
});

// —— v1.13.0 表格版式 ——
test('表格版式：表头 + 数据行，形状是 table 类型', () => {
  const out = renderPage(
    {
      type: 'content',
      layout: 'table',
      layoutMode: 'manual',
      title: '项目清单',
      bullets: [],
      table: { headers: ['项目', '时间'], rows: [['A', '2022'], ['B', '2021']] },
    },
    ctx('cobalt'),
  );
  assert.equal(out.layout, 'table');
  const t = out.shapes.find((s) => s.kind === 'table');
  assert.ok(t, '要有一个 table shape');
  assert.deepEqual(t.headers, ['项目', '时间']);
  assert.equal(t.rows.length, 2);
  assert.equal(t.widths.length, 2, '列宽数量要和列数一致');
  // 列宽合计应等于内容区宽度
  assert.ok(Math.abs(t.widths.reduce((a, b) => a + b, 0) - t.box.cx) <= 2);
});

test('表格版式：没有数据时退回要点列表，不画空表', () => {
  const out = renderPage(
    { type: 'content', layout: 'table', layoutMode: 'manual', title: 'T', bullets: ['a', 'b'], table: { headers: [], rows: [] } },
    ctx(),
  );
  assert.equal(out.layout, 'bullet-list');
});

test('表格版式：列数为 0 时也退回', () => {
  const out = renderPage(
    { type: 'content', layout: 'table', layoutMode: 'manual', title: 'T', bullets: ['a'], table: { headers: [], rows: [[], []] } },
    ctx(),
  );
  assert.equal(out.layout, 'bullet-list');
});

test('自动推断：有 table 数据就选表格版式', () => {
  assert.equal(
    inferLayout({ type: 'content', bullets: [], table: { headers: ['a'], rows: [['1']] } }),
    'table',
  );
});

test('normalizeDeck：表格数据进白名单并清洗长度', () => {
  const long = '很长的单元格'.repeat(20);
  const deck = normalizeDeck({
    title: 'x',
    pages: [
      {
        type: 'content',
        title: 'T',
        layout: 'table',
        table: { headers: ['项目', '说明'], rows: [[long, 'ok']] },
      },
    ],
  });
  const t = deck.pages[0].table;
  assert.ok(t, 'table 要保留');
  assert.equal(t.rows.length, 1);
  assert.ok(t.rows[0][0].length <= 60, '单元格要截断到 60 字');
});
