// 句式整理（v1.2 · T5）：把一条简历要点里的空话删掉、标点归整。
//
// 硬设计：**只删不增**。任何「新增词」都由词表/术语对齐负责，句式层不许造字。
// 原因很直接：删字构造上不可能引入原文没有的数字、实体或强动词，所以这条规则天生碰不到
// 「不许编造」的红线；反过来，任何「帮你想个更好的说法」的实现都做不到这个保证。
// 即便如此，最终仍要过闸门（gate.js）——规则只是尽量不制造问题，闸门才是仲裁者。
//
// 用法：tidyLine(text) → { after, removed, saved }；after === text 表示没得改。

// 每条规则都带上下文锚点：宁可漏删，也不能删出歧义。
// 例如「比较」本身就是动词（比较了两种方案），「积极」是名词的一部分（积极性），一律按短语收。
const RULES = [
  {
    // 「主要负责」→「负责」。必须排在删主语之前：先删「主要」，「我负责…」才认得出来。
    // v1.5：真实简历里常见「主要独立负责」「主要亲自跟进」，即「主要」和动词之间还夹一个副词。
    // 原来的前瞻要求紧贴动词，这类写法一条都抓不到（真实样本实测：整份简历 0 条建议）。
    pattern:
      /主要(?=(?:独立|亲自|单独|负责|参与|从事|承担|完成|协助|配合|推动|推进|跟进|对接|主导|统筹))/g,
    replacement: '',
    why: '「主要」不提供事实信息',
    word: '主要',
  },
  {
    // 「我负责…」「我参与…」→「负责…」「参与…」：删主语代词，动作不变
    pattern:
      /(^|[，、；：])\s*(?:我本人|我个人|本人|我们|我)(?=负责|主导|参与|完成|承担|协助|配合|推动|推进|输出|设计|搭建|优化|编写|撰写|维护|跟进|对接|组织|统筹|带领|管理|分析|调研)/g,
    replacement: '$1',
    why: '主语代词是冗余的，删掉不改变谁做了什么',
    word: '我',
  },
  {
    // 副词 + 地／的：删整个副词，不留残字
    pattern:
      /(?:深入地|深入的|认真地|认真的|积极地|努力地|有效地|有效的|成功地|较好地|良好地|良好的|一定程度上)/g,
    replacement: '',
    why: '空泛的修饰副词，删掉不改变做了什么、结果如何',
    word: '地/的副词',
  },
  {
    // 「非常」「十分」只在修饰形容词/动词且后面不是名词中心语时删
    pattern: /(?:非常|十分)(?=熟悉|了解|擅长|重视|清楚)/g,
    replacement: '',
    why: '程度副词不承载事实',
    word: '非常/十分',
  },
  {
    // 前后都是逗号的连接词：「，同时，」→「，」
    pattern: /，\s*(?:同时|并且|而且)\s*，/g,
    replacement: '，',
    why: '逗号间的连接词可删，句子仍通顺',
    word: '连接词',
  },
];

function normalizePunctuation(text) {
  return (
    text
      .replace(/[ \t]{2,}/g, ' ')
      // 只在中文语境里把半角标点换全角：避免动到 3,000 这类数字
      .replace(/(?<=[\u4e00-\u9fff])\s*,\s*/g, '，')
      .replace(/(?<=[\u4e00-\u9fff])\s*;\s*/g, '；')
      .replace(/(?<=[\u4e00-\u9fff])\s*:\s*/g, '：')
      .replace(/，{2,}/g, '，')
      .replace(/；{2,}/g, '；')
      .replace(/，([。；])/g, '$1')
      .replace(/^(?:[，、；：,;:\s]+)/, '')
      .replace(/\s+$/, '')
  );
}

/**
 * 对一行文本做句式整理。
 * @returns {{after: string, removed: Array<{text: string, why: string}>, saved: number}}
 */
export function tidyLine(text) {
  const original = String(text ?? '');
  if (!original.trim()) return { after: original, removed: [], saved: 0 };

  const removed = [];
  let out = original;
  for (const rule of RULES) {
    if (!rule.pattern.test(out)) continue;
    rule.pattern.lastIndex = 0;
    const next = out.replace(rule.pattern, rule.replacement);
    if (next !== out) removed.push({ text: rule.word, why: rule.why });
    out = next;
  }
  const normalized = normalizePunctuation(out);

  // 兜底：删空了、或删完反而更长 → 视为没改动
  const core = normalized.replace(/[\s，、；：。]/g, '');
  if (!core) return { after: original, removed: [], saved: 0 };
  const saved =
    original.replace(/[\s，、；：。]/g, '').length - normalized.replace(/[\s，、；：。]/g, '').length;
  if (saved < 2) return { after: original, removed: [], saved: 0 };
  return { after: normalized, removed, saved };
}

/** 只删不增的自动校验：after 的字符必须按顺序都能在 before 里找到（半角标点算等价） */
export function isDeletionOnly(before, after) {
  const norm = (s) =>
    String(s)
      .replace(/[,]/g, '，')
      .replace(/[;]/g, '；')
      .replace(/[:]/g, '：')
      .replace(/\s+/g, '');
  const a = norm(after);
  const b = norm(before);
  let i = 0;
  for (const ch of a) {
    const at = b.indexOf(ch, i);
    if (at < 0) return false;
    i = at + 1;
  }
  return true;
}
