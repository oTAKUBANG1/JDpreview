// PPT 大纲抽取的回归：分节、压句、上限、以及「不许生成材料里没有的字」。
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  LIMITS,
  cleanLine,
  isHeading,
  clipText,
  outlineFromMaterial,
  normalizeDeck,
  flattenPages,
  qualityCheck,
} from '../src/deck/outline.js';

test('材料为空 → 直接报错，不生成大纲', () => {
  const r = outlineFromMaterial({ title: '季度复盘', material: '   \n\n  ' });
  assert.equal(r.ok, false);
  assert.match(r.error, /不替你编内容/);
});

test('markdown 标题分节，编号和列表标记被剥掉', () => {
  const material = `# 背景
- 上季度转化率 3.2%
- 新客成本 120 元
## 问题
1. 落地页跳出率高
2. 客服响应慢`;
  const r = outlineFromMaterial({ title: '增长复盘', material });
  assert.equal(r.ok, true);
  const secs = r.deck.sections;
  assert.equal(secs.length, 2);
  assert.equal(secs[0].title, '背景');
  assert.equal(secs[1].title, '问题');
  const content = r.deck.pages.filter((p) => p.type === 'content');
  const bulletsOf = (name) => content.filter((p) => p.section_title === name).flatMap((p) => p.bullets);
  assert.deepEqual(bulletsOf('背景'), ['上季度转化率 3.2%', '新客成本 120 元']);
  assert.deepEqual(bulletsOf('问题'), ['落地页跳出率高', '客服响应慢']);
});

test('「一、」「##」算分节依据；阿拉伯数字编号是枚举要点，不是标题', () => {
  assert.equal(isHeading('一、项目背景'), true);
  assert.equal(isHeading('## 项目背景'), true);
  assert.equal(isHeading('1. 落地页跳出率高'), false, '`1.` 在材料里通常是枚举项');
  assert.equal(isHeading('项目背景', '- 要点一'), true, '短标题行后面跟着列表项');
  assert.equal(isHeading('本周完成登录改造', '下周开始灰度'), false, '短句后面不是列表项就是内容');
  assert.equal(isHeading('这个季度我们做完了迁移。'), false, '带句号的短句是内容');
  assert.equal(isHeading('这是一条很长很长的普通内容行，不应该被当成小标题来处理'), false);
  const r = outlineFromMaterial({
    material: `一、背景\n做了一件事\n二、结果\n涨了 10%`,
  });
  assert.equal(r.deck.sections.length, 2);
  assert.equal(r.deck.sections[0].title, '背景');
  assert.equal(r.deck.sections[1].title, '结果');
});

test('开头没有小标题的段落，用你填的演示标题兜底（不是新造文字）', () => {
  const r = outlineFromMaterial({
    title: '周会同步',
    material: '本周完成登录改造\n下周开始灰度',
  });
  assert.equal(r.deck.sections.length, 1);
  assert.equal(r.deck.sections[0].title, '周会同步');
  const first = r.deck.pages.find((p) => p.type === 'content');
  assert.deepEqual(first.bullets, ['本周完成登录改造', '下周开始灰度']);
});

test(`每页要点不超过 ${LIMITS.maxBulletsPerPage} 条，超出的自动分页`, () => {
  const lines = Array.from({ length: 8 }, (_, i) => `要点内容第 ${i + 1} 条`);
  const r = outlineFromMaterial({ title: '分页', material: lines.join('\n') });
  const pages = flattenPages(r.deck).filter((p) => p.type === 'content');
  assert.equal(pages.length, 2);
  assert.equal(pages[0].bullets.length, LIMITS.maxBulletsPerPage);
  assert.equal(pages[1].bullets.length, 2);
  assert.equal(pages[1].title, `${pages[0].title}（续）`);
});

test('超长要点按标点截断，且结果一定是原文前缀（没有新字）', () => {
  const long = '我们在这个季度里完成了从旧订单系统到新订单系统的全量数据迁移，并且把平均下单耗时从三秒压到了一点二秒，同时把失败率降到了千分之一以下';
  const clipped = clipText(long);
  assert.ok(clipped.length <= LIMITS.maxBulletChars, `截断后 ${clipped.length} 字`);
  assert.ok(long.startsWith(clipped), '截断结果必须是原文前缀');
  // 没有标点时硬截，会带省略号，但省略号不是内容
  const noPunct = 'a'.repeat(120);
  assert.ok(clipText(noPunct).endsWith('…'));

  const r = outlineFromMaterial({ title: '压句', material: long });
  const bullet = flattenPages(r.deck).find((p) => p.type === 'content').bullets[0];
  assert.ok(bullet.length <= LIMITS.maxBulletChars);
  assert.ok(long.startsWith(bullet));
});

test('要点与标题里的所有文字都能回到材料原文', () => {
  const material = `## 成果
日活从 1.2 万涨到 3.4 万
留存从 18% 升到 26%`;
  const r = outlineFromMaterial({ title: '成果汇报', material });
  const flat = flattenPages(r.deck);
  for (const page of flat) {
    for (const bullet of page.bullets) {
      assert.ok(material.includes(bullet), `要点「${bullet}」不在材料里`);
    }
  }
  assert.ok(material.includes(r.deck.sections[0].title));
  for (const page of flat.filter((p) => p.type === 'content')) {
    assert.ok(material.includes(page.section_title) || page.title.endsWith('（续）'));
  }
});

test('节数与页数上限生效，并给出可读提示', () => {
  const lines = [];
  for (let s = 0; s < LIMITS.maxSections + 2; s += 1) {
    lines.push(`## 第 ${s + 1} 节`);
    for (let i = 0; i < 6; i += 1) lines.push(`第 ${s + 1} 节要点 ${i + 1}`);
  }
  const r = outlineFromMaterial({ title: '超长', material: lines.join('\n') });
  assert.equal(r.deck.sections.length, LIMITS.maxSections);
  assert.ok(r.notes.some((n) => /分节/.test(n)), '被截断时必须留下提示');

  // 单节页数上限：一条一节，每节 7 页
  const many = [];
  for (let i = 0; i < LIMITS.maxPagesPerSection * LIMITS.maxBulletsPerPage + 5; i += 1) {
    many.push(`同节要点 ${i + 1}`);
  }
  const big = outlineFromMaterial({ title: '一节太长', material: many.join('\n'), pageTemplate: 'simple' });
  assert.equal(flattenPages(big.deck).length, LIMITS.maxPagesPerSection);
  assert.ok(big.notes.some((n) => /超过/.test(n)));
});

test('normalizeDeck 丢掉未知字段、重排 id、白名单校验模板', () => {
  const deck = normalizeDeck({
    title: '  带空格的标题  ',
    subtitle: '汇报人：张三',
    template: 'evil<script>',
    aspect: '21:9',
    evil: 'should-be-gone',
    sections: [
      {
        id: 'S99',
        title: '第一节',
        pages: [
          { id: 'P99', title: '页面一', bullets: ['要点一', '  ', '要点二'], junk: 1 },
        ],
      },
      { id: 'S98', title: '没有页面的节', pages: [] },
    ],
  });
  assert.equal(deck.title, '带空格的标题');
  assert.equal(deck.template, 'plain', '不在白名单里的模板要退回默认');
  assert.equal(deck.aspect, '16:9');
  assert.equal(deck.evil, undefined);
  assert.equal(deck.sections.length, 1, '空节被丢掉');
  assert.equal(deck.sections[0].id, 'S1');
  assert.equal(deck.sections[0].title, '第一节', 'sections 现在只存分组，标题从页面推出来');
  assert.equal(deck.pages[0].id, 'P1');
  assert.deepEqual(deck.pages[0].bullets, ['要点一', '要点二'], '空要点被丢掉');
  assert.equal(deck.pages[0].type, 'content', '没写 type 的旧数据按内容页处理');
  assert.equal(deck.total_pages, 1);
});

test('normalizeDeck 拒绝超量要点，不让编辑器突破上限', () => {
  const deck = normalizeDeck({
    title: 'x',
    sections: [
      {
        title: 's',
        pages: [{ title: 'p', bullets: Array.from({ length: 20 }, (_, i) => `b${i}`) }],
      },
    ],
  });
  assert.equal(deck.pages[0].bullets.length, LIMITS.maxBulletsPerPage);
});

test('质检：正常大纲 PASS，没内容 BLOCK，超量与重复给 REVIEW', () => {
  const good = outlineFromMaterial({
    title: '好大纲',
    material: `## 背景\n一句话背景\n## 方案\n一句话方案`,
  });
  assert.equal(qualityCheck(good.deck).verdict, 'PASS');

  const empty = qualityCheck({ sections: [] });
  assert.equal(empty.verdict, 'BLOCK');
  assert.equal(empty.issues[0].code, 'deck_empty');

  const risky = normalizeDeck({
    title: '挤',
    sections: [
      {
        title: '',
        pages: [
          {
            title: '',
            bullets: Array.from({ length: LIMITS.maxBulletsPerPage }, () => '重复要点'),
          },
        ],
      },
    ],
  });
  const report = qualityCheck(risky);
  assert.equal(report.verdict, 'REVIEW');
  const codes = report.issues.map((i) => i.code);
  assert.ok(codes.includes('page_title_empty'));
  // sections 现在只存"页面里出现过的节名"，空节名不会进列表，所以不再报 section_title_empty；
  // 真正该报的是这一页没有标题（上面那条）和要点重复。
  assert.ok(codes.includes('bullet_duplicate'));
});

test('cleanLine 只去标记，不改字', () => {
  assert.equal(cleanLine('  - 第一条  '), '第一条');
  assert.equal(cleanLine('1. 第一条'), '第一条');
  assert.equal(cleanLine('（2）第二条'), '第二条');
  assert.equal(cleanLine('三、第三条'), '第三条');
  assert.equal(cleanLine('普通一行'), '普通一行');
});

// —— v1.5 页面类型模板 ——
test('full 结构：封面 → 目录 → 每节章节页+内容页 → 结尾', () => {
  const r = outlineFromMaterial({
    title: '增长复盘',
    material: '## 背景\n一句话背景\n## 计划\n一句话计划',
  });
  const types = r.deck.pages.map((p) => p.type);
  assert.deepEqual(types, ['cover', 'toc', 'section', 'content', 'section', 'content', 'end']);
  assert.equal(r.deck.pages[0].title, '增长复盘', '封面标题就是你自己填的演示标题');
  assert.equal(r.deck.pages[1].title, '目录');
  assert.equal(r.deck.pages.at(-1).type, 'end');
  assert.equal(r.deck.pages.at(-1).title, '', '结尾页标题留空，等你填');
});

test('目录条目全部来自节标题，没有新造的字', () => {
  const r = outlineFromMaterial({ title: 'x', material: '## 背景\nA\n## 方案\nB\n## 风险\nC' });
  const toc = r.deck.pages.find((p) => p.type === 'toc');
  const sectionTitles = r.deck.sections.map((s) => s.title);
  assert.equal(toc.bullets.length, sectionTitles.length);
  toc.bullets.forEach((b, i) => {
    assert.ok(b.includes(sectionTitles[i]), `目录第 ${i + 1} 条必须含节标题`);
    // 去掉序号前缀后，剩下的必须与节标题逐字相同
    assert.equal(b.replace(/^\d+\.\s*/, ''), sectionTitles[i]);
  });
});

test('simple 结构：没有封面/目录/章节/结尾，只有内容页', () => {
  const r = outlineFromMaterial({
    title: 'x',
    material: '## 背景\nA\n## 计划\nB',
    pageTemplate: 'simple',
  });
  assert.ok(r.deck.pages.every((p) => p.type === 'content'));
  assert.equal(r.deck.pages.length, 2);
  assert.equal(r.deck.pageTemplate, 'simple');
});

test('结构页不带要点，质检不因此报错', () => {
  const r = outlineFromMaterial({ title: 'x', material: '## 背景\nA' });
  const report = qualityCheck(r.deck);
  assert.equal(report.verdict, 'PASS', JSON.stringify(report.issues));
  for (const p of r.deck.pages.filter((x) => ['cover', 'section', 'end'].includes(x.type))) {
    assert.deepEqual(p.bullets, [], `${p.type} 页不该有要点`);
  }
});

test('旧的 sections[].pages[] 结构仍能读出来（库里存着 v1.4 的演示）', () => {
  const deck = normalizeDeck({
    title: '老演示',
    sections: [
      { title: '第一节', pages: [{ title: '页一', bullets: ['a', 'b'] }] },
      { title: '第二节', pages: [{ title: '页二', bullets: ['c'] }] },
    ],
  });
  assert.equal(deck.total_pages, 2);
  assert.deepEqual(deck.sections.map((s) => s.title), ['第一节', '第二节']);
  assert.equal(deck.pages[0].section_title, '第一节');
  assert.ok(deck.pages.every((p) => p.type === 'content'), '旧数据没有 type，按内容页处理');
});
