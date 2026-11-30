// 句式整理（kind=phrase）的回归：只删不增、默认不动、采纳后账目与稿子对得上。
import test from 'node:test';
import assert from 'node:assert/strict';
import { analyze } from '../src/engine/pipeline.js';
import { applyDecisions } from '../src/engine/compose.js';
import { gate } from '../src/engine/gate.js';
import { tidyLine, isDeletionOnly } from '../src/engine/phrase.js';

const JD = `任职要求：
1. 具备扎实的用户调研能力；
2. 熟悉数据分析。`;
// 故意塞满空话：主语代词、「主要」、逗号间连接词
const RESUME = `张三
项目经历
- 我主要负责用户访谈，同时，完成 30 份问卷，输出调研报告
- 用 SQL 做数据分析，支撑运营决策`;

function run(strictness = 'balanced', resume = RESUME) {
  const r = analyze({ jd_text: JD, resume_text: resume, strictness });
  r.resume_text = resume;
  return r;
}

function apply(r, decisions) {
  const applied = applyDecisions({
    resume_text: r.resume_text,
    jd_json: r.jd_json,
    rewrite_json: r.rewrite_json,
    decisions,
  });
  const g = gate({ resume_text: r.resume_text, jd_json: r.jd_json, rewrite_json: { ...r.rewrite_json, ...applied } });
  return { applied, g };
}

const numbersOf = (text) => (String(text).match(/\d+(?:\.\d+)?/g) ?? []).sort().join(',');

test('tidyLine 只删不增：省字、且每个字符都能在原文里找到', () => {
  const cases = [
    '我主要负责用户访谈，同时，完成 30 份问卷',
    '深入地调研了 300 家企业的采购流程',
    '我们负责搭建数据看板，并且，维护了 6 个月',
  ];
  for (const before of cases) {
    const { after, saved } = tidyLine(before);
    assert.ok(saved > 0, `应能整理：${before}`);
    assert.ok(after.length < before.length);
    assert.equal(isDeletionOnly(before, after), true, `不能新增字：${after}`);
    assert.equal(numbersOf(after), numbersOf(before), '数字必须一字不动');
  }
});

test('tidyLine 不制造强动词、不误删有信息量的词', () => {
  const { after } = tidyLine('我负责用户访谈，完成 30 份问卷');
  assert.equal(after.includes('主导'), false);
  assert.equal(after.includes('30'), true);

  // 「比较」当动词时不能删：「比较了两种方案」→ 保持不变
  assert.equal(tidyLine('比较了两种方案，输出结论').saved, 0);
  // 「积极性」是名词，删「积极」会变成「性」
  assert.equal(tidyLine('调动团队积极性').saved, 0);
  // 「我司」里的「我」不是冗余主语
  assert.equal(tidyLine('我司服务 30 家企业客户').saved, 0);
});

test('默认不采纳句式整理 → 与管线输出逐字节一致（v1.1 行为不变）', () => {
  const r = run();
  const phrases = r.rewrite_json.suggestions.filter((s) => s.kind === 'phrase');
  assert.ok(phrases.length > 0, '示例应产出句式建议');
  const { applied } = apply(r, {});
  assert.equal(applied.rewritten_resume, r.rewrite_json.rewritten_resume);
  assert.ok(applied.rewritten_resume.includes('我主要负责'));
});

test('采纳句式整理 → 变短、过闸门、账目记一条 phrase（含术语效果）', () => {
  const r = run();
  const phrase = r.rewrite_json.suggestions.find((s) => s.kind === 'phrase');
  assert.ok(phrase);
  const { applied, g } = apply(r, { phrase: { [phrase.line_id]: 'accept' } });

  assert.ok(applied.rewritten_resume.includes('负责用户调研'), '术语对齐仍在');
  assert.equal(applied.rewritten_resume.includes('我主要负责'), false);
  assert.ok(applied.rewritten_resume.length < r.rewrite_json.rewritten_resume.length);

  const entry = applied.fact_ledger.find((e) => e.change_type === 'phrase');
  assert.ok(entry, '采纳后必须留账');
  assert.equal(entry.line_id, phrase.line_id);
  assert.equal(entry.after, phrase.after);
  assert.equal(entry.supersedes, phrase.term_change_id, '要标明它吞并了哪条术语改动');
  // 一行只记一条账：被吞并的术语项不能同时存在（否则它的 after 在稿子里找不到）
  assert.equal(
    applied.fact_ledger.some((e) => e.change_id === phrase.term_change_id),
    false,
  );
  assert.equal(g.verdict, 'PASS');
  assert.equal(g.score.fact_consistency, 100);
});

test('拒绝术语 + 采纳句式整理 → 基于原文整理，账目不再指向术语', () => {
  const r = run();
  const phrase = r.rewrite_json.suggestions.find((s) => s.kind === 'phrase');
  const termBefore = r.rewrite_json.suggestions.find((s) => s.kind === 'term');
  assert.ok(phrase && termBefore);
  const { applied, g } = apply(r, {
    term: { [termBefore.change_id]: 'reject' },
    phrase: { [phrase.line_id]: 'accept' },
  });
  assert.equal(applied.rewritten_resume.includes('用户调研'), false, '拒绝的术语不能借整理复活');
  assert.ok(applied.rewritten_resume.includes('用户访谈'));
  const entry = applied.fact_ledger.find((e) => e.change_type === 'phrase');
  assert.equal(entry.supersedes, '');
  assert.equal(g.verdict, 'PASS');
});

test('拒绝句式整理 → 回到术语版，且账目里是术语项', () => {
  const r = run();
  const phrase = r.rewrite_json.suggestions.find((s) => s.kind === 'phrase');
  const { applied } = apply(r, { phrase: { [phrase.line_id]: 'reject' } });
  assert.ok(applied.rewritten_resume.includes('我主要负责用户调研'));
  assert.equal(applied.fact_ledger.some((e) => e.change_type === 'phrase'), false);
  assert.ok(applied.fact_ledger.some((e) => e.change_id === phrase.term_change_id));
});

test('手改优先于句式整理：输出就是手改文本，账目只有 manual', () => {
  const r = run();
  const phrase = r.rewrite_json.suggestions.find((s) => s.kind === 'phrase');
  const mine = '负责用户访谈：30 份问卷';
  const { applied, g } = apply(r, {
    overrides: { [phrase.line_id]: mine },
    phrase: { [phrase.line_id]: 'accept' },
  });
  assert.ok(applied.rewritten_resume.includes(mine));
  assert.equal(applied.fact_ledger.some((e) => e.change_type === 'phrase'), false);
  assert.equal(applied.fact_ledger.some((e) => e.change_type === 'manual'), true);
  assert.equal(g.verdict, 'PASS');
});

test('句式整理不碰没有空话的行：建议清单里不出现它', () => {
  const r = run('balanced', `张三\n项目经历\n- 用 SQL 做数据分析，支撑运营决策`);
  const phrases = r.rewrite_json.suggestions.filter((s) => s.kind === 'phrase');
  assert.equal(phrases.length, 0);
});
