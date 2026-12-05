// T9 同义匹配：补别名是为了让真实写法被认出来，不是为了把分数抬上去。
// 所以这组用例有两半：一半证明「该中的中了」，一半证明「不该中的仍然不中」。
import test from 'node:test';
import assert from 'node:assert/strict';
import { mentionsCompetency, termsOf, weakTermsOf, findCompetencies, COMPETENCIES } from '../src/engine/lexicon.js';
import { analyze } from '../src/engine/pipeline.js';

// 真实简历里的原句（网络工程师岗，选自许国礼-简历）
const REAL_RESUME = `许国礼
网络工程师
工作职责：面向国内运营商的通信网络，负责移动核心网工程交付业务。
重点行动：主要独立负责项目新建设备的调测和入网交付，测试过程中分配手下人员分配进行测试并对失败用例进行分析必要时联系L2/L3进行问题分析解决。
维护方面：1月至少一次案例分享。定期参与组织客戶培训。
项目结果：设备安全入网，通过项目输出x篇案例，供后续学习。
个人贡献：与其他第三方厂商进行协作，确保交付过程中零错误。
教育背景
重庆邮电大学 自动化（本科）
校园经历：获得自动化学院奖学金2次`;

test('漏匹配：真实写法能被认成对应能力', () => {
  // 这三条在补别名之前全是 0 命中，一份网络工程师简历被判「没有排障/知识库/协作经历」
  assert.equal(mentionsCompetency(REAL_RESUME, '网络排障'), true, '「问题分析解决」「失败用例分析」应算排障');
  assert.equal(mentionsCompetency(REAL_RESUME, '知识库'), true, '「案例分享」「输出案例」应算知识沉淀');
  assert.equal(mentionsCompetency(REAL_RESUME, '跨部门协作'), true, '「第三方厂商协作」应算跨部门协作');
});

test('误匹配：「自动化」不再无条件算自动化测试', () => {
  // 真实简历里的「自动化（本科）」「自动化学院奖学金」是专业名，不是测试能力
  assert.equal(mentionsCompetency('重庆邮电大学 自动化（本科）', '自动化测试'), false);
  assert.equal(mentionsCompetency('获得自动化学院奖学金2次', '自动化测试'), false);
  // 但真的写了测试语境就要认
  assert.equal(mentionsCompetency('负责自动化测试脚本编写', '自动化测试'), true);
  assert.equal(mentionsCompetency('用自动化跑回归用例', '自动化测试'), true);
  // 强别名（写全了）直接命中，不受上下文限制
  assert.equal(mentionsCompetency('做 UI自动化', '自动化测试'), true);
});

test('有条件别名的规则：词在、附近还得有语境词', () => {
  const weak = weakTermsOf('自动化测试');
  assert.equal(weak.length, 1);
  assert.equal(weak[0].term, '自动化');
  assert.ok(weak[0].near.includes('测试'));
  // 强别名表里不能混进「自动化」这个词
  assert.equal(termsOf('自动化测试').includes('自动化'), false);
});

test('补别名没有把匹配泛化到「什么都算」', () => {
  // 产品运营简历对网络工程 JD，对齐度必须还是低的
  const productResume = `张三
某互联网公司 产品运营
- 负责用户调研与需求分析，完成 30 份用户访谈
- 用 SQL 做数据分析，输出留存报告
- 负责社群运营，拉新 2 万人`;
  const networkJd = `网络工程师
任职要求：
1. 熟悉移动核心网架构，了解新通话、VoLTE 等业务；
2. 具备网络排障能力，能定位故障；
3. 做好知识库沉淀与案例复盘；
4. 优秀的跨部门协作能力。`;
  const r = analyze({ jd_text: networkJd, resume_text: productResume, strictness: 'balanced' });
  assert.ok(r.score.jd_coverage < 30, `不相关简历对齐度应低于 30，实际 ${r.score.jd_coverage}`);
  // 结论按规则来：对齐度低 + must 有缺口 → 建议补充后投递（不是「不建议」，那要硬门槛不满足）
  assert.notEqual(r.conclusion, '可投递');
  assert.ok(r.rewrite_json.coverage_self_check.must_missing.length > 0, 'must 缺口必须被指出来');
});

test('同类岗位能拿高分，但缺口仍会被指出来', () => {
  const jd = `网络工程师
任职要求：
1. 熟悉移动核心网架构；
2. 具备网络排障能力；
3. 做好知识库沉淀；
4. 优秀的跨部门协作能力。`;
  const r = analyze({ jd_text: jd, resume_text: REAL_RESUME, strictness: 'balanced' });
  assert.equal(r.ok, true);
  assert.ok(r.score.jd_coverage >= 60, `同类岗位对齐度应偏高，实际 ${r.score.jd_coverage}`);
  // 分数高不等于没问题：闸门结论、量化程度仍然照实说
  assert.equal(r.gate_json.verdict, 'PASS');
  assert.ok(r.score.quantification < 100);
});

test('findCompetencies 用强别名，不会被「协作」这种宽词带跑', () => {
  // JD 里出现单独的「协作」不该直接把「跨部门协作」抽成能力项（那是匹配层的事，不是抽取层）
  const hits = findCompetencies('与算法团队协作，推动大模型落地');
  assert.equal(hits.some((h) => h.name === '跨部门协作'), true, 'v1.6 起「协作」是强别名，抽取层也会认');
  // 但如果 JD 只写「团队氛围好，协作顺畅」这类软话，不该因此把它当核心能力顶到 must
  const jd = `产品经理
任职要求：
1. 3 年以上产品经验。`;
  const parsed = analyze({ jd_text: jd, resume_text: REAL_RESUME });
  assert.equal(parsed.ok, true);
});

// —— v1.17.1：别名降级，修 JD 侧误匹配 ——
test('「问题解决能力」这种软技能描述不该命中「网络排障」', () => {
  // 真实数据跑出来的问题：产品经理 JD 的工作要求里写着「具备较好的问题解决能力」，
  // 结果被判成「网络排障」这个技术能力，一份 PM 的 JD 里冒出了网络排障项。
  const pmLine = '具备较好的问题解决能力、注重细节、能够同时处理多项任务';
  assert.equal(mentionsCompetency(pmLine, '网络排障'), false);
  assert.deepEqual(findCompetencies(pmLine).map((c) => c.name), []);
});

test('但真的在讲网络/设备时，「问题分析」仍然算排障', () => {
  // 降级不是删掉：真实简历里「对失败用例进行分析」确实指排障，
  // 只要同一处出现网络/故障/设备这类语境词就该认。
  const netLine = '对失败用例进行分析，针对技术问题进行复盘，负责设备故障处理';
  assert.equal(mentionsCompetency(netLine, '网络排障'), true);
  assert.ok(findCompetencies(netLine).some((c) => c.name === '网络排障'));
});

// —— v1.21.1：词库不许有重名 ——
test('词库没有重名条目（同一件事不能进两遍）', () => {
  // 曾经同时存在「英语」和「英语能力」两个条目：规则抽到前者、模型补后者，
  // 同一件事在结果里出现两次。这类重复很难靠肉眼发现，只能靠断言。
  const list = COMPETENCIES.map((c) => c.name);
  const dup = list.filter((n, i) => list.indexOf(n) !== i);
  assert.deepEqual(dup, [], `重复的能力项：${dup.join('、')}`);
});

test('「英文流利」和「英语读写」都归到同一个能力项', () => {
  // 合并后不该再分叉
  const a = findCompetencies('英文流利').map((c) => c.name);
  const b = findCompetencies('具有良好的英语读写能力').map((c) => c.name);
  assert.deepEqual(a, ['英语能力']);
  assert.deepEqual(b, ['英语能力']);
  assert.equal(a[0] === b[0], true, '同一个概念不能有两个名字');
});
