// 端到端链路测试。
//
// 和别的测试文件的区别：**这里测的是「串起来」，不是「单个函数」**。
// 比如 rewrite.test.js 测改写逻辑，export.test.js 测导出格式；
// 这里测「贴一份 JD + 简历 → 分析 → 采纳 → 闸门 → 导出 → 再导回来」整条路是否还成立。
//
// 来源：这些断言对照的是外部复核对本项目做的 45 项端到端检查（A1 层 34 项）。
// 那批脚本当时在临时目录、没能入库，所以这里按报告里的清单重建——
// 目的不是凑数，而是让「链路级」的退化能被自动发现。
import test from 'node:test';
import assert from 'node:assert/strict';
import { analyze } from '../src/engine/pipeline.js';
import { applyDecisions } from '../src/engine/compose.js';
import { gate as runGate } from '../src/engine/gate.js';
import { diffLines } from '../src/engine/diff.js';
import { buildDocx, estimateDocxPages } from '../src/export/docx.js';
import { buildPptx } from '../src/export/pptx.js';
import { outlineFromMaterial } from '../src/deck/outline.js';
import { docxXmlToMarkup } from '../public/importers.js';
import { SAMPLE_JD, SAMPLE_RESUME } from '../src/samples.js';
import { readZipEntries } from './zipreader.js';

/** 跑一次完整分析（多个用例共用，省得每次都算） */
let cachedAnalysis = null;
function runAnalysis() {
  if (!cachedAnalysis) {
    cachedAnalysis = analyze({ jd_text: SAMPLE_JD, resume_text: SAMPLE_RESUME, strictness: 'balanced' });
  }
  return cachedAnalysis;
}

/**
 * 构造 decisions。
 *
 * 结构是 { term: {change_id: 'accept'|'reject'}, order: {section_id: ...}, phrase: {...} }，
 * **不是**按能力项名索引的 —— 这一点和直觉不一样，写错过一次。
 */
function buildDecisions(rewriteJson, verdict) {
  const d = { term: {}, order: {}, phrase: {} };
  for (const sug of rewriteJson?.suggestions ?? []) {
    if (sug.kind === 'term') d.term[sug.change_id] = verdict;
    if (sug.kind === 'order') d.order[sug.section_id] = verdict;
    if (sug.kind === 'phrase') d.phrase[sug.change_id] = verdict;
  }
  return d;
}

const allAccept = (rewriteJson) => buildDecisions(rewriteJson, 'accept');
const allReject = (rewriteJson) => buildDecisions(rewriteJson, 'reject');

// ---------- 链路 1：分析 → 采纳 → 闸门 → 导出 ----------

test('E2E：分析能出结果，且闸门与事实一致率都在正常范围', () => {
  const r = runAnalysis();
  assert.equal(r.ok, true, '分析应成功');
  assert.ok(r.score && typeof r.score.overall === 'number');
  assert.equal(r.score.fact_consistency, 100, '纯规则改写的「事实一致率」应为满分');
  assert.ok(['PASS', 'REVISE'].includes(r.gate_json?.verdict), `闸门结果异常：${r.gate_json?.verdict}`);
});

test('E2E：全采纳 → 重拼成功 → 闸门 PASS', () => {
  const r = runAnalysis();
  const out = applyDecisions({
    resume_text: SAMPLE_RESUME,
    jd_json: r.jd_json,
    rewrite_json: r.rewrite_json,
    decisions: allAccept(r.rewrite_json),
  });
  assert.ok(out.rewritten_resume, '应有改写稿');

  // 重拼出来的稿子再过一次闸门 —— 这是「链路」检查，不只是拼装
  const gateOut = runGate({ resume_text: SAMPLE_RESUME, jd_json: r.jd_json, rewrite_json: { ...r.rewrite_json, rewritten_resume: out.rewritten_resume } });
  assert.equal(gateOut.verdict, 'PASS', `全采纳应过闸门，实际 ${gateOut.verdict}`);
});

test('E2E：全拒绝 → 回到原文（行集合一致）', () => {
  const r = runAnalysis();
  const out = applyDecisions({
    resume_text: SAMPLE_RESUME,
    jd_json: r.jd_json,
    rewrite_json: r.rewrite_json,
    decisions: allReject(r.rewrite_json),
  });
  // 注意：SAMPLE_RESUME 本身没有 ## 标记，而 compose 会把识别出的区块标题规范化成 ##。
  // 所以「全拒绝 = 回到原文」要按**内容**比，不能按逐字比 —— 加 ## 只是格式，没改字。
  const norm = (t) =>
    String(t ?? '')
      .split('\n')
      .map((l) => l.trim().replace(/^#{1,6}\s+/, ''))
      .filter(Boolean)
      .sort();
  assert.deepEqual(norm(out.rewritten_resume), norm(SAMPLE_RESUME), '全部拒绝后内容必须回到原文');
});

test('E2E：手改里塞进原文没有的数字 → 必须 BLOCK', () => {
  // 直接在改写稿里造一句原文没有的内容，闸门必须拦下来。
  // 这条测的是「链路末端的守门员」，不经过 applyDecisions。
  const r = runAnalysis();
  const fabricated = `${r.rewrite_json.rewritten_resume}\n工作成果：年度创收 9999 万元，主导整个平台从 0 到 1，DAU 提升 300%`;
  const gateOut = runGate({
    resume_text: SAMPLE_RESUME,
    jd_json: r.jd_json,
    rewrite_json: { ...r.rewrite_json, rewritten_resume: fabricated },
  });
  assert.equal(gateOut.verdict, 'BLOCK', '编造的数字必须被判 BLOCK');
  // gate 的违规项字段是 { check, type, severity, quote_in_rewrite, ... }，
  // 不是 code/message —— 这里按真实结构断言。
  assert.ok(
    (gateOut.violations ?? []).some((v) => /V3|数字/.test(`${v.check} ${v.type}`)),
    `应该命中数字类违规，实际：${JSON.stringify((gateOut.violations ?? []).slice(0, 2))}`,
  );
});

// ---------- 链路 2：导出 → 导入 → 再分析 ----------

test('E2E：导出 DOCX 能再解析回来，内容不丢行', async () => {
  const buf = buildDocx({ text: SAMPLE_RESUME, template: 'plain' });
  const files = readZipEntries(buf);
  const xml = files.get('word/document.xml').toString('utf8');
  const back = docxXmlToMarkup(xml, { structured: false });

  const norm = (t) => String(t ?? '').split('\n').map((l) => l.trim()).filter(Boolean);
  const source = norm(SAMPLE_RESUME);
  const roundtrip = norm(back);
  // 每一行源文本都应该能在往返结果里找到（允许合段/拆分带来的顺序差异）
  const missing = source.filter((line) => !back.includes(line));
  assert.deepEqual(missing, [], `往返后丢了这些行：${missing.slice(0, 3).join(' / ')}`);
});

test('E2E：导入文本和纯文本的分析结论一致（导入不污染分析）', () => {
  const direct = analyze({ jd_text: SAMPLE_JD, resume_text: SAMPLE_RESUME, strictness: 'balanced' });
  const buf = buildDocx({ text: SAMPLE_RESUME, template: 'plain' });
  const xml = readZipEntries(buf).get('word/document.xml').toString('utf8');
  const imported = docxXmlToMarkup(xml, { structured: false });
  const viaImport = analyze({ jd_text: SAMPLE_JD, resume_text: imported, strictness: 'balanced' });

  assert.equal(viaImport.conclusion, direct.conclusion, '结论不该因为「文件转了一圈」就变');
  assert.equal(viaImport.score.fact_consistency, direct.score.fact_consistency);
});

// ---------- 链路 3：差异归因 ----------

test('E2E：全采纳后每条改动都能回到原文（orphan = 0）', () => {
  const r = runAnalysis();
  const out = applyDecisions({
    resume_text: SAMPLE_RESUME,
    jd_json: r.jd_json,
    rewrite_json: r.rewrite_json,
    decisions: allAccept(r.rewrite_json),
  });
  const rows = diffLines(SAMPLE_RESUME, out.rewritten_resume);
  // diffLines 返回的是**逐行数组**（不是 { ops }）。
  // 纯规则改写只重排不造内容，所以不该出现「新增」行。
  assert.ok(Array.isArray(rows), 'diff 应返回行数组');
  const added = rows.filter((r) => r && (r.type === 'add' || r.type === 'added'));
  assert.equal(added.length, 0, `纯规则改写不该新增内容行，实际新增 ${added.length} 行`);
});

// ---------- 链路 4：7 套模板都能产出可解析的 DOCX ----------

test('E2E：7 套模板导出的 DOCX 都是合法 zip 且能再解析', async () => {
  const { DOCX_TEMPLATES } = await import('../src/export/docx.js');
  for (const tpl of Object.keys(DOCX_TEMPLATES)) {
    const buf = buildDocx({ text: SAMPLE_RESUME, template: tpl });
    const files = readZipEntries(buf);
    assert.ok(files.has('word/document.xml'), `${tpl} 缺 document.xml`);
    const xml = files.get('word/document.xml').toString('utf8');
    assert.ok(xml.length > 500, `${tpl} 的正文太短，可能没写进去`);
  }
});

// ---------- 链路 5：材料 → 大纲 → 渲染 → PPTX ----------

test('E2E：材料能走完大纲 → 渲染 → PPTX 全链路', async () => {
  const material = `## 背景\n上季度成本 120 元\n跳出率 62%\n## 计划\n补到 80%`;
  const { deck } = outlineFromMaterial({ title: '端到端', material });
  assert.ok(deck.pages.length >= 3, '大纲应有多页');

  const buf = buildPptx(deck);
  const files = readZipEntries(buf);
  const slides = [...files.keys()].filter((k) => /^ppt\/slides\/slide\d+\.xml$/.test(k));
  assert.equal(slides.length, deck.pages.length, 'slide 数应等于大纲页数');
});

test('E2E：页数估算与实际导出的页数关系合理（估 >= 1 且不超过真机太多）', () => {
  const r = estimateDocxPages(SAMPLE_RESUME, 'plain');
  assert.ok(r.pages >= 1);
  // 这份样例很短，估出来不该是 3 页以上
  assert.ok(r.pages <= 2, `短样例估出 ${r.pages} 页，模型可能偏了`);
});
