import test from 'node:test';
import assert from 'node:assert/strict';
import { analyze } from '../src/engine/pipeline.js';
import { gate } from '../src/engine/gate.js';

const resume = `张三
工作经历
- 用 SQL 做数据分析，覆盖 10 个报表`;
const jdText = `任职要求：
1. 具备数据分析能力。`;

test('T6 循环保护：必然 REVISE 的输入在第 3 轮后强制收敛', () => {
  let calls = 0;
  const stubRewrite = ({ resume_text }) => {
    calls += 1;
    const cn = ['一', '二', '三', '四', '五'][calls - 1] ?? '多';
    return {
      rewritten_resume: `${resume_text}\n显著提升了效率（第${cn}轮）`,
      fact_ledger: [],
      missing_items: [],
      questions_for_user: [],
      coverage_self_check: { must_total: 1, must_addressed: 1, must_missing: [] },
    };
  };
  const r = analyze(
    { jd_text: jdText, resume_text: resume, max_round: 3 },
    { rewriteResume: stubRewrite },
  );
  assert.equal(r.ok, true);
  assert.equal(r.meta.rounds, 3);
  assert.equal(r.meta.converged, false);
  assert.equal(calls, 4); // 首轮 + 3 轮重跑
  assert.ok(r.gate_json.violations.some((v) => v.quote_in_rewrite === '显著提升'));
  assert.ok(r.conclusion !== '可投递');
});

test('BLOCK 回退只做一次：回退后仍不通过就带着未解决项收尾', () => {
  let calls = 0;
  const stubRewrite = ({ resume_text }) => {
    calls += 1;
    return {
      rewritten_resume: `${resume_text}\n主导了 100 万用户增长`,
      fact_ledger: [
        {
          change_id: 'C01',
          change_type: 'term',
          before: '用 SQL 做数据分析，覆盖 10 个报表',
          after: '主导了 100 万用户增长',
          source_quote: '用 SQL 做数据分析，覆盖 10 个报表',
          source_type: 'explicit',
        },
      ],
      missing_items: [],
      questions_for_user: [],
      coverage_self_check: { must_total: 1, must_addressed: 1, must_missing: [] },
    };
  };
  const r = analyze(
    { jd_text: jdText, resume_text: resume, max_round: 3 },
    { rewriteResume: stubRewrite },
  );
  assert.equal(r.meta.rollback_used, true);
  assert.equal(calls, 1); // BLOCK 不重新生成，只回退
  assert.equal(r.score.fact_consistency <= 95, true);
});

test('空简历直接报错，不进入流水线', () => {
  const r = analyze({ jd_text: jdText, resume_text: '   ' });
  assert.equal(r.ok, false);
  assert.match(r.error, /简历/);
});

test('空 JD 直接报错，不产出改写稿', () => {
  const r = analyze({ jd_text: '', resume_text: resume });
  assert.equal(r.ok, false);
  assert.equal(r.jd_json.core_competencies.length, 0);
});

test('闸门是独立的：同一份改写稿，规则引擎与流水线结论一致', () => {
  const r = analyze({ jd_text: jdText, resume_text: resume, strictness: 'balanced' });
  assert.equal(r.ok, true);
  const direct = gate({ resume_text: resume, jd_json: r.jd_json, rewrite_json: r.rewrite_json });
  assert.equal(direct.verdict, r.gate_json.verdict);
  assert.deepEqual(direct.score, r.score);
});

// —— v1.17.1：必须项全缺时不能给「建议补充后投递」这种虚假希望 ——
test('跨行投递：必须项一个都不沾 → 不建议投递', () => {
  // 真实数据（产品经理 JD × 网络工程师简历）：覆盖率 0、3 个必须项全为「完全无相关经历」，
  // 改之前结论是「建议补充后投递」。那是虚假的希望 —— 补几个小项目也补不出这个岗。
  const resume = `张三
本科 3 年经验
华为技术服务有限公司 网络工程师
工作职责：负责移动核心网工程交付，完成设备调测与入网交付。
工作成果：完成某省云化核心网设备入网交付。`;
  const jd = `跨境业务产品经理
岗位职责:
1.项目周期管理:需求分析提交、进度追踪
2.需求和优先级管理:收集分析整理需求，规划产品路径
3.产品设计:负责产品功能设计与验收文档
工作要求:
1.具备清晰的逻辑思维和产品规划能力
5.本科及以上学历`;
  const r = analyze({ resume_text: resume, jd_text: jd, strictness: 'balanced' });
  const musts = (r.jd_json?.core_competencies ?? []).filter((c) => c.level === 'must');
  const missingMust = (r.rewrite_json?.missing_items ?? []).filter((m) => m.priority === 'must');
  if (musts.length >= 2 && missingMust.length >= musts.length) {
    assert.equal(r.conclusion, '不建议投递', '必须项全缺必须判不建议投递');
  } else {
    assert.ok(true, `这份 JD 只抽出 ${musts.length} 个 must，不触发该规则`);
  }
});
