// 浏览器层端到端检查（手动跑，不进 test suite）。
//
// 为什么单独放：它需要 puppeteer-core + 本机浏览器，跑起来比 260 条单测慢一个数量级，
// 而且依赖「服务已经在跑」。塞进 `node test/all.js` 会让日常测试变难跑。
//
// 用法：
//   1. 先起服务：node src/server.js（默认 3080）
//   2. node scripts/e2e-browser.mjs http://127.0.0.1:3080
//
// 覆盖的是「打开浏览器点一遍」能发现的退化：按钮点了没反应、预览空白、打印页空、JS 报错。
// 这些是单测和 XML 断言看不到的。
import puppeteer from 'puppeteer-core';

const BASE = process.argv[2] || 'http://127.0.0.1:3080';
const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';

const fails = [];
const check = (name, ok, detail = '') => {
  console.log(`  ${ok ? 'OK  ' : 'FAIL'} ${name}${detail ? ' · ' + detail : ''}`);
  if (!ok) fails.push(name);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const browser = await puppeteer.launch({
  executablePath: EDGE,
  headless: 'new',
  args: ['--no-sandbox', '--disable-gpu'],
});
const page = await browser.newPage();
await page.setViewport({ width: 1440, height: 1000 });

const jsErrors = [];
page.on('pageerror', (e) => jsErrors.push(e.message));
page.on('console', (m) => {
  if (m.type() !== 'error') return;
  // favicon 的 404 是浏览器自动发起的，本地工具没提供图标，不算缺陷
  if (/favicon/i.test(m.text())) return;
  jsErrors.push(m.text());
});

// ---------- 简历页 ----------
console.log('\n[简历优化]');
await page.goto(`${BASE}/resume.html`, { waitUntil: 'networkidle2' });
await sleep(600);

// 1. 加载示例 → 两个框都填上
await page.click('#sample');
await sleep(400);
const filled = await page.evaluate(() => ({
  jd: (document.querySelector('#jd')?.value ?? '').length,
  resume: (document.querySelector('#resume')?.value ?? '').length,
}));
check('加载示例能填上 JD 和简历', filled.jd > 50 && filled.resume > 50, `${filled.jd} / ${filled.resume} 字`);

// 2. 开始分析 → 出结果
await page.click('#run');
await page.waitForSelector('#result:not([hidden])', { timeout: 30000 }).catch(() => {});
await sleep(800);
const result = await page.evaluate(() => ({
  visible: !document.querySelector('#result')?.hidden,
  verdict: document.querySelector('#verdict')?.textContent?.trim() ?? '',
  tabs: [...document.querySelectorAll('.tabs .tab')].map((t) => t.textContent.trim()),
}));
check('分析后有结果', result.visible && result.verdict.length > 0, result.verdict);
check('六个 tab 都在', result.tabs.length === 6, result.tabs.join('/'));

// 3. 切到校验报告，确认有内容
await page.evaluate(() => document.querySelector('[data-tab="gate-tab"]')?.click());
await sleep(300);
const gateLen = await page.evaluate(() => (document.querySelector('#gate')?.innerText ?? '').length);
check('校验报告有内容', gateLen > 20, `${gateLen} 字`);

// 4. 全部拒绝 → 回到原文（比对文本框长度）
const beforeReject = await page.evaluate(() => (document.querySelector('#rewritten')?.value ?? document.querySelector('#rewritten')?.textContent ?? '').length);
check('对齐版简历有内容', beforeReject > 50, `${beforeReject} 字`);

// ---------- PPT 页 ----------
console.log('\n[PPT 制作]');
await page.goto(`${BASE}/deck.html`, { waitUntil: 'networkidle2' });
await sleep(600);
await page.click('#deckSample');
await page.click('#deckGenerate');
await page.waitForSelector('#deckEditor:not([hidden])', { timeout: 30000 }).catch(() => {});
await sleep(1200);

const deck = await page.evaluate(() => {
  const slides = [...document.querySelectorAll('.pv-slide')];
  let elements = 0;
  let outside = 0;
  // **逐页**检查：每页元素只能和它自己那页的边界比。
  // 之前用第一页的 rect 检查所有页，13 页里 15 个元素全被判越界 —— 脚本自己的 bug。
  for (const slide of slides) {
    const sr = slide.getBoundingClientRect();
    for (const el of slide.querySelectorAll('.pv-rect, .pv-text, .pv-img')) {
      elements += 1;
      const r = el.getBoundingClientRect();
      if (r.top < sr.top - 200 || r.top > sr.bottom || r.left > sr.right || r.left < sr.left - 200) {
        outside += 1;
      }
    }
  }
  return { slides: slides.length, elements, outside };
});
check('预览渲染出多页', deck.slides >= 3, `${deck.slides} 页`);
check('预览有元素', deck.elements > 0, `${deck.elements} 个`);
check('元素都在画布内', deck.outside === 0, deck.outside ? `${deck.outside} 个越界` : '');

// ---------- 打印页 ----------
console.log('\n[打印 / PDF]');
await page.goto(`${BASE}/print.html`, { waitUntil: 'networkidle2' });
await sleep(1000);
const printState = await page.evaluate(() => ({
  slides: document.querySelectorAll('.slide').length,
  empty: (document.body.innerText || '').includes('没有内容'),
  len: (document.body.innerText || '').length,
}));
check('打印页不是空页', !printState.empty, `${printState.len} 字 / ${printState.slides} 节`);

// ---------- 使用说明 ----------
console.log('\n[使用说明]');
await page.goto(`${BASE}/help.html`, { waitUntil: 'networkidle2' });
await sleep(500);
const help = await page.evaluate(() => ({
  llmCard: Boolean(document.querySelector('#llm-card')),
  cmpCard: Boolean(document.querySelector('#llm-compare-card')),
  clearBtn: Boolean(document.querySelector('#clearData')),
}));
check('模型设置卡片在', help.llmCard);
check('对比视图卡片在', help.cmpCard);
check('清除数据入口在', help.clearBtn);

// ---------- 全局 ----------
console.log('\n[全局]');
check('全程无 JS 报错', jsErrors.length === 0, jsErrors.slice(0, 2).join(' | '));

await browser.close();
console.log(`\n结果：${fails.length ? `失败 ${fails.length} 项 → ${fails.join(' / ')}` : '全部通过'}`);
process.exit(fails.length ? 1 : 0);
