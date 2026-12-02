// 模板样稿：同一份内容跑遍所有模板，产出真实文件，供人工对比。
//
// 这不是产品功能，是**设计验证物**：用来回答「哪套模板值得留、效果够不够主流」。
// 产出目录 docs/templates/samples/（入库，方便回看），预览图另由 PowerPoint/Word 转 PDF 生成。
import { writeFileSync, mkdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { buildPptx } from '../src/export/pptx.js';
import { buildDocx, DOCX_TEMPLATES } from '../src/export/docx.js';
import { outlineFromMaterial, normalizeDeck } from '../src/deck/outline.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = resolve(ROOT, 'docs/templates/samples');
mkdirSync(OUT, { recursive: true });

// —— 同一份示例内容 ——
// PPT：一份 4 节的演示，覆盖封面/目录/章节/内容/结尾全部页面类型
const DECK_MATERIAL = `## 背景
上季度新客获取成本 120 元，比去年同期高 18%
落地页跳出率 62%，移动端更高
## 本季度做了什么
把注册流程从五步压到三步，转化率从 3.2% 升到 4.1%
重写定价页文案，客单价提升 6%
## 还没解决的问题
客服人力只够支撑两个班次，晚间接线率不到 40%
退款流程要人工审批，平均耗时两天
## 下季度计划
把晚间接线率补到 80%
退款流程做成自助，目标压缩到半天`;

// Word：一份真实简历的节选，含长短不一的条目，用来观察溢出和层级
const RESUME_TEXT = readFileSync(resolve(ROOT, 'tmp/ui/real-resume-text.txt'), 'utf8')
  .split('\n')
  .slice(0, 34)
  .join('\n');

// PPTX：现有全部模板
const PPTX_TEMPLATES = ['plain', 'accent', 'cobalt', 'forest', 'editorial'];
const pptxReport = [];
for (const tpl of PPTX_TEMPLATES) {
  const deck = outlineFromMaterial({ title: '增长复盘与下季度计划', material: DECK_MATERIAL }).deck;
  const buf = buildPptx({ ...deck, template: tpl });
  const name = `pptx-${tpl}.pptx`;
  writeFileSync(resolve(OUT, name), buf);
  pptxReport.push({ template: tpl, file: name, bytes: buf.length, pages: deck.total_pages });
}

// 版式展示：同一份内容，五种版式各出一页（用来单独看版式差异，不被主题干扰）
const layoutDeck = normalizeDeck({
  title: '版式样稿',
  subtitle: '同一份内容，五种版式',
  template: 'cobalt',
  aspect: '16:9',
  pages: [
    { type: 'cover', title: '版式样稿', bullets: [] },
    { type: 'content', layout: 'bullet-list', title: '上季度增长复盘', bullets: ['新客成本 120 元，同比 +18%', '落地页跳出率 62%', '转化率从 3.2% 升到 4.1%'] },
    { type: 'content', layout: 'two-col', title: '做得好的 vs 要补的', bullets: [], columns: [
      { title: '做得好的', bullets: ['新客成本降 18%', '转化率 +0.9pt'] },
      { title: '要补的', bullets: ['跳失率 62% 偏高', '客服晚间接线率 40%'] },
    ] },
    { type: 'section', layout: 'title-only', title: '下季度计划' },
    { type: 'toc', title: '目录', bullets: ['1. 背景', '2. 计划'] },
    // v1.8 第 2 轮新增的四种版式
    { type: 'content', layout: 'big-number', layoutMode: 'manual', title: '三个关键数字',
      bullets: [], metrics: [
        { value: '120 元', label: '新客获取成本' },
        { value: '62%', label: '落地页跳出率' },
        { value: '4.1%', label: '注册转化率' },
      ] },
    { type: 'content', layout: 'timeline', layoutMode: 'manual', title: '交付节奏',
      bullets: [], steps: [
        { when: '2024-12', what: '设备进场' },
        { when: '2025-03', what: '完成调测' },
        { when: '2025-06', what: '入网交付' },
        { when: '2025-09', what: '移交维护' },
      ] },
    { type: 'content', layout: 'image-right', layoutMode: 'manual', title: '网络架构示意',
      bullets: ['核心网承担语音与数据面', '承载网打通设备间连接', '接入层负责用户侧收口'],
      imageAlt: '这里放架构图' },
    { type: 'content', layout: 'quote', layoutMode: 'manual', title: '一句结论',
      bullets: [], quote: { text: '把故障挡在客户发现之前', source: '项目复盘会' } },
  ],
});
writeFileSync(resolve(OUT, 'pptx-layouts.pptx'), buildPptx(layoutDeck));

// DOCX：现有全部排版模板
const docxTemplates = Object.keys(DOCX_TEMPLATES);
const docxReport = [];
for (const tpl of docxTemplates) {
  const buf = buildDocx({ text: RESUME_TEXT, title: '许国礼 · 网络工程师', template: tpl });
  const name = `docx-${tpl}.docx`;
  writeFileSync(resolve(OUT, name), buf);
  docxReport.push({
    template: tpl,
    label: DOCX_TEMPLATES[tpl].label ?? tpl,
    file: name,
    bytes: buf.length,
  });
}

console.log('=== PPTX 样稿 ===');
for (const r of pptxReport) console.log(`  ${r.file.padEnd(22)} ${String(r.bytes).padStart(7)} B  ${r.pages} 页`);
console.log('=== DOCX 样稿 ===');
for (const r of docxReport) console.log(`  ${r.file.padEnd(22)} ${String(r.bytes).padStart(7)} B  ${r.label}`);
console.log(`\n产出目录：${OUT}`);
