// 按「逐条决定」重新拼装简历，并重建 Fact Ledger。
// 关键：拼装结果永远由 layout 决定，不靠字符串替换，所以拒绝一条 = 那一行回到原文，
// 不会出现「回退之后其他改动跟着糊掉」的问题。
//
// decisions 形状：
//   { term: { C01: 'accept' | 'reject' }, order: { S0: 'accept' | 'reject' },
//     phrase: { L14: 'accept' | 'reject' }, overrides: { L14: '你手改后的整行文本' } }
// term/order 缺省（没写）视为 accept —— 它们只是语义等价替换与排序，不传 decisions 时与 v1.0 一致。
// phrase 缺省视为**不采纳**：句式整理是「删字」，比术语替换更重，必须你逐条点；所以默认输出与 v1.1 逐字节一致。
//
// 优先级（服务端硬规则，不依赖前端把状态清干净）：
//   非空 overrides[行 id]  >  phrase 采纳  >  term/order 决定  >  默认
// 某行一旦有非空手改，这行就归你所有：输出用你改的文本，账目里也不再记这行的任何 AI 改动
// （内容与原文不同 → 记一条 manual；内容就是原文 → 当没改过，不记 manual，也不记术语，免得多出一条
// 输出里并不存在的改动）。所以 reject 与手改同时提交时，结果按用户文本走，而不是按 reject 走。

import { tidyLine } from './phrase.js';

/** 术语这一层的选择：拒绝→原文，采纳→after */
function termChoice(line, decisions) {
  if (!line.change_id) return line.text;
  if (decisions.term?.[line.change_id] === 'reject') return line.text;
  return line.after || line.text;
}

/** 句式这一层的选择：只有显式 accept 才整理；整理不出东西就回原样 */
function phraseChoice(text, line, decisions) {
  if (decisions.phrase?.[line.id] !== 'accept') return text;
  return tidyLine(text).after || text;
}

function pick(line, decisions) {
  const override = decisions.overrides?.[line.id];
  const text = typeof override === 'string' ? override.trim() : '';
  if (text) return text; // 手改优先，且不再做句式整理（用户写的就是最终文本）
  return phraseChoice(termChoice(line, decisions), line, decisions);
}

/** 纯文本拼装：header → 每个区块「## 标题 + 条目」 */
export function composeFromLayout(layout, decisions = {}) {
  const out = [];
  const header = layout.header ?? [];
  if (header.length) out.push(...header.map((l) => l.text));

  for (const sec of layout.sections ?? []) {
    out.push('');
    out.push(`## ${sec.rawTitle}`);
    const byId = new Map(sec.lines.map((l) => [l.id, l]));
    const rejected = decisions.order?.[sec.id] === 'reject';
    const order = rejected ? sec.original_order : sec.final_order;
    for (const id of order) {
      const line = byId.get(id);
      if (!line) continue;
      out.push(`${line.bullet ? '- ' : ''}${pick(line, decisions)}`);
    }
  }
  return out.join('\n').trim();
}

/**
 * 重建 Ledger：只留「真的出现在新稿里」的改动。
 * - 被拒绝的术语替换 → 不入账
 * - 被手改的行 → 记成一条 manual 改动（before=原文，after=你写的），交给闸门按同样规则复检
 * - 手改回原文 → 这行不记任何改动：既不记 manual，也不把术语建议算成已应用
 *   （否则账目宣称的改动在输出里不存在，账目与稿子就对不上了）
 * - 采纳句式整理（phrase）→ 一行只记一条 phrase 账，before=原文、after=最终文本，
 *   该行的术语对齐效果合并进这条（`supersedes` 标明原先那条术语改动），不再单列术语项
 * - 被拒绝的重排 → 该区块的 order 账目不入账
 */
export function rebuildLedger(rewrite_json, decisions = {}) {
  const layout = rewrite_json.layout;
  const originalLedger = rewrite_json.fact_ledger ?? [];
  const termById = new Map(
    originalLedger.filter((e) => e.change_type === 'term').map((e) => [e.change_id, e]),
  );
  const orderBySection = new Map();
  for (const entry of originalLedger.filter((e) => e.change_type === 'order')) {
    // 老数据没有 section_id，就退回「不入账」而不是猜区块（猜错会把改动算到别人头上）
    const key = entry.section_id ?? null;
    if (!key) continue;
    if (!orderBySection.has(key)) orderBySection.set(key, []);
    orderBySection.get(key).push(entry);
  }
  const ledger = [];
  let manualSeq = 0;
  const phraseIdByLine = new Map(
    (rewrite_json.suggestions ?? [])
      .filter((s) => s.kind === 'phrase')
      .map((s) => [s.line_id, s.change_id]),
  );
  for (const sec of layout.sections ?? []) {
    const rejected = decisions.order?.[sec.id] === 'reject';
    if (!rejected) {
      for (const entry of orderBySection.get(sec.id) ?? []) ledger.push(entry);
    }
    for (const line of sec.lines) {
      const override = decisions.overrides?.[line.id];
      const text = typeof override === 'string' ? override.trim() : '';
      // 非空手改 = 这一行归用户，账目处理到此为止（不能落到下面的术语分支）
      if (text) {
        if (text !== line.text) {
          manualSeq += 1;
          ledger.push({
            change_id: `M${String(manualSeq).padStart(2, '0')}`,
            change_type: 'manual',
            competency_id: '',
            section_id: sec.id,
            line_id: line.id,
            before: line.text,
            after: text,
            source_quote: line.text,
            source_type: 'explicit',
            confidence: 1,
            reason: '你手动改写的措辞（提交前同样按闸门规则复检：不得新增数字/实体/强动词）',
          });
        }
        continue;
      }
      if (!line.change_id) {
        // 没有术语改动的行，只可能被句式整理改到；没改了就不用继续
        const baseOnly = phraseChoice(line.text, line, decisions);
        if (baseOnly !== line.text) {
          ledger.push({
            change_id: phraseIdByLine.get(line.id) ?? `P${line.id.replace(/^L/, '')}`,
            change_type: 'phrase',
            competency_id: '',
            section_id: sec.id,
            line_id: line.id,
            before: line.text,
            after: baseOnly,
            source_quote: line.text,
            source_type: 'explicit',
            confidence: 1,
            supersedes: '',
            reason: '句式整理：删掉不承载事实的修饰与冗余连接词（只删不增）',
          });
        }
        continue;
      }

      const base = termChoice(line, decisions);
      const final = phraseChoice(base, line, decisions);
      // 最终文本等于原文 → 这一行没有任何改动，不记账（术语项也不能记）
      if (final === line.text) continue;

      if (final !== base) {
        // 句式整理生效：一行只记一条账。术语对齐的效果已经包含在 before→after 里，
        // 不能再单独记一条 —— 那条的 after 在最终稿里找不到，闸门 V1 会误判「无依据」。
        const termApplied = Boolean(line.change_id) && decisions.term?.[line.change_id] !== 'reject';
        ledger.push({
          change_id: phraseIdByLine.get(line.id) ?? `P${line.id.replace(/^L/, '')}`,
          change_type: 'phrase',
          competency_id: '',
          section_id: sec.id,
          line_id: line.id,
          before: line.text,
          after: final,
          source_quote: line.text,
          source_type: 'explicit',
          confidence: 1,
          supersedes: termApplied ? line.change_id : '',
          reason: '句式整理：删掉不承载事实的修饰与冗余连接词（只删不增）；本条已包含该行的术语对齐效果',
        });
        continue;
      }

      const entry = termById.get(line.change_id);
      if (entry) ledger.push(entry);
    }
  }
  // 缺失项占位始终保留（V5 靠 missing_items，这里只是保持账目完整）
  for (const entry of originalLedger.filter((e) => e.source_type === 'missing')) ledger.push(entry);

  // 账目按原顺序排一下，读起来不乱：先原顺序的术语/重排，再 manual，再 missing
  const rank = (e) => (e.source_type === 'missing' ? 3 : e.change_type === 'manual' ? 2 : 1);
  ledger.sort((a, b) => rank(a) - rank(b));
  return ledger;
}

export function applyDecisions({ resume_text, jd_json, rewrite_json, decisions = {} }) {
  if (!rewrite_json?.layout) {
    // 兼容：没 layout 的旧结果，原样返回
    return {
      rewritten_resume: rewrite_json?.rewritten_resume ?? '',
      fact_ledger: rewrite_json?.fact_ledger ?? [],
      decisions_applied: false,
    };
  }
  return {
    rewritten_resume: composeFromLayout(rewrite_json.layout, decisions),
    fact_ledger: rebuildLedger(rewrite_json, decisions),
    decisions_applied: true,
  };
}
