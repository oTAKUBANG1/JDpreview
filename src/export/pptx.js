// PPTX 生成：把大纲排成 .pptx。
//
// 和 DOCX 一样手写最小 OOXML，复用 export/zip.js，不引第三方包。
// 结构上必须齐四件套才能让 PowerPoint / WPS 打开：presentation + slideMaster + slideLayout + theme。
// 少任何一件，Office 都会报「发现内容有问题」。
//
// 版式口径（写死在这里，也写进文档）：标题 + 要点两栏，两套模板（plain / accent）。
// 不做母版、不做动画、不做 SmartArt；文字都是可编辑的文本框，但**不承诺**任何版式还原——
// 因为导出的文件是重新排的，不是对已有 PPTX 做保真解析。

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { zipSync } from '../export/zip.js';
import { unzipEntries } from './unzip.js';
import { flattenPages } from '../deck/outline.js';
import { renderPage } from '../deck/layouts/index.js';
import { palette, PALETTES, SLIDE_SIZE as DESIGN_SLIDE_SIZE } from '../deck/design/tokens.js';

// 骨架：master + 11 个 layout + theme + contentTypes 这套结构由 python-pptx 在构建期生成
// （scripts/build-pptx-base.mjs）。不是我们手搓的 —— 手搓的版本 PowerPoint 打不开（见 CHANGELOG v1.7.0），
// 排查后确认问题在骨架层，所以这一层交给标准实现兜底，我们只负责往里填 slide 和主题参数。
// 来源：python-pptx（MIT），生成的是 ECMA-376 标准结构，不含任何第三方设计素材。
const BASE_PPTX = fileURLToPath(new URL('../../assets/pptx-base.pptx', import.meta.url));
const SLIDE_LAYOUT_TARGET = '../slideLayouts/slideLayout2.xml'; // python-pptx 默认模板的 Title and Content
const SLIDE_REL_BASE = 100;
let baseCache = null;
function loadBase() {
  if (!baseCache) baseCache = unzipEntries(readFileSync(BASE_PPTX));
  return baseCache;
}

const NS_A = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const NS_R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const NS_P = 'http://schemas.openxmlformats.org/presentationml/2006/main';
const NS_PKG_REL = 'http://schemas.openxmlformats.org/package/2006/relationships';

const MIME = {
  presentation:
    'application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml',
  slide: 'application/vnd.openxmlformats-officedocument.presentationml.slide+xml',
  master: 'application/vnd.openxmlformats-officedocument.presentationml.slideMaster+xml',
  layout: 'application/vnd.openxmlformats-officedocument.presentationml.slideLayout+xml',
  theme: 'application/vnd.openxmlformats-officedocument.theme+xml',
  presProps: 'application/vnd.openxmlformats-officedocument.presentationml.presProps+xml',
  viewProps: 'application/vnd.openxmlformats-officedocument.presentationml.viewProps+xml',
  tableStyles: 'application/vnd.openxmlformats-officedocument.presentationml.tableStyles+xml',
  core: 'application/vnd.openxmlformats-package.core-properties+xml',
  app: 'application/vnd.openxmlformats-officedocument.extended-properties+xml',
};

/** 画幅从 tokens 统一取，避免两份常量漂移 */
export const SLIDE_SIZE = DESIGN_SLIDE_SIZE;

/**
 * 主题 = 8 个语义色（来自 tokens 的 PALETTES）+ 一条装饰条。
 * 颜色不再单独定义，避免「token 里改了、这里没改」。
 * bar.color 用语义色名，渲染时再取值。
 */
const PALETTE_NAMES = Object.keys(PALETTES);

const BARS = {
  plain: null,
  accent: { color: 'accent', cy: 457200 },
  cobalt: { color: 'accent', cy: 152400 },
  forest: { color: 'accent', cy: 304800 },
  editorial: { color: 'accent', cy: 457200 },
};

export function esc(text) {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '');
}

function run(text, { sz, b, color }) {
  const attrs = [
    'lang="zh-CN"',
    'altLang="en-US"',
    `sz="${sz}"`,
    b ? 'b="1"' : '',
    'dirty="0"',
  ]
    .filter(Boolean)
    .join(' ');
  return `<a:r><a:rPr ${attrs}><a:solidFill><a:srgbClr val="${color}"/></a:solidFill><a:latin typeface="+mn-lt"/><a:ea typeface="+mn-ea"/></a:rPr><a:t>${esc(text)}</a:t></a:r>`;
}

// —— 版式渲染：把 layouts 返回的结构描述变成 PPTX 的 shape ——
//
// 版式层只给「有什么、在哪、写什么」，这里负责翻译成 OOXML。
// 同一个结构后面还要喂给网页预览（PLAN T501），所以这层不允许夹带任何版式逻辑。

const EMU_PER_PT = 12700;

/** 一个段落的 XML。bullet=true 时加项目符号 */
function paraXml(p, colors) {
  const sz = Math.round((p.size ?? 18) * 100); // a:rPr 的 sz 单位是 1/100 pt
  const attrs = ['lang="zh-CN"', 'altLang="en-US"', `sz="${sz}"`, p.bold ? 'b="1"' : '', 'dirty="0"']
    .filter(Boolean)
    .join(' ');
  const color = p.color || colors.muted;
  const pPr = p.bullet
    ? '<a:pPr marL="285750" indent="-285750"><a:buFont typeface="Arial"/><a:buChar char="•"/></a:pPr>'
    : p.align
      ? `<a:pPr algn="${p.align}"/>`
      : '';
  return `<a:p>${pPr}<a:r><a:rPr ${attrs}><a:solidFill><a:srgbClr val="${color}"/></a:solidFill><a:latin typeface="+mn-lt"/><a:ea typeface="+mn-ea"/></a:rPr><a:t>${esc(p.text)}</a:t></a:r><a:endParaRPr lang="zh-CN" dirty="0"/></a:p>`;
}

/**
 * 表格：p:graphicFrame + a:tbl。
 * 注意它不是 <p:sp>，所以统计形状和做兼容性检查时要单独算。
 * 单元格的填充和边框全部手写（不靠 tableStyleId），不同 Office 版本看起来才一致。
 */
function tableXml(shape, id, colors) {
  const { box, headers = [], rows = [], widths = [], rowH = 300000 } = shape;
  const frame = `<a:off x="${Math.round(box.x)}" y="${Math.round(box.y)}"/><a:ext cx="${Math.round(box.cx)}" cy="${Math.round(box.cy)}"/>`;
  const grid = widths.map((w) => `<a:gridCol w="${Math.round(w)}"/>`).join('');
  const border = (side) => `<a:ln${side} w="6350"><a:solidFill><a:srgbClr val="${colors.border}"/></a:solidFill></a:ln${side}>`;

  const cell = (value, { header = false, band = false } = {}) => {
    const color = header ? colors.onAccent : colors.text;
    const fill = header ? colors.accent : band ? colors.surface : colors.bg;
    const sz = header ? 1400 : 1300;
    return `<a:tc>
      <a:txBody>
        <a:bodyPr/><a:lstStyle/>
        <a:p><a:r><a:rPr lang="zh-CN" sz="${sz}"${header ? ' b="1"' : ''} dirty="0"><a:solidFill><a:srgbClr val="${color}"/></a:solidFill><a:latin typeface="+mn-lt"/><a:ea typeface="+mn-ea"/></a:rPr><a:t>${esc(value)}</a:t></a:r><a:endParaRPr lang="zh-CN" dirty="0"/></a:p>
      </a:txBody>
      <a:tcPr marL="91440" marR="91440" marT="45720" marB="45720" anchor="ctr">
        ${border('L')}${border('R')}${border('T')}${border('B')}
        <a:solidFill><a:srgbClr val="${fill}"/></a:solidFill>
      </a:tcPr>
    </a:tc>`;
  };

  const rowsXml = [];
  if (headers.length) {
    rowsXml.push(`<a:tr h="${rowH}">${widths.map((_, i) => cell(headers[i] ?? '', { header: true })).join('')}</a:tr>`);
  }
  rows.forEach((row, ri) => {
    rowsXml.push(
      `<a:tr h="${rowH}">${widths.map((_, ci) => cell(row[ci] ?? '', { band: ri % 2 === 1 })).join('')}</a:tr>`,
    );
  });

  return `<p:graphicFrame>
    <p:nvGraphicFramePr>
      <p:cNvPr id="${id}" name="${esc(shape.name || 'Table')}"/>
      <p:cNvGraphicFramePr><a:graphicFrameLocks noGrp="1"/></p:cNvGraphicFramePr>
      <p:nvPr/>
    </p:nvGraphicFramePr>
    <p:xfrm>${frame}</p:xfrm>
    <a:graphic>
      <a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table">
        <a:tbl>
          <a:tblPr firstRow="${headers.length ? 1 : 0}" bandRow="1"/>
          <a:tblGrid>${grid}</a:tblGrid>
          ${rowsXml.join('')}
        </a:tbl>
      </a:graphicData>
    </a:graphic>
  </p:graphicFrame>`;
}

/**
 * 图片：p:pic + a:blip。blip 的 r:embed 要指向 slide rels 里的一张图。
 * relId 由 buildPptx 统一分配（它才知道整份 deck 有几张图）。
 */
function pictureXml(shape, id, relId, imgSize = null) {
  const box = fitBox(shape.box, imgSize);
  const alt = esc(shape.alt || '图片');
  return `<p:pic>
    <p:nvPicPr>
      <p:cNvPr id="${id}" name="Picture ${id}" descr="${alt}"/>
      <p:cNvPicPr><a:picLocks noChangeAspect="1"/></p:cNvPicPr>
      <p:nvPr/>
    </p:nvPicPr>
    <p:blipFill>
      <a:blip r:embed="${relId}"/>
      <a:stretch><a:fillRect/></a:stretch>
    </p:blipFill>
    <p:spPr>
      <a:xfrm><a:off x="${Math.round(box.x)}" y="${Math.round(box.y)}"/><a:ext cx="${Math.round(box.cx)}" cy="${Math.round(box.cy)}"/></a:xfrm>
      <a:prstGeom prst="rect"><a:avLst/></a:prstGeom>
    </p:spPr>
  </p:pic>`;
}

/**
 * 图片在框内按比例居中（contain）。
 *
 * 以前直接用 shape.box + a:stretch，图会被拉成框的形状 —— 长方形图放进方框就变形。
 * 这里按原始像素算缩放比，取较小的那个（完整显示），再居中。
 * 没拿到像素尺寸时退回原框（等价于老的拉伸行为，至少不会算错）。
 */
export function fitBox(box, imgSize) {
  const w0 = Number(imgSize?.width) || 0;
  const h0 = Number(imgSize?.height) || 0;
  if (!w0 || !h0) return box;
  const scale = Math.min(box.cx / w0, box.cy / h0);
  const cx = Math.round(w0 * scale);
  const cy = Math.round(h0 * scale);
  return {
    x: Math.round(box.x + (box.cx - cx) / 2),
    y: Math.round(box.y + (box.cy - cy) / 2),
    cx,
    cy,
  };
}

/** 一个 shape 的 XML。id 从 2 开始（1 是 spTree 自己） */
function shapeXml(shape, id, colors, imageRels) {
  if (shape.kind === 'image') {
    const rel = imageRels?.get(shape.mediaId);
    return pictureXml(shape, id, rel?.rId ?? 'rId1', rel?.size ?? null);
  }
  if (shape.kind === 'table') return tableXml(shape, id, colors);
  const { box } = shape;
  const frame = `<a:xfrm><a:off x="${Math.round(box.x)}" y="${Math.round(box.y)}"/><a:ext cx="${Math.round(box.cx)}" cy="${Math.round(box.cy)}"/></a:xfrm>`;

  if (shape.kind === 'rect') {
    const line = shape.line
      ? `<a:ln w="${Math.round(shape.line.width ?? 1)}"><a:solidFill><a:srgbClr val="${shape.line.color}"/></a:solidFill></a:ln>`
      : '<a:ln><a:noFill/></a:ln>';
    return `<p:sp>
      <p:nvSpPr><p:cNvPr id="${id}" name="${esc(shape.name || 'Rect')}"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
      <p:spPr>${frame}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:solidFill><a:srgbClr val="${shape.fill}"/></a:solidFill>${line}</p:spPr>
      <p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:endParaRPr lang="zh-CN" dirty="0"/></a:p></p:txBody>
    </p:sp>`;
  }

  const paragraphs = (shape.paragraphs ?? []).filter((p) => p && (p.text ?? '') !== '');
  const body = paragraphs.length
    ? paragraphs.map((p) => paraXml(p, colors)).join('')
    : '<a:p><a:endParaRPr lang="zh-CN" dirty="0"/></a:p>';
  return `<p:sp>
      <p:nvSpPr><p:cNvPr id="${id}" name="${esc(shape.name || 'Text')}"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr/></p:nvSpPr>
      <p:spPr>${frame}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/><a:ln><a:noFill/></a:ln></p:spPr>
      <p:txBody><a:bodyPr anchor="${shape.anchor || 't'}" wrap="square"${shape.align === 'ctr' ? ' anchorCtr="1"' : ''}><a:normAutofit/></a:bodyPr><a:lstStyle/>${body}</p:txBody>
    </p:sp>`;
}

/** 主题装饰条：一条压在最上面的纯色矩形。plain 没有 */
function decorBar(bar, colors, size) {
  if (!bar) return '';
  return `<p:sp>
      <p:nvSpPr><p:cNvPr id="90" name="Accent Bar"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
      <p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${size.cx}" cy="${bar.cy}"/></a:xfrm>
        <a:prstGeom prst="rect"><a:avLst/></a:prstGeom>
        <a:solidFill><a:srgbClr val="${colors[bar.color] ?? bar.color}"/></a:solidFill><a:ln><a:noFill/></a:ln></p:spPr>
      <p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:endParaRPr lang="zh-CN" dirty="0"/></a:p></p:txBody>
    </p:sp>`;
}

/** 页码：右下角小字 */
function pageNumber(n, total, colors, size) {
  const w = 1.0 * 914400;
  const h = 0.4 * 914400;
  return `<p:sp>
      <p:nvSpPr><p:cNvPr id="91" name="Page Number"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
      <p:spPr><a:xfrm><a:off x="${size.cx - 685800 - w}" y="${size.cy - 548640 - h}"/><a:ext cx="${w}" cy="${h}"/></a:xfrm>
        <a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/><a:ln><a:noFill/></a:ln></p:spPr>
      <p:txBody><a:bodyPr anchor="b"/><a:lstStyle/><a:p><a:pPr algn="r"/><a:r><a:rPr lang="zh-CN" sz="1000" dirty="0"><a:solidFill><a:srgbClr val="${colors.muted}"/></a:solidFill><a:latin typeface="+mn-lt"/><a:ea typeface="+mn-ea"/></a:rPr><a:t>${n} / ${total}</a:t></a:r><a:endParaRPr lang="zh-CN" dirty="0"/></a:p></p:txBody>
    </p:sp>`;
}

/**
 * 渲染一整页。
 * @param {object} page 大纲页
 * @param {object} ctx  { size, colors, template, bar, subtitle }
 * @param {object} info { index, total }
 */
export function slideXml(page, ctx, info = {}, renderedOverride = null) {
  const { size, colors, bar, imageRels } = ctx;
  const rendered = renderedOverride ?? renderPage(page, ctx);
  // 没拿到 relId 的图片（文件丢了 / 没传 media）整张跳过。
  // 不跳的话 r:embed 会兜底成 rId1（那是 layout 的关系），生成一个指向 layout 的图片引用。
  const usable = rendered.shapes.filter((s) => s.kind !== 'image' || imageRels?.get(s.mediaId));
  const shapes = usable.map((s, i) => shapeXml(s, i + 2, colors, imageRels)).join('\n');

  // 封面/章节/结尾不加页码：那几页本来就只有一个标题，加编号反而碎
  const showNo = !['cover', 'section', 'end'].includes(page.type) && info.total > 1;
  const no = showNo ? pageNumber(info.index + 1, info.total, colors, size) : '';

  const bg = `<p:bg><p:bgPr><a:solidFill><a:srgbClr val="${rendered.bg}"/></a:solidFill><a:effectLst/></p:bgPr></p:bg>`;

  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld xmlns:a="${NS_A}" xmlns:r="${NS_R}" xmlns:p="${NS_P}">
  <p:cSld>
    ${bg}
    <p:spTree>
      <p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
      <p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>
      ${decorBar(bar, colors, size)}
      ${shapes}
      ${no}
    </p:spTree>
  </p:cSld>
  <p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr>
</p:sld>`;
}
function applyTheme(themeXml, template) {
  const colors = palette(template);
  const accent = colors.accent;
  const ea = '微软雅黑';
  let out = themeXml;
  out = out.replace(/<a:accent1>[\s\S]*?<\/a:accent1>/, `<a:accent1><a:srgbClr val="${accent}"/></a:accent1>`);
  for (const block of ['majorFont', 'minorFont']) {
    out = out.replace(new RegExp(`<a:${block}>[\\s\\S]*?</a:${block}>`), (m) =>
      m
        // a:ea 在 Office 默认主题里是空串，中文实际走 script="Hans" 那条 —— 两处都要改
        .replace(/<a:ea typeface="[^"]*"\/>/, `<a:ea typeface="${ea}"/>`)
        .replace(/<a:font script="Hans" typeface="[^"]*"\/>/, `<a:font script="Hans" typeface="${ea}"/>`),
    );
  }
  return out;
}

export function buildPptx(deck, options = {}) {
  const media = options.media ?? null;
  const pages = flattenPages(deck);
  if (!pages.length) throw new Error('大纲里没有页面，无法导出 PPTX');
  const size = SLIDE_SIZE[deck.aspect] ?? SLIDE_SIZE['16:9'];
  const template = PALETTE_NAMES.includes(deck.template) ? deck.template : 'plain';
  const subtitle = deck.subtitle || '';
  const now = new Date().toISOString().replace(/\.\d+Z$/, 'Z');

  const base = loadBase();
  const files = [...base.entries()].map(([name, data]) => ({ name, data }));
  const set = (name, data) => {
    const i = files.findIndex((f) => f.name === name);
    if (i < 0) files.push({ name, data });
    else files[i] = { name, data };
  };
  const get = (name) => {
    const f = files.find((x) => x.name === name);
    return f ? f.data.toString('utf8') : '';
  };

  // 1. presentation：挂 slide 列表 + 设画幅
  let pres = get('ppt/presentation.xml');
  const idList = pages
    .map((_, i) => `<p:sldId id="${256 + i}" r:id="rId${SLIDE_REL_BASE + i}"/>`)
    .join('');
  pres = pres.replace(/<p:sldIdLst>[\s\S]*?<\/p:sldIdLst>/, '');
  pres = pres.replace('</p:sldMasterIdLst>', `</p:sldMasterIdLst><p:sldIdLst>${idList}</p:sldIdLst>`);
  pres = pres.replace(/<p:sldSz[^/]*\/>/, `<p:sldSz cx="${size.cx}" cy="${size.cy}"/>`);
  set('ppt/presentation.xml', pres);

  // 2. presentation 关系：每个 slide 一条
  let presRels = get('ppt/_rels/presentation.xml.rels');
  const slideRels = pages
    .map(
      (_, i) =>
        `<Relationship Id="rId${SLIDE_REL_BASE + i}" Type="${NS_R}/slide" Target="slides/slide${i + 1}.xml"/>`,
    )
    .join('');
  presRels = presRels.replace('</Relationships>', `${slideRels}</Relationships>`);
  set('ppt/_rels/presentation.xml.rels', presRels);

  // 3. slide 本体 + 各自的 layout 关系
  const colors = palette(template);
  const bar = BARS[template] ?? null;
  const ctx = { size, colors, template, bar, subtitle };

  // 先统一渲染一遍：既拿到图片清单（要分配 part 和 rels），也避免后面重复渲染
  const renderedPages = pages.map((page) => renderPage(page, ctx));
  const imageFiles = [];            // { name, data, ext }
  const imageExts = new Set();      // contentTypes 要为每种扩展名声明一次
  const imageByMedia = new Map();   // mediaId → { partName, ext }（同一张图只存一份）
  const pageImageRels = [];         // 每页 Map(mediaId → rId)

  renderedPages.forEach((rendered) => {
    const rels = new Map();
    let nextRid = 2; // rId1 固定给 slideLayout
    for (const shape of rendered.shapes) {
      if (shape.kind !== 'image' || !shape.mediaId || !media) continue;
      let entry = imageByMedia.get(shape.mediaId);
      if (!entry) {
        const found = media.read(shape.mediaId);
        if (!found) continue; // 图丢了就当这页没图，不让导出失败
        const meta = media.meta(shape.mediaId);
        const ext = found.mime === 'image/png' ? 'png' : found.mime === 'image/jpeg' ? 'jpg' : 'webp';
        entry = { partName: `image${imageFiles.length + 1}.${ext}`, ext, data: found.buffer, width: meta?.width ?? 0, height: meta?.height ?? 0 };
        imageFiles.push({ name: `ppt/media/${entry.partName}`, data: entry.data, ext });
        imageExts.add(ext);
        imageByMedia.set(shape.mediaId, entry);
        // 同一张图可能被多页引用，尺寸挂在 first-seen 上就够
      }
      // 顺带把图片像素尺寸带上，供 fitBox 算比例（entry 是 first-seen 的，同一张图只有一份）
      rels.set(shape.mediaId, {
        rId: `rId${nextRid++}`,
        size: { width: entry.width ?? 0, height: entry.height ?? 0 },
      });
    }
    pageImageRels.push(rels);
  });

  pages.forEach((page, i) => {
    const n = i + 1;
    const imageRels = pageImageRels[i];
    set(
      `ppt/slides/slide${n}.xml`,
      slideXml(page, { ...ctx, imageRels }, { index: i, total: pages.length }, renderedPages[i]),
    );
    set(
      `ppt/slides/_rels/slide${n}.xml.rels`,
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="${NS_PKG_REL}">
  <Relationship Id="rId1" Type="${NS_R}/slideLayout" Target="${SLIDE_LAYOUT_TARGET}"/>
  ${[...imageRels.entries()]
    .map(([mediaId, rel]) => `<Relationship Id="${rel.rId}" Type="${NS_R}/image" Target="../media/${imageByMedia.get(mediaId).partName}"/>`)
    .join('')}
</Relationships>`,
    );
  });

  // 图片文件本体
  for (const f of imageFiles) set(f.name, f.data);

  // 4. contentTypes：补 slide 声明
  let ct = get('[Content_Types].xml');
  // 图片按扩展名声明（Default），每种一次
  const imageDefaults = [...imageExts]
    .map((ext) => `<Default Extension="${ext}" ContentType="image/${ext === 'jpg' ? 'jpeg' : ext}"/>`)
    .join('');
  if (imageDefaults) ct = ct.replace('</Types>', `${imageDefaults}</Types>`);
  const overrides = pages
    .map((_, i) => `<Override PartName="/ppt/slides/slide${i + 1}.xml" ContentType="${MIME.slide}"/>`)
    .join('');
  ct = ct.replace('</Types>', `${overrides}</Types>`);
  set('[Content_Types].xml', ct);

  // 5. 主题：只改配色和字体
  set('ppt/theme/theme1.xml', applyTheme(get('ppt/theme/theme1.xml'), template));

  // 6. 文档属性：标题跟着演示标题走
  let core = get('docProps/core.xml');
  if (core) {
    core = core
      .replace(/<dc:title>[\s\S]*?<\/dc:title>/, `<dc:title>${esc(deck.title)}</dc:title>`)
      .replace(
        /<dcterms:modified[^>]*>[\s\S]*?<\/dcterms:modified>/,
        `<dcterms:modified xsi:type="dcterms:W3CDTF">${now}</dcterms:modified>`,
      );
    set('docProps/core.xml', core);
  }

  return zipSync(files);
}

export const PPTX_MIME =
  'application/vnd.openxmlformats-officedocument.presentationml.presentation';
