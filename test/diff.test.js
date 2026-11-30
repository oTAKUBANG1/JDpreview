// 版本差异对比的回归：行级 diff 要准，账目归因不能瞎认，归不上必须暴露。
import test from 'node:test';
import assert from 'node:assert/strict';
import { analyze } from '../src/engine/pipeline.js';
import { applyDecisions } from '../src/engine/compose.js';
import { buildDiff, diffLines, pairChanges, similarity, bareLine } from '../src/engine/diff.js';

test('同一份文本：没有差异行，也没有对不上的改动', () => {
  const text = '张三\n- 负责用户访谈\n- 用 SQL 做分析';
  const d = buildDiff({ beforeText: text, afterText: text });
  assert.deepEqual(d.stats, { same: 3, added: 0, removed: 0, changed: 0, moved: 0 });
  assert.equal(d.orphan_changes, 0);
  assert.ok(d.ops.every((o) => o.op === 'same'));
});

test('空行不参与 diff（否则每一处段落调整都会变成噪音）', () => {
  const a = '张三\n\n## 项目经历\n\n- 一条';
  const b = '张三\n## 项目经历\n- 一条';
  const d = buildDiff({ beforeText: a, afterText: b });
  assert.equal(d.stats.changed + d.stats.added + d.stats.removed, 0);
  assert.equal(d.stats.same, 3);
});

test('新增与删除分别记一笔', () => {
  const before = '张三\n- A\n- B';
  const after = '张三\n- A\n- B\n- C';
  const add = buildDiff({ beforeText: before, afterText: after });
  assert.equal(add.stats.added, 1);
  assert.equal(add.stats.removed, 0);

  const del = buildDiff({ beforeText: after, afterText: before });
  assert.equal(del.stats.removed, 1);
  assert.equal(del.stats.added, 0);
});

test('同一行的措辞替换算「变动」，不算一删一加', () => {
  const before = '张三\n- 负责用户访谈，完成 30 份问卷';
  const after = '张三\n- 负责用户调研，完成 30 份问卷';
  assert.ok(similarity(bareLine(before.split('\n')[1]), bareLine(after.split('\n')[1])) > 0.5);
  const d = buildDiff({ beforeText: before, afterText: after });
  assert.equal(d.stats.changed, 1);
  assert.equal(d.stats.added, 0);
  assert.equal(d.stats.removed, 0);
  assert.equal(d.ops[1].before.includes('访谈'), true);
  assert.equal(d.ops[1].after.includes('调研'), true);
});

test('毫不相干的两行不会被硬配成「变动」', () => {
  const before = '张三\n- 负责用户访谈与问卷设计';
  const after = '张三\n- 精通 Kubernetes 集群运维';
  const d = buildDiff({ beforeText: before, afterText: after });
  assert.equal(d.stats.changed, 0);
  assert.equal(d.stats.removed, 1);
  assert.equal(d.stats.added, 1);
});

test('一条账只认领一行，重复文本不重复归因', () => {
  const ledger = [
    { change_id: 'C01', change_type: 'term', after: '- 用 SQL 做数据分析', source_type: 'explicit' },
  ];
  const ops = pairChanges(
    diffLines('张三\n- 用 Excel 做数据分析', '张三\n- 用 SQL 做数据分析'),
  );
  const attributed = buildDiff({
    beforeText: '张三\n- 用 Excel 做数据分析',
    afterText: '张三\n- 用 SQL 做数据分析',
    ledger,
  });
  assert.equal(attributed.ops[1].change_id, 'C01');
  // 再喂一次同样的账目，第二行不能再被同一条账认领
  const again = buildDiff({
    beforeText: '张三\n- 用 Excel 做数据分析\n- 用 Excel 做数据分析',
    afterText: '张三\n- 用 SQL 做数据分析\n- 用 SQL 做数据分析',
    ledger,
  });
  assert.equal(again.ops.filter((o) => o.change_id === 'C01').length, 1);
  assert.equal(again.orphan_changes, 1, '没被认领的那行要计入 orphan');
  assert.equal(ops.length, 2);
});

test('真实流水线：全部采纳后每条改动都能回到账目（orphan 为 0）', () => {
  const jd = '1. 具备扎实的用户调研能力；\n2. 熟悉数据分析。';
  const resume = '张三\n项目经历\n- 负责用户访谈，完成 30 份问卷，输出调研报告\n- 用 SQL 做数据分析，支撑运营决策';
  const r = analyze({ jd_text: jd, resume_text: resume, strictness: 'balanced' });
  const applied = applyDecisions({
    resume_text: resume,
    jd_json: r.jd_json,
    rewrite_json: r.rewrite_json,
    decisions: {},
  });
  assert.ok(applied.fact_ledger.some((e) => e.change_type === 'term'), '这份样本应当有术语改动');
  const d = buildDiff({
    beforeText: resume,
    afterText: applied.rewritten_resume,
    ledger: applied.fact_ledger,
  });
  assert.equal(d.orphan_changes, 0, '每一处变动都必须能指回一条账');
  assert.ok(d.stats.changed >= 1);
  const ids = d.ops.filter((o) => o.change_id).map((o) => o.change_id);
  assert.ok(ids.every((id) => applied.fact_ledger.some((e) => e.change_id === id)));
});

test('真实流水线：全部拒绝后没有差异，账目也不该冒出改动', () => {
  const jd = '1. 具备扎实的用户调研能力；\n2. 熟悉数据分析。';
  const resume = '张三\n项目经历\n- 负责用户访谈，完成 30 份问卷，输出调研报告';
  const r = analyze({ jd_text: jd, resume_text: resume, strictness: 'balanced' });
  const decisions = { term: {}, order: {} };
  for (const s of r.rewrite_json.suggestions ?? []) {
    if (s.kind === 'term') decisions.term[s.change_id] = 'reject';
    if (s.kind === 'order') decisions.order[s.section_id] = 'reject';
  }
  const applied = applyDecisions({
    resume_text: resume,
    jd_json: r.jd_json,
    rewrite_json: r.rewrite_json,
    decisions,
  });
  const d = buildDiff({
    beforeText: resume,
    afterText: applied.rewritten_resume,
    ledger: applied.fact_ledger,
  });
  assert.equal(d.stats.changed, 0);
  assert.equal(d.stats.added, 0);
  assert.equal(d.orphan_changes, 0);
});
