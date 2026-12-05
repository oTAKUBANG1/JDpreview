// 模型接入层的测试。
//
// 重点不是「能不能调通 API」（那需要真 key），而是：
// 1. 配置的默认值/校验/不泄露 key
// 2. 从各种脏输出里抠 JSON
// 3. **模型幻觉必须在合并前被拦掉** —— 这是接模型后「不编造」还成立的前提
import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeConfig, publicConfig, isUsable, createLlm, extractJson, DEFAULT_CONFIG } from '../src/llm/index.js';
import { enhanceJdParse, quoteInText } from '../src/llm/jdParse.js';
import { parseJD } from '../src/engine/jdParse.js';

// ---------- 配置 ----------

test('配置归一化：坏值回退默认，不抛错', () => {
  assert.deepEqual(normalizeConfig(null), DEFAULT_CONFIG);
  assert.deepEqual(normalizeConfig('乱写'), DEFAULT_CONFIG);
  assert.equal(normalizeConfig({ base_url: 'ftp://x' }).base_url, DEFAULT_CONFIG.base_url, '非 http(s) 不接受');
  assert.equal(normalizeConfig({ base_url: 'https://a.com/v1/' }).base_url, 'https://a.com/v1', '去掉尾部斜杠');
  assert.equal(normalizeConfig({ timeout_ms: 1 }).timeout_ms, DEFAULT_CONFIG.timeout_ms, '过小的超时回退');
  assert.equal(normalizeConfig({ timeout_ms: 999999 }).timeout_ms, DEFAULT_CONFIG.timeout_ms);
});

test('对外配置永远不返回 api_key 明文', () => {
  const pub = publicConfig({ enabled: true, api_key: 'sk-secret-123', base_url: 'https://x/v1', model: 'm' });
  assert.equal(JSON.stringify(pub).includes('sk-secret'), false, 'key 不能出现在返回里');
  assert.equal(pub.has_key, true, '只说有没有');
  assert.equal(pub.ready, true);
});

test('没配齐就不算可用', () => {
  assert.equal(isUsable({}), false);
  assert.equal(isUsable({ enabled: true }), false, '没 key 不可用');
  assert.equal(isUsable({ enabled: false, api_key: 'x', base_url: 'https://x/v1', model: 'm' }), false, '没开不可用');
  assert.equal(isUsable({ enabled: true, api_key: 'x', base_url: 'https://x/v1', model: 'm' }), true);
  assert.equal(createLlm({}), null, '不可用时返回 null，调用方走规则引擎');
});

// ---------- JSON 抠取 ----------

test('从各种脏输出里抠 JSON', () => {
  assert.deepEqual(extractJson('{"a":1}'), { a: 1 });
  assert.deepEqual(extractJson('```json\n{"a":1}\n```'), { a: 1 }, 'md 代码围栏');
  assert.deepEqual(extractJson('好的，结果如下：{"a":1}'), { a: 1 }, '带前言');
  assert.throws(() => extractJson('完全不是 JSON'), /不是合法 JSON/);
  assert.throws(() => extractJson(''), /为空/);
});

// ---------- 模型幻觉拦截（最关键的一组） ----------

// 造一个假的 llm：按传入的 JSON 返回，不发真请求
const fakeLlm = (payload) => ({ completeJson: async () => payload });

const JD = `跨境业务产品经理
岗位职责:
1.项目周期管理:需求分析提交、进度追踪
2.产品设计:负责产品功能设计与验收文档
任职要求:
1.本科及以上学历
2.具有良好的英语读写能力`;

test('quote 不在 JD 原文里的能力项必须被丢掉', async () => {
  const rule = parseJD(JD);
  const out = await enhanceJdParse(JD, rule, fakeLlm({
    competencies: [
      // 这条 quote 是编的（原文没有这句）
      { name: '数据分析', level: 'must', quote: '要求精通 SQL 与指标体系搭建' },
      // 这条 quote 是真的
      { name: '需求分析', level: 'must', quote: '需求分析提交、进度追踪' },
    ],
  }));
  const names = (out.result.core_competencies ?? []).map((c) => c.name);
  assert.equal(names.includes('数据分析'), false, '编造的 quote 不能进结果');
});

test('词库里没有的能力项必须被丢掉', async () => {
  const rule = parseJD(JD);
  const out = await enhanceJdParse(JD, rule, fakeLlm({
    competencies: [
      // 名不在词库：我们无法匹配它，收进来只会变成永远无法满足的缺口
      { name: '跨部门影响力', level: 'must', quote: '项目周期管理' },
    ],
  }));
  const names = (out.result.core_competencies ?? []).map((c) => c.name);
  assert.equal(names.includes('跨部门影响力'), false);
});

test('规则引擎已有的能力项，模型不能改级别', async () => {
  const rule = parseJD(JD);
  const before = new Map((rule.core_competencies ?? []).map((c) => [c.name, c.level]));
  const out = await enhanceJdParse(JD, rule, fakeLlm({
    competencies: [{ name: '需求分析', level: 'should', quote: '需求分析提交、进度追踪' }],
  }));
  const after = (out.result.core_competencies ?? []).find((c) => c.name === '需求分析');
  if (before.has('需求分析')) {
    assert.equal(after.level, before.get('需求分析'), '规则引擎抽到的级别是基线，模型不许改');
  }
});

test('模型失败时降级回规则结果，并带回原因', async () => {
  const rule = parseJD(JD);
  const broken = { completeJson: async () => { throw new Error('接口超时'); } };
  const out = await enhanceJdParse(JD, rule, broken);
  assert.equal(out.degraded, '接口超时');
  assert.deepEqual(out.result, rule, '降级后结果必须和纯规则一致');
});

test('没配模型时完全不走模型', async () => {
  const rule = parseJD(JD);
  const out = await enhanceJdParse(JD, rule, null);
  assert.deepEqual(out.result, rule);
  assert.equal(out.degraded, null);
});

test('quoteInText 容忍空白差异，但不接受改写', () => {
  assert.equal(quoteInText('需求分析提交、进度追踪', JD), true);
  assert.equal(quoteInText('需求分析  提交、进度追踪', JD), true, '空白差异容忍');
  assert.equal(quoteInText('要求精通 SQL', JD), false, '改写的不认');
  assert.equal(quoteInText('短', JD), false, '太短的不算证据');
});
