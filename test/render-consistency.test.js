// 预览一致性（PLAN S6 / T501–T503）。
//
// 核心命题：网页预览和 PPTX 导出必须来自**同一份版式结构**。
// 这里不测前端 DOM（那需要浏览器），而是测「把结构翻译成两种格式时，元素数量和文本没走样」。
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildPptx } from '../src/export/pptx.js';
import { renderPage } from '../src/deck/layouts/index.js';
import { palette, SLIDE_SIZE } from '../src/deck/design/tokens.js';
import { normalizeDeck, flattenPages } from '../src/deck/outline.js';
import { readZipEntries } from './zipreader.js';

const SIZE = SLIDE_SIZE['16:9'];

function ctxFor(template = 'cobalt', subtitle = '') {
  return { size: SIZE, colors: palette(template), template, subtitle };
}

const sampleDeck = () =>
  normalizeDeck({
    title: '预览一致性',
    subtitle: '同一份结构，两种渲染',
    template: 'cobalt',
    aspect: '16:9',
    pages: [
      { type: 'cover', title: '封面标题', bullets: [] },
      { type: 'toc', title: '目录', bullets: ['1. 背景', '2. 计划'] },
      { type: 'content', title: '要点页', bullets: ['一条要点', '两条要点'], layout: 'bullet-list' },
      { type: 'content', title: '两栏页', bullets: [], layout: 'two-col', columns: [
        { title: '左', bullets: ['左一'] },
        { title: '右', bullets: ['右一'] },
      ] },
      { type: 'content', title: '指标页', bullets: [], layout: 'big-number', metrics: [
        { value: '120 元', label: '成本' },
        { value: '62%', label: '跳出率' },
      ] },
      { type: 'section', title: '章节' },
      { type: 'end', title: '结束' },
    ],
  });

test('预览结构：每页都有 layout / bg / shapes，且 shape 带上坐标和文本', () => {
  const deck = sampleDeck();
  const ctx = ctxFor();
  for (const page of flattenPages(deck)) {
    const out = renderPage(page, ctx);
    assert.ok(out.layout, `${page.id} 缺 layout`);
    assert.match(out.bg, /^[0-9A-F]{6}$/i, `${page.id} 的 bg 不是色值`);
    for (const shape of out.shapes) {
      assert.ok(['text', 'rect'].includes(shape.kind), `未知 shape 种类 ${shape.kind}`);
      for (const key of ['x', 'y', 'cx', 'cy']) {
        assert.equal(typeof shape.box[key], 'number', `${page.id}/${shape.name} 的 ${key} 不是数字`);
      }
      if (shape.kind === 'text') {
        for (const p of shape.paragraphs ?? []) {
          assert.equal(typeof p.size, 'number', `${shape.name} 的段落缺字号`);
          assert.match(p.color, /^[0-9A-F]{6}$/i, `${shape.name} 的段落颜色不对`);
        }
      }
    }
  }
});

test('导出的 slide 形状数 = 版式结构 + 装饰条 + 页码', () => {
  const deck = sampleDeck();
  // 必须带 subtitle：封面有副标题时是两个文本框，不带就会少算一个
  const ctx = ctxFor('cobalt', deck.subtitle);
  const pages = flattenPages(deck);
  const entries = readZipEntries(buildPptx(deck));

  pages.forEach((page, i) => {
    const xml = entries.get(`ppt/slides/slide${i + 1}.xml`).toString('utf8');
    const rendered = renderPage(page, ctx);
    // <p:sp> 数 + <p:graphicFrame> 数 = slide 里所有形状（含装饰条、页码）。
    // 表格不是 p:sp，是 p:graphicFrame，漏掉它会让带表格的页面对不上。
    const spCount = (xml.match(/<p:sp>/g) ?? []).length + (xml.match(/<p:graphicFrame>/g) ?? []).length;
    const hasBar = true; // cobalt 有顶部色条
    const hasPageNo = !['cover', 'section', 'end'].includes(page.type) && pages.length > 1;
    const expected = rendered.shapes.length + (hasBar ? 1 : 0) + (hasPageNo ? 1 : 0);
    assert.equal(spCount, expected, `${page.type} 第 ${i + 1} 页形状数对不上（版式 ${rendered.layout}）`);
  });
});

test('文本逐字出现在导出的 slide 里（预览与导出同源）', () => {
  const deck = sampleDeck();
  const entries = readZipEntries(buildPptx(deck));
  const pages = flattenPages(deck);
  const allXml = pages.map((_, i) => entries.get(`ppt/slides/slide${i + 1}.xml`).toString('utf8')).join('\n');

  const ctx = ctxFor('cobalt', deck.subtitle);
  for (const page of pages) {
    const rendered = renderPage(page, ctx);
    for (const shape of rendered.shapes) {
      for (const p of shape.paragraphs ?? []) {
        if (!p.text) continue;
        // 转义后再比：导出的 XML 里 & < > 会变成实体
        const escaped = p.text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
        assert.ok(allXml.includes(escaped), `导出文件里找不到「${p.text}」（${shape.name}）`);
      }
    }
  }
});

test('#/api/decks/render 返回的结构与 renderPage 一致', async () => {
  const { createApp } = await import('../src/server.js');
  const { openStore } = await import('../src/store.js');
  const { once } = await import('node:events');
  const srv = createApp({ store: openStore(':memory:') });
  srv.listen(0, '127.0.0.1');
  await once(srv, 'listening');
  const base = `http://127.0.0.1:${srv.address().port}`;
  try {
    const deck = sampleDeck();
    const res = await fetch(`${base}/api/decks/render`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ outline: deck }),
    });
    const data = await res.json();
    assert.equal(data.ok, true);
    assert.equal(data.total, flattenPages(deck).length);
    assert.equal(data.size.cx, SIZE.cx);

    const ctx = ctxFor('cobalt', deck.subtitle);
    const pages = flattenPages(deck);
    data.pages.forEach((apiPage, i) => {
      const local = renderPage(pages[i], ctx);
      assert.equal(apiPage.layout, local.layout, `第 ${i + 1} 页 layout 不一致`);
      assert.equal(apiPage.bg, local.bg, `第 ${i + 1} 页底色不一致`);
      assert.equal(apiPage.shapes.length, local.shapes.length, `第 ${i + 1} 页形状数不一致`);
    });
  } finally {
    srv.close();
  }
});
