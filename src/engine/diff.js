// 版本差异：行级 LCS diff + 账目归因。
//
// 这个模块是**只读**的：不产生新文本、不改任何决定、也不碰闸门。
// 它回答一个问题——「这一版和另一版到底差在哪几行，每行是哪条账造成的」。
//
// 归因规则（和 compose.js 的账目结构对齐）：
// - 账目 entry.after 记的是「行内容」，不含标记前缀，所以比对前先用 bareLine 归一化。
// - 同一段文本可能对应多条账（例如手改后和某条术语的 after 恰好一样），按出现顺序消费，不重复认领。
// - 归因失败的行不硬猜：change_id 留空，UI 上就显示「无账目」，并计入 orphan_changes。

/**
 * 归一化到「内容本身」：剥掉 `## ` 标题标记和 `- ` 列表前缀。
 * 为什么必须剥：原文里区块标题是「项目经历」，导出稿统一写成「## 项目经历」，
 * 不归一化的话每个标题都会显示成一处「变动」，而且对不上任何账目（假 orphan）。
 * 这也正好是账目 entry.after 的形态（账目记行内容，不含标记）。
 */
export function bareLine(text) {
  return String(text ?? '')
    .replace(/^#{1,6}\s+/, '')
    .replace(/^[-–—•·]\s+/, '')
    .trim();
}

/** 行级 diff：先滤掉空行（简历里的空行参与 diff 只会制造噪音），再对归一化内容做 LCS。 */
function toRows(text) {
  const rows = [];
  String(text ?? '')
    .split('\n')
    .forEach((raw, index) => {
      const line = raw.trim();
      if (!line) return; // 空行不参与比对
      rows.push({ text: line, key: bareLine(line), line: index + 1 });
    });
  return rows;
}

/**
 * 最长公共子序列 diff（按归一化内容比对，显示用原文）。
 * @returns {{op:'same'|'add'|'del', before_index?:number, after_index?:number, text:string, before_line?:number, after_line?:number}[]}
 */
export function diffLines(beforeText, afterText) {
  const a = toRows(beforeText);
  const b = toRows(afterText);
  const n = a.length;
  const m = b.length;
  const width = m + 1;
  const dp = new Int32Array((n + 1) * width);
  for (let i = n - 1; i >= 0; i -= 1) {
    for (let j = m - 1; j >= 0; j -= 1) {
      dp[i * width + j] =
        a[i].key === b[j].key
          ? dp[(i + 1) * width + j + 1] + 1
          : Math.max(dp[(i + 1) * width + j], dp[i * width + j + 1]);
    }
  }
  const ops = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i].key === b[j].key) {
      ops.push({
        op: 'same',
        before_index: i,
        after_index: j,
        before_line: a[i].line,
        after_line: b[j].line,
        text: a[i].text,
      });
      i += 1;
      j += 1;
    } else if (dp[(i + 1) * width + j] >= dp[i * width + j + 1]) {
      ops.push({ op: 'del', before_index: i, before_line: a[i].line, text: a[i].text });
      i += 1;
    } else {
      ops.push({ op: 'add', after_index: j, after_line: b[j].line, text: b[j].text });
      j += 1;
    }
  }
  while (i < n) {
    ops.push({ op: 'del', before_index: i, before_line: a[i].line, text: a[i].text });
    i += 1;
  }
  while (j < m) {
    ops.push({ op: 'add', after_index: j, after_line: b[j].line, text: b[j].text });
    j += 1;
  }
  return ops;
}

/** 字符二元组 Dice 系数：判断两行是「同一行被改了」还是「删一行另加一行」 */
export function similarity(x, y) {
  const s1 = bareLine(x);
  const s2 = bareLine(y);
  if (s1 === s2) return 1;
  if (s1.length < 2 || s2.length < 2) return 0;
  const grams = new Map();
  for (let k = 0; k < s1.length - 1; k += 1) {
    const g = s1.slice(k, k + 2);
    grams.set(g, (grams.get(g) ?? 0) + 1);
  }
  let hit = 0;
  for (let k = 0; k < s2.length - 1; k += 1) {
    const g = s2.slice(k, k + 2);
    const left = grams.get(g) ?? 0;
    if (left > 0) {
      hit += 1;
      grams.set(g, left - 1);
    }
  }
  return (2 * hit) / (s1.length - 1 + s2.length - 1);
}

// 配对门槛：太低会把「删一行、另加一行」错当成「这行被改了」，太高又会让术语替换显示成删+加。
const PAIR_THRESHOLD = 0.34;

/**
 * 把相邻的 del 段与 add 段按顺序两两配成 change，剩下的保持 del / add。
 * 这样 UI 能一行显示「原 → 新」，比两行红绿更好读。
 */
export function pairChanges(ops) {  const out = [];
  let k = 0;
  while (k < ops.length) {
    if (ops[k].op === 'same') {
      out.push(ops[k]);
      k += 1;
      continue;
    }
    const dels = [];
    const adds = [];
    while (k < ops.length && ops[k].op !== 'same') {
      if (ops[k].op === 'del') dels.push(ops[k]);
      else adds.push(ops[k]);
      k += 1;
    }
    let di = 0;
    let ai = 0;
    while (di < dels.length && ai < adds.length) {
      const before = dels[di];
      const after = adds[ai];
      if (similarity(before.text, after.text) >= PAIR_THRESHOLD) {
        out.push({
          op: 'change',
          before_index: before.before_index,
          after_index: after.after_index,
          before_line: before.before_line,
          after_line: after.after_line,
          before: before.text,
          after: after.text,
          text: after.text,
        });
        di += 1;
        ai += 1;
      } else {
        // 不像同一行：单独吐出来，保持先后顺序可读
        out.push(before);
        di += 1;
      }
    }
    while (di < dels.length) out.push(dels[di++]);
    while (ai < adds.length) out.push(adds[ai++]);
  }
  return out;
}

/**
 * 识别「移动」：排序改动不改变任何一行文字，在纯文本 diff 里会表现成「删一处、加一处」。
 * 这里把文本完全相同的一删一加认成 move，两边都保留下来显示，避免被当成「无账目的新增」。
 */
export function pairMoves(ops) {
  const delsByKey = new Map();
  for (const op of ops) {
    if (op.op !== 'del') continue;
    const key = bareLine(op.text);
    if (!delsByKey.has(key)) delsByKey.set(key, []);
    delsByKey.get(key).push(op);
  }
  const consumed = new Set();
  for (const op of ops) {
    if (op.op !== 'add') continue;
    const pool = delsByKey.get(bareLine(op.text)) ?? [];
    const from = pool.find((d) => !consumed.has(d));
    if (!from) continue;
    consumed.add(from);
    op.op = 'move';
    op.moved_from_line = from.before_line;
    op.before = from.text;
    op.moved = true;
  }
  return ops.filter((op) => !consumed.has(op));
}

/**
 * 账目归因：给 add / change 行找到它来自哪条账。
 * @param {Array} ops pairChanges 的输出
 * @param {Array} ledger 账目（compose.rebuildLedger 的结果）
 */
export function attributeChanges(ops, ledger) {
  const buckets = new Map();
  for (const entry of ledger ?? []) {
    if (entry.source_type === 'missing') continue;
    const key = bareLine(entry.after ?? '');
    if (!key) continue;
    if (!buckets.has(key)) buckets.set(key, []);
    buckets.get(key).push(entry);
  }
  for (const op of ops) {
    if (op.op === 'same' || op.op === 'del') continue;
    const pool = buckets.get(bareLine(op.text)) ?? [];
    const entry = pool.shift(); // 一条账只认领一行
    op.change_id = entry?.change_id ?? '';
    op.change_type = entry?.change_type ?? '';
    op.line_id = entry?.line_id ?? '';
    if (entry?.section_id) op.section_id = entry.section_id;
  }
  return ops;
}

/**
 * 删除行的归因：用**基线版本**的账目，按 entry.before 匹配。
 * 为什么单独写：这一行在目标版本里已经没了，目标版本的账目里不会有它。
 */
export function attributeRemovals(ops, ledger) {
  const buckets = new Map();
  for (const entry of ledger ?? []) {
    if (entry.source_type === 'missing' || !entry.before) continue;
    const key = bareLine(entry.before);
    if (!key) continue;
    if (!buckets.has(key)) buckets.set(key, []);
    buckets.get(key).push(entry);
  }
  for (const op of ops) {
    if (op.op !== 'del') continue;
    const pool = buckets.get(bareLine(op.text)) ?? [];
    const entry = pool.shift();
    op.change_id = entry?.change_id ?? '';
    op.change_type = entry?.change_type ?? '';
  }
  return ops;
}

/**
 * 生成一份对比结果。
 * @param {{beforeText:string, beforeLabel?:string, afterText:string, afterLabel?:string, ledger?:Array}} input
 */
export function buildDiff({
  beforeText = '',
  beforeLabel = '原始简历',
  afterText = '',
  afterLabel = '当前版本',
  ledger = [],
} = {}) {
  const ops = attributeChanges(pairMoves(pairChanges(diffLines(beforeText, afterText))), ledger);
  const stats = { same: 0, added: 0, removed: 0, changed: 0, moved: 0 };
  for (const op of ops) {
    if (op.op === 'same') stats.same += 1;
    else if (op.op === 'add') stats.added += 1;
    else if (op.op === 'del') stats.removed += 1;
    else if (op.op === 'move') stats.moved += 1;
    else stats.changed += 1;
  }
  // 内容变了却一条账都对不上 → 账目和稿子不一致，这个信号必须暴露，不能悄悄放过
  // （move 不算：排序改动本来就不产生新的行内容）
  const orphan = ops.filter(
    (op) => (op.op === 'add' || op.op === 'change') && !op.change_id,
  ).length;
  return {
    before: { label: beforeLabel, text: String(beforeText ?? '') },
    after: { label: afterLabel, text: String(afterText ?? '') },
    ops,
    stats,
    orphan_changes: orphan,
    ledger: (ledger ?? []).filter((entry) => entry.source_type !== 'missing'),
  };
}
