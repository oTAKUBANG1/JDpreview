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

test('导入：简历页和 PPT 页都开 structured（v1.17 方案 A）', () => {
  const app = read('public/app.js');
  const deck = read('public/deck.js');
  // v1.17 起的口径：简历导入也保留 ## 标题。
  // 依据：profile.js 里没有按标题分节的逻辑，加 ## 不改变分析结果（实测分数与缺失项完全一致），
  // 但能让「导入 Word → 导出 Word」这一圈不丢标题层级。
  assert.match(app, /structured:\s*true/, '简历导入要保留标题层级');
  assert.match(deck, /structured:\s*true/, 'PPT 材料导入要开结构化');
});

test('移除配图：只有没有任何页再引用时才删文件', async () => {
  const { mediaStillReferenced } = await import('../public/media-utils.js');
  const two = {
    pages: [
      { id: 'P1', image: { mediaId: 'aaa' } },
      { id: 'P2', image: { mediaId: 'aaa' } },
    ],
  };
  assert.equal(mediaStillReferenced(two, 'aaa'), true, '两页共用时仍然被引用，不能删文件');

  // 移除 P1 之后 P2 还在用
  assert.equal(mediaStillReferenced({ pages: [{ image: null }, { image: { mediaId: 'aaa' } }] }, 'aaa'), true);
  // 两页都移除了才该删
  assert.equal(mediaStillReferenced({ pages: [{ image: null }, { image: null }] }, 'aaa'), false);
  assert.equal(mediaStillReferenced({ pages: [] }, 'aaa'), false);
});

test('上传压缩：JPEG 压 1600，PNG/WebP 保尺寸并转 PNG', async () => {
  const { fitSize, outputMime } = await import('../public/media-utils.js');
  // 照片：长边压到 1600
  assert.deepEqual(fitSize(3200, 2400, { isPhoto: true, maxSide: 1600 }), { width: 1600, height: 1200 });
  // 照片但本来就小：不动
  assert.deepEqual(fitSize(800, 600, { isPhoto: true, maxSide: 1600 }), { width: 800, height: 600 });
  // 截图：保持原尺寸（压了会糊字）
  assert.deepEqual(fitSize(2400, 1800, { isPhoto: false, maxSide: 1600 }), { width: 2400, height: 1800 });
  // 输出格式：只有 JPEG 保持 JPEG，WebP 也转 PNG
  assert.equal(outputMime(true), 'image/jpeg');
  assert.equal(outputMime(false), 'image/png');
});
