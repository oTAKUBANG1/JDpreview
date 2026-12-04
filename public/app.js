const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => [...document.querySelectorAll(sel)];

import { fileToText } from './importers.js';
import { applyRuntime } from './runtime.js';

let current = null;
// 逐条决定：term/order 里存 'reject' 表示拒绝，缺省即采纳；overrides 存用户手改的整行文本
let decisions = { term: {}, order: {}, phrase: {}, overrides: {} };
let viewing = null; // 正在查看的已保存版本（只读）
let composeTimer = null;
let versionCache = []; // 版本列表缓存：对比面板的下拉要用
let diffState = null; // 当前对比：{ id, against }

const esc = (s) =>
  String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

function tab(id) {
  $$('.tab').forEach((b) => b.classList.toggle('active', b.dataset.tab === id));
  $$('.tab-panel').forEach((p) => p.classList.toggle('active', p.id === id));
}

function showError(message) {
  const el = $('#error');
  el.textContent = message;
  el.hidden = false;
}

function clearError() {
  $('#error').hidden = true;
}

function setBusy(busy, text = '') {
  $('#run').disabled = busy;
  const status = $('#status');
  status.hidden = !busy;
  status.textContent = text;
}

async function run() {
  clearError();
  const jd = $('#jd').value;
  const resume = $('#resume').value;
  if (!jd.trim()) return showError('请先填写目标岗位 JD。');
  if (!resume.trim()) return showError('请再填写简历原文。');
  setBusy(true, '解析 JD、找证据、跑闸门…');
  try {
    const res = await fetch('/api/analyze', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        jd_text: jd,
        resume_text: resume,
        target_role: $('#role').value,
        strictness: $('#strictness').value,
        max_round: Number($('#maxRound').value) || 3,
        save_jd: $('#saveJd')?.checked !== false,
      }),
    });
    const data = await res.json();
    if (!data.ok) {
      $('#result').hidden = true;
      showError(data.error || '分析失败');
      return;
    }
    current = data;
    render(data);
    // 分析成功 = 交接的数据已经用上了，这时候才清，刷新前一直留着
    clearHandoff();
    saveDraft('jd');
    saveDraft('resume');
  } catch (err) {
    showError(`请求失败：${err.message}`);
  } finally {
    setBusy(false);
  }
}

function scoreCard(name, value, extra = '', veto = false) {
  const v = Math.max(0, Math.min(100, Number(value) || 0));
  return `<div class="score-card ${veto ? 'veto' : ''}">
    <div class="name">${esc(name)}</div>
    <div class="value">${v}</div>
    <div class="bar"><i style="width:${v}%"></i></div>
    ${extra ? `<div class="sub">${esc(extra)}</div>` : ''}
  </div>`;
}

function renderScores(score, cov = {}) {
  $('#scores').innerHTML = [
    scoreCard('事实一致率', score.fact_consistency, '一票否决 · 权重 0.4', true),
    scoreCard('JD 对齐度', score.jd_coverage, `按权重 ${cov.must_weight_addressed ?? 0}/${cov.must_weight_total ?? 0} · 权重 0.4`),
    scoreCard('量化程度', score.quantification, '权重 0.2'),
    scoreCard('综合', score.overall, '三项加权'),
  ].join('');
}

function render(data) {
  const { score, conclusion, gate_json: gate, rewrite_json: rw, jd_json: jd, impact, meta } = data;
  $('#result').hidden = false;

  const kind = conclusion === '可投递' ? 'good' : conclusion === '不建议投递' ? 'bad' : 'warn';
  $('#verdict').className = `verdict ${kind}`;
  $('#verdict').textContent = conclusion;

  const mustMissing = (rw.missing_items || []).filter((m) => m.priority === 'must').length;
  const hardFailed = data.hard_gate?.failed;
  const notes = [];
  if (hardFailed) {
    const first = (data.hard_gate.items || []).find((i) => i.status === 'fail');
    notes.push(`硬门槛不满足${first?.note ? `：${first.note}` : ''}`);
  }
  if (score.fact_consistency < 100) notes.push('事实一致率未达 100，存在无依据改动（已回退或需人工确认）');
  if (mustMissing) notes.push(`${mustMissing} 项 must 级要求在简历里找不到依据，先补再投`);
  if (!notes.length) notes.push('未发现无依据改动；相关证据已按 JD 权重前置，可按需调整措辞');
  if (!meta.converged) notes.push(`校验 ${meta.rounds} 轮未收敛，已强制结束`);
  $('#verdict-note').textContent = notes.join('；');

  const cov = rw.coverage_self_check || {};
  renderScores(score, cov);

  renderHardGate(data.hard_gate);
  renderMatrix(data.matrix);

  decisions = { term: {}, order: {}, phrase: {}, overrides: {} };
  viewing = null;
  renderRewritten(rw.rewritten_resume);
  $('#versionLabel').value = '';
  $('#impact').textContent = `关键证据前置：前 3 条命中 ${impact.evidence_rank_before} → ${impact.evidence_rank_after}；共 ${impact.changes} 处改动`;
  $('#composeNote').hidden = true;
  $('#delJd').hidden = !data.jd_id;

  renderSuggestions(rw);
  renderMissing(rw, data.advice);
  renderGate(gate, meta);
  renderJd(jd);
  const hash = location.hash.replace('#', '');
  if (hash && document.getElementById(hash)) tab(hash);
}

function renderHardGate(hard) {
  const el = $('#hardgate');
  const items = hard?.items || [];
  if (!items.length) {
    el.hidden = true;
    return;
  }
  el.hidden = false;
  const chip = (status) =>
    status === 'pass'
      ? '<span class="chip explicit">满足</span>'
      : status === 'fail'
        ? '<span class="chip fatal">不满足</span>'
        : '<span class="chip major">待确认</span>';
  el.innerHTML = `<h3>硬门槛比对（学历 / 年限）</h3>${items
    .map(
      (i) => `<div class="row">${chip(i.status)}<span class="text">${esc(i.kind || '门槛')}：${esc(i.text)}</span><span class="note">${esc(i.actual || '')}${i.note ? ` · ${esc(i.note)}` : ''}</span></div>`,
    )
    .join('')}`;
}

function renderRewritten(text) {
  const lines = String(text || '').split('\n');
  $('#rewritten').innerHTML =
    lines
      .map((line) => (line.startsWith('## ') ? `<span class="sec">${esc(line.slice(3))}</span>` : esc(line)))
      .join('\n') || '<span class="empty">（空）</span>';
}

function suggestionsOf() {
  return current?.rewrite_json?.suggestions ?? [];
}

function isRejected(s) {
  if (s.kind === 'order') return decisions.order[s.section_id] === 'reject';
  // 句式整理默认**不采纳**（要逐条点），所以「没写 accept」就是未采纳
  if (s.kind === 'phrase') return decisions.phrase[s.line_id] !== 'accept';
  return decisions.term[s.change_id] === 'reject';
}

function suggestionStats() {
  const all = suggestionsOf();
  const rejected = all.filter(isRejected).length;
  const edited = Object.keys(decisions.overrides).length;
  return { total: all.length, accepted: all.length - rejected, rejected, edited };
}

function renderSuggestions(rw) {
  const all = rw.suggestions ?? [];
  $('#sugbar').hidden = !all.length;
  if (!all.length) {
    $('#ledger').innerHTML = `<p class="empty">本次没有可逐条确认的文字改动${rw.rewritten_resume ? '（strict 模式只重排、不改字，或者没有命中可替换的术语）' : ''}。</p>`;
    return;
  }
  $('#ledger').innerHTML = all.map(cardFor).join('');
  syncSuggestions();
}

function cardFor(s) {
  const rejected = isRejected(s);
  if (s.kind === 'order') {
    return `<div class="sug ${rejected ? 'rejected' : ''}" data-sug="${esc(s.id)}">
      <div class="sug-head">
        <span class="chip order">排序</span>
        <b>${esc(s.section)}</b>
        <span class="hint">${esc(s.reason)}</span>
        <div class="seg" data-kind="order" data-key="${esc(s.section_id)}">
          <button data-decide="accept">采纳</button><button data-decide="reject">拒绝</button>
        </div>
      </div>
      <ul class="moves">${s.moves.map((m) => `<li>前移 ${m.delta} 位 · ${esc(m.text)}</li>`).join('')}</ul>
    </div>`;
  }
  if (s.kind === 'phrase') {
    // 只删不增的句式整理：只给「采纳/不采纳」，不给输入框（想改字请用术语卡的手改或直接手改行）
    return `<div class="sug ${rejected ? 'rejected' : ''}" data-sug="${esc(s.id)}">
      <div class="sug-head">
        <span class="chip phrase">句式</span>
        <span class="hint">省 ${s.saved} 字${s.removed?.length ? ` · 删了「${esc(s.removed.map((r) => r.text).join('、'))}」` : ''}</span>
        <div class="seg" data-kind="phrase" data-key="${esc(s.line_id)}">
          <button data-decide="accept">采纳</button><button data-decide="reject">不采纳</button>
        </div>
      </div>
      <div class="sug-body">
        <div class="sug-before" title="当前文本">${esc(s.before)}</div>
        <div class="sug-after">${esc(s.after)}</div>
      </div>
      <div class="sug-meta">${esc(s.reason)}${s.term_change_id ? ' · 与术语对齐合并为一条账（不重复记）' : ''}</div>
    </div>`;
  }

  const override = decisions.overrides[s.line_id];
  const shown = typeof override === 'string' ? override : s.after;
  return `<div class="sug ${rejected ? 'rejected' : ''}" data-sug="${esc(s.id)}">
    <div class="sug-head">
      <span class="chip term">术语</span>
      <span class="sug-jd">JD 依据：${esc(s.jd_anchor.jd_quote || s.jd_anchor.competency_name || '—')}</span>
      <div class="seg" data-kind="term" data-key="${esc(s.change_id)}">
        <button data-decide="accept">采纳</button><button data-decide="reject">拒绝</button>
      </div>
    </div>
    <div class="sug-body">
      <div class="sug-before" title="简历原文">${esc(s.before)}</div>
      <input class="sug-edit" data-line="${esc(s.line_id)}" data-after="${esc(s.after)}"
             value="${esc(shown)}" ${rejected ? 'disabled' : ''} aria-label="改写后文本" />
    </div>
    <div class="sug-meta">原文依据：${esc(s.source_quote)} · ${esc(s.reason)}</div>
  </div>`;
}

// 只改选中态，不重绘整个列表 —— 否则输入框会丢焦点
function syncSuggestions() {
  for (const seg of $$('.seg[data-kind]')) {
    const { kind, key } = seg.dataset;
    const rejected =
      kind === 'order'
        ? decisions.order[key] === 'reject'
        : kind === 'phrase'
          ? decisions.phrase[key] !== 'accept'
          : decisions.term[key] === 'reject';
    for (const btn of seg.querySelectorAll('[data-decide]')) {
      const isRejectBtn = btn.dataset.decide === 'reject';
      // 句式卡的第二颗按钮叫「不采纳」，语义同「拒绝」
      const on = isRejectBtn ? rejected : !rejected;
      btn.classList.toggle('on', on);
    }
  }
  for (const card of $$('.sug')) {
    const id = card.dataset.sug;
    const sug = suggestionsOf().find((s) => s.id === id);
    if (!sug) continue;
    card.classList.toggle('rejected', isRejected(sug));
    const input = card.querySelector('.sug-edit');
    if (input) input.disabled = isRejected(sug);
  }
  const st = suggestionStats();
  $('#sugStats').textContent = `共 ${st.total} 条 · 采纳 ${st.accepted} · 未采纳 ${st.rejected}${st.edited ? ` · 手改 ${st.edited}` : ''}`;
}

function renderLedgerTable(ledger) {
  const rows = (ledger || []).filter((e) => e.source_type !== 'missing');
  if (!rows.length) {
    $('#ledger').innerHTML = '<p class="empty">这个版本没有文字层面的改动。</p>';
    return;
  }
  $('#ledger').innerHTML = `<table>
    <thead><tr><th>编号</th><th>类型</th><th>原文 → 改写</th><th>事实依据</th></tr></thead>
    <tbody>${rows
      .map(
        (e) => `<tr>
          <td class="mono">${esc(e.change_id)}</td>
          <td><span class="chip ${esc(e.change_type || 'explicit')}">${esc(
            e.change_type === 'term'
              ? '术语'
              : e.change_type === 'order'
                ? '排序'
                : e.change_type === 'phrase'
                  ? '句式'
                  : '手改',
          )}</span></td>
          <td>${e.change_type === 'order' ? `<span class="hint">${esc(e.reason)}</span>` : `${esc(e.before)}<br><span class="hint">↓</span><br>${esc(e.after)}`}</td>
          <td class="hint">${esc(e.source_quote || '—')}</td>
        </tr>`,
      )
      .join('')}</tbody></table>`;
}

function renderMissing(rw, advice) {
  const items = rw.missing_items || [];
  if (!items.length) {
    $('#missing').innerHTML = '<p class="empty">JD 里的能力项都在简历里找到依据了。</p>';
  } else {
    // 两种「待补」性质完全不同，必须分开排、分开标：
    // 完全无相关经历 = 真缺口（先补经历）；有经历但缺少量化 = 补个数字就行。
    const sorted = [...items].sort((a, b) => {
      const rank = (m) => (m.resume_status === '完全无相关经历' ? 0 : 10) + (m.priority === 'must' ? 0 : 1);
      return rank(a) - rank(b);
    });
    $('#missing').innerHTML = `<table>
      <thead><tr><th>#</th><th>JD 要求</th><th>简历现状</th><th>优先级</th></tr></thead>
      <tbody>${sorted
        .map((m, i) => {
          const noEvidence = m.resume_status === '完全无相关经历';
          return `<tr>
            <td class="mono">${i + 1}</td>
            <td>${esc(m.jd_requirement || m.competency_name)}<br><span class="hint">${esc(m.competency_name || '')} · ${esc(m.competency_id || '')}</span></td>
            <td><span class="chip ${noEvidence ? 'missing' : 'inferred'}">${noEvidence ? '无依据' : '缺量化'}</span> ${esc(m.resume_status)}</td>
            <td><span class="chip ${m.priority === 'must' ? 'must' : ''}">${esc(m.priority)}</span></td>
          </tr>`;
        })
        .join('')}</tbody></table>`;
  }

  const adviceItems = advice?.items ?? [];
  const niceItems = advice?.nice ?? [];
  const adviceHtml = adviceItems.length
    ? `<div class="advice-block"><h3 class="hint">改进方向（针对缺口，不是让你编）</h3>${adviceItems
        .map(
          (a) => `<div class="advice">
            <div class="advice-head">${esc(a.competency_name)}<span class="chip ${a.priority === 'must' ? 'must' : ''}">${esc(a.priority)} · ${esc(a.resume_status)}</span></div>
            <ul>${a.tips.map((t) => `<li>${esc(t)}</li>`).join('')}</ul>
          </div>`,
        )
        .join('')}</div>`
    : '';
  const niceHtml = niceItems.length
    ? `<div class="advice-block"><h3 class="hint">加分项（不是硬缺口，别硬凑）</h3>${niceItems
        .map((n) => `<div class="advice"><div class="advice-head">${esc(n.text)}</div><ul><li>${esc(n.tip)}</li></ul></div>`)
        .join('')}</div>`
    : '';
  $('#missing').insertAdjacentHTML('beforeend', adviceHtml + niceHtml);

  const qs = rw.questions_for_user || [];
  $('#questions').innerHTML = qs.length
    ? `<h3 class="hint" style="margin:0 0 8px">待确认问题</h3>${qs.map((q) => `<div class="question">${esc(q)}</div>`).join('')}`
    : '';
  $('#questions').dataset.copy = qs.join('\n');

  const irrelevant = rw.irrelevant_lines || [];
  $('#irrelevant').innerHTML = irrelevant.length
    ? `<h3>与目标 JD 无关、建议压缩的条目</h3><ul>${irrelevant.map((l) => `<li>${esc(l.text)} <span class="hint">（${esc(l.section)}）</span></li>`).join('')}</ul>`
    : '';
}

function renderGate(gate, meta) {
  const v = gate.violations || [];
  $('#gate-summary').textContent = `${gate.verdict} · 通过 ${gate.passed_claims_count}/${gate.total_claims_count} 条断言 · ${meta.rounds} 轮`;
  const violationRows = v.length
    ? `<table><thead><tr><th>校验</th><th>类型</th><th>严重度</th><th>问题片段</th><th>修订指令</th></tr></thead><tbody>${v
        .map(
          (x) => `<tr>
            <td class="mono">${esc(x.check)}</td>
            <td>${esc(x.type)}</td>
            <td><span class="chip ${esc(x.severity)}">${esc(x.severity)}</span></td>
            <td class="hint">${esc(x.quote_in_rewrite || '—')}</td>
            <td class="hint">${esc(x.fix_instruction || '')}</td>
          </tr>`,
        )
        .join('')}</tbody></table>`
    : '<p class="empty">五道校验全部通过，没有发现无依据、升格、数字或贴标签问题。</p>';

  const gaps = (gate.coverage_gaps || []).length
    ? `<div class="block"><h3>覆盖缺口</h3><ul>${gate.coverage_gaps.map((g) => `<li>${esc(g.note)}</li>`).join('')}</ul></div>`
    : '';

  const trace = (meta.trace || [])
    .map((t) => `<span class="chip">轮 ${t.round} · ${esc(t.verdict)} · ${t.violations} 条</span>`)
    .join(' ');

  $('#gate').innerHTML = `
    <div class="kv" style="margin-bottom:14px">
      <dt>最终判定</dt><dd>${esc(gate.verdict)}</dd>
      <dt>一句话结论</dt><dd>${esc(gate.summary)}</dd>
      <dt>断言</dt><dd>${gate.passed_claims_count} / ${gate.total_claims_count}</dd>
      <dt>回环轨迹</dt><dd>${trace || '—'}</dd>
    </div>
    ${violationRows}${gaps}`;
}

function renderJd(jd) {
  const role = jd.role_summary || {};
  const core = jd.core_competencies || [];
  const hard = jd.hard_requirements || [];
  const nice = jd.nice_to_have || [];
  const kws = jd.keyword_bank?.must || [];
  const notes = jd.jd_quality_notes || [];

  const coreRows = core.length
    ? `<table><thead><tr><th>编号</th><th>能力项</th><th>权重</th><th>级别</th><th>JD 原文</th></tr></thead><tbody>${core
        .map(
          (c) => `<tr><td class="mono">${esc(c.id)}</td><td>${esc(c.name)}</td><td class="mono">${c.weight}</td><td><span class="chip ${c.level === 'must' ? 'must' : ''}">${esc(c.level)}</span></td><td class="hint">${esc(c.jd_quote)}</td></tr>`,
        )
        .join('')}</tbody></table>`
    : '<p class="empty">没有解析出核心能力项。</p>';

  $('#jdout').innerHTML = `
    <div class="kv" style="margin-bottom:14px">
      <dt>岗位</dt><dd>${esc(role.title || '未识别')}${role.level ? ` · ${esc(role.level)}` : ''}</dd>
      <dt>关键词库</dt><dd class="inline-list">${kws.map((k) => `<span class="chip must">${esc(k)}</span>`).join('') || '—'}</dd>
      <dt>硬性门槛</dt><dd>${hard.length ? hard.map((h) => esc(h.text)).join('<br>') : '未识别到'}</dd>
      <dt>加分项</dt><dd>${nice.length ? nice.map((n) => esc(n.text)).join('<br>') : '未识别到'}</dd>
      <dt>JD 质量提示</dt><dd>${notes.length ? notes.map((n) => esc(n)).join('<br>') : '无'}</dd>
    </div>
    ${coreRows}`;
}

// —— 文件 / 链接导入 ——
function setImportStatus(field, text, kind = '') {
  const el = document.querySelector(`[data-status="${field}"]`);
  if (!el) return;
  el.textContent = text;
  el.className = `import-status ${kind}`;
}

async function importFile(field, source) {
  const file = source instanceof File ? source : source.files?.[0];
  if (!(source instanceof File)) source.value = '';
  if (!file) return;
  const box = document.getElementById(field);
  if (file.size > 20 * 1024 * 1024) {
    setImportStatus(field, '文件超过 20MB，请压缩后再试', 'err');
    return;
  }
  if (box.value.trim() && !confirm('导入会覆盖当前输入框里的内容，继续？')) return;

  setImportStatus(field, '正在解析文件…', 'working');
  try {
    // structured: true —— 保留 Word 的标题层级（## 工作经历 这种）。
    // 简历解析不按标题分节（profile.js 里没有分节逻辑），加 ## 不影响分析结果，
    // 但能让「导入 → 导出」这一圈不丢结构（导出层认 ## 就是 Heading1）。
    const result = await fileToText(
      file,
      (pct, status) => {
        if (pct != null) setImportStatus(field, `识别中 ${pct}%`, 'working');
        else if (status) setImportStatus(field, '正在准备识别引擎…', 'working');
      },
      { structured: true },
    );
    box.value = result.text;
    saveDraft(field);
    const hint = result.kind === '图片 OCR' ? '（OCR 结果请先核对再分析）' : '';
    // 真实 PDF 常把汉字映射成部首区的同形字符，看着一样、匹配却全失配；这里如实报出来
    const normHint = result.fixed ? ` · 已还原 ${result.fixed} 个异形字` : '';
    const leftHint = result.remaining?.length
      ? ` · 还有 ${result.remaining.join('')} 认不出，请人工核对`
      : '';
    setImportStatus(field, `已从 ${file.name} 提取 ${result.text.length} 字${normHint}${leftHint}${hint}`, leftHint ? 'err' : 'ok');
    if (field === 'jd') schedulePreview();
  } catch (err) {
    if (err.message === 'SCANNED_PDF') {
      setImportStatus(field, '这份 PDF 是扫描件，没有文字层。请改用「截图识别」', 'err');
    } else {
      setImportStatus(field, err.message || '解析失败', 'err');
    }
  }
}

async function importUrl(field) {
  const input = document.querySelector(`[data-url="${field}"]`);
  const url = input?.value.trim();
  if (!url) {
    setImportStatus(field, '先粘贴一个网页链接', 'err');
    return;
  }
  setImportStatus(field, '正在抓取页面…', 'working');
  try {
    const res = await fetch('/api/fetch-url', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ url }),
    });
    const data = await res.json();
    if (!data.ok) throw new Error(data.error || '抓取失败');
    document.getElementById(field).value = data.text;
    setImportStatus(
      field,
      `已抓取${data.title ? `《${data.title}》` : '页面'}，提取 ${data.text.length} 字${data.truncated ? '（内容过长已截断）' : ''}`,
      'ok',
    );
    if (field === 'jd') schedulePreview();
  } catch (err) {
    setImportStatus(field, err.message || '抓取失败', 'err');
  }
}

document.addEventListener('change', (e) => {
  const el = e.target;
  if (el.dataset?.file) importFile(el.dataset.file, el);
  if (el.dataset?.image) importFile(el.dataset.image, el);
});

// 截图直接 Ctrl+V 粘进 JD 框
$('#jd').addEventListener('paste', (e) => {
  const imageItem = [...(e.clipboardData?.items ?? [])].find((i) => i.type.startsWith('image/'));
  if (!imageItem) return;
  e.preventDefault();
  const file = imageItem.getAsFile();
  if (file) importFile('jd', file);
});

// 也可以把图片/文件拖进 JD 框
$('#jd').addEventListener('dragover', (e) => e.preventDefault());
$('#jd').addEventListener('drop', (e) => {
  const file = [...(e.dataTransfer?.files ?? [])][0];
  if (!file) return;
  e.preventDefault();
  importFile('jd', file);
});

document.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-urlgo]');
  if (btn) importUrl(btn.dataset.urlgo);
});

// —— 格式体检 ——
let previewCache = [];
let previewTimer = null;

async function runPreview() {
  const text = $('#jd').value;
  if (!text.trim()) return;
  try {
    const res = await fetch('/api/preview', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jd_text: text }),
    });
    const data = await res.json();
    if (!data.ok) return;
    renderPreview(data);
  } catch {
    // 体检失败不影响主流程
  }
}

function schedulePreview() {
  clearTimeout(previewTimer);
  previewTimer = setTimeout(runPreview, 600);
}

function renderPreview(data) {
  const panel = $('#preview-panel');
  panel.hidden = false;
  $('#previewNote').textContent = data.note;
  previewCache = data.items;
  $('#previewBody').innerHTML = data.items
    .map(
      (it) => `<div class="preview-card">
        <h3>${data.multi ? `#${it.index + 1} ` : ''}${esc(it.title)}</h3>
        <div class="meta">${it.chars} 字 · 能力项 ${it.core_count} · 硬门槛 ${it.hard_count}${it.nice_count ? ` · 加分项 ${it.nice_count}` : ''}</div>
        ${it.must.length ? `<div class="chips">${it.must.map((m) => `<span class="chip must">${esc(m)}</span>`).join('')}</div>` : ''}
        ${it.warnings.length ? `<ul class="warns">${it.warnings.map((w) => `<li>${esc(w)}</li>`).join('')}</ul>` : '<div class="meta">格式看起来没问题</div>'}
        <button class="ghost small" data-preview-index="${it.index}">${data.multi ? '分析这个岗位' : '就按这个分析'}</button>
      </div>`,
    )
    .join('');
}

document.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-preview-index]');
  if (!btn) return;
  const item = previewCache[Number(btn.dataset.previewIndex)];
  if (!item) return;
  $('#jd').value = item.text;
  run();
});

$('#jd').addEventListener('paste', () => setTimeout(schedulePreview, 50));

// —— 用户档案 ——
const PROFILE_KEY = 'jdpreview_profile_v1';

async function buildMyProfile() {
  clearError();
  const resume = $('#resume').value;
  if (!resume.trim()) return showError('先在简历框里放一份简历，才能生成档案。');
  const btn = $('#profileBtn');
  btn.disabled = true;
  $('#profileNote').textContent = '正在提取档案…';
  try {
    const res = await fetch('/api/profile', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ resume_text: resume }),
    });
    const data = await res.json();
    if (!data.ok) throw new Error(data.error || '档案生成失败');
    localStorage.setItem(PROFILE_KEY, JSON.stringify(data.profile));
    renderProfile(data.profile);
  } catch (err) {
    showError(err.message || '档案生成失败');
  } finally {
    btn.disabled = false;
  }
}

function renderProfile(profile) {
  const panel = $('#profile-panel');
  panel.hidden = false;
  $('#profileNote').textContent = profile.note || '';
  const b = profile.basics ?? {};
  const skills = profile.skills ?? [];
  const highlights = profile.highlights ?? [];
  $('#profileBody').innerHTML = `
    <div class="profile-kv">
      <span class="chip">学历：${esc(b.degree ?? '未识别')}</span>
      <span class="chip">工作年限：约 ${esc(String(b.years_experience ?? 0))} 年</span>
      <span class="chip">能力项：${skills.length}</span>
      <span class="chip">量化亮点：${highlights.length}</span>
    </div>
    <div class="profile-skills">${skills
      .map((s) => `<span class="profile-skill"><b>${esc(s.name)}</b><span class="n">×${s.evidence_count}</span>${s.quantified ? '<span class="chip explicit" style="padding:0 5px">有数字</span>' : ''}</span>`)
      .join('') || '<span class="empty">简历里没识别出可归类的技能</span>'}</div>
    ${highlights.length ? `<ul class="profile-highlights">${highlights.map((h) => `<li>${esc(h.text)}</li>`).join('')}</ul>` : ''}`;
}

function renderMatrix(matrix) {
  const rows = matrix || [];
  if (!rows.length) {
    $('#matrix').innerHTML = '<p class="empty">没有能力项可匹配。</p>';
    return;
  }
  const label = { evidence: '强证据', weak: '弱证据', gap: '缺口' };
  $('#matrix').innerHTML = `<table>
    <thead><tr><th>#</th><th>能力项</th><th>权重</th><th>级别</th><th>状态</th><th>证据</th></tr></thead>
    <tbody>${rows
      .map(
        (m) => `<tr>
          <td class="mono">${esc(m.competency_id)}</td>
          <td>${esc(m.name)}</td>
          <td class="mono">${m.weight}</td>
          <td><span class="chip ${m.level === 'must' ? 'must' : ''}">${esc(m.level)}</span></td>
          <td><span class="chip ${m.status === 'gap' ? 'major' : m.status === 'evidence' ? 'explicit' : ''}">${label[m.status] ?? esc(m.status)}</span></td>
          <td class="hint">${m.evidence.length ? esc(m.evidence[0]) : '简历里没找到'}</td>
        </tr>`,
      )
      .join('')}</tbody></table>`;
}

// —— 岗位推荐 ——
const recCache = new Map();

async function recommend() {
  clearError();
  const resume = $('#resume').value;
  if (!resume.trim()) return showError('先填简历，才能匹配岗位池里的岗位。');
  const btn = $('#recBtn');
  btn.disabled = true;
  const panel = $('#recommend-panel');
  panel.hidden = false;
  $('#recNote').textContent = '正在匹配岗位池…';
  $('#recList').innerHTML = '';
  try {
    const res = await fetch('/api/recommend', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ resume_text: resume, limit: 3 }),
    });
    const data = await res.json();
    if (!data.ok) throw new Error(data.error || '推荐失败');
    renderRecommend(data);
  } catch (err) {
    panel.hidden = true;
    showError(err.message || '推荐失败');
  } finally {
    btn.disabled = false;
  }
}

function renderRecommend(data) {
  recCache.clear();
  for (const item of data.items) recCache.set(Number(item.id), item);
  $('#recNote').textContent = [
    data.note,
    `岗位池 ${data.pool_size} 条`,
    data.hard_failed ? `已排除 ${data.hard_failed} 个门槛不符` : '',
  ]
    .filter(Boolean)
    .join(' · ');

  const list = $('#recList');
  if (!data.items.length) {
    list.innerHTML = '<p class="empty">池子里还没有够格的岗位。先分析几份 JD，它们会自动进池。</p>';
    return;
  }
  list.innerHTML = data.items
    .map(
      (it) => `<div class="rec-card">
        <div class="match">${it.match}<small>% 匹配</small></div>
        <h3>${esc(it.title)}</h3>
        <div class="meta">${it.company ? `${esc(it.company)} · ` : ''}${it.freshness_days === 0 ? '今天还在' : `${it.freshness_days} 天前出现`} · 被贴 ${it.paste_count} 次</div>
        <div class="why">命中核心 ${it.must_hit}/${it.must_total} 项${it.matched.length ? `：${it.matched.map(esc).join('、')}` : ''}</div>
        ${it.gaps.length ? `<div class="chips">${it.gaps.map((g) => `<span class="chip major">缺 ${esc(g)}</span>`).join('')}</div>` : ''}
        <button class="ghost small" data-use-jd="${it.id}">用这份简历分析</button>
      </div>`,
    )
    .join('');
}

document.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-use-jd]');
  if (!btn) return;
  const item = recCache.get(Number(btn.dataset.useJd));
  if (!item) return;
  $('#jd').value = item.text;
  $('#resume').scrollIntoView({ block: 'start', behavior: 'smooth' });
  run();
});

// —— 逐条采纳：每次改动都回服务端重拼 + 重跑闸门 ——
function currentText() {
  return viewing ? viewing.text : current?.rewrite_json?.rewritten_resume ?? '';
}

function currentTitle() {
  if (viewing) return viewing.label;
  const role = current?.jd_json?.role_summary?.title ?? '';
  return role ? `${role} · 对齐版简历` : '对齐版简历';
}

function note(text, kind = '') {
  const el = $('#composeNote');
  el.hidden = !text;
  el.textContent = text;
  el.className = `compose-note ${kind}`;
}

async function recompose() {
  if (!current || viewing) return;
  const resumeText = $('#resume').value;
  if (!resumeText.trim()) return;
  try {
    const res = await fetch('/api/compose', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        resume_text: resumeText,
        jd_json: current.jd_json,
        rewrite_json: current.rewrite_json,
        decisions,
      }),
    });
    const data = await res.json();
    if (!data.ok) throw new Error(data.error || '重新生成失败');
    current.rewrite_json.rewritten_resume = data.rewritten_resume;
    current.rewrite_json.fact_ledger = data.fact_ledger;
    current.gate_json = data.gate_json;
    current.score = data.score;
    renderRewritten(data.rewritten_resume);
    renderScores(data.score, current.rewrite_json.coverage_self_check || {});
    renderGate(data.gate_json, { rounds: 0, trace: current.meta?.trace ?? [] });
    const fatals = (data.gate_json.violations || []).filter((v) => v.severity === 'fatal').length;
    note(
      `已按你的选择重新生成 · 闸门 ${data.gate_json.verdict} · 事实一致率 ${data.score.fact_consistency} · 断言 ${data.gate_json.passed_claims_count}/${data.gate_json.total_claims_count}${fatals ? ` · ${fatals} 处硬问题需处理` : ''}`,
      fatals ? 'bad' : data.gate_json.verdict === 'PASS' ? 'ok' : 'warn',
    );
  } catch (err) {
    note(err.message || '重新生成失败', 'bad');
  }
}

function scheduleCompose() {
  clearTimeout(composeTimer);
  composeTimer = setTimeout(recompose, 260);
}

// —— 版本库 ——
async function saveVersion() {
  if (viewing) return showError('当前在查看已保存版本，先重新分析再保存。');
  if (!current) return showError('还没有可保存的结果，请先分析。');
  const btn = $('#saveVersion');
  btn.disabled = true;
  try {
    const res = await fetch('/api/versions', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        label: $('#versionLabel').value.trim(),
        jd_id: current.jd_id ?? null,
        jd_title: current.jd_json?.role_summary?.title ?? '',
        strictness: $('#strictness').value,
        resume_text: $('#resume').value,
        rewritten_text: currentText(),
        decisions,
        gate: current.gate_json,
        ledger: current.rewrite_json.fact_ledger,
      }),
    });
    const data = await res.json();
    if (!data.ok) throw new Error(data.error || '保存失败');
    note(`已保存为版本「${data.label}」`, 'ok');
    loadVersions();
  } catch (err) {
    note(err.message || '保存失败', 'bad');
  } finally {
    btn.disabled = false;
  }
}

async function loadVersions() {
  try {
    const data = await (await fetch('/api/versions')).json();
    const panel = $('#versions-panel');
    panel.hidden = false;
    $('#versionsNote').textContent = `共 ${data.total} 个版本 · 存在本机 data/jdpool.sqlite`;
    versionCache = data.items || [];
    $('#versionList').innerHTML =
      (data.items || [])
        .map(
          (v) => `<div class="ver-row">
        <div class="ver-main">
          <b>${esc(v.label)}</b>
          <span class="hint">${esc(v.jd_title || '未关联岗位')} · ${esc(new Date(v.created_at).toLocaleString())} · ${v.chars} 字</span>
        </div>
        <div class="ver-actions">
          <button class="ghost small" data-view-version="${v.id}">查看</button>
          <button class="ghost small" data-diff-version="${v.id}">对比</button>
          <button class="ghost small" data-export-version="${v.id}">导出 DOCX</button>
          <button class="ghost small" data-print-version="${v.id}">打印 / PDF</button>
          <button class="ghost small danger" data-del-version="${v.id}">删除</button>
        </div>
      </div>`,
        )
        .join('') || '<p class="empty">还没有保存的版本。</p>';
    panel.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  } catch (err) {
    showError(`版本列表加载失败：${err.message}`);
  }
}

async function viewVersion(id) {
  try {
    const data = await (await fetch(`/api/versions/${id}`)).json();
    if (!data.ok) throw new Error(data.error || '版本不存在');
    const v = data.version;
    viewing = { id: v.id, label: v.label, text: v.rewritten_text, gate: v.gate, ledger: v.ledger };
    $('#result').hidden = false;
    renderRewritten(v.rewritten_text);
    $('#impact').textContent = `正在查看已保存版本「${v.label}」· ${new Date(v.created_at).toLocaleString()}（只读）`;
    $('#sugbar').hidden = true;
    renderLedgerTable(v.ledger);
    renderGate(v.gate || {}, { rounds: 0, trace: [] });
    note('这是已保存版本的只读视图。想继续改，就重新粘 JD + 简历分析一次。', 'warn');
    tab('resume-tab');
  } catch (err) {
    showError(err.message || '版本读取失败');
  }
}

async function deleteVersion(id) {
  if (!confirm('删除这个版本？删掉后本地数据库里就查不到了。')) return;
  try {
    const res = await fetch(`/api/versions/${id}`, { method: 'DELETE' });
    const data = await res.json();
    if (!data.ok) throw new Error(data.error || '删除失败');
    if (viewing?.id === id) viewing = null;
    note('版本已删除', 'ok');
    loadVersions();
  } catch (err) {
    showError(err.message || '删除失败');
  }
}

async function printVersion(id) {
  try {
    const data = await (await fetch(`/api/versions/${id}`)).json();
    if (!data.ok) throw new Error(data.error || '版本不存在');
    openPrint({ title: data.version.label, text: data.version.rewritten_text });
  } catch (err) {
    showError(err.message || '打印失败');
  }
}

// —— 版本差异对比（只读，不产生新文本） ——
async function diffVersion(id, against = 'raw') {
  try {
    const res = await fetch(`/api/versions/${id}/diff?against=${encodeURIComponent(against)}`);
    const data = await res.json();
    if (!data.ok) throw new Error(data.error || '对比失败');
    diffState = { id, against: String(against) };
    renderDiff(data);
  } catch (err) {
    showError(err.message || '对比失败');
  }
}

function ledgerTypeName(type) {
  return type === 'term'
    ? '术语'
    : type === 'order'
      ? '排序'
      : type === 'phrase'
        ? '句式'
        : type === 'manual'
          ? '手改'
          : '改动';
}

function renderDiff(d) {
  const panel = $('#diff-panel');
  panel.hidden = false;
  const others = versionCache.filter((v) => v.id !== d.id);
  const options = [
    `<option value="raw"${d.against === 'raw' ? ' selected' : ''}>原始简历</option>`,
    ...others.map(
      (v) =>
        `<option value="${v.id}"${String(d.against) === String(v.id) ? ' selected' : ''}>${esc(v.label)}</option>`,
    ),
  ].join('');

  const rows =
    d.ops
      .map((op) => {
        const before = op.op === 'add' ? '' : esc(op.before ?? op.text);
        const after = op.op === 'del' ? '' : esc(op.after ?? op.text);
        const chip = op.change_id
          ? `<button class="chip ${esc(op.change_type || 'term')}" data-goto="${esc(op.change_id)}" title="跳到下方这条账">${esc(op.change_id)}</button>`
          : '';
        return `<tr class="diff-row ${op.op}">
          <td class="diff-no">${op.before_line ?? ''}</td>
          <td class="diff-side">${before}</td>
          <td class="diff-no">${op.after_line ?? ''}</td>
          <td class="diff-side">${after}</td>
          <td class="diff-acc">${chip}</td>
        </tr>`;
      })
      .join('') || '<tr><td colspan="5" class="empty">两版内容完全一致。</td></tr>';

  const ledgerRows =
    (d.ledger || [])
      .map(
        (e) => `<tr id="diffchg-${esc(e.change_id)}">
          <td class="mono">${esc(e.change_id)}</td>
          <td><span class="chip ${esc(e.change_type || 'explicit')}">${esc(ledgerTypeName(e.change_type))}</span></td>
          <td>${
            e.change_type === 'order'
              ? `<span class="hint">${esc(e.reason)}</span>`
              : `${esc(e.before)}<br><span class="hint">↓</span><br>${esc(e.after)}`
          }</td>
        </tr>`,
      )
      .join('') || '<tr><td colspan="3" class="empty">这一版没有文字层面的改动。</td></tr>';

  const warn = d.orphan_changes
    ? `<p class="diff-warn">有 ${d.orphan_changes} 处变动找不到对应账目 —— 账目和稿子可能不一致，请人工核对这两行。</p>`
    : '';

  $('#diffBody').innerHTML = `
    <div class="diff-head">
      <span class="diff-pair"><b>${esc(d.before.label)}</b> → <b>${esc(d.after.label)}</b></span>
      <span class="hint">变动 ${d.stats.changed} · 新增 ${d.stats.added} · 删除 ${d.stats.removed} · 未变 ${d.stats.same}</span>
      <span class="diff-against">对比对象
        <select id="diffAgainst" data-diff-id="${d.id}">${options}</select>
      </span>
    </div>
    ${warn}
    <table class="diff-table">
      <thead><tr><th>原文行</th><th>${esc(d.before.label)}</th><th>新版行</th><th>${esc(d.after.label)}</th><th>来源账</th></tr></thead>
      <tbody>${rows}</tbody>
    </table>
    <h3 class="diff-sub">本版账目</h3>
    <table class="diff-ledger">
      <thead><tr><th>编号</th><th>类型</th><th>原文 → 改写</th></tr></thead>
      <tbody>${ledgerRows}</tbody>
    </table>`;
  panel.scrollIntoView({ block: 'start', behavior: 'smooth' });
}

// 点账目编号 → 滚到对比面板下方的账目行并闪一下
function gotoChange(changeId) {
  const row = document.getElementById(`diffchg-${changeId}`);
  if (!row) return;
  row.scrollIntoView({ block: 'center', behavior: 'smooth' });
  row.classList.remove('flash');
  void row.offsetWidth; // 强制重排，让动画能重复触发
  row.classList.add('flash');
}

// —— 导出 / 打印 ——
function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function exportDocx() {
  const text = currentText();
  if (!text.trim()) return showError('没有可导出的简历内容。');
  const title = currentTitle();
  try {
    // 先估页数：超了让用户自己决定，不拦着
    try {
      const check = await fetch('/api/check-docx', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ text, template: $('#docxTemplate')?.value ?? 'plain' }),
      }).then((r) => r.json());
      if (check?.ok && check.over > 0) {
        const go = confirm(
          `按当前模板估算约 ${check.pages} 页，超过常用的 ${check.limit} 页。\n\n仍然导出吗？（估算值，以 Word 实际排版为准）`,
        );
        if (!go) return;
      }
    } catch {
      /* 估算失败不影响导出 */
    }
    const res = await fetch('/api/export/docx', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text, title, template: $('#docxTemplate')?.value ?? 'plain' }),
    });
    if (!res.ok) throw new Error((await res.json()).error || '导出失败');
    downloadBlob(await res.blob(), `${title.replace(/[\\/:*?"<>|]/g, '_')}.docx`);
    note('DOCX 已开始下载（Word / WPS 可直接编辑）', 'ok');
  } catch (err) {
    note(err.message || '导出失败', 'bad');
  }
}

function openPrint({ title, text }) {
  try {
    sessionStorage.setItem('jdpreview:print', JSON.stringify({ doc: 'resume', title, text }));
  } catch {
    // 隐私模式下 sessionStorage 可能不可写，退回到网址参数
  }
  const win = window.open('/print.html?doc=resume', '_blank');
  if (!win) showError('浏览器拦截了打印窗口，请允许弹窗后重试。');
}

function printCurrent() {
  const text = currentText();
  if (!text.trim()) return showError('没有可打印的简历内容。');
  openPrint({ title: currentTitle(), text });
}

async function deleteCurrentJd() {
  const id = current?.jd_id;
  if (!id) return;
  if (!confirm('把这份 JD 从本机岗位池里删掉？已保存的简历版本不受影响。')) return;
  try {
    const res = await fetch(`/api/jds/${id}`, { method: 'DELETE' });
    const data = await res.json();
    if (!data.ok) throw new Error(data.error || '删除失败');
    current.jd_id = null;
    $('#delJd').hidden = true;
    note('这份 JD 已从岗位池删除', 'ok');
  } catch (err) {
    showError(err.message || '删除失败');
  }
}

// —— 事件 ——
$('#run').addEventListener('click', run);
$('#recBtn').addEventListener('click', recommend);
$('#previewBtn').addEventListener('click', runPreview);
$('#profileBtn').addEventListener('click', buildMyProfile);

// 档案存在本机，刷新后仍能看到
try {
  const saved = localStorage.getItem(PROFILE_KEY);
  if (saved) renderProfile(JSON.parse(saved));
} catch {
  // 忽略损坏的本地数据
}
$('#clear').addEventListener('click', () => {
  $('#jd').value = '';
  $('#resume').value = '';
  $('#result').hidden = true;
  clearDrafts(); // 清空要连草稿一起清，否则刷新一下又冒出来
});
$('#sample').addEventListener('click', () => {
  $('#jd').value = SAMPLE_CACHE.normal.jd;
  $('#resume').value = SAMPLE_CACHE.normal.resume;
});
$('#trap').addEventListener('click', () => {
  $('#jd').value = SAMPLE_CACHE.trap.jd;
  $('#resume').value = SAMPLE_CACHE.trap.resume;
});

let SAMPLE_CACHE = { normal: { jd: '', resume: '' }, trap: { jd: '', resume: '' } };
fetch('/api/samples')
  .then((r) => r.json())
  .then((d) => {
    SAMPLE_CACHE = d;
    // 演示模式：?demo=1 自动填示例并跑一次，方便截图和演示
    if (new URLSearchParams(location.search).has('demo')) {
      $('#jd').value = d.normal.jd;
      $('#resume').value = d.normal.resume;
      $('#strictness').value = 'balanced';
      run();
    }
  })
  .catch(() => {});

// —— 输入框草稿：粘了一整份简历再被刷新掉太疼，实时存本地 ——
// 只存这几个输入框，不存分析结果。清空按钮会连草稿一起清。
const DRAFT_MAP = {
  jd: 'jdpreview:draft:jd',
  resume: 'jdpreview:draft:resume',
};

function saveDraft(id) {
  const el = document.getElementById(id);
  if (!el || !DRAFT_MAP[id]) return;
  try {
    if (el.value.trim()) localStorage.setItem(DRAFT_MAP[id], el.value);
    else localStorage.removeItem(DRAFT_MAP[id]);
  } catch {
    /* 隐私模式下写不进去，忽略 */
  }
}

function restoreDrafts() {
  for (const [id, key] of Object.entries(DRAFT_MAP)) {
    const el = document.getElementById(id);
    if (!el || el.value.trim()) continue;
    try {
      const saved = localStorage.getItem(key);
      if (saved) el.value = saved;
    } catch {
      /* 忽略 */
    }
  }
}

function clearDrafts() {
  for (const key of Object.values(DRAFT_MAP)) {
    try {
      localStorage.removeItem(key);
    } catch {
      /* 忽略 */
    }
  }
}

for (const id of Object.keys(DRAFT_MAP)) {
  document.getElementById(id)?.addEventListener('input', () => saveDraft(id));
}

function clearHandoff() {
  try {
    sessionStorage.removeItem('jdpreview:handoff');
  } catch {
    /* 隐私模式下删不掉也不影响 */
  }
}

// —— 从 PDF 材料页或总览页带过来的东西 ——
// handoff：PDF 页提取并核对过的文字 → 直接填进简历框（不自动跑，先让人看一眼）
// 填完**不立刻删**：用户可能还要刷新、还要改，等真的分析成功了再删
// ?version=<id>：总览页点某条版本 → 直接打开那一版的只读视图
function applyHandoff() {
  let payload = null;
  try {
    payload = JSON.parse(sessionStorage.getItem('jdpreview:handoff') || 'null');
  } catch {
    payload = null;
  }
  if (payload?.to === 'resume' && payload.text) {
    const box = $('#resume');
    if (!box.value.trim() || box.value !== payload.text) box.value = payload.text;
    saveDraft('resume');
    note('已从 PDF 材料页带入核对过的文字，填在「原始简历」里。补上 JD 就能分析。', 'ok');
  }
  const versionId = new URLSearchParams(location.search).get('version');
  if (versionId) {
    viewVersion(Number(versionId)).then(() => loadVersions());
  }
}

applyRuntime();
restoreDrafts();
applyHandoff();

$$('.tab').forEach((b) => b.addEventListener('click', () => tab(b.dataset.tab)));

document.addEventListener('click', async (e) => {
  const btn = e.target.closest('[data-copy]');
  if (!btn || !current) return;
  const target = btn.dataset.copy;
  let text = '';
  if (target === '#rewritten') text = current.rewrite_json.rewritten_resume;
  if (target === '#questions') text = (current.rewrite_json.questions_for_user || []).join('\n');
  if (!text) return;
  try {
    await navigator.clipboard.writeText(text);
    const old = btn.textContent;
    btn.textContent = '已复制';
    setTimeout(() => (btn.textContent = old), 1200);
  } catch {
    showError('浏览器拒绝了剪贴板访问，请手动选中复制。');
  }
});

document.addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') run();
});

// —— 逐条采纳/拒绝 ——
document.addEventListener('click', (e) => {
  const decide = e.target.closest('.seg [data-decide]');
  if (decide) {
    const seg = decide.closest('.seg');
    const { kind, key } = seg.dataset;
    if (decide.dataset.decide === 'reject') {
      if (kind === 'phrase') {
        // 句式默认就没采纳，「不采纳」= 把 accept 去掉，回到默认
        delete decisions.phrase[key];
      } else {
        decisions[kind][key] = 'reject';
      }
      const card = decide.closest('.sug');
      const input = card?.querySelector('.sug-edit');
      if (input) {
        // 拒绝优先于手改：把覆盖清掉，输入框回到「建议值」但禁用
        delete decisions.overrides[input.dataset.line];
        input.value = input.dataset.after;
      }
    } else if (kind === 'phrase') {
      decisions.phrase[key] = 'accept';
    } else {
      delete decisions[kind][key];
    }
    syncSuggestions();
    recompose();
    return;
  }

  const bulk = e.target.closest('[data-bulk]');
  if (bulk) {
    const all = suggestionsOf();
    decisions = { term: {}, order: {}, phrase: {}, overrides: {} };
    if (bulk.dataset.bulk === 'reject') {
      for (const s of all) {
        if (s.kind === 'order') decisions.order[s.section_id] = 'reject';
        else if (s.kind === 'phrase') continue; // 默认就不采纳，不用写 reject
        else decisions.term[s.change_id] = 'reject';
      }
    } else {
      // 全部采纳：术语/排序缺省即采纳，句式需要显式写 accept
      for (const s of all) if (s.kind === 'phrase') decisions.phrase[s.line_id] = 'accept';
    }
    renderSuggestions(current.rewrite_json);
    recompose();
    return;
  }

  const view = e.target.closest('[data-view-version]');
  if (view) return viewVersion(Number(view.dataset.viewVersion));
  const exp = e.target.closest('[data-export-version]');
  if (exp) {
    window.location.href = `/api/versions/${Number(exp.dataset.exportVersion)}/docx`;
    return;
  }
  const pr = e.target.closest('[data-print-version]');
  if (pr) return printVersion(Number(pr.dataset.printVersion));
  const del = e.target.closest('[data-del-version]');
  if (del) return deleteVersion(Number(del.dataset.delVersion));
  const df = e.target.closest('[data-diff-version]');
  if (df) return diffVersion(Number(df.dataset.diffVersion));
  const jump = e.target.closest('[data-goto]');
  if (jump) return gotoChange(jump.dataset.goto);
});

document.addEventListener('change', (e) => {
  if (!e.target.matches('#diffAgainst')) return;
  diffVersion(Number(e.target.dataset.diffId), e.target.value);
});

document.addEventListener('input', (e) => {
  if (!e.target.matches('.sug-edit')) return;
  const line = e.target.dataset.line;
  const after = e.target.dataset.after;
  const value = e.target.value;
  if (!value.trim() || value.trim() === after.trim()) delete decisions.overrides[line];
  else decisions.overrides[line] = value;
  syncSuggestions();
  scheduleCompose();
});

$('#saveVersion').addEventListener('click', saveVersion);
$('#exportDocx').addEventListener('click', exportDocx);
$('#printPdf').addEventListener('click', printCurrent);
$('#showVersions').addEventListener('click', loadVersions);
$('#delJd').addEventListener('click', deleteCurrentJd);
