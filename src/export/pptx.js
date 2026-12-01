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

/**
 * 幻灯片尺寸（EMU）。1 英寸 = 914400 EMU。
 * 16:9 = 13.333in × 7.5in，4:3 = 10in × 7.5in。这两组数 Office 自己也在用，别自己发明比例。
 */
export const SLIDE_SIZE = {
  '16:9': { cx: 12192000, cy: 6858000 },
  '4:3': { cx: 9144000, cy: 6858000 },
};

const TEMPLATES = {
  plain: { bar: null, titleColor: '1F2937', bodyColor: '374151', bulletColor: '0F766E', bg: 'FFFFFF', soft: 'F3F4F6' },
  accent: { bar: { color: '0F766E', cy: 457200 }, titleColor: '0F766E', bodyColor: '374151', bulletColor: '0F766E', bg: 'FFFFFF', soft: 'F0FDFA' },
  cobalt: { bar: { color: '2563EB', cy: 152400 }, titleColor: '1D4ED8', bodyColor: '334155', bulletColor: '2563EB', bg: 'FFFFFF', soft: 'EFF6FF' },
  forest: { bar: { color: '166534', cy: 304800 }, titleColor: '166534', bodyColor: '334155', bulletColor: '166534', bg: 'FFFFFF', soft: 'F0FDF4' },
  editorial: { bar: { color: '9A3412', cy: 457200 }, titleColor: '7C2D12', bodyColor: '292524', bulletColor: 'C2410C', bg: 'FFFCF8', soft: 'FFF7ED' },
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

function emptyP() {
  return '<a:p><a:endParaRPr lang="zh-CN" dirty="0"/></a:p>';
}

function titleBody(title, tpl, sz) {
  const color = TEMPLATES[tpl]?.titleColor ?? TEMPLATES.plain.titleColor;
  if (!String(title ?? '').trim()) return emptyP();
  // 显式左对齐：骨架的 Title and Content 版式把标题设成居中，内容页跟着继承会歪
  return `<a:p><a:pPr algn="l"/>${run(title, { sz, b: true, color })}</a:p>`;
}

function bulletsBody(bullets, tpl, sz) {
  const t = TEMPLATES[tpl] ?? TEMPLATES.plain;
  if (!bullets?.length) return emptyP();
  return bullets
    .map(
      (text) =>
        // 项目符号用 marL/indent 做悬挂缩进，长句换行时不会顶到圆点下面
        `<a:p><a:pPr marL="342900" indent="-342900"><a:buFont typeface="Arial"/><a:buChar char="•"/></a:pPr>${run(
          text,
          { sz, b: false, color: t.bodyColor },
        )}</a:p>`,
    )
    .join('');
}

function spTreeHeader() {
  return `<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
      <p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>`;
}

/** 为结构页提供轻量底色，导出与预览共用主题色。 */
function slideBackground(tpl, type) {
  const fill = type === 'cover' || type === 'section' || type === 'end' ? tpl.soft : tpl.bg;
  return `<p:bg><p:bgPr><a:solidFill><a:srgbClr val="${fill}"/></a:solidFill><a:effectLst/></p:bgPr></p:bg>`;
}

/** 装饰条：只有 accent 模板有，纯色矩形，不参与文字 */
function decorBar(tpl, size) {
  const bar = TEMPLATES[tpl]?.bar;
  if (!bar) return '';
  return `<p:sp>
        <p:nvSpPr><p:cNvPr id="80" name="Accent Bar"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
        <p:spPr>
          <a:xfrm><a:off x="0" y="0"/><a:ext cx="${size.cx}" cy="${bar.cy}"/></a:xfrm>
          <a:prstGeom prst="rect"><a:avLst/></a:prstGeom>
          <a:solidFill><a:srgbClr val="${bar.color}"/></a:solidFill>
          <a:ln><a:noFill/></a:ln>
        </p:spPr>
        <p:txBody><a:bodyPr/><a:lstStyle/>${emptyP()}</p:txBody>
      </p:sp>`;
}

/** 一个文本框。align: 'l' | 'ctr'；anchor: 't' | 'b' | 'ctr' */
function textBox({ id, name, ph, x, y, cx, cy, align = 'l', anchor = 't', inner }) {
  const phXml = ph === 'title' ? '<p:ph type="title"/>' : ph ? `<p:ph idx="${ph}"/>` : '<p:ph type="body"/>';
  const nvPr = ph ? `<p:nvPr>${phXml}</p:nvPr>` : '';
  return `<p:sp>
        <p:nvSpPr><p:cNvPr id="${id}" name="${name}"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr>${nvPr}</p:nvSpPr>
        <p:spPr>
          <a:xfrm><a:off x="${x}" y="${y}"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm>
          <a:prstGeom prst="rect"><a:avLst/></a:prstGeom>
        </p:spPr>
        <p:txBody>
          <a:bodyPr anchor="${anchor}" wrap="square"${align === 'ctr' ? ' anchorCtr="1"' : ''}><a:normAutofit/></a:bodyPr>
          <a:lstStyle/>
          ${inner}
        </p:txBody>
      </p:sp>`;
}

/**
 * 按页面类型排不同的版式。
 * 这不是"装饰"：封面/章节/结尾必须和内容页长得不一样，否则整份稿子读起来没有节奏。
 */
function slideXml(page, { template, aspect, subtitle = '' }) {
  const size = SLIDE_SIZE[aspect] ?? SLIDE_SIZE['16:9'];
  const tpl = TEMPLATES[template] ? template : 'plain';
  const hasBar = Boolean(TEMPLATES[tpl].bar);
  const type = page.type || 'content';
  const pad = 838200;
  const width = size.cx - pad * 2;
  const color = TEMPLATES[tpl]?.titleColor ?? TEMPLATES.plain.titleColor;

  // 封面：居中大标题 + 副标题（副标题没有就不画）
  if (type === 'cover') {
    const titleY = Math.round(size.cy * 0.3);
    const subY = titleY + 1500000;
    return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld xmlns:a="${NS_A}" xmlns:r="${NS_R}" xmlns:p="${NS_P}">
  <p:cSld>
    ${slideBackground(TEMPLATES[tpl], type)}
    <p:spTree>
      ${spTreeHeader()}
      ${decorBar(tpl, size)}
      ${textBox({
        id: 2,
        name: 'Cover Title',
        ph: 'title',
        x: pad,
        y: titleY,
        cx: width,
        cy: 1400000,
        align: 'ctr',
        anchor: 'b',
        inner: `<a:p><a:pPr algn="ctr"/>${run(page.title || '', { sz: 4400, b: true, color })}</a:p>`,
      })}
      ${
        subtitle
          ? textBox({
              id: 3,
              name: 'Cover Subtitle',
              ph: 1,
              x: pad,
              y: subY,
              cx: width,
              cy: 700000,
              align: 'ctr',
              anchor: 't',
              inner: `<a:p><a:pPr algn="ctr"/>${run(subtitle, { sz: 2000, b: false, color: TEMPLATES[tpl].bodyColor })}</a:p>`,
            })
          : ''
      }
    </p:spTree>
  </p:cSld>
  <p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr>
</p:sld>`;
  }

  // 章节过渡页：只有一句大标题，居中偏上
  if (type === 'section') {
    return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld xmlns:a="${NS_A}" xmlns:r="${NS_R}" xmlns:p="${NS_P}">
  <p:cSld>
    ${slideBackground(TEMPLATES[tpl], type)}
    <p:spTree>
      ${spTreeHeader()}
      ${decorBar(tpl, size)}
      ${textBox({
        id: 2,
        name: 'Section Title',
        ph: 'title',
        x: pad,
        y: Math.round(size.cy / 2 - 800000),
        cx: width,
        cy: 1600000,
        align: 'ctr',
        anchor: 'ctr',
        inner: `<a:p><a:pPr algn="ctr"/>${run(page.title || '', { sz: 4000, b: true, color })}</a:p>`,
      })}
    </p:spTree>
  </p:cSld>
  <p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr>
</p:sld>`;
  }

  // 结尾页：标题留空就是一张干净的收尾页（用户可以在编辑器里填字）
  if (type === 'end') {
    return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld xmlns:a="${NS_A}" xmlns:r="${NS_R}" xmlns:p="${NS_P}">
  <p:cSld>
    ${slideBackground(TEMPLATES[tpl], type)}
    <p:spTree>
      ${spTreeHeader()}
      ${decorBar(tpl, size)}
      ${textBox({
        id: 2,
        name: 'End Title',
        ph: 'title',
        x: pad,
        y: Math.round(size.cy / 2 - 700000),
        cx: width,
        cy: 1400000,
        align: 'ctr',
        anchor: 'ctr',
        inner: `<a:p><a:pPr algn="ctr"/>${run(page.title || '', { sz: 3600, b: true, color })}</a:p>`,
      })}
    </p:spTree>
  </p:cSld>
  <p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr>
</p:sld>`;
  }

  // 目录：标题 + 无项目符号的清单（条目里自带序号，再画圆点会重复）
  if (type === 'toc') {
    const top = hasBar ? 640080 : 457200;
    const titleH = 1000000;
    const bodyTop = top + titleH + 228600;
    const bodyH = size.cy - bodyTop - 365760;
    const lines = page.bullets ?? [];
    return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld xmlns:a="${NS_A}" xmlns:r="${NS_R}" xmlns:p="${NS_P}">
  <p:cSld>
    ${slideBackground(TEMPLATES[tpl], type)}
    <p:spTree>
      ${spTreeHeader()}
      ${decorBar(tpl, size)}
      ${textBox({
        id: 2,
        name: 'Toc Title',
        ph: 'title',
        x: pad,
        y: top,
        cx: width,
        cy: titleH,
        anchor: 'b',
        inner: `<a:p>${run(page.title || '目录', { sz: 3600, b: true, color })}</a:p>`,
      })}
      ${textBox({
        id: 3,
        name: 'Toc List',
        ph: 1,
        x: pad,
        y: bodyTop,
        cx: width,
        cy: bodyH,
        anchor: 't',
        inner: lines.length
          ? lines
              .map(
                (text) =>
                  `<a:p><a:pPr marL="0" indent="0"/>${run(text, { sz: 2200, b: false, color: TEMPLATES[tpl].bodyColor })}</a:p>`,
              )
              .join('')
          : emptyP(),
      })}
    </p:spTree>
  </p:cSld>
  <p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr>
</p:sld>`;
  }

  // 内容页：标题 + 要点（默认）
  const top = hasBar ? 640080 : 457200;
  const titleH = 1188720;
  const bodyTop = top + titleH + 182880;
  const bodyH = size.cy - bodyTop - 365760;

  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld xmlns:a="${NS_A}" xmlns:r="${NS_R}" xmlns:p="${NS_P}">
  <p:cSld>
    <p:spTree>
      ${spTreeHeader()}
      ${decorBar(tpl, size)}
      <p:sp>
        <p:nvSpPr><p:cNvPr id="2" name="Title 1"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr>
        <p:spPr>
          <a:xfrm><a:off x="${pad}" y="${top}"/><a:ext cx="${width}" cy="${titleH}"/></a:xfrm>
          <a:prstGeom prst="rect"><a:avLst/></a:prstGeom>
        </p:spPr>
        <p:txBody>
          <a:bodyPr anchor="b" wrap="square"><a:normAutofit/></a:bodyPr>
          <a:lstStyle/>
          ${titleBody(page.title, tpl, 3600)}
        </p:txBody>
      </p:sp>
      <p:sp>
        <p:nvSpPr><p:cNvPr id="3" name="Content 2"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph idx="1"/></p:nvPr></p:nvSpPr>
        <p:spPr>
          <a:xfrm><a:off x="${pad}" y="${bodyTop}"/><a:ext cx="${width}" cy="${bodyH}"/></a:xfrm>
          <a:prstGeom prst="rect"><a:avLst/></a:prstGeom>
        </p:spPr>
        <p:txBody>
          <a:bodyPr anchor="t" wrap="square"><a:normAutofit/></a:bodyPr>
          <a:lstStyle/>
          ${bulletsBody(page.bullets, tpl, 2000)}
        </p:txBody>
      </p:sp>
    </p:spTree>
  </p:cSld>
  <p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr>
</p:sld>`;
}

function slideLayoutXml(size) {
  const pad = 838200;
  const width = size.cx - pad * 2;
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sldLayout xmlns:a="${NS_A}" xmlns:r="${NS_R}" xmlns:p="${NS_P}" type="titleAndContent" preserve="1">
  <p:cSld name="Title and Content">
    <p:spTree>
      ${spTreeHeader()}
      <p:sp>
        <p:nvSpPr><p:cNvPr id="2" name="Title 1"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr>
        <p:spPr><a:xfrm><a:off x="${pad}" y="457200"/><a:ext cx="${width}" cy="1188720"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr>
        <p:txBody><a:bodyPr anchor="b" wrap="square"/><a:lstStyle/>${emptyP()}</p:txBody>
      </p:sp>
      <p:sp>
        <p:nvSpPr><p:cNvPr id="3" name="Content 2"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph idx="1"/></p:nvPr></p:nvSpPr>
        <p:spPr><a:xfrm><a:off x="${pad}" y="1737360"/><a:ext cx="${width}" cy="4389120"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr>
        <p:txBody><a:bodyPr anchor="t" wrap="square"/><a:lstStyle/>${emptyP()}</p:txBody>
      </p:sp>
    </p:spTree>
  </p:cSld>
  <p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr>
</p:sldLayout>`;
}

function slideMasterXml(size) {
  const pad = 838200;
  const width = size.cx - pad * 2;
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sldMaster xmlns:a="${NS_A}" xmlns:r="${NS_R}" xmlns:p="${NS_P}">
  <p:cSld>
    <p:bg><p:bgRef idx="1001"><a:schemeClr val="bg1"/></p:bgRef></p:bg>
    <p:spTree>
      ${spTreeHeader()}
      <p:sp>
        <p:nvSpPr><p:cNvPr id="2" name="Title Placeholder 1"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr>
        <p:spPr><a:xfrm><a:off x="${pad}" y="457200"/><a:ext cx="${width}" cy="1188720"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr>
        <p:txBody><a:bodyPr anchor="b" wrap="square"/><a:lstStyle/>${emptyP()}</p:txBody>
      </p:sp>
      <p:sp>
        <p:nvSpPr><p:cNvPr id="3" name="Text Placeholder 2"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph type="body" idx="1"/></p:nvPr></p:nvSpPr>
        <p:spPr><a:xfrm><a:off x="${pad}" y="1737360"/><a:ext cx="${width}" cy="4389120"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr>
        <p:txBody><a:bodyPr anchor="t" wrap="square"/><a:lstStyle/>${emptyP()}</p:txBody>
      </p:sp>
    </p:spTree>
  </p:cSld>
  <p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/>
  <p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst>
  <p:txStyles>
    <p:titleStyle><a:lvl1pPr algn="l"><a:defRPr sz="3600" b="1"><a:solidFill><a:schemeClr val="tx1"/></a:solidFill><a:latin typeface="+mn-lt"/><a:ea typeface="+mn-ea"/></a:defRPr></a:lvl1pPr></p:titleStyle>
    <p:bodyStyle><a:lvl1pPr marL="342900" indent="-342900"><a:buFont typeface="Arial"/><a:buChar char="•"/><a:defRPr sz="2000"><a:solidFill><a:schemeClr val="tx1"/></a:solidFill><a:latin typeface="+mn-lt"/><a:ea typeface="+mn-ea"/></a:defRPr></a:lvl1pPr></p:bodyStyle>
    <p:otherStyle><a:lvl1pPr><a:defRPr sz="1800"><a:solidFill><a:schemeClr val="tx1"/></a:solidFill></a:defRPr></a:lvl1pPr></p:otherStyle>
  </p:txStyles>
</p:sldMaster>`;
}

function themeXml(template) {
  const t = TEMPLATES[template] ?? TEMPLATES.plain;
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<a:theme xmlns:a="${NS_A}" name="JDpreview">
  <a:themeElements>
    <a:clrScheme name="JDpreview">
      <a:dk1><a:srgbClr val="${t.titleColor}"/></a:dk1>
      <a:lt1><a:srgbClr val="${t.bg}"/></a:lt1>
      <a:dk2><a:srgbClr val="${t.bodyColor}"/></a:dk2>
      <a:lt2><a:srgbClr val="${t.soft}"/></a:lt2>
      <a:accent1><a:srgbClr val="${t.bulletColor}"/></a:accent1>
      <a:accent2><a:srgbClr val="0EA5E9"/></a:accent2>
      <a:accent3><a:srgbClr val="F59E0B"/></a:accent3>
      <a:accent4><a:srgbClr val="10B981"/></a:accent4>
      <a:accent5><a:srgbClr val="8B5CF6"/></a:accent5>
      <a:accent6><a:srgbClr val="EF4444"/></a:accent6>
      <a:hlink><a:srgbClr val="0EA5E9"/></a:hlink>
      <a:folHlink><a:srgbClr val="8B5CF6"/></a:folHlink>
    </a:clrScheme>
    <a:fontScheme name="JDpreview">
      <a:majorFont>
        <a:latin typeface="Calibri"/>
        <a:ea typeface="Microsoft YaHei"/>
        <a:cs typeface=""/>
      </a:majorFont>
      <a:minorFont>
        <a:latin typeface="Calibri"/>
        <a:ea typeface="Microsoft YaHei"/>
        <a:cs typeface=""/>
      </a:minorFont>
    </a:fontScheme>
    <a:fmtScheme name="JDpreview">
      <a:fillStyleLst>
        <a:solidFill><a:schemeClr val="phClr"/></a:solidFill>
        <a:solidFill><a:schemeClr val="phClr"><a:tint val="50000"/></a:schemeClr></a:solidFill>
        <a:solidFill><a:schemeClr val="phClr"><a:shade val="80000"/></a:schemeClr></a:solidFill>
      </a:fillStyleLst>
      <a:lnStyleLst>
        <a:ln w="6350" cap="flat" cmpd="sng" algn="ctr"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:prstDash val="solid"/></a:ln>
        <a:ln w="12700" cap="flat" cmpd="sng" algn="ctr"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:prstDash val="solid"/></a:ln>
        <a:ln w="19050" cap="flat" cmpd="sng" algn="ctr"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:prstDash val="solid"/></a:ln>
      </a:lnStyleLst>
      <a:effectStyleLst>
        <a:effectStyle><a:effectLst/></a:effectStyle>
        <a:effectStyle><a:effectLst/></a:effectStyle>
        <a:effectStyle><a:effectLst/></a:effectStyle>
      </a:effectStyleLst>
      <a:bgFillStyleLst>
        <a:solidFill><a:schemeClr val="phClr"/></a:solidFill>
        <a:solidFill><a:schemeClr val="phClr"><a:tint val="95000"/></a:schemeClr></a:solidFill>
        <a:solidFill><a:schemeClr val="phClr"><a:shade val="90000"/></a:schemeClr></a:solidFill>
      </a:bgFillStyleLst>
    </a:fmtScheme>
  </a:themeElements>
</a:theme>`;
}

function presentationXml(slideCount, size) {
  const ids = Array.from(
    { length: slideCount },
    (_, i) => `<p:sldId id="${256 + i}" r:id="rId${i + 2}"/>`,
  ).join('');
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:presentation xmlns:a="${NS_A}" xmlns:r="${NS_R}" xmlns:p="${NS_P}" saveSubsetFonts="1">
  <p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst>
  <p:sldIdLst>${ids}</p:sldIdLst>
  <p:sldSz cx="${size.cx}" cy="${size.cy}"/>
  <p:notesSz cx="6858000" cy="9144000"/>
</p:presentation>`;
}

function presentationRels(slideCount) {
  const slideRels = Array.from(
    { length: slideCount },
    (_, i) =>
      `<Relationship Id="rId${i + 2}" Type="${NS_R}/slide" Target="slides/slide${i + 1}.xml"/>`,
  ).join('');
  const base = slideCount + 2;
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="${NS_PKG_REL}">
  <Relationship Id="rId1" Type="${NS_R}/slideMaster" Target="slideMasters/slideMaster1.xml"/>
  ${slideRels}
  <Relationship Id="rId${base}" Type="${NS_R}/theme" Target="theme/theme1.xml"/>
  <Relationship Id="rId${base + 1}" Type="${NS_R}/presProps" Target="presProps.xml"/>
  <Relationship Id="rId${base + 2}" Type="${NS_R}/viewProps" Target="viewProps.xml"/>
  <Relationship Id="rId${base + 3}" Type="${NS_R}/tableStyles" Target="tableStyles.xml"/>
</Relationships>`;
}

function contentTypes(slideCount) {
  const slides = Array.from(
    { length: slideCount },
    (_, i) =>
      `<Override PartName="/ppt/slides/slide${i + 1}.xml" ContentType="${MIME.slide}"/>`,
  ).join('\n  ');
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/ppt/presentation.xml" ContentType="${MIME.presentation}"/>
  <Override PartName="/ppt/slideMasters/slideMaster1.xml" ContentType="${MIME.master}"/>
  <Override PartName="/ppt/slideLayouts/slideLayout1.xml" ContentType="${MIME.layout}"/>
  <Override PartName="/ppt/theme/theme1.xml" ContentType="${MIME.theme}"/>
  <Override PartName="/ppt/presProps.xml" ContentType="${MIME.presProps}"/>
  <Override PartName="/ppt/viewProps.xml" ContentType="${MIME.viewProps}"/>
  <Override PartName="/ppt/tableStyles.xml" ContentType="${MIME.tableStyles}"/>
  <Override PartName="/docProps/core.xml" ContentType="${MIME.core}"/>
  <Override PartName="/docProps/app.xml" ContentType="${MIME.app}"/>
  ${slides}
</Types>`;
}

/**
 * @param {object} deck 已 normalize 的大纲
 * @returns {Buffer} .pptx
 */
// —— 主题：只改配色和字体，结构沿用骨架 ——
// 为什么不一并重写 theme：theme 的结构自己写很容易踩 PowerPoint 的校验（这次排查就吃过亏），
// 而配色和字体只受数值影响，改这两处风险最低。
function applyTheme(themeXml, template) {
  const t = TEMPLATES[template] ?? TEMPLATES.plain;
  const accent = t.bulletColor || t.titleColor;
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

export function buildPptx(deck) {
  const pages = flattenPages(deck);
  if (!pages.length) throw new Error('大纲里没有页面，无法导出 PPTX');
  const size = SLIDE_SIZE[deck.aspect] ?? SLIDE_SIZE['16:9'];
  const template = TEMPLATES[deck.template] ? deck.template : 'plain';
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
  pages.forEach((page, i) => {
    const n = i + 1;
    set(`ppt/slides/slide${n}.xml`, slideXml(page, { template, aspect: deck.aspect, subtitle }));
    set(
      `ppt/slides/_rels/slide${n}.xml.rels`,
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="${NS_PKG_REL}">
  <Relationship Id="rId1" Type="${NS_R}/slideLayout" Target="${SLIDE_LAYOUT_TARGET}"/>
</Relationships>`,
    );
  });

  // 4. contentTypes：补 slide 声明
  let ct = get('[Content_Types].xml');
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
