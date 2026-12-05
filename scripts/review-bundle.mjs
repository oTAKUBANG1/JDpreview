#!/usr/bin/env node
// 发版审查包生成器：把「这一版到底改了什么、凭什么说它是对的」打包成一份可直接交给审查方的 Markdown。
//
// 用法：
//   node scripts/review-bundle.mjs                 # 默认对比 HEAD~1..HEAD
//   node scripts/review-bundle.mjs --since v1.1.0  # 指定起点（分支/tag/commit 都行）
//   node scripts/review-bundle.mjs --focus 账目     # 给「请重点看」加一句重点
//   node scripts/review-bundle.mjs --no-test       # 跳过实跑测试（只打包）
//
// 产出：reviews/v<版本>-<短哈希>.md；超过 20KB 时额外产出一份 .compact.md（diff 只留统计）。
//
// 原则：包里每一段都由 git 或测试实跑得出，不写手写摘要 —— 审查方看到的就是仓库与测试的真实状态。

import { execFileSync } from 'node:child_process';
import { mkdirSync, readdirSync, readFileSync, writeFileSync, statSync, existsSync, unlinkSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

const argv = process.argv.slice(2);
const flag = (name) => argv.includes(`--${name}`);
const opt = (name, fallback = '') => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : fallback;
};

const git = (...args) => execFileSync('git', ['-c', 'core.quotepath=false', ...args], { cwd: ROOT, encoding: 'utf8' });
const gitSafe = (...args) => {
  try {
    return git(...args);
  } catch {
    return '';
  }
};

const short = (ref) => gitSafe('rev-parse', '--short', ref).trim() || ref;
const head = short('HEAD');
const since = opt('since', 'HEAD~1');
const prev = short(since);
const focus = opt('focus', '');

const pkg = JSON.parse(readFileSync(resolve(ROOT, 'package.json'), 'utf8'));
const version = pkg.version ?? '0.0.0';

// —— 变更清单 ——
// reviews/ 里的历史审查包不参与本次审查（否则包会把自己上一版整个嵌进去，越滚越大）
const SKIP_PREFIX = ['reviews/'];
const nameStatus = gitSafe('diff', '--name-status', prev, head)
  .split('\n')
  .filter(Boolean)
  .map((line) => {
    const [status, ...rest] = line.split('\t');
    return { status, path: rest.join('\t') };
  })
  .filter((f) => !SKIP_PREFIX.some((p) => f.path.startsWith(p)));

const stat = gitSafe('diff', '--stat', prev, head).trim();

// —— 本版意图：CHANGELOG 里版本号对应的那段 ——
function changelogSection(ver) {
  const file = resolve(ROOT, 'CHANGELOG.md');
  if (!existsSync(file)) return '';
  const lines = readFileSync(file, 'utf8').split('\n');
  const start = lines.findIndex((l) => l.startsWith('## ') && l.includes(ver));
  if (start < 0) return '';
  const rest = lines.slice(start);
  const end = rest.findIndex((l, i) => i > 0 && l.startsWith('## '));
  return (end > 0 ? rest.slice(0, end) : rest).join('\n').trim();
}

// —— 测试实跑 ——
function runTests() {
  if (flag('no-test')) return '（本次跳过了测试实跑：--no-test）';
  try {
    const out = execFileSync('node', ['test/all.js'], { cwd: ROOT, encoding: 'utf8' });
    const summary = out.split('\n').filter((l) => /^ℹ (tests|pass|fail|cancelled|skipped|todo)\b/.test(l));
    const failed = out.split('\n').filter((l) => l.startsWith('✖'));
    return [
      '```',
      ...summary,
      ...(failed.length ? ['', '失败用例：', ...failed] : []),
      '```',
    ].join('\n');
  } catch (err) {
    return ['```', '测试未全绿（命令退出码非 0）：', String(err.stdout ?? err.message).slice(-1500), '```'].join('\n');
  }
}

// —— 接口变化：从 server.js 的 diff 里抽路由行 ——
// 注意 `/api/` 在源码里常写成正则的 `\/api\/`（转义斜杠），直接用 /\/api\// 会一条都抓不到。
// v1.3.0 漏掉 `/api/versions/:id/diff` 就是这么来的，所以这里放宽成「反斜杠可有可无」。
function routeChanges() {
  const diff = gitSafe('diff', prev, head, '--', 'src/server.js');
  if (!diff) return '';
  const routes = diff
    .split('\n')
    .filter((l) => /^[+-]/.test(l) && !/^(\+\+\+|---)/.test(l))
    .filter((l) => /\\?\/api[\\/(]/.test(l))
    .map((l) => l.trim());
  if (!routes.length) return '';
  return ['```', ...routes, '```'].join('\n');
}

// —— 逐文件 diff；新增文件给全文（过大则只给前 200 行）——
const MAX_FILE_BYTES = 20000;
function fileBlock({ status, path }) {
  if (status.startsWith('D')) return `删除：\`${path}\`\n`;
  if (status.startsWith('R')) {
    return `\`\`\`diff\n${gitSafe('diff', prev, head, '--', path).trim()}\n\`\`\`\n`;
  }
  const diff = gitSafe('diff', prev, head, '--', path).trim();
  if (diff) return `\`\`\`diff\n${diff}\n\`\`\`\n`;
  // 新文件：diff 里是 + 行，够看；但二进制/图片没有内容，逐条列举即可
  const full = resolve(ROOT, path);
  if (!existsSync(full)) return `（${path}：无法读取）\n`;
  const size = statSync(full).size;
  if (size > MAX_FILE_BYTES) return `（${path}：${size} 字节，未内联）\n`;
  const text = readFileSync(full, 'utf8');
  return `\`\`\`\n${text}\n\`\`\`\n`;
}

/** 把 CHANGELOG 片段整体降一级标题，免得它的 `##` 和本包的章节抢层级 */
function demoteHeadings(md) {
  return md
    .split('\n')
    .map((l) => (/^#{1,5} /.test(l) ? `#${l}` : l))
    .join('\n');
}

function buildBody(compact) {
  const sections = [];

  const range = [
    '| 项 | 值 |',
    '|---|---|',
    `| 版本 | ${version} |`,
    `| 起点 | \`${prev}\`${since !== prev ? ` ← \`${since}\`` : ''} |`,
    `| 终点 | \`${head}\` |`,
    `| 提交 | ${gitSafe('log', '-1', '--format=%s', head).trim()} |`,
    `| 时间 | ${gitSafe('log', '-1', '--format=%ci', head).trim()} |`,
    // 两个数字口径不同，必须写清楚，否则读包的人会以为哪边算错了。
    // 表格里的 N 是「参与审查的文件数」（已排除 reviews/），下面的 git diff --stat
    // 是原始全量统计（含 reviews/）。v1.18 的包就因为没说明被指出「表格 34、统计 43」。
    `| 参与审查的文件 | ${nameStatus.length} 个（不含 \`reviews/\`） |`,
    '| 跳过 | `reviews/`（历史审查包不参与本次审查，否则包会把自己上一版嵌进来；下方 diff 统计含它） |',
    '',
    '```',
    stat || '（无文件差异）',
    '```',
  ].join('\n');
  sections.push({ title: '范围', body: range });

  const cl = changelogSection(version);
  if (cl) sections.push({ title: '本版声明（CHANGELOG 原文）', body: demoteHeadings(cl) });

  const routes = routeChanges();
  if (routes) sections.push({ title: '接口变化（从 `src/server.js` diff 抽出的路由行）', body: routes });

  sections.push({ title: '测试实跑', body: runTests() });

  if (compact) {
    sections.push({
      title: '变更清单（compact：不含逐文件 diff）',
      body: nameStatus.map((f) => `- \`${f.status}\` ${f.path}`).join('\n'),
    });
  } else {
    const perFile = [];
    for (const f of nameStatus) {
      perFile.push(`### ${f.status} \`${f.path}\``, '', fileBlock(f));
    }
    sections.push({ title: '逐文件 diff', body: perFile.join('\n') });
  }

  const focusBody = [
    ...(focus ? [`- 重点：${focus}`] : []),
    '- 账目（`fact_ledger`）与最终稿是否逐条对得上：账目里有的改动，稿子里必须真的有；稿子里有的改动，账目必须解释得出。',
    '- 闸门（`gate.js` V1–V5）会不会被这一版的新输入误判：既不能放过编造，也不能把合法操作判成 BLOCK。',
    '- 新增/修改的行为有没有对应的测试，且那条测试是不是真的咬得住（回退代码应该失败）。',
  ].join('\n');
  sections.push({ title: '请重点看', body: focusBody });

  sections.push({
    title: '已知限制',
    body: [
      '- 非 UI 变更时本包不含前端交互验证；UI 相关改动请一并看 `tmp/ui-check.mjs` 的实跑结果。',
      '- 测试是在本机 danger-full-access 环境跑的，不是 CI。',
    ].join('\n'),
  });

  const parts = [
    `# 审查包 · v${version} · \`${prev} → ${head}\``,
    '',
    '> 本文件由 `node scripts/review-bundle.mjs` 生成：内容全部来自 git 与测试实跑，没有手写摘要。',
    '',
  ];
  sections.forEach((s, i) => {
    parts.push(`## ${i + 1}. ${s.title}`, '', s.body, '');
  });
  return parts.join('\n');
}

const dir = resolve(ROOT, 'reviews');
mkdirSync(dir, { recursive: true });

const full = buildBody(false);
const fullPath = resolve(dir, `v${version}-${head}.md`);
writeFileSync(fullPath, full, 'utf8');

// 一个版本只留最新一份包，别让 hash 不同的中间产物堆在 reviews/ 里。
//
// 但**新包覆盖变小时不能删旧包** —— 这出过一次事：重出包时 --since 写错（把功能提交
// 排除在区间外），新包只剩样稿和报告，旧包里那些源码 diff 被一并删掉，审查证据净丢失。
// 所以先比「源码 diff 章节数」：新包不覆盖源码就保留旧的，并明确提示。
const srcDiffCount = (text) => (text.match(/^### [AMD] `[^`]+\.(?:js|mjs|json)`/gm) ?? []).length;
const newCount = srcDiffCount(full);
for (const f of readdirSync(dir)) {
  if (!f.startsWith(`v${version}-`) || !/(\.[a-z]+)?\.md$/.test(f)) continue;
  if (f === `v${version}-${head}.md` || f === `v${version}-${head}.compact.md`) continue;
  const oldPath = resolve(dir, f);
  const oldCount = srcDiffCount(readFileSync(oldPath, 'utf8'));
  if (oldCount > newCount) {
    console.warn(`⚠ 保留 ${f}：它含 ${oldCount} 个源码 diff 章节，新包只有 ${newCount} 个`);
    console.warn('   新包可能把功能提交排除在区间外了，检查 --since。');
    continue;
  }
  unlinkSync(oldPath);
}

const report = [`${fullPath}  ${full.length} bytes`];
if (full.length > 20000) {
  const compact = buildBody(true);
  const compactPath = resolve(dir, `v${version}-${head}.compact.md`);
  writeFileSync(compactPath, compact, 'utf8');
  report.push(`${compactPath}  ${compact.length} bytes（给粘贴用）`);
}
console.log(report.join('\n'));
