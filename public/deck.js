// PPT 工作流的页面脚本：材料 → 大纲（可编辑）→ 页面预览 → 质检 → PPTX。
// 和简历工作流共享导航与存储层，但引擎完全不共享（不读 resume_versions，简历也不读 decks）。

import { fileToText } from './importers.js';

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => [...document.querySelectorAll(sel)];

const esc = (s) =>
  String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

let deck = null; // 当前大纲（前端可编辑的真相）
let deckId = null; // 已保存的演示 id；为空表示还没存过
let checkTimer = null;
let lastCheck = null;

function showError(message) {
  const el = $('#deckError');
  el.textContent = message;
  el.hidden = false;
}

function clearError() {
  $('#deckError').hidden = true;
}

function setStatus(text) {
  const el = $('#deckStatus');
  el.hidden = !text;
  el.textContent = text ?? '';
}

function findPage(pageId) {
  for (const sec of deck?.sections ?? []) {
    const page = sec.pages.find((p) => p.id === pageId);
    if (page) return { sec, page };
  }
  return null;
}

function findSection(sectionId) {
  return deck?.sections.find((s) => s.id === sectionId) ?? null;
}

// —— 生成大纲 ——
async function generate() {
  clearError();
  const material = $('#deckMaterial').value;
  if (!material.trim()) {
    showError('先在材料框里放点东西。系统只从你给的材料里抽内容，没有材料就没有大纲。');
    return;
  }
  setStatus('正在按材料切分节与页…');
  try {
    const res = await fetch('/api/decks/outline', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ title: $('#deckTitle').value, material }),
    });
    const data = await res.json();
    if (!data.ok) throw new Error(data.error || '生成失败');
    deck = data.deck;
    deckId = null;
    lastCheck = data.check;
    renderAll();
    if (data.notes?.length) setStatus(data.notes.join('；'));
    else setStatus(`已生成 ${deck.total_pages} 页大纲 · 每页要点和标题都能直接改`);
  } catch (err) {
    showError(err.message || '生成失败');
    setStatus('');
  }
}

function renderAll() {
  if (!deck) return;
  $('#deckEditor').hidden = false;
  $('#deckPreviewPanel').hidden = false;
  $('#deckCheckPanel').hidden = false;
  $('#deckMeta').textContent = `${deck.total_pages} 页 · ${deck.sections.length} 节 · 材料 ${deck.source.chars} 字`;
  renderOutline();
  renderPreview();
  if (lastCheck) renderCheck(lastCheck);
  // 结构变了（加删页/节、改模板）也要重跑：不能拿旧结论糊弄
  scheduleCheck();
}

function renderOutline() {
  $('#deckOutline').innerHTML = deck.sections
    .map(
      (sec) => `<div class="deck-section" data-sec="${esc(sec.id)}">
      <div class="deck-sec-head">
        <input class="deck-input sec-title" data-field="section-title" data-sec="${esc(sec.id)}"
               value="${esc(sec.title)}" placeholder="这一节的标题" aria-label="节标题" />
        <span class="hint">${sec.pages.length} 页</span>
        <button class="ghost small" data-act="add-page" data-sec="${esc(sec.id)}">加一页</button>
        <button class="ghost small danger" data-act="del-section" data-sec="${esc(sec.id)}">删这节</button>
      </div>
      ${sec.pages
        .map(
          (page, pi) => `<div class="deck-page-card" data-page="${esc(page.id)}">
        <div class="deck-page-head">
          <span class="deck-page-no">${pi + 1}</span>
          <input class="deck-input page-title" data-field="page-title" data-page="${esc(page.id)}"
                 value="${esc(page.title)}" placeholder="这一页的标题" aria-label="页标题" />
          <span class="deck-actions">
            <button class="ghost small" data-act="up-page" data-page="${esc(page.id)}" title="上移">↑</button>
            <button class="ghost small" data-act="down-page" data-page="${esc(page.id)}" title="下移">↓</button>
            <button class="ghost small danger" data-act="del-page" data-page="${esc(page.id)}">删页</button>
          </span>
        </div>
        <ul class="deck-bullets">
          ${page.bullets
            .map(
              (b, bi) => `<li>
            <input class="deck-input" data-field="bullet" data-page="${esc(page.id)}" data-index="${bi}"
                   value="${esc(b)}" placeholder="要点" aria-label="要点" />
            <button class="ghost small danger" data-act="del-bullet" data-page="${esc(page.id)}" data-index="${bi}">×</button>
          </li>`,
            )
            .join('')}
        </ul>
        <button class="ghost small" data-act="add-bullet" data-page="${esc(page.id)}">+ 要点</button>
        ${
          page.source_lines?.length
            ? `<div class="deck-src">材料第 ${page.source_lines.join('、')} 行</div>`
            : ''
        }
      </div>`,
        )
        .join('')}
    </div>`,
    )
    .join('');
}

function renderPreview() {
  const tpl = $('#deckTemplate').value || deck.template;
  const aspect = $('#deckAspect').value || deck.aspect;
  $$('.deck-slide').forEach((n) => n.remove());
  const pages = [];
  for (const sec of deck.sections) for (const page of sec.pages) pages.push(page);
  $('#deckPreview').innerHTML = pages
    .map(
      (page, i) => `<div class="deck-slide ${tpl} ${aspect === '4:3' ? 'ratio-43' : ''}">
      <div class="deck-slide-bar"></div>
      <div class="deck-slide-body">
        <div class="deck-slide-title">${esc(page.title) || '<span class="empty">（无标题）</span>'}</div>
        <ul>${page.bullets.map((b) => `<li>${esc(b)}</li>`).join('')}</ul>
      </div>
      <div class="deck-slide-no">${i + 1}</div>
    </div>`,
    )
    .join('');
}

function renderCheck(check) {
  lastCheck = check;
  $('#deckCheckSummary').textContent = `${check.verdict} · ${check.pages} 页 / ${check.bullets} 条要点 · ${check.issues.length} 个问题`;
  if (!check.issues.length) {
    $('#deckCheck').innerHTML = '<p class="empty ok-text">结构没问题：页数、每页要点数、字数都在范围内。</p>';
    return;
  }
  $('#deckCheck').innerHTML = `<ul class="check-list">${check.issues
    .map(
      (i) => `<li class="check-item ${esc(i.level)}">
        <span class="chip ${esc(i.level)}">${i.level === 'fatal' ? '阻塞' : '提示'}</span>
        <span>${esc(i.message)}</span>
        ${i.page_id ? `<button class="ghost small" data-goto-page="${esc(i.page_id)}">定位</button>` : ''}
      </li>`,
    )
    .join('')}</ul>`;
}

function scheduleCheck() {
  clearTimeout(checkTimer);
  checkTimer = setTimeout(runCheck, 400);
}

async function runCheck() {
  if (!deck) return;
  try {
    const res = await fetch('/api/decks/check', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ outline: deck }),
    });
    const data = await res.json();
    if (data.ok) renderCheck(data.check);
  } catch {
    // 质检是提示性功能，网络抖动不该打断编辑
  }
}

// —— 保存 / 导出 ——
async function save() {
  if (!deck) return showError('还没有大纲，先生成。');
  clearError();
  try {
    const body = JSON.stringify({
      outline: deck,
      material_text: $('#deckMaterial').value,
    });
    const url = deckId ? `/api/decks/${deckId}` : '/api/decks';
    const res = await fetch(url, {
      method: deckId ? 'PUT' : 'POST',
      headers: { 'content-type': 'application/json' },
      body,
    });
    const data = await res.json();
    if (!data.ok) throw new Error(data.error || '保存失败');
    deckId = data.id ?? deckId;
    deck = data.deck ?? deck;
    renderAll();
    setStatus(deckId ? `已保存（#${deckId}）` : '已保存');
    loadList();
  } catch (err) {
    showError(err.message || '保存失败');
  }
}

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

async function exportPptx() {
  if (!deck) return showError('还没有大纲，先生成。');
  clearError();
  try {
    const res = await fetch('/api/decks/pptx', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ outline: deck }),
    });
    if (!res.ok) throw new Error((await res.json()).error || '导出失败');
    downloadBlob(await res.blob(), `${(deck.title || '演示').replace(/[\\/:*?"<>|]/g, '_')}.pptx`);
    setStatus('PPTX 已开始下载（PowerPoint / WPS 可继续编辑文字与版式）');
  } catch (err) {
    showError(err.message || '导出失败');
  }
}

function printDeck() {
  if (!deck) return showError('还没有大纲，先生成。');
  sessionStorage.setItem(
    'jdpreview:print',
    JSON.stringify({ doc: 'deck', title: deck.title, deck }),
  );
  window.open('/print.html?doc=deck', '_blank');
}

async function loadList() {
  try {
    const data = await (await fetch('/api/decks')).json();
    const panel = $('#deckListPanel');
    panel.hidden = false;
    $('#deckListNote').textContent = `共 ${data.total} 份 · 存在本机 data/jdpool.sqlite`;
    $('#deckList').innerHTML =
      (data.items || [])
        .map(
          (d) => `<div class="ver-row">
        <div class="ver-main">
          <b>${esc(d.title || '未命名演示')}</b>
          <span class="hint">${esc(d.template)} · ${esc(d.aspect)} · ${esc(new Date(d.updated_at).toLocaleString())}</span>
        </div>
        <div class="ver-actions">
          <button class="ghost small" data-open-deck="${d.id}">打开</button>
          <button class="ghost small" data-export-deck="${d.id}">导出 PPTX</button>
          <button class="ghost small danger" data-del-deck="${d.id}">删除</button>
        </div>
      </div>`,
        )
        .join('') || '<p class="empty">还没有保存的演示。</p>';
    panel.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  } catch (err) {
    showError(`演示列表加载失败：${err.message}`);
  }
}

async function openDeck(id) {
  try {
    const data = await (await fetch(`/api/decks/${id}`)).json();
    if (!data.ok) throw new Error(data.error || '打不开');
    deck = data.deck.outline;
    deckId = data.deck.id;
    $('#deckTitle').value = deck.title;
    $('#deckMaterial').value = data.deck.material_text ?? '';
    $('#deckTemplate').value = deck.template;
    $('#deckAspect').value = deck.aspect;
    lastCheck = null;
    renderAll();
    setStatus(`已载入「${deck.title}」`);
  } catch (err) {
    showError(err.message || '打不开');
  }
}

async function deleteDeck(id) {
  if (!confirm('删除这份演示？删掉后本地数据库里就查不到了。')) return;
  try {
    const res = await fetch(`/api/decks/${id}`, { method: 'DELETE' });
    const data = await res.json();
    if (!data.ok) throw new Error(data.error || '删除失败');
    if (deckId === id) deckId = null;
    setStatus('演示已删除');
    loadList();
  } catch (err) {
    showError(err.message || '删除失败');
  }
}

// —— 结构编辑 ——
function addSection() {
  const n = deck.sections.length + 1;
  deck.sections.push({
    id: `S${n}`,
    title: '新的一节',
    pages: [{ id: `P${Date.now()}`, title: '新的一页', bullets: [''] }],
  });
  deck = renumber(deck);
  renderAll();
}

/** 前端重排 id：服务端也会重排，这里只是为了编辑时定位稳定 */
function renumber(input) {
  let n = 0;
  input.sections.forEach((sec, si) => {
    sec.id = `S${si + 1}`;
    sec.pages.forEach((page, pi) => {
      page.id = `S${si + 1}P${pi + 1}`;
      n += 1;
    });
  });
  input.total_pages = n;
  return input;
}

function addPage(sectionId) {
  const sec = findSection(sectionId);
  if (!sec) return;
  sec.pages.push({ id: `${sectionId}P${Date.now()}`, title: '新的一页', bullets: [''] });
  deck = renumber(deck);
  renderAll();
}

function addBullet(pageId) {
  const found = findPage(pageId);
  if (!found) return;
  if (found.page.bullets.length >= 6) return showError('一页最多 6 条要点，多了上屏会挤。');
  found.page.bullets.push('');
  renderAll();
}

function delBullet(pageId, index) {
  const found = findPage(pageId);
  if (!found) return;
  found.page.bullets.splice(index, 1);
  renderAll();
}

function delPage(pageId) {
  for (const sec of deck.sections) {
    const i = sec.pages.findIndex((p) => p.id === pageId);
    if (i >= 0) {
      sec.pages.splice(i, 1);
      break;
    }
  }
  deck.sections = deck.sections.filter((s) => s.pages.length);
  if (!deck.sections.length) return resetDeck('大纲已经空了，重新生成一份吧');
  deck = renumber(deck);
  renderAll();
}

function delSection(sectionId) {
  deck.sections = deck.sections.filter((s) => s.id !== sectionId);
  if (!deck.sections.length) return resetDeck('大纲已经空了，重新生成一份吧');
  deck = renumber(deck);
  renderAll();
}

/** 大纲空了就把编辑区收起来，别留一堆空壳 */
function resetDeck(message) {
  deck = null;
  deckId = null;
  lastCheck = null;
  $('#deckEditor').hidden = true;
  $('#deckPreviewPanel').hidden = true;
  $('#deckCheckPanel').hidden = true;
  setStatus(message);
}

function movePage(pageId, delta) {
  for (const sec of deck.sections) {
    const i = sec.pages.findIndex((p) => p.id === pageId);
    if (i < 0) continue;
    const j = i + delta;
    if (j < 0 || j >= sec.pages.length) return; // 跨节移动先不做，避免把节结构搞乱
    [sec.pages[i], sec.pages[j]] = [sec.pages[j], sec.pages[i]];
    break;
  }
  deck = renumber(deck);
  renderAll();
}

// —— 事件 ——
$('#deckGenerate').addEventListener('click', generate);
$('#deckSave').addEventListener('click', save);
$('#deckExport').addEventListener('click', exportPptx);
$('#deckPrint').addEventListener('click', printDeck);
$('#deckAddSection').addEventListener('click', () => {
  if (!deck) return showError('先生成大纲。');
  addSection();
});
$('#deckRepair').addEventListener('click', async () => {
  if (!deck) return showError('先生成大纲。');
  if (!confirm('按材料重新抽取大纲？你手动改过的页标题和要点会被覆盖。')) return;
  await generate();
});

$('#deckTemplate').addEventListener('change', (e) => {
  if (deck) deck.template = e.target.value;
  if (deck) renderPreview();
});
$('#deckAspect').addEventListener('change', (e) => {
  if (deck) deck.aspect = e.target.value;
  if (deck) renderPreview();
});
$('#deckTitle').addEventListener('input', (e) => {
  if (deck) deck.title = e.target.value;
});
$('#deckClear').addEventListener('click', () => {
  if (!confirm('清空标题、材料和当前大纲？已保存的演示不受影响。')) return;
  $('#deckTitle').value = '';
  $('#deckMaterial').value = '';
  deck = null;
  deckId = null;
  lastCheck = null;
  $('#deckEditor').hidden = true;
  $('#deckPreviewPanel').hidden = true;
  $('#deckCheckPanel').hidden = true;
  setStatus('');
  clearError();
});

// 输入：只改数据 + 刷新预览，不重绘表单（否则正在输的框会丢焦点）
$('#deckOutline').addEventListener('input', (e) => {
  const el = e.target.closest('[data-field]');
  if (!el || !deck) return;
  const { field } = el.dataset;
  if (field === 'section-title') {
    const sec = findSection(el.dataset.sec);
    if (sec) sec.title = el.value;
  } else if (field === 'page-title') {
    const found = findPage(el.dataset.page);
    if (found) found.page.title = el.value;
  } else if (field === 'bullet') {
    const found = findPage(el.dataset.page);
    if (found) found.page.bullets[Number(el.dataset.index)] = el.value;
  }
  renderPreview();
  scheduleCheck();
});

$('#deckOutline').addEventListener('click', (e) => {
  const btn = e.target.closest('[data-act]');
  if (!btn || !deck) return;
  const { act } = btn.dataset;
  if (act === 'add-page') return addPage(btn.dataset.sec);
  if (act === 'del-page') return delPage(btn.dataset.page);
  if (act === 'del-section') return delSection(btn.dataset.sec);
  if (act === 'add-bullet') return addBullet(btn.dataset.page);
  if (act === 'del-bullet') return delBullet(btn.dataset.page, Number(btn.dataset.index));
  if (act === 'up-page') return movePage(btn.dataset.page, -1);
  if (act === 'down-page') return movePage(btn.dataset.page, 1);
});

document.addEventListener('click', (e) => {
  const goto = e.target.closest('[data-goto-page]');
  if (goto) {
    const card = document.querySelector(`.deck-page-card[data-page="${goto.dataset.gotoPage}"]`);
    if (card) {
      card.scrollIntoView({ block: 'center', behavior: 'smooth' });
      card.classList.remove('flash');
      void card.offsetWidth;
      card.classList.add('flash');
    }
    return;
  }
  const open = e.target.closest('[data-open-deck]');
  if (open) return openDeck(Number(open.dataset.openDeck));
  const exp = e.target.closest('[data-export-deck]');
  if (exp) {
    window.location.href = `/api/decks/${Number(exp.dataset.exportDeck)}/pptx`;
    return;
  }
  const del = e.target.closest('[data-del-deck]');
  if (del) return deleteDeck(Number(del.dataset.delDeck));
});

// —— 文件导入（PDF / DOCX / 截图）：都在本地解析，文件不出机器 ——
async function importFile(file, onProgress) {
  const status = $('#deckImportStatus');
  try {
    status.textContent = '正在本地解析…';
    const result = await fileToText(file, onProgress);
    const box = $('#deckMaterial');
    box.value = box.value.trim() ? `${box.value}\n\n${result.text}` : result.text;
    const normHint = result.fixed ? ` · 已还原 ${result.fixed} 个异形字` : '';
    const leftHint = result.remaining?.length ? ` · 还有 ${result.remaining.join('')} 认不出，请核对` : '';
    status.textContent = `已从 ${result.kind} 导入 ${result.text.length} 字${normHint}${leftHint}`;
  } catch (err) {
    status.textContent = '';
    if (err.message === 'SCANNED_PDF') {
      showError('这份 PDF 没有文字层（像是扫描件）。请用「截图识别」走 OCR，或者直接把文字粘进来。');
      return;
    }
    showError(err.message || '导入失败');
  }
}

$('#deckFile').addEventListener('change', async (e) => {
  const file = e.target.files?.[0];
  e.target.value = '';
  if (file) await importFile(file);
});
$('#deckImage').addEventListener('change', async (e) => {
  const file = e.target.files?.[0];
  e.target.value = '';
  if (!file) return;
  $('#deckImportStatus').textContent = '正在识别文字…';
  await importFile(file, (p) => {
    $('#deckImportStatus').textContent = p == null ? '识别中…' : `识别中 ${p}%`;
  });
});

const SAMPLE_MATERIAL = `## 背景
上季度新客获取成本 120 元，比去年同期高 18%
落地页跳出率 62%，移动端更高
## 这季度做了什么
把注册流程从五步压到三步，转化率从 3.2% 升到 4.1%
重写了定价页文案，客单价提升 6%
## 还没解决的问题
客服人力只够支撑两个班次，晚间接线率不到 40%
退款流程要人工审批，平均耗时两天
## 下季度计划
把晚间接线率补到 80%
退款流程做成自助，目标压缩到半天`;

$('#deckSample').addEventListener('click', () => {
  $('#deckTitle').value = '增长复盘与下季度计划';
  $('#deckMaterial').value = SAMPLE_MATERIAL;
  setStatus('示例材料已填入，点「生成大纲」试试');
});

// 首屏：有已保存的演示就把入口露出来
fetch('/api/decks')
  .then((r) => r.json())
  .then((data) => {
    if (data.total > 0) loadList();
  })
  .catch(() => {});

// —— 从 PDF 材料页或总览页带过来的东西 ——
function applyHandoff() {
  let payload = null;
  try {
    payload = JSON.parse(sessionStorage.getItem('jdpreview:handoff') || 'null');
  } catch {
    payload = null;
  }
  if (payload?.to === 'deck' && payload.text) {
    const box = $('#deckMaterial');
    box.value = box.value.trim() ? `${box.value}\n\n${payload.text}` : payload.text;
    setStatus('已从 PDF 材料页带入核对过的文字，点「生成大纲」试试');
    try {
      sessionStorage.removeItem('jdpreview:handoff');
    } catch {
      /* 隐私模式下删不掉也不影响 */
    }
  }
  const deckParam = new URLSearchParams(location.search).get('deck');
  if (deckParam) openDeck(Number(deckParam));
}

applyHandoff();
