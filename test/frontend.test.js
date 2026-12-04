// 前端静态约定检查。
//
// 为什么用「读源码断言」而不是跑浏览器：这两个 bug 都是「代码里读错了字段/算错了坐标」，
// 用不着启动浏览器就能守住。真正的视觉验证在 tmp/ui-*.mjs 里手动跑。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const read = (rel) => readFileSync(fileURLToPath(new URL(`../${rel}`, import.meta.url)), 'utf8');

test('print.html 读的是扁平 pages，不是旧的 sections[].pages[]', () => {
  // v1.5 起大纲结构改成扁平 pages[]，sections 只剩 { id, title }。
  // print.html 当时没跟着改，导致「打印 / PDF」永远是空页（v1.15 修复）。
  const html = read('public/print.html');
  assert.equal(
    /for \(const sec of deck\.sections/.test(html),
    false,
    '不能再遍历 sections[].pages[]',
  );
  assert.match(html, /deck\.pages/, '应该直接读 deck.pages');
});

test('预览渲染：shape 的四个方向都乘了缩放比例', () => {
  // v1.11 这里写成 `b.top ?? b.y` 且 replace 的正则漏了反斜杠，
  // top 直接用原始 EMU（六位数），所有元素掉到画布外。
  const js = read('public/deck.js');
  const block = js.slice(js.indexOf('function shapeHtml'), js.indexOf('function shapeHtml') + 900);
  for (const axis of ['b.x', 'b.y', 'b.cx', 'b.cy']) {
    assert.ok(
      new RegExp(`${axis.replace('.', '\\.')} \\* scale`).test(block),
      `${axis} 必须乘 scale`,
    );
  }
  assert.equal(/b\.top \?\?/.test(block), false, 'box 里没有 top 字段，不该引用');
});

test('预览与导出同源：deck.js 不自己写版式，而是调 /api/decks/render', () => {
  const js = read('public/deck.js');
  assert.match(js, /\/api\/decks\/render/, '预览必须走服务端的版式结构');
  // 老版本会按 page.type 自己拼 HTML，那是「两套版式」的根源
  assert.equal(/page\.type === 'cover'/.test(js), false, '不该再按页面类型自己拼预览');
});

test('清除数据入口存在，且不是一键就删（要二次确认）', () => {
  const html = read('public/help.html');
  assert.match(html, /\/api\/data/, '要有清除数据的调用');
  assert.match(html, /清空/, '要有确认步骤');
});

test('导入：简历页不开 structured，PPT 页开', () => {
  const app = read('public/app.js');
  const deck = read('public/deck.js');
  assert.equal(
    /fileToText\([^)]*structured:\s*true/.test(app),
    false,
    '简历导入不该开启结构化（## 会干扰分节）',
  );
  assert.match(deck, /structured:\s*true/, 'PPT 材料导入要开结构化');
});
