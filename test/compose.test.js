// 逐条采纳 / 拒绝 / 手改的回归：拼装结果必须可复现，且手改同样过闸门。
import test from 'node:test';
import assert from 'node:assert/strict';
import { analyze } from '../src/engine/pipeline.js';
import { composeFromLayout, applyDecisions } from '../src/engine/compose.js';
import { gate } from '../src/engine/gate.js';
import { SAMPLE_JD, SAMPLE_RESUME } from '../src/samples.js';

const JD = `任职要求：
1. 具备扎实的用户调研能力；
2. 熟悉数据分析。`;
const RESUME = `张三
项目经历
- 负责用户访谈，完成 30 份问卷，输出调研报告
- 用 SQL 做数据分析，支撑运营决策`;

function gateFor(result, decisions) {
  const applied = applyDecisions({
    resume_text: result.resume_text,
    jd_json: result.jd_json,
    rewrite_json: result.rewrite_json,
    decisions,
  });
  return {
    applied,
    g: gate({
      resume_text: result.resume_text,
      jd_json: result.jd_json,
      rewrite_json: { ...result.rewrite_json, ...applied },
    }),
  };
}

function analyzeBoxed(jd = SAMPLE_JD, resume = SAMPLE_RESUME, strictness = 'balanced') {
  const r = analyze({ jd_text: jd, resume_text: resume, strictness });
  r.resume_text = resume;
  return r;
}

/** 按 change_id 找回 layout 里那一行，避免测试硬编码 L14 / C01 这类 id */
function lineOfChange(layout, changeId) {
  for (const sec of layout.sections) {
    for (const line of sec.lines) if (line.change_id === changeId) return line;
  }
  return null;
}

test('不传 decisions 时，拼装结果与流水线输出逐字相同', () => {
  const r = analyzeBoxed();
  assert.equal(composeFromLayout(r.rewrite_json.layout), r.rewrite_json.rewritten_resume);
});

test('layout 覆盖简历全部内容，不丢行、不重复', () => {
  const r = analyzeBoxed();
  const ids = [];
  for (const sec of r.rewrite_json.layout.sections) ids.push(...sec.final_order);
  ids.push(...r.rewrite_json.layout.header.map((l) => l.id));
  assert.equal(new Set(ids).size, ids.length, '行 id 必须唯一');
  const allLines = [
    ...r.rewrite_json.layout.header.map((l) => l.text),
    ...r.rewrite_json.layout.sections.flatMap((s) => s.lines.map((l) => l.text)),
  ];
  for (const line of RESUME_TEXT_LINES()) {
    assert.ok(
      allLines.some((t) => t.includes(line)),
      `原始条目丢失：${line}`,
    );
  }
});

function RESUME_TEXT_LINES() {
  return SAMPLE_RESUME.split('\n')
    .map((l) => l.replace(/^-\s*/, '').trim())
    .filter((l) => l && !['工作经历', '教育背景', '专业技能', '自我评价'].includes(l));
}

test('建议都带 JD 依据与简历原文依据', () => {
  const r = analyzeBoxed(JD, RESUME);
  for (const s of r.rewrite_json.suggestions) {
    assert.ok(s.id, '建议必须有 id');
    assert.ok(['term', 'order'].includes(s.kind));
    if (s.kind === 'term') {
      assert.ok(s.source_quote, '术语建议必须给原文依据');
      assert.ok(RESUME.includes(s.source_quote));
      assert.ok(s.jd_anchor.competency_name, '术语建议必须指回 JD 能力项');
      assert.ok(s.after !== s.before);
    } else {
      assert.ok(s.moves.length > 0);
      assert.ok(s.before_order.length === s.after_order.length);
    }
  }
});

test('拒绝一条术语替换：那行回原文，账目里也不再有这条', () => {
  const r = analyzeBoxed(JD, RESUME);
  const term = r.rewrite_json.suggestions.find((s) => s.kind === 'term');
  assert.ok(term, '示例应产生术语替换');
  const decisions = { term: { [term.change_id]: 'reject' } };
  const { applied, g } = gateFor(r, decisions);
  assert.ok(applied.rewritten_resume.includes('用户访谈'));
  assert.equal(applied.rewritten_resume.includes('用户调研'), false);
  assert.equal(
    applied.fact_ledger.some((e) => e.change_id === term.change_id),
    false,
    '被拒的改动不能留在账目里',
  );
  assert.equal(g.verdict, 'PASS');
  assert.equal(g.score.fact_consistency, 100);
});

test('全部拒绝 = 回到原简历的用词与顺序', () => {
  const r = analyzeBoxed();
  const decisions = { term: {}, order: {} };
  for (const s of r.rewrite_json.suggestions) {
    if (s.kind === 'term') decisions.term[s.change_id] = 'reject';
    if (s.kind === 'order') decisions.order[s.section_id] = 'reject';
  }
  const { applied, g } = gateFor(r, decisions);
  assert.equal(applied.rewritten_resume.includes('用户调研'), false);
  // 顺序回到原文：区块内 final_order 应与 original_order 一致
  const order = applied.rewritten_resume;
  for (const sec of r.rewrite_json.layout.sections) {
    const texts = sec.original_order
      .map((id) => sec.lines.find((l) => l.id === id).text)
      .filter(Boolean);
    let cursor = -1;
    for (const t of texts) {
      const at = order.indexOf(t, cursor + 1);
      assert.ok(at > cursor, `${sec.title} 的条目没有回到原文顺序：${t}`);
      cursor = at;
    }
  }
  assert.equal(g.verdict, 'PASS');
});

test('手改写进原文没有的数字/强动词 → 闸门必须 BLOCK', () => {
  const r = analyzeBoxed(JD, RESUME);
  const target = r.rewrite_json.layout.sections[0].lines[0];
  const decisions = { overrides: { [target.id]: '主导 500 万 DAU 的产品改版' } };
  const { applied, g } = gateFor(r, decisions);
  assert.ok(applied.rewritten_resume.includes('主导 500 万 DAU'));
  assert.equal(g.verdict, 'BLOCK');
  const fatals = g.violations.filter((v) => v.severity === 'fatal');
  assert.ok(fatals.length > 0);
  assert.ok(
    fatals.some((v) => v.check === 'V2' || v.check === 'V3'),
    '应由越权升格或数字校验拦住',
  );
  assert.ok(g.score.fact_consistency < 100);
});

test('手改只是措辞（不新增事实）→ 通过，并记成 manual 账目', () => {
  const r = analyzeBoxed(JD, RESUME);
  const target = r.rewrite_json.layout.sections[0].lines[0];
  const decisions = {
    overrides: { [target.id]: '负责用户访谈：完成 30 份问卷，输出调研报告' },
  };
  const { applied, g } = gateFor(r, decisions);
  assert.ok(applied.rewritten_resume.includes('负责用户访谈：完成 30 份问卷，输出调研报告'));
  const manual = applied.fact_ledger.find((e) => e.change_type === 'manual');
  assert.ok(manual, '手改必须留账');
  assert.equal(manual.before, target.text);
  assert.equal(g.verdict, 'PASS');
});

// --- 边界：手改与术语建议作用在同一行时，输出与账目必须一致 ---

test('手改回原文 + 同时采纳术语替换 → 输出原文，账目里不出现该行术语项', () => {
  const r = analyzeBoxed(JD, RESUME);
  const term = r.rewrite_json.suggestions.find((s) => s.kind === 'term');
  assert.ok(term, '示例应产生术语替换');
  const line = lineOfChange(r.rewrite_json.layout, term.change_id);
  assert.ok(line, '术语建议必须能定位到 layout 的某一行');

  const decisions = {
    term: { [term.change_id]: 'accept' },
    overrides: { [line.id]: line.text }, // 用户打开又改回原文
  };
  const { applied, g } = gateFor(r, decisions);

  assert.ok(applied.rewritten_resume.includes(line.text), '手改回原文就该输出原文');
  assert.equal(
    applied.rewritten_resume.includes(term.after),
    false,
    '手改优先，术语替换不能又冒出来',
  );
  assert.equal(
    applied.fact_ledger.some((e) => e.change_id === term.change_id),
    false,
    '账目不能记一条输出里根本不存在的改动',
  );
  assert.equal(
    applied.fact_ledger.some((e) => e.change_type === 'manual' && e.line_id === line.id),
    false,
    '内容没变（等于原文）就不该记 manual',
  );
  assert.equal(g.verdict, 'PASS');
});

test('术语 reject 与手改同时提交 → 用手改文本，且不记该行术语账目', () => {
  const r = analyzeBoxed(JD, RESUME);
  const term = r.rewrite_json.suggestions.find((s) => s.kind === 'term');
  assert.ok(term);
  const line = lineOfChange(r.rewrite_json.layout, term.change_id);
  assert.ok(line);

  const mine = '负责用户访谈与问卷（30 份），输出调研报告';
  const decisions = {
    term: { [term.change_id]: 'reject' },
    overrides: { [line.id]: mine },
  };
  const { applied, g } = gateFor(r, decisions);

  assert.ok(applied.rewritten_resume.includes(mine), '服务端优先级：手改 > reject');
  assert.equal(applied.rewritten_resume.includes(term.after), false);
  assert.equal(
    applied.fact_ledger.some((e) => e.change_id === term.change_id),
    false,
    '手改占用了这行，术语账目就不该在',
  );
  const manual = applied.fact_ledger.find((e) => e.line_id === line.id);
  assert.ok(manual, '手改必须留账');
  assert.equal(manual.change_type, 'manual');
  assert.equal(manual.before, line.text);
  assert.equal(manual.after, mine);
  assert.equal(g.verdict, 'PASS');
});

test('拒绝重排：该区块的 ordering 账目消失', () => {
  const r = analyzeBoxed();
  const order = r.rewrite_json.suggestions.find((s) => s.kind === 'order');
  if (!order) return; // 示例没触发重排时跳过，不制造假断言
  const { applied } = gateFor(r, { order: { [order.section_id]: 'reject' } });
  const kept = applied.fact_ledger.filter(
    (e) => e.change_type === 'order' && e.section_id === order.section_id,
  );
  assert.equal(kept.length, 0);
});
