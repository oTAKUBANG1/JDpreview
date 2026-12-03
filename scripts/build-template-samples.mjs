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

// Word：**完全虚构**的示例简历。
// 这里刻意不读 tmp/ui/real-resume-text.txt —— 那是真实简历，样稿会入库、会进审查包，
// 手机号和邮箱不能跟着流出去（v1.9.0 的 QA 报告提过这条）。
const RESUME_TEXT = `示例姓名
138-0000-0000 example@example.com 男 1998-01 3 年经验

## 教育背景
示例大学 2016-09 〜 2020-06
计算机科学与技术（本科）
相关课程：数据结构/操作系统/计算机网络/数据库原理
在校经历：获得校级奖学金 2 次

## 工作经验
示例科技有限公司 2020-07 〜 2023-06
后端开发工程师
工作职责：面向内部业务系统，负责订单与结算模块的设计和迭代，支撑日均 10 万单。
重点行动：主导订单查询接口重构，把平均响应从 800ms 降到 120ms；推动单元测试覆盖从 30% 提升到 75%；与产品和测试协作完成 3 次大版本上线。
工作成果：完成计费规则引擎改造，支持 6 类计费模型；沉淀接口文档与排障手册，成为团队新人必读。

## 项目经历
订单中心重构 2022-03 〜 2022-09
核心开发
项目背景：老订单服务单库单表，查询慢且扩容困难，需要在不中断业务的前提下平滑迁移。
实施过程：先梳理调用链路与数据依赖，制定分库分表方案并做双写灰度；迁移期间用影子库比对结果，逐批放量；最后一次性切读并保留 7 天回滚窗口。
个人贡献：负责分片键设计与数据一致性校验，编写迁移脚本与回滚预案；与运维协作完成压测，QPS 提升 4 倍。
项目结果：迁移零故障，查询 P99 从 1.2s 降到 200ms，为后续业务增长留出容量。

## 技能特长
专业能力：熟悉 Java 与 Spring 生态，能独立完成服务设计与性能调优
工具应用：MySQL、Redis、Kafka、Docker、Linux
`;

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
    { type: 'content', layout: 'table', layoutMode: 'manual', title: '项目与角色',
      bullets: [], table: {
        headers: ['项目', '时间', '角色', '结果'],
        rows: [
          ['订单中心重构', '2022-03 ~ 2022-09', '核心开发', 'P99 从 1.2s 降到 200ms'],
          ['计费引擎改造', '2021-09 ~ 2022-02', '后端', '支持 6 类计费模型'],
          ['网关平滑迁移', '2021-03 ~ 2021-08', '参与', '迁移零故障'],
        ],
      } },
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
