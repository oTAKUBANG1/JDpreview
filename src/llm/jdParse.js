// 用模型解析 JD，但**只让它做「提取」，不让它做「发明」**。
//
// 合并原则（关键设计）：
// 1. 规则引擎先跑，它是底线，模型失败/没配时一切照旧
// 2. 模型给的每一条都必须过三道校验，过不了就丢：
//    - `quote` 必须真的出现在 JD 原文里（防止模型复述成别的话）
//    - 能力项名必须在词库里（防止模型自己发明「跨部门影响力」这种我们无法匹配的项）
//    - 硬门槛必须能对上原文
// 3. **模型只做补充，不改规则引擎的结论** —— 规则说 must 的，模型说 should 也不改
//
// 这样做的代价是模型能帮上的忙有限（它主要补「规则漏掉的表述」），
// 但换来的是：接上模型也不会突然冒出一个我们无法验证的能力项。
import { COMPETENCIES, findCompetencies } from '../engine/lexicon.js';
import { HARD_RE } from '../engine/jdParse.js';

const SYSTEM_PROMPT = `你是招聘 JD 的信息抽取器。只做抽取，不做推断、不做评价。

输出严格的 JSON，格式：
{
  "competencies": [
    { "name": "<能力项名称>", "level": "must" | "should", "quote": "<JD 原文里能支撑它的一句话，逐字复制>" }
  ],
  "hard_requirements": [
    { "kind": "学历" | "年限" | "证书" | "其他", "quote": "<JD 原文，逐字复制>" }
  ]
}

规则：
1. quote 必须是 JD 原文的**逐字子串**，不许改写、不许概括、不许拼接。
2. name 必须从下面这份能力清单里选，选不出合适的就**不要输出这一条**：
{{LEXICON}}
3. level 规则：出现在「任职要求/岗位要求/必须」这类硬性段落里 → must；出现在「优先/加分/更佳」里 → should；拿不准 → should。
4. 只输出 JSON，不要任何解释文字。`;

/** 词库清单（给 prompt 用），太长时截断到前 N 条，避免 prompt 爆掉 */
function lexiconList(limit = 120) {
  return COMPETENCIES.slice(0, limit)
    .map((c) => c.name)
    .join('、');
}

/** 从 JD 原文里校验 quote 是否真的存在（容忍空白差异） */
function quoteInText(quote, text) {
  const q = String(quote ?? '').trim();
  if (q.length < 4) return false;
  if (text.includes(q)) return true;
  // 模型偶尔会把换行/多空格压平，这里做一次去空白比对
  const squash = (s) => String(s).replace(/\s+/g, '');
  return squash(text).includes(squash(q));
}

/**
 * 用模型增强 JD 解析结果。
 *
 * @param {string} jdText JD 原文
 * @param {object} ruleResult 规则引擎的 parseJD 结果（作为基线，不会被覆盖）
 * @param {object} llm createLlm() 的返回值
 * @returns {Promise<{result: object, added: {competencies: number, hard: number}, degraded: string|null}>}
 */
export async function enhanceJdParse(jdText, ruleResult, llm) {
  const text = String(jdText ?? '');
  const base = ruleResult;

  const EMPTY = { added: { competencies: 0, hard: 0 }, addedCompetencies: [], addedHard: [], dropped: [], proposed: { competencies: [], hard: [] } };
  if (!llm) return { result: base, ...EMPTY, degraded: null };

  let modelOut;
  try {
    modelOut = await llm.completeJson({
      system: SYSTEM_PROMPT.replace('{{LEXICON}}', lexiconList()),
      user: text.slice(0, 8000), // 超长 JD 截断，防 token 爆
    });
  } catch (err) {
    // 降级：把原因带回去给界面显示，但结果仍然可用
    return { result: base, ...EMPTY, degraded: err.message || '模型调用失败' };
  }

  const existing = new Set((base.core_competencies ?? []).map((c) => c.name));
  const known = new Set(COMPETENCIES.map((c) => c.name));
  const addedComps = [];
  // 被丢掉的也要记原因 —— 界面上要把它们显示出来，
  // 那才是「三道校验真的在拦」的证据。
  const dropped = [];

  for (const item of Array.isArray(modelOut?.competencies) ? modelOut.competencies : []) {
    const name = String(item?.name ?? '').trim();
    const quote = String(item?.quote ?? '').trim();
    const level = item?.level === 'must' ? 'must' : 'should';

    // 三道校验，任何一道不过就丢
    if (!known.has(name)) {
      dropped.push({ name, quote, reason: '能力项不在词库，无法匹配' });
      continue;
    }
    if (!quoteInText(quote, text)) {
      dropped.push({ name, quote, reason: 'quote 不在 JD 原文里（疑似编造）' });
      continue;
    }
    if (existing.has(name)) continue; // 规则引擎已经有了，不算丢弃

    existing.add(name);
    addedComps.push({
      id: `C${String((base.core_competencies ?? []).length + addedComps.length + 1).padStart(2, '0')}`,
      name,
      weight: level === 'must' ? 4 : 2,
      level,
      jd_quote: quote.slice(0, 120),
      evidence_type: 'unknown',
      inferred: true, // 标出来源，界面上可以区分「规则抽的」和「模型补的」
      confidence: 0.8,
    });
  }

  // 硬门槛：规则已经抽到的就不重复，新增的必须 quote 在原文
  const existingHard = new Set((base.hard_requirements ?? []).map((h) => h.text));
  const addedHard = [];
  for (const item of Array.isArray(modelOut?.hard_requirements) ? modelOut.hard_requirements : []) {
    const quote = String(item?.quote ?? '').trim();
    if (!quoteInText(quote, text)) {
      dropped.push({ name: `硬门槛：${quote.slice(0, 20)}`, quote, reason: 'quote 不在 JD 原文里' });
      continue;
    }
    if (!HARD_RE.test(quote)) {
      dropped.push({ name: `硬门槛：${quote.slice(0, 20)}`, quote, reason: '规则词表不认这是硬性条件' });
      continue;
    }
    if (existingHard.has(quote)) continue;
    existingHard.add(quote);
    addedHard.push({
      id: `H${String((base.hard_requirements ?? []).length + addedHard.length + 1).padStart(2, '0')}`,
      text: quote.slice(0, 80),
      jd_quote: quote.slice(0, 60),
      checkable: true,
      inferred: true,
    });
  }

  const detail = {
    added: { competencies: addedComps.length, hard: addedHard.length },
    addedCompetencies: addedComps,
    addedHard: addedHard,
    dropped,
    // 模型原本想给的（含被丢的），对比视图要展示
    proposed: {
      competencies: (Array.isArray(modelOut?.competencies) ? modelOut.competencies : []).map((c) => ({
        name: String(c?.name ?? '').trim(),
        level: c?.level === 'must' ? 'must' : 'should',
        quote: String(c?.quote ?? '').trim(),
      })),
      hard: (Array.isArray(modelOut?.hard_requirements) ? modelOut.hard_requirements : []).map((h) => ({
        quote: String(h?.quote ?? '').trim(),
      })),
    },
  };

  if (!addedComps.length && !addedHard.length) {
    return { result: base, ...detail, degraded: null };
  }

  return {
    result: {
      ...base,
      core_competencies: [...(base.core_competencies ?? []), ...addedComps],
      hard_requirements: [...(base.hard_requirements ?? []), ...addedHard],
      llm_enhanced: { competencies: addedComps.length, hard: addedHard.length, dropped: dropped.length },
    },
    ...detail,
    degraded: null,
  };
}

export { quoteInText };
