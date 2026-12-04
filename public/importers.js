// 浏览器端导入器：PDF / DOCX / 截图 OCR。全部本地运行，文件不出机器。
// 依赖 public/vendor/ 下的 pdf.js 与 tesseract.js（由 `npm run vendor` 生成）。

const PDF_BASE = '/vendor/pdfjs';
const TESS_BASE = '/vendor/tesseract';

// ---------- PDF ----------
let pdfjsPromise = null;

async function loadPdfjs() {
  if (!pdfjsPromise) {
    pdfjsPromise = import(`${PDF_BASE}/pdf.min.mjs`).then((mod) => {
      mod.GlobalWorkerOptions.workerSrc = `${PDF_BASE}/pdf.worker.min.mjs`;
      return mod;
    });
  }
  return pdfjsPromise;
}

// PDF 文本按 y 坐标聚行：同一行内的 item 先按 x 排序，行与行之间换行
function itemsToText(items) {
  const lines = [];
  for (const item of items) {
    if (!item.str) continue;
    const y = item.transform[5];
    const x = item.transform[4];
    const line = lines.find((l) => Math.abs(l.y - y) <= 3);
    if (line) line.items.push({ x, str: item.str });
    else lines.push({ y, items: [{ x, str: item.str }] });
  }
  lines.sort((a, b) => b.y - a.y);
  return lines
    .map((l) =>
      l.items
        .sort((a, b) => a.x - b.x)
        .map((i) => i.str)
        .join(''),
    )
    .join('\n')
    .replace(/[ \t]+\n/g, '\n')
    .trim();
}

export async function pdfToText(file) {
  const pdfjs = await loadPdfjs();
  const data = new Uint8Array(await file.arrayBuffer());
  let doc;
  try {
    doc = await pdfjs.getDocument({ data, isEvalSupported: false }).promise;
  } catch (err) {
    if (err?.name === 'PasswordException') throw new Error('这份 PDF 有密码保护，请先解除密码再导入');
    throw new Error('PDF 解析失败：文件可能损坏或格式不受支持');
  }
  const pages = [];
  for (let i = 1; i <= doc.numPages; i += 1) {
    const page = await doc.getPage(i);
    const content = await page.getTextContent();
    pages.push(itemsToText(content.items));
  }
  const text = pages.join('\n\n').trim();
  if (!text) throw new Error('SCANNED_PDF');
  return { text, pages: doc.numPages };
}

// ---------- DOCX（zip + xml，零依赖） ----------
async function inflateRaw(bytes) {
  if (typeof DecompressionStream === 'undefined') {
    throw new Error('当前浏览器不支持解压 DOCX，请换用 Chrome / Edge / Safari 新版本');
  }
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

function readZipEntry(buf, targetName) {
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65558); i -= 1) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error('DOCX 解析失败：不是有效的 zip 文件');
  const count = view.getUint16(eocd + 10, true);
  let offset = view.getUint32(eocd + 16, true);

  for (let n = 0; n < count; n += 1) {
    if (view.getUint32(offset, true) !== 0x02014b50) break;
    const method = view.getUint16(offset + 10, true);
    const compSize = view.getUint32(offset + 20, true);
    const nameLen = view.getUint16(offset + 28, true);
    const extraLen = view.getUint16(offset + 30, true);
    const commentLen = view.getUint16(offset + 32, true);
    const localOffset = view.getUint32(offset + 42, true);
    const name = new TextDecoder('utf-8').decode(buf.subarray(offset + 46, offset + 46 + nameLen));
    offset += 46 + nameLen + extraLen + commentLen;
    if (name !== targetName) continue;

    const localNameLen = view.getUint16(localOffset + 26, true);
    const localExtraLen = view.getUint16(localOffset + 28, true);
    const dataStart = localOffset + 30 + localNameLen + localExtraLen;
    const raw = buf.subarray(dataStart, dataStart + compSize);
    return { method, raw };
  }
  throw new Error(`DOCX 里没有找到 ${targetName}`);
}

const XML_ENTITIES = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&apos;': "'" };

export function docxXmlToText(xml) {
  return xml
    .replace(/<w:tab\/>/g, '\t')
    .replace(/<w:br\/>|<w:cr\/>/g, '\n')
    .replace(/<\/w:p>/g, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&(amp|lt|gt|quot|apos);/g, (m) => XML_ENTITIES[m])
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** 取一个段落里的可见文字：只认 <w:t>，别把域代码（instrText）也捞进来 */
function paraText(paraXml) {
  const runs = [...paraXml.matchAll(/<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>/g)].map((m) => m[1]);
  return runs
    .join('')
    .replace(/&(amp|lt|gt|quot|apos);/g, (m) => XML_ENTITIES[m])
    .replace(/[ \t]+/g, ' ')
    .trim();
}

/**
 * DOCX → 带结构的文本。
 *
 * structured=true 时：Heading1..6 → \`## \`，带 numPr 的段落 → \`- \`。
 * 只给 PPT 材料用 —— 大纲靠 \`## \` 分节。简历那边不开：多出来的符号会干扰简历的分节解析。
 *
 * 样式判定用 pStyle 的名字（Word 标准是 Heading1/标题 1），认不出就当普通段落，不猜。
 */
export function docxXmlToMarkup(xml, { structured = false } = {}) {
  const out = [];
  for (const para of xml.split(/<\/w:p>/)) {
    const text = paraText(para);
    if (!text) continue;
    const style = (para.match(/<w:pStyle w:val="([^"]+)"/) ?? [])[1] ?? '';
    const isList = /<w:numPr>/.test(para);

    if (structured) {
      const h = style.match(/^(?:Heading|heading|标题)\s*([1-6])$/);
      if (h) {
        // 整体后移一级：我们的格式用 \`## \` 表示一级标题（textToParagraphs 只认这个），
        // Word 的 Heading1 直接映射成 \`# \` 就对不上了。Heading2 变成 \`### \`，
        // 下游不认识会当普通文字，但层级信息没丢。
        out.push('#'.repeat(Number(h[1]) + 1) + ' ' + text);
        continue;
      }
    }
    out.push(isList ? '- ' + text : text);
  }
  return out.join('\n');
}

export async function docxToText(file, { structured = false } = {}) {
  const buf = new Uint8Array(await file.arrayBuffer());
  const entry = readZipEntry(buf, 'word/document.xml');
  const bytes = entry.method === 0 ? entry.raw : await inflateRaw(entry.raw);
  const xml = new TextDecoder('utf-8').decode(bytes);
  const text = docxXmlToMarkup(xml, { structured });
  if (!text.trim()) throw new Error('DOCX 里没有可提取的文字');
  return { text };
}

// ---------- 截图 OCR ----------
let tessWorkerPromise = null;

export async function imageToText(file, onProgress = () => {}) {
  const mod = await import(`${TESS_BASE}/tesseract.esm.min.js`);
  const Tesseract = mod.default ?? mod;
  if (!tessWorkerPromise) {
    tessWorkerPromise = Tesseract.createWorker('chi_sim+eng', 1, {
      workerPath: `${TESS_BASE}/worker.min.js`,
      corePath: TESS_BASE,
      langPath: `${TESS_BASE}/lang`,
      gzip: true,
      workerBlobURL: false,
      logger: (m) => {
        if (m.status === 'recognizing text') onProgress(Math.round(m.progress * 100));
        else if (m.status) onProgress(null, m.status);
      },
    });
  }
  const worker = await tessWorkerPromise;
  const { data } = await worker.recognize(file);
  const text = (data.text ?? '').trim();
  if (!text) throw new Error('没识别出文字，截图可能太糊或不是印刷体');
  return { text, confidence: data.confidence };
}

// ---------- 文字归一化 ----------
// 真实 PDF 里常见的坑：字体把常用汉字映射成「康熙部首 / CJK 兼容汉字」区的同形字符，
// 提取出来看着像「工业大学」，实际码位是 U+2F24（KANGXI RADICAL BIG）而不是 U+5927。
// 人眼看着一样，但词库匹配、去重、闸门比对全部失配 —— 所以导入后必须归一化。
//
// 只动这三块区的字符，标点和其余汉字原样保留（全量 NFKC 会把「：」改成「:」，改原文不值得）。

// NFKC 没覆盖的那几个简体部首形。按 Unicode 字面名（LONG/GATE/BLUE/WIND）对到对应汉字；
// 拿不准的一律不写进表 —— 映射错了比不映射更糟，剩下的会作为 remaining 交给人核对。
const RADICAL_FIX = {
  '\u2ED3': '长',
  '\u2ED4': '门',
  '\u2ED8': '青',
  '\u2EDB': '风',
};

const RADICAL_RE = /[\u2E80-\u2EFF\u2F00-\u2FDF\uF900-\uFAFF]/gu;

function isRadicalArea(ch) {
  const cp = ch.codePointAt(0);
  return (cp >= 0x2e80 && cp <= 0x2eff) || (cp >= 0x2f00 && cp <= 0x2fdf) || (cp >= 0xf900 && cp <= 0xfaff);
}

/**
 * @returns {{text: string, fixed: number, remaining: string[]}}
 *   fixed 已还原的字符数，remaining 是仍然认不出的字符（交给人工核对，不猜）
 */
export function normalizeImportedText(text) {
  const source = String(text ?? '');
  let fixed = 0;
  const text2 = source.replace(RADICAL_RE, (ch) => {
    const mapped = RADICAL_FIX[ch] ?? ch.normalize('NFKC');
    if (mapped !== ch) fixed += 1;
    return mapped;
  });
  const remaining = [...new Set([...text2].filter(isRadicalArea))];
  return { text: text2, fixed, remaining };
}

// ---------- 统一入口 ----------
export async function fileToText(file, onProgress, { structured = false } = {}) {
  const name = file.name.toLowerCase();
  let raw;
  if (name.endsWith('.pdf')) raw = { ...(await pdfToText(file)), kind: 'PDF' };
  else if (name.endsWith('.docx')) raw = { ...(await docxToText(file, { structured })), kind: 'DOCX' };
  else if (file.type.startsWith('image/')) raw = { ...(await imageToText(file, onProgress)), kind: '图片 OCR' };
  else if (name.endsWith('.doc')) throw new Error('旧版 .doc 不支持，请另存为 .docx 或 PDF');
  else throw new Error('只支持 PDF、DOCX 和图片（PNG/JPG）');

  const normalized = normalizeImportedText(raw.text);
  return { ...raw, text: normalized.text, fixed: normalized.fixed, remaining: normalized.remaining };
}
