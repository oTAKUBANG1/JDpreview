// PDF 材料：导入 → 在本机提取文字 → 人工核对 → 送往简历或 PPT 工作区。
// 只做「取文字」这一件事：版式不还原、表格不还原，扫描件要走 OCR。
// 送往工作区用 sessionStorage 传递（同源、同标签页内生效），不落库、不发服务端。

import { fileToText } from './importers.js';
import { applyRuntime } from './runtime.js';

const $ = (sel) => document.querySelector(sel);

const HANDOFF_KEY = 'jdpreview:handoff';

function setStatus(text, kind = '') {
  const el = $('#pdfStatus');
  el.textContent = text ?? '';
  el.className = `import-status ${kind}`.trim();
}

function setNote(text) {
  $('#pdfNote').textContent = text ?? '';
}

async function importFile(file) {
  if (!file) return;
  setStatus('正在本机解析…', 'working');
  try {
    const result = await fileToText(file, (p, stage) => {
      if (p == null) setStatus(stage ? `${stage}…` : '识别中…', 'working');
      else setStatus(`识别中 ${p}%`, 'working');
    });
    const box = $('#pdfText');
    box.value = result.text;
    const normHint = result.fixed ? ` · 已还原 ${result.fixed} 个异形字` : '';
    const leftHint = result.remaining?.length ? ` · 还有 ${result.remaining.join('')} 认不出，请核对` : '';
    setStatus(`已从 ${result.kind} 提取 ${result.text.length} 字${normHint}${leftHint}`, leftHint ? 'err' : 'ok');
    setNote(
      result.kind === '图片 OCR'
        ? 'OCR 结果是机器识别的，错字和断行很常见，务必通读一遍再送出去。'
        : '只取到了文字层：版式、表格、双栏、加粗都没保留下来。要保留排版请直接用原文件。',
    );
  } catch (err) {
    setStatus('');
    if (err.message === 'SCANNED_PDF') {
      setNote('');
      setStatus('这份 PDF 没有文字层（像扫描件），请用「截图识别」走 OCR', 'err');
      return;
    }
    setStatus(err.message || '解析失败', 'err');
  }
}

function handoff(to) {
  const text = $('#pdfText').value.trim();
  if (!text) {
    setStatus('还没有文字可以送出去，先导入或粘一段。', 'err');
    return;
  }
  try {
    sessionStorage.setItem(HANDOFF_KEY, JSON.stringify({ to, text }));
  } catch {
    setStatus('浏览器不让写 sessionStorage（隐私模式？），请手动复制文字再粘贴。', 'err');
    return;
  }
  location.href = to === 'deck' ? '/deck.html' : '/resume.html';
}

// —— 事件 ——
$('#pdfFile').addEventListener('change', async (e) => {
  const file = e.target.files?.[0];
  e.target.value = '';
  await importFile(file);
});

$('#pdfImage').addEventListener('change', async (e) => {
  const file = e.target.files?.[0];
  e.target.value = '';
  await importFile(file);
});

$('#sendResume').addEventListener('click', () => handoff('resume'));
$('#sendDeck').addEventListener('click', () => handoff('deck'));

$('#clearPdf').addEventListener('click', () => {
  $('#pdfText').value = '';
  setStatus('');
  setNote('');
});

// 拖拽：拖到哪个元素上都接住，别让浏览器直接把 PDF 打开
const drop = $('#pdfDrop');
for (const type of ['dragenter', 'dragover']) {
  drop.addEventListener(type, (e) => {
    e.preventDefault();
    drop.style.borderColor = 'var(--accent)';
  });
}
for (const type of ['dragleave', 'drop']) {
  drop.addEventListener(type, (e) => {
    e.preventDefault();
    drop.style.borderColor = '';
  });
}
drop.addEventListener('drop', async (e) => {
  const file = e.dataTransfer?.files?.[0];
  await importFile(file);
});
// 页面其它位置也别让浏览器跳走
window.addEventListener('dragover', (e) => e.preventDefault());
window.addEventListener('drop', (e) => e.preventDefault());

applyRuntime();
