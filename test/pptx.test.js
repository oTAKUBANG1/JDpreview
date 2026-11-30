// PPTX 导出回归：结构齐不齐、页数对不对、文字有没有被转义破坏。
// 注意：这里验证的是「包的结构」，不等于 Office/WPS 真的能打开——那是 C 类人工验收。
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildPptx, SLIDE_SIZE } from '../src/export/pptx.js';
import { outlineFromMaterial, normalizeDeck } from '../src/deck/outline.js';
import { readZipEntries } from './zipreader.js';

const DECK = outlineFromMaterial({
  title: '增长复盘',
  material: `## 背景
上季度转化率 3.2%
新客成本 120 元
## 下季度计划
把落地页跳出率压到 40% 以下
补齐客服话术库`,
}).deck;

test('PPTX 是合法 zip，且四件套齐全（presentation / master / layout / theme）', () => {
  const buf = buildPptx(DECK);
  const entries = readZipEntries(buf);
  const names = new Set(entries.keys());
  for (const name of [
    '[Content_Types].xml',
    '_rels/.rels',
    'ppt/presentation.xml',
    'ppt/_rels/presentation.xml.rels',
    'ppt/slideMasters/slideMaster1.xml',
    'ppt/slideMasters/_rels/slideMaster1.xml.rels',
    'ppt/slideLayouts/slideLayout1.xml',
    'ppt/slideLayouts/_rels/slideLayout1.xml.rels',
    'ppt/theme/theme1.xml',
    'docProps/core.xml',
    'docProps/app.xml',
  ]) {
    assert.ok(names.has(name), `缺少 ${name}`);
  }
});

test('每页一个 slide，且 slide 数与 sldIdLst 一致', () => {
  const buf = buildPptx(DECK);
  const entries = readZipEntries(buf);
  const slides = [...entries.keys()].filter((n) => /^ppt\/slides\/slide\d+\.xml$/.test(n));
  assert.equal(slides.length, DECK.total_pages);
  const pres = entries.get('ppt/presentation.xml').toString('utf8');
  const ids = pres.match(/<p:sldId id="\d+" r:id="rId\d+"\/>/g) ?? [];
  assert.equal(ids.length, DECK.total_pages);
  const rels = entries.get('ppt/_rels/presentation.xml.rels').toString('utf8');
  for (const id of ids) {
    const rid = id.match(/r:id="(rId\d+)"/)[1];
    assert.ok(rels.includes(`Id="${rid}"`), `presentation.xml.rels 缺少 ${rid}`);
  }
});

test('content types 覆盖每一个被引用的 part', () => {
  const buf = buildPptx(DECK);
  const entries = readZipEntries(buf);
  const ct = entries.get('[Content_Types].xml').toString('utf8');
  for (const name of entries.keys()) {
    if (name.endsWith('.rels')) continue;
    if (name === '[Content_Types].xml') continue;
    assert.ok(ct.includes(`PartName="/${name}"`), `Content_Types 未声明 ${name}`);
  }
});

test('每个 slide 都有指向 layout 的关系，否则 PowerPoint 会报内容有问题', () => {
  const buf = buildPptx(DECK);
  const entries = readZipEntries(buf);
  for (let i = 1; i <= DECK.total_pages; i += 1) {
    const rels = entries.get(`ppt/slides/_rels/slide${i}.xml.rels`).toString('utf8');
    assert.match(rels, /Target="\.\.\/slideLayouts\/slideLayout1\.xml"/);
  }
});

test('16:9 与 4:3 的 sldSz 用 Office 标准尺寸，不是自造比例', () => {
  const wide = readZipEntries(buildPptx(DECK)).get('ppt/presentation.xml').toString('utf8');
  assert.ok(wide.includes(`cx="${SLIDE_SIZE['16:9'].cx}" cy="${SLIDE_SIZE['16:9'].cy}"`));

  const narrowDeck = normalizeDeck({ ...DECK, aspect: '4:3' });
  const narrow = readZipEntries(buildPptx(narrowDeck)).get('ppt/presentation.xml').toString('utf8');
  assert.ok(narrow.includes(`cx="${SLIDE_SIZE['4:3'].cx}" cy="${SLIDE_SIZE['4:3'].cy}"`));
});

test('标题和要点真的写进了 slide，特殊字符被转义', () => {
  const deck = normalizeDeck({
    title: 'A & B <测试>',
    sections: [
      {
        title: 's',
        pages: [{ title: 'R&D <规划>', bullets: ['成本 < 100 & 可控', '1 > 0'] }],
      },
    ],
  });
  const entries = readZipEntries(buildPptx(deck));
  const slide = entries.get('ppt/slides/slide1.xml').toString('utf8');
  assert.ok(slide.includes('R&amp;D &lt;规划&gt;'));
  assert.ok(slide.includes('成本 &lt; 100 &amp; 可控'));
  assert.ok(slide.includes('1 &gt; 0'));
  // 未转义的裸尖括号一旦出现，文件就会打不开
  assert.ok(!/<a:t>[^<]*<[^/]/.test(slide), 'a:t 里不允许出现裸 <');
});

test('没有页面时直接报错，不产出打不开的空文件', () => {
  assert.throws(() => buildPptx(normalizeDeck({ title: '空', sections: [] })), /没有页面/);
});

test('两套模板产出的文件不同，但结构一致', () => {
  const plain = readZipEntries(buildPptx(normalizeDeck({ ...DECK, template: 'plain' })));
  const accent = readZipEntries(buildPptx(normalizeDeck({ ...DECK, template: 'accent' })));
  assert.notEqual(
    plain.get('ppt/slides/slide1.xml').toString('utf8'),
    accent.get('ppt/slides/slide1.xml').toString('utf8'),
  );
  assert.ok(accent.get('ppt/slides/slide1.xml').toString('utf8').includes('Accent Bar'));
});
