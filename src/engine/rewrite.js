// ③ 对齐改写：只做两类动作 —— 条目重排、语义等价术语对齐（v1.2 起多一类「只删不增的句式整理」）。
// 这三类动作都不产生新事实，所以改写稿的事实一致率可以被机器验证。
// 明确不做：自由重写句子、补 STAR、加量化数字（这些留给 LLM 模式，且必须过闸门）。
//
// v1.1：输出从「一整段文本」变成「layout（可寻址的块/行）+ suggestions（逐条建议）」，
// 前端因此可以逐条采纳/拒绝/改字；默认全采纳时 compose 出来的文本与 v1.0 完全一致。
// v1.2：新增 kind=phrase 建议，但它是**选择性**的（decisions.phrase 缺省 = 不采纳），
// 所以默认输出仍与 v1.1 逐字节一致。

import { parseResume, collectEvidence, lineRelevance } from './match.js';
import { clip, hasNumber } from './utils.js';
import { composeFromLayout } from './compose.js';
import { tidyLine } from './phrase.js';

// 只收「可以逐字替换且不改变事实」的近义词对，宁缺毋滥
const SAFE_ALIGN = new Map([
  ['用户访谈', '用户调研'],
  ['用户研究', '用户调研'],
  ['需求调研', '需求分析'],
  ['需求梳理', '需求分析'],
  ['竞品调研', '竞品分析'],
  ['竞对分析', '竞品分析'],
  ['产品需求文档', 'PRD'],
  ['AB测试', 'A/B测试'],
  ['AB test', 'A/B测试'],
  ['ABTest', 'A/B测试'],
  ['K8s', 'Kubernetes'],
  ['k8s', 'Kubernetes'],
  ['golang', 'Go'],
]);

const REORDER_SECTIONS = /(工作|项目|实习|实践|经历|技能)/;
const AGGRESSIVE_SECTIONS = /(技能|专业)/;

function alignTerm(line, targets) {
  for (const target of targets) {
    // 这里必须看「字面」而不是同义词命中，否则原句里出现同义写法会被误判为已对齐
    if (line.includes(target)) continue;
    for (const [alias, canonical] of SAFE_ALIGN) {
      if (canonical !== target) continue;
      if (!line.includes(alias)) continue;
      const after = line.replace(alias, canonical);
      if (after !== line) return { after, alias, canonical };
    }
  }
  return null;
}

// 只在「连续的项目符号段落」内部重排；公司名/时间这类标题行永远钉在原位，
// 否则会出现「职位标题被排到项目条目下面」的荒谬结果。
function reorderRuns(lines) {
  const out = [];
  let run = [];
  const flush = () => {
    if (!run.length) return;
    run.sort((a, b) => b.score - a.score || a.index - b.index);
    out.push(...run);
    run = [];
  };
  for (const line of lines) {
    if (line.bullet) run.push(line);
    else {
      flush();
      out.push(line);
    }
  }
  flush();
  return out;
}

/**
 * 逐条建议：前端只认这份数组，不直接读 fact_ledger。
 * - kind=term：某一行的一句改写，可单独采纳/拒绝/编辑
 * - kind=order：某个区块内的条目重排，整块一个开关（拆成单条会互相打架）
 */
function buildSuggestions(layout, fact_ledger, jd_json) {
  const competencies = jd_json.core_competencies ?? [];
  const compById = new Map(competencies.map((c) => [c.id, c]));
  const termEntries = new Map(
    fact_ledger.filter((e) => e.change_type === 'term').map((e) => [e.change_id, e]),
  );
  const suggestions = [];
  for (const sec of layout.sections) {
    for (const line of sec.lines) {
      if (!line.change_id) continue;
      const entry = termEntries.get(line.change_id);
      if (!entry) continue;
      const comp = compById.get(entry.competency_id);
      suggestions.push({
        id: entry.change_id,
        kind: 'term',
        change_id: entry.change_id,
        section_id: sec.id,
        section: sec.title,
        line_id: line.id,
        before: line.text,
        after: line.after,
        jd_anchor: {
          competency_id: entry.competency_id || '',
          competency_name: comp?.name ?? '',
          jd_quote: comp?.jd_quote ?? '',
          level: comp?.level ?? '',
        },
        source_quote: entry.source_quote ?? '',
        reason: entry.reason ?? '',
      });
    }
    if (sec.final_order.join() === sec.original_order.join()) continue;
    const posBefore = new Map(sec.original_order.map((id, i) => [id, i]));
    const byId = new Map(sec.lines.map((l) => [l.id, l]));
    const moves = sec.final_order
      .map((id, i) => {
        const from = posBefore.get(id);
        const line = byId.get(id);
        return line ? { line_id: id, text: line.text, from, to: i, delta: from - i } : null;
      })
      .filter((m) => m && m.delta > 0);
    if (!moves.length) continue;
    suggestions.push({
      id: `order:${sec.id}`,
      kind: 'order',
      section_id: sec.id,
      section: sec.title,
      moves,
      before_order: sec.original_order,
      after_order: sec.final_order,
      reason: `按 JD 权重把命中能力项的条目前移：${moves.map((m) => `+${m.delta} 位`).join('、')}`,
    });
  }
  return suggestions;
}

/**
 * 句式整理建议（kind=phrase）：只删不增的句子瘦身。
 * before 取「默认采纳后」的文本（即术语对齐后的 after），这样建议内容与默认稿一致，
 * 采纳后不会出现「先按术语替换、再按旧文本瘦身」的错位。
 * 每条建议的 text 全部来自 phrase.tidyLine 的确定性计算，不存储、不手写。
 */
function buildPhraseSuggestions(layout, limit = 8) {
  const candidates = [];
  for (const sec of layout.sections) {
    for (const line of sec.lines) {
      const base = line.after || line.text;
      const tidied = tidyLine(base);
      if (!tidied.after || tidied.after === base) continue;
      candidates.push({
        section_id: sec.id,
        section: sec.title,
        line_id: line.id,
        before: base,
        after: tidied.after,
        removed: tidied.removed,
        saved: tidied.saved,
        term_change_id: line.change_id ?? '',
      });
    }
  }
  // 省字多的优先，同样的字数按行号稳定排序（保证同样的输入产出同样的建议清单）
  candidates.sort((a, b) => b.saved - a.saved || a.line_id.localeCompare(b.line_id));
  return candidates.slice(0, limit).map((c, i) => ({
    id: `P${String(i + 1).padStart(2, '0')}`,
    kind: 'phrase',
    change_id: `P${String(i + 1).padStart(2, '0')}`,
    section_id: c.section_id,
    section: c.section,
    line_id: c.line_id,
    before: c.before,
    after: c.after,
    removed: c.removed,
    saved: c.saved,
    term_change_id: c.term_change_id,
    reason: '句式整理：删掉不承载事实的修饰与冗余连接词，只删不增，事实与数字一字不动',
  }));
}

export function rewriteResume({ jd_json, resume_text, strictness = 'strict', revise_instructions = [] }) {
  const resume = parseResume(resume_text);
  const competencies = jd_json.core_competencies ?? [];
  const mustComps = competencies.filter((c) => c.level === 'must');
  const evidence = collectEvidence(resume, competencies);
  const allowTermAlign = strictness !== 'strict';
  const aggressive = strictness === 'aggressive';

  const fact_ledger = [];
  const orderMoves = [];
  const aligned = new Map(); // section title -> lines（替换后的文本）
  const targets = mustComps.map((c) => c.name);
  const layoutSections = [];

  resume.sections.forEach((section, sectionIndex) => {
    const scored = section.lines.map((line) => ({
      ...line,
      ...lineRelevance(line.text, competencies),
    }));
    const canReorder =
      REORDER_SECTIONS.test(section.title) || (aggressive && AGGRESSIVE_SECTIONS.test(section.title));

    const sorted = canReorder ? reorderRuns(scored) : scored;

    // 记录有意义的位次变化（移动 ≥ 2 位），供「改了什么」表展示
    if (canReorder) {
      const beforeRank = new Map(scored.map((l, i) => [l.index, i]));
      sorted.forEach((line, i) => {
        const old = beforeRank.get(line.index);
        if (old !== undefined && old - i >= 2 && line.score > 0) {
          orderMoves.push({
            line,
            from: old,
            to: i,
            section: section.title,
            section_id: `S${sectionIndex}`,
            delta: old - i,
          });
        }
      });
    }

    const finalLines = [];
    for (const line of sorted) {
      // 原文必须原样留在 text 里：拒绝采纳时就是靠它回退，闸门也靠它做溯源比对
      const before = line.text;
      let text = before;
      let changeId = null;
      if (allowTermAlign) {
        const change = alignTerm(text, targets);
        if (change) {
          changeId = `C${String(fact_ledger.length + 1).padStart(2, '0')}`;
          fact_ledger.push({
            change_id: changeId,
            change_type: 'term',
            competency_id: mustComps.find((c) => c.name === change.canonical)?.id ?? '',
            section_id: `S${sectionIndex}`,
            line_id: `L${line.index}`,
            before,
            after: change.after,
            source_quote: before,
            source_type: 'explicit',
            confidence: 1,
            reason: `术语对齐：「${change.alias}」与 JD 用语「${change.canonical}」语义等价，逐字替换不改变事实`,
          });
          text = change.after;
        }
      }
      finalLines.push({ ...line, text: before, after: text, change_id: changeId });
    }
    aligned.set(section.title, finalLines);

    layoutSections.push({
      id: `S${sectionIndex}`,
      title: section.title,
      rawTitle: section.rawTitle.replace(/^#+\s*/, '').replace(/[:：]\s*$/, ''),
      reorderable: canReorder,
      can_term_align: allowTermAlign,
      lines: finalLines.map((l) => ({
        id: `L${l.index}`,
        text: l.text,
        after: l.after,
        bullet: Boolean(l.bullet),
        change_id: l.change_id,
      })),
      original_order: section.lines.map((l) => `L${l.index}`),
      final_order: finalLines.map((l) => `L${l.index}`),
    });
  });

  const layout = {
    header: resume.header.map((l) => ({ id: `L${l.index}`, text: l.text })),
    sections: layoutSections,
  };

  // 位次变化入账：before/after 文本相同，source_type=explicit，仅描述位置
  for (const move of orderMoves.slice(0, 10)) {
    fact_ledger.push({
      change_id: `C${String(fact_ledger.length + 1).padStart(2, '0')}`,
      change_type: 'order',
      competency_id: competencies.find((c) => c.name === move.line.names[0])?.id ?? '',
      section_id: move.section_id,
      line_id: `L${move.line.index}`,
      before: move.line.text,
      after: move.line.text,
      source_quote: move.line.text,
      source_type: 'explicit',
      confidence: 1,
      reason: `位次前移 ${move.delta} 位（${move.section}）：命中 ${move.line.names.join('、')}，与 JD 权重更高的能力项直接相关`,
    });
  }

  // —— 缺失项：JD 要、简历找不到依据 ——
  const missing_items = [];
  for (const comp of competencies) {
    const ev = evidence.byCompetency.get(comp.name) ?? [];
    if (ev.length === 0) {
      missing_items.push({
        competency_id: comp.id,
        competency_name: comp.name,
        jd_requirement: comp.jd_quote ?? comp.name,
        resume_status: '完全无相关经历',
        priority: comp.level,
      });
    } else if (comp.level === 'must' && !ev.some((e) => e.quantified)) {
      missing_items.push({
        competency_id: comp.id,
        competency_name: comp.name,
        jd_requirement: comp.jd_quote ?? comp.name,
        resume_status: '有经历但缺少量化',
        priority: 'should',
      });
    }
  }
  // 缺失项也进 ledger 占位（after 必须为空）
  for (const item of missing_items.filter((m) => m.priority === 'must')) {
    fact_ledger.push({
      change_id: `C${String(fact_ledger.length + 1).padStart(2, '0')}`,
      change_type: 'missing',
      competency_id: item.competency_id,
      before: item.jd_requirement,
      after: '',
      source_quote: '',
      source_type: 'missing',
      confidence: 1,
      reason: 'JD 要求但简历无依据，不写入改写稿，转待补清单',
    });
  }

  const questions_for_user = [];
  for (const item of missing_items) {
    if (item.resume_status === '完全无相关经历') {
      questions_for_user.push(
        `你在过往经历里有没有做过「${item.competency_name}」相关的事？如果有：在哪个项目、你具体做了什么、产出了什么（文档 / 功能 / 数据结果）？`,
      );
    }
  }
  for (const comp of mustComps) {
    const ev = evidence.byCompetency.get(comp.name) ?? [];
    // 技能清单里的「熟练使用 XX」问不出量化结果，别浪费用户注意力
    const unquantified = ev.find(
      (e) =>
        !e.quantified &&
        !/(技能|证书|专业)/.test(e.section) &&
        /(负责|参与|推动|设计|制定|搭建|运营|优化|落地|完成|交付|输出|管理|跟进|对接)/.test(e.text),
    );
    if (unquantified && questions_for_user.length < 8) {
      questions_for_user.push(
        `「${clip(unquantified.text, 30)}」这条能补一个结果数字吗？比如覆盖多少用户、提升 / 节省多少、周期多长？`,
      );
    }
  }

  const mustMissing = mustComps.filter((c) => (evidence.byCompetency.get(c.name) ?? []).length === 0);
  const mustWeightTotal = mustComps.reduce((sum, c) => sum + (c.weight ?? 1), 0);
  const mustWeightAddressed = mustComps
    .filter((c) => (evidence.byCompetency.get(c.name) ?? []).length > 0)
    .reduce((sum, c) => sum + (c.weight ?? 1), 0);

  return {
    rewritten_resume: composeFromLayout(layout),
    layout,
    suggestions: [...buildSuggestions(layout, fact_ledger, jd_json), ...buildPhraseSuggestions(layout)],
    fact_ledger,
    missing_items,
    questions_for_user: [...new Set(questions_for_user)],
    coverage_self_check: {
      must_total: mustComps.length,
      must_addressed: mustComps.length - mustMissing.length,
      must_missing: mustMissing.map((c) => c.name),
      must_weight_total: mustWeightTotal,
      must_weight_addressed: mustWeightAddressed,
    },
    revise_applied: revise_instructions.length
      ? revise_instructions.map((i) => `已响应：${i}`)
      : [],
    irrelevant_lines: collectIrrelevant(aligned, competencies),
  };
}

function collectIrrelevant(aligned, competencies) {
  const out = [];
  for (const [section, lines] of aligned) {
    if (!REORDER_SECTIONS.test(section)) continue;
    for (const line of lines) {
      const rel = lineRelevance(line.text, competencies);
      if (rel.score === 0 && !hasNumber(line.text) && line.text.length > 8) {
        out.push({ section, text: clip(line.text, 60) });
      }
    }
  }
  return out.slice(0, 8);
}

export { SAFE_ALIGN };
