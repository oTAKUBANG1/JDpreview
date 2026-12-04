// PPT 工作流的页面脚本：材料 → 大纲（可编辑）→ 页面预览 → 质检 → PPTX。
// 和简历工作流共享导航与存储层，但引擎完全不共享（不读 resume_versions，简历也不读 decks）。

import { mediaStillReferenced, fitSize, outputMime, PHOTO_MAX_SIDE, SHOT_MAX_SIDE } from '/media-utils.js';
import { fileToText } from './importers.js';
import { applyRuntime } from './runtime.js';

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
  const page = deck?.pages?.find((p) => p.id === pageId);
  return page ? { page } : null;
}

/** 节现在是「页面里出现过的节名」，不是独立实体 */
function findSection(sectionName) {
  return deck?.pages?.some((p) => p.section_title === sectionName) ? { title: sectionName } : null;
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
      body: JSON.stringify({
        title: $('#deckTitle').value,
        material,
        pageTemplate: $('#deckPageTemplate').value,
      }),
    });
    const data = await res.json();
    if (!data.ok) throw new Error(data.error || '生成失败');
    deck = data.deck;
    deckId = null;
    lastCheck = data.check;
    renderAll();
    // 生成成功 = 交接的材料已经用上了，这时候才清
    clearHandoff();
    saveDraft('deckMaterial');
    saveDraft('deckTitle');
    if (data.notes?.length) setStatus(data.notes.join('；'));
    else setStatus(`已生成 ${deck.total_pages} 页大纲 · 每页要点和标题都能直接改`);
  } catch (err) {
    showError(err.message || '生成失败');
    setStatus('');
  }
}

// —— 页内配图 ——
// 压缩在浏览器里做：原图动辄几 MB，传上去再压既慢又占带宽，而且 Node 侧零依赖没有图像库。
// 策略按类型分（不是统一压 1600px）：
//   JPEG 多半是照片 → 最长边压到 1600
//   PNG/WEBP 多半是截图或图表 → 保原尺寸，只统一转成 PNG
// 统一压 1600 会把截图里的字压糊，而 PPT 里的配图恰恰多是截图。

async function compressImage(file) {
  const isPhoto = file.type === 'image/jpeg';
  const bmp = await createImageBitmap(file);
  const { width, height } = fitSize(bmp.width, bmp.height, {
    isPhoto,
    maxSide: PHOTO_MAX_SIDE,
    maxSideForShot: SHOT_MAX_SIDE,
  });
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  canvas.getContext('2d').drawImage(bmp, 0, 0, width, height);
  // WebP 一律转 PNG：老 Office / WPS 对 WebP 支持不稳，转成 PNG 彻底回避
  const mime = outputMime(isPhoto);
  const dataUrl = canvas.toDataURL(mime, isPhoto ? 0.85 : undefined);
  return { dataUrl, mime, width, height };
}

function pickImageForPage(pageId) {
  if (!deck) return;
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = 'image/png,image/jpeg,image/webp';
  input.addEventListener('change', async () => {
    const file = input.files?.[0];
    if (!file) return;
    try {
      setStatus('正在压缩并上传图片…');
      const { dataUrl, mime, width, height } = await compressImage(file);
      const base64 = dataUrl.slice(dataUrl.indexOf(',') + 1);
      const res = await fetch('/api/media', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ mime, data: base64, name: file.name, width, height }),
      });
      const data = await res.json();
      if (!data.ok) throw new Error(data.error || '上传失败');

      const page = deck.pages.find((p) => p.id === pageId);
      if (!page) throw new Error('页面不存在');
      page.image = { mediaId: data.item.id, alt: file.name };

      // 配了图但版式不是「左文右图」，这页根本不会显示图 —— 直接切过去，比让用户自己找下拉好
      const resolved = page.layoutMode === 'manual' && page.layout ? page.layout : 'auto';
      if (resolved !== 'image-right') {
        page.layoutMode = 'manual';
        page.layout = 'image-right';
      }
      renderAll();
      setStatus('图片已加到这一页（版式已切到「左文右图」）');
    } catch (err) {
      showError('配图失败：' + (err.message || '未知错误'));
    }
  });
  input.click();
}

function dropImageFromPage(pageId) {
  if (!deck) return;
  const page = deck.pages.find((p) => p.id === pageId);
  if (!page?.image?.mediaId) return;
  const mediaId = page.image.mediaId;
  page.image = null;
  // 用户点「移除」的预期就是这张图别留着了，所以这里顺手删文件 ——
  // 但只在确实没别的页在用时删。留个「清理」按钮等于把负担丢回给用户。
  if (!mediaStillReferenced(deck, mediaId)) {
    fetch(`/api/media/${mediaId}`, { method: 'DELETE' }).catch(() => {
      /* 删不掉不影响界面；「一键清除」还能兜底 */
    });
  }
  renderAll();
}

function renderAll() {
  if (!deck) return;
  $('#deckEditor').hidden = false;
  $('#deckPreviewPanel').hidden = false;
  $('#deckCheckPanel').hidden = false;
  renderOutline();
  renderPreview();
  if (lastCheck) renderCheck(lastCheck);
  // 结构变了（加删页/节、改模板）也要重跑：不能拿旧结论糊弄
  scheduleCheck();
}

// 版式清单：与 src/deck/layouts/index.js 的 LAYOUT_IDS 保持一致。
// 前端写一份是为了首屏不用等接口；改后端记得同步这里。
const LAYOUT_CHOICES = [
  ['auto', '自动选'],
  ['bullet-list', '标题 + 要点'],
  ['two-col', '两栏对照'],
  ['big-number', '大数字'],
  ['timeline', '时间线'],
  ['image-right', '左文右图'],
  ['table', '表格'],
  ['quote', '引用'],
  ['title-only', '大标题'],
];

const PAGE_TYPE_LABEL = {
  cover: '封面',
  toc: '目录',
  section: '章节',
  content: '内容',
  end: '结尾',
};
// 这几类页面本来就不该有要点，编辑器里不显示要点输入
// 这些页面的版式由页面类型固定，不给用户换：封面、目录、章节过渡、结尾
const NO_BULLET_TYPES = new Set(['cover', 'toc', 'section', 'end']);

/** 按 section_title 把页面分组；结构页（封面/目录/结尾）没有节名，单独成组 */
function groupPages(pages) {
  const groups = [];
  for (const page of pages) {
    const name = page.section_title || '';
    let group = groups.find((g) => g.name === name);
    if (!group) {
      group = { name, pages: [] };
      groups.push(group);
    }
    group.pages.push(page);
  }
  return groups;
}

function renderOutline() {
  const groups = groupPages(deck.pages);
  $('#deckOutline').innerHTML = groups
    .map((group) => {
      const isStruct = !group.name;
      const pagesHtml = group.pages
        .map((page) => {
          const idx = deck.pages.indexOf(page) + 1;
          const noBullets = NO_BULLET_TYPES.has(page.type);
          return `<div class="deck-page-card type-${esc(page.type)}" data-page="${esc(page.id)}">
        <div class="deck-page-head">
          <span class="deck-page-no">${idx}</span>
          <span class="chip page-type">${esc(PAGE_TYPE_LABEL[page.type] ?? '内容')}</span>
          ${NO_BULLET_TYPES.has(page.type) ? '' : `<select class="deck-layout-select" data-layout-for="${esc(page.id)}" title="这一页用什么版式">${LAYOUT_CHOICES.map(
            ([v, label]) =>
              `<option value="${v}"${(page.layoutMode === 'manual' ? page.layout : 'auto') === v ? ' selected' : ''}>${label}</option>`,
          ).join('')}</select>`}
          ${
            NO_BULLET_TYPES.has(page.type)
              ? ''
              : `<span class="deck-figure">
                  ${page.image?.mediaId ? `<img class="deck-figure-thumb" src="/api/media/${esc(page.image.mediaId)}" alt="" title="这一页的配图" />` : ''}
                  <button class="ghost small" data-act="pick-image" data-page="${esc(page.id)}">${page.image?.mediaId ? '换图' : '插图'}</button>
                  ${page.image?.mediaId ? `<button class="ghost small danger" data-act="drop-image" data-page="${esc(page.id)}">×</button>` : ''}
                </span>`
          }
          <input class="deck-input page-title" data-field="page-title" data-page="${esc(page.id)}"
                 value="${esc(page.title)}" placeholder="${page.type === 'end' ? '结尾页文字（可留空）' : '这一页的标题'}" aria-label="页标题" />
          <span class="deck-actions">
            <button class="ghost small" data-act="up-page" data-page="${esc(page.id)}" title="上移">↑</button>
            <button class="ghost small" data-act="down-page" data-page="${esc(page.id)}" title="下移">↓</button>
            <button class="ghost small danger" data-act="del-page" data-page="${esc(page.id)}">删页</button>
          </span>
        </div>
        ${
          noBullets
            ? `<div class="deck-src">${esc(PAGE_TYPE_LABEL[page.type] ?? '')}页只要一个标题；模板页的文字都可以改</div>`
            : `<ul class="deck-bullets">
          ${page.bullets
            .map(
              (b, bi) => `<li>
            <input class="deck-input" data-field="bullet" data-page="${esc(page.id)}" data-index="${bi}"
                   value="${esc(b)}" placeholder="${page.type === 'toc' ? '目录条目' : '要点'}" aria-label="要点" />
            <button class="ghost small danger" data-act="del-bullet" data-page="${esc(page.id)}" data-index="${bi}">×</button>
          </li>`,
            )
            .join('')}
        </ul>
        <button class="ghost small" data-act="add-bullet" data-page="${esc(page.id)}">+ 要点</button>`
        }
        ${
          page.source_lines?.length
            ? `<div class="deck-src">材料第 ${page.source_lines.join('、')} 行</div>`
            : ''
        }
      </div>`;
        })
        .join('');

      return `<div class="deck-section ${isStruct ? 'is-struct' : ''}" data-sec="${esc(group.name)}">
      <div class="deck-sec-head">
        ${
          isStruct
            ? `<span class="deck-sec-label">结构页 · 封面 / 目录 / 结尾</span>`
            : `<input class="deck-input sec-title" data-field="section-title" data-sec="${esc(group.name)}"
               value="${esc(group.name)}" placeholder="这一节的标题" aria-label="节标题" />`
        }
        <span class="hint">${group.pages.length} 页</span>
        ${
          isStruct
            ? ''
            : `<button class="ghost small" data-act="add-page" data-sec="${esc(group.name)}">加一页</button>
               <button class="ghost small danger" data-act="del-section" data-sec="${esc(group.name)}">删这节</button>`
        }
      </div>
      ${pagesHtml}
    </div>`;
    })
    .join('');
}

// —— 页面预览 ——
// 关键：**不自己实现版式**。调用 /api/decks/render 拿到与 PPTX 导出同源的 shape 结构，
// 再按 EMU→px 比例画成绝对定位的 DOM。版式逻辑只有一份，预览和导出才不会各说各话。
const PREVIEW_WIDTH = 960; // px，16:9 时对应 960×540

let previewSeq = 0;
let previewTimer = null;

function renderPreview() {
  clearTimeout(previewTimer);
  previewTimer = setTimeout(doPreview, 150);
}

async function doPreview() {
  if (!deck) return;
  const box = $('#deckPreview');
  const seq = (previewSeq += 1);
  try {
    const res = await fetch('/api/decks/render', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ outline: deck }),
    });
    const data = await res.json();
    // 输入很快时会有多个请求在飞，只认最后一次
    if (seq !== previewSeq || !data.ok) return;
    box.innerHTML = data.pages
      .map((page) => slideHtml(page, data.size))
      .join('');
  } catch {
    box.innerHTML = '<p class="empty">预览渲染失败（不影响导出）。</p>';
  }
}

function slideHtml(page, size) {
  const scale = PREVIEW_WIDTH / size.cx;
  const w = PREVIEW_WIDTH;
  const h = Math.round(size.cy * scale);
  const shapes = (page.shapes ?? []).map((s) => shapeHtml(s, scale)).join('');
  return `<div class="deck-slide pv-slide" style="width:${w}px;height:${h}px;background:#${page.bg}">
    ${shapes}
    <span class="deck-slide-no">${page.index + 1}</span>
  </div>`;
}

/** 与 PPTX 一样的 shape 种类：rect（矩形/装饰/占位）和 text（文本框） */
function shapeHtml(shape, scale) {
  const b = shape.box ?? { x: 0, y: 0, cx: 0, cy: 0 };
  // 四个方向都要乘 scale。v1.11 这里取过一个不存在的字段，正则又漏了反斜杠，
  // 结果 top 直接用了原始 EMU（六位数），所有元素都掉到画布外。
  const box =
    `left:${Math.round(b.x * scale)}px;top:${Math.round(b.y * scale)}px;` +
    `width:${Math.round(b.cx * scale)}px;height:${Math.round(b.cy * scale)}px;`;

  if (shape.kind === 'image') {
    // 图片按框铺满；object-fit 让比例不变形（和 PPT 里的 stretch 不完全一样，但预览够用）
    return `<img class="pv-img" src="${esc(shape.src ?? '')}" alt="${esc(shape.alt ?? '')}" style="${box}object-fit:contain;" />`;
  }

  if (shape.kind === 'rect') {
    const line = shape.line
      ? `border:${Math.max(1, Math.round((shape.line.width ?? 1) * scale))}px solid #${shape.line.color};`
      : '';
    return `<div class="pv-rect" style="${box}background:#${shape.fill};${line}"></div>`;
  }

  const align = shape.align === 'ctr' ? 'center' : 'left';
  const anchor = { t: 'flex-start', b: 'flex-end', ctr: 'center' }[shape.anchor] ?? 'flex-start';
  const paras = (shape.paragraphs ?? [])
    .filter((p) => p && p.text)
    .map((p) => {
      // 1pt = 12700 EMU；px = pt × 12700 × scale。960px 宽时正好 1pt = 1px
      const px = Math.round(((p.size ?? 18) * 12700 * scale) * 100) / 100;
      return `<div class="pv-p${p.bullet ? ' pv-bullet' : ''}" style="font-size:${px}px;color:#${p.color};font-weight:${p.bold ? 700 : 400}">${esc(p.text)}</div>`;
    })
    .join('');
  return `<div class="pv-text" style="${box}text-align:${align};justify-content:${anchor}">${paras}</div>`;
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
/** 把当前大纲落一份草稿；失败不抛，返回是否成功。 */
async function saveDraftToDisk() {
  try {
    const res = await fetch(deckId ? `/api/decks/${deckId}` : '/api/decks', {
      method: deckId ? 'PUT' : 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ outline: deck, material_text: $('#deckMaterial').value }),
    });
    const data = await res.json();
    if (!data.ok) return false;
    deckId = data.id ?? deckId;
    deck = data.deck ?? deck;
    return true;
  } catch {
    return false;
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

// 一个按钮：生成文件 + 顺手存草稿。
// 用户要的是文件，「保存」单独一个按钮只会让人猜它是干嘛的（v1.4 的反馈）。
async function exportPptx() {
  if (!deck) return showError('还没有大纲，先生成。');
  clearError();
  setStatus('正在生成 PPTX…');
  try {
    const saved = await saveDraftToDisk();
    if (saved) {
      renderAll();
      saveDraft('deckMaterial');
      saveDraft('deckTitle');
    }

    const res = await fetch('/api/decks/pptx', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ outline: deck }),
    });
    if (!res.ok) throw new Error((await res.json()).error || '导出失败');
    downloadBlob(await res.blob(), `${(deck.title || '演示').replace(/[\\/:*?"<>|]/g, '_')}.pptx`);

    if (saved) {
      setStatus(`PPTX 已开始下载 · 同时存了一份草稿（#${deckId}），下次可在「我的演示」里继续改`);
      loadList();
    } else {
      setStatus('PPTX 已开始下载，但**没存到本机** —— 想保留草稿的话，检查下服务是否还在跑');
    }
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
    saveDraft('deckTitle');
    saveDraft('deckMaterial');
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
// v1.5：页面改成扁平数组，节由「页面上的 section_title」推导，不再是独立实体。
// 这样封面/目录/结尾这种不属于任何节的页面才有地方待。
function addSection() {
  const name = `新的一节 ${deck.pages.filter((p) => p.type === 'content').length + 1}`;
  deck.pages.push({
    id: '',
    type: 'content',
    title: name,
    bullets: [''],
    section_title: name,
    source_lines: [],
  });
  deck = renumber(deck);
  renderAll();
}

/** 前端重排 id：服务端也会重排，这里只是为了编辑时定位稳定 */
function renumber(input) {
  input.pages.forEach((page, i) => {
    page.id = `P${i + 1}`;
  });
  const order = [];
  for (const page of input.pages) {
    if (page.section_title && !order.includes(page.section_title)) order.push(page.section_title);
  }
  input.sections = order.map((t, i) => ({ id: `S${i + 1}`, title: t }));
  input.total_pages = input.pages.length;
  return input;
}

function addPage(sectionName) {
  // 插在该节的最后一页之后，而不是整份稿子的最后
  let at = -1;
  deck.pages.forEach((p, i) => {
    if (p.section_title === sectionName) at = i;
  });
  if (at < 0) return;
  deck.pages.splice(at + 1, 0, {
    id: '',
    type: 'content',
    title: '新的一页',
    bullets: [''],
    section_title: sectionName,
    source_lines: [],
  });
  deck = renumber(deck);
  renderAll();
}

function addBullet(pageId) {
  const found = findPage(pageId);
  if (!found) return;
  const cap = found.page.type === 'toc' ? 12 : 6;
  if (found.page.bullets.length >= cap) {
    return showError(found.page.type === 'toc' ? '目录最多 12 条。' : '一页最多 6 条要点，多了上屏会挤。');
  }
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
  deck.pages = deck.pages.filter((p) => p.id !== pageId);
  if (!deck.pages.length) return resetDeck('大纲已经空了，重新生成一份吧');
  deck = renumber(deck);
  renderAll();
}

function delSection(sectionName) {
  // 结构页的 section_title 是空的，永远不该被"删节"带走
  if (!sectionName) return;
  deck.pages = deck.pages.filter((p) => p.section_title !== sectionName);
  if (!deck.pages.length) return resetDeck('大纲已经空了，重新生成一份吧');
  deck = renumber(deck);
  renderAll();
}

function movePage(pageId, delta) {
  const i = deck.pages.findIndex((p) => p.id === pageId);
  if (i < 0) return;
  const j = i + delta;
  const other = deck.pages[j];
  // 不跨节移动：↑↓ 的心智是「在这一节里上下挪」，跨节会让人以为页面凭空跑了
  if (!other || other.section_title !== deck.pages[i].section_title) return;
  [deck.pages[i], deck.pages[j]] = [deck.pages[j], deck.pages[i]];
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

// —— 事件 ——
$('#deckGenerate').addEventListener('click', generate);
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
  clearDrafts();
  clearHandoff();
  setStatus('');
  clearError();
});

// 版式下拉：手动选一个具体版式，或切回自动
$('#deckOutline').addEventListener('change', (e) => {
  const sel = e.target.closest('[data-layout-for]');
  if (!sel || !deck) return;
  const page = deck.pages.find((p) => p.id === sel.dataset.layoutFor);
  if (!page) return;
  if (sel.value === 'auto') {
    page.layoutMode = 'auto';
    page.layout = '';
  } else {
    page.layoutMode = 'manual';
    page.layout = sel.value;
  }
  renderAll();
});

// 输入：只改数据 + 刷新预览，不重绘表单（否则正在输的框会丢焦点）
$('#deckOutline').addEventListener('input', (e) => {
  const el = e.target.closest('[data-field]');
  if (!el || !deck) return;
  const { field } = el.dataset;
  if (field === 'section-title') {
    // 节名是页面属性，改名 = 把这一节所有页面的 section_title 一起换掉
    const oldName = el.dataset.sec;
    const newName = el.value;
    for (const page of deck.pages) {
      if (page.section_title === oldName) page.section_title = newName;
    }
    el.dataset.sec = newName; // 不重绘表单，所以自己把锚点更新掉，否则连续输入会对不上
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
  if (act === 'pick-image') return pickImageForPage(btn.dataset.page);
  if (act === 'drop-image') return dropImageFromPage(btn.dataset.page);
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
    const result = await fileToText(file, onProgress, { structured: true });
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
  saveDraft('deckTitle');
  saveDraft('deckMaterial');
  setStatus('示例材料已填入，点「生成大纲」试试');
});

// 首屏：有已保存的演示就把入口露出来
fetch('/api/decks')
  .then((r) => r.json())
  .then((data) => {
    if (data.total > 0) loadList();
  })
  .catch(() => {});

// —— 输入框草稿：粘了一整份材料再被刷新掉太疼，实时存本地 ——
const DRAFT_MAP = {
  deckMaterial: 'jdpreview:draft:deckMaterial',
  deckTitle: 'jdpreview:draft:deckTitle',
};

function saveDraft(id) {
  const el = document.getElementById(id);
  if (!el || !DRAFT_MAP[id]) return;
  try {
    if (el.value.trim()) localStorage.setItem(DRAFT_MAP[id], el.value);
    else localStorage.removeItem(DRAFT_MAP[id]);
  } catch {
    /* 隐私模式写不进去，忽略 */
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
    /* 忽略 */
  }
}

// —— 从 PDF 材料页或总览页带过来的东西 ——
// 填完不立刻删：等真的生成大纲成功了再删，刷新前一直留着
function applyHandoff() {
  let payload = null;
  try {
    payload = JSON.parse(sessionStorage.getItem('jdpreview:handoff') || 'null');
  } catch {
    payload = null;
  }
  if (payload?.to === 'deck' && payload.text) {
    const box = $('#deckMaterial');
    if (!box.value.trim() || box.value !== payload.text) {
      box.value = box.value.trim() ? `${box.value}\n\n${payload.text}` : payload.text;
    }
    saveDraft('deckMaterial');
    setStatus('已从 PDF 材料页带入核对过的文字，点「生成大纲」试试');
  }
  const deckParam = new URLSearchParams(location.search).get('deck');
  if (deckParam) openDeck(Number(deckParam));
}

applyRuntime();
restoreDrafts();
applyHandoff();
