// PPTX 生成：把大纲排成 .pptx。
//
// 和 DOCX 一样手写最小 OOXML，复用 export/zip.js，不引第三方包。
// 结构上必须齐四件套才能让 PowerPoint / WPS 打开：presentation + slideMaster + slideLayout + theme。
// 少任何一件，Office 都会报「发现内容有问题」。
//
// 版式口径（写死在这里，也写进文档）：标题 + 要点两栏，两套模板（plain / accent）。
// 不做母版、不做动画、不做 SmartArt；文字都是可编辑的文本框，但**不承诺**任何版式还原——
// 因为导出的文件是重新排的，不是对已有 PPTX 做保真解析。

import { zipSync } from '../export/zip.js';
import { flattenPages } from '../deck/outline.js';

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
  plain: { bar: null, titleColor: '1F2937', bodyColor: '374151', bulletColor: '0F766E' },
  accent: { bar: { color: '0F766E', cy: 457200 }, titleColor: '0F766E', bodyColor: '374151', bulletColor: '0F766E' },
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

function run(text, { sz, b, color, font = '+mn-ea' }) {
  const attrs = [
    'lang="zh-CN"',
    'altLang="en-US"',
    `sz="${sz}"`,
    b ? 'b="1"' : '',
    'dirty="0"',
  ]
    .filter(Boolean)
    .join(' ');
  return `<a:r><a:rPr ${attrs}><a:solidFill><a:srgbClr val="${color}"/></a:solidFill><a:latin typeface="${font}"/><a:ea typeface="${font}"/></a:rPr><a:t>${esc(text)}</a:t></a:r>`;
}

function emptyP() {
  return '<a:p><a:endParaRPr lang="zh-CN" dirty="0"/></a:p>';
}

function titleBody(title, tpl, sz) {
  const color = TEMPLATES[tpl]?.titleColor ?? TEMPLATES.plain.titleColor;
  if (!String(title ?? '').trim()) return emptyP();
  return `<a:p>${run(title, { sz, b: true, color })}</a:p>`;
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
    <p:titleStyle><a:lvl1pPr algn="l"><a:defRPr sz="3600" b="1"><a:solidFill><a:schemeClr val="tx1"/></a:solidFill><a:latin typeface="+mn-ea"/><a:ea typeface="+mn-ea"/></a:defRPr></a:lvl1pPr></p:titleStyle>
    <p:bodyStyle><a:lvl1pPr marL="342900" indent="-342900"><a:buFont typeface="Arial"/><a:buChar char="•"/><a:defRPr sz="2000"><a:solidFill><a:schemeClr val="tx1"/></a:solidFill><a:latin typeface="+mn-ea"/><a:ea typeface="+mn-ea"/></a:defRPr></a:lvl1pPr></p:bodyStyle>
    <p:otherStyle><a:lvl1pPr><a:defRPr sz="1800"><a:solidFill><a:schemeClr val="tx1"/></a:solidFill></a:defRPr></a:lvl1pPr></p:otherStyle>
  </p:txStyles>
</p:sldMaster>`;
}

function themeXml() {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<a:theme xmlns:a="${NS_A}" name="JDpreview">
  <a:themeElements>
    <a:clrScheme name="JDpreview">
      <a:dk1><a:srgbClr val="1F2937"/></a:dk1>
      <a:lt1><a:srgbClr val="FFFFFF"/></a:lt1>
      <a:dk2><a:srgbClr val="374151"/></a:dk2>
      <a:lt2><a:srgbClr val="F3F4F6"/></a:lt2>
      <a:accent1><a:srgbClr val="0F766E"/></a:accent1>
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
export function buildPptx(deck) {
  const pages = flattenPages(deck);
  if (!pages.length) throw new Error('大纲里没有页面，无法导出 PPTX');
  const size = SLIDE_SIZE[deck.aspect] ?? SLIDE_SIZE['16:9'];
  const template = TEMPLATES[deck.template] ? deck.template : 'plain';
  const now = new Date().toISOString().replace(/\.\d+Z$/, 'Z');

  const files = [
    { name: '[Content_Types].xml', data: contentTypes(pages.length) },
    {
      name: '_rels/.rels',
      data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="${NS_PKG_REL}">
  <Relationship Id="rId1" Type="${NS_R}/officeDocument" Target="ppt/presentation.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>
  <Relationship Id="rId3" Type="${NS_R}/extended-properties" Target="docProps/app.xml"/>
</Relationships>`,
    },
    { name: 'ppt/presentation.xml', data: presentationXml(pages.length, size) },
    { name: 'ppt/_rels/presentation.xml.rels', data: presentationRels(pages.length) },
    {
      name: 'ppt/presProps.xml',
      data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:presentationPr xmlns:a="${NS_A}" xmlns:r="${NS_R}" xmlns:p="${NS_P}"/>`,
    },
    {
      name: 'ppt/viewProps.xml',
      data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:viewPr xmlns:a="${NS_A}" xmlns:r="${NS_R}" xmlns:p="${NS_P}">
  <p:normalViewPr><p:restoredLeft sz="15620"/><p:restoredTop sz="94660"/></p:normalViewPr>
  <p:gridSpacing cx="72008" cy="72008"/>
</p:viewPr>`,
    },
    {
      name: 'ppt/tableStyles.xml',
      data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<a:tblStyleLst xmlns:a="${NS_A}" def="{5C22544A-7EE6-4342-B048-85BDC9FD1C3A}"/>`,
    },
    { name: 'ppt/theme/theme1.xml', data: themeXml() },
    { name: 'ppt/slideMasters/slideMaster1.xml', data: slideMasterXml(size) },
    {
      name: 'ppt/slideMasters/_rels/slideMaster1.xml.rels',
      data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="${NS_PKG_REL}">
  <Relationship Id="rId1" Type="${NS_R}/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>
  <Relationship Id="rId2" Type="${NS_R}/theme" Target="../theme/theme1.xml"/>
</Relationships>`,
    },
    { name: 'ppt/slideLayouts/slideLayout1.xml', data: slideLayoutXml(size) },
    {
      name: 'ppt/slideLayouts/_rels/slideLayout1.xml.rels',
      data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="${NS_PKG_REL}">
  <Relationship Id="rId1" Type="${NS_R}/slideMaster" Target="../slideMasters/slideMaster1.xml"/>
</Relationships>`,
    },
    {
      name: 'docProps/core.xml',
      data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
  <dc:title>${esc(deck.title)}</dc:title>
  <dc:creator>简历 × JD 对齐 Agent</dc:creator>
  <cp:lastModifiedBy>简历 × JD 对齐 Agent</cp:lastModifiedBy>
  <dcterms:created xsi:type="dcterms:W3CDTF">${now}</dcterms:created>
  <dcterms:modified xsi:type="dcterms:W3CDTF">${now}</dcterms:modified>
</cp:coreProperties>`,
    },
    {
      name: 'docProps/app.xml',
      data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties">
  <Application>JDpreview</Application>
  <Slides>${pages.length}</Slides>
</Properties>`,
    },
  ];

  pages.forEach((page, i) => {
    const n = i + 1;
    files.push({
      name: `ppt/slides/slide${n}.xml`,
      data: slideXml(page, { template, aspect: deck.aspect, subtitle: deck.subtitle || '' }),
    });
    files.push({
      name: `ppt/slides/_rels/slide${n}.xml.rels`,
      data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="${NS_PKG_REL}">
  <Relationship Id="rId1" Type="${NS_R}/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>
</Relationships>`,
    });
  });

  return zipSync(files);
}

export const PPTX_MIME =
  'application/vnd.openxmlformats-officedocument.presentationml.presentation';
