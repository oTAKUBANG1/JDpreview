// DOCX 生成：把「对齐版简历」纯文本（## 标题 / - 条目 / 普通行）排成 Word 稿件。
// 只写最小的 OOXML 子集：document + styles + rels，不引 docx 库。
// 版式目标是「WPS/Word 打开不掉字、标题层级正确、可继续编辑」，不追求精美模板。
import { zipSync } from './zip.js';

const MIME = {
  document:
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml',
  styles: 'application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml',
  core: 'application/vnd.openxmlformats-package.core-properties+xml',
  header: 'application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml',
  footer: 'application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml',
  numbering: 'application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml',
};

function xmlEscape(text) {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function run(text, opts = {}) {
  const rPr = opts.bold ? '<w:rPr><w:b/><w:bCs/></w:rPr>' : '';
  return `<w:r>${rPr}<w:t xml:space="preserve">${xmlEscape(text)}</w:t></w:r>`;
}

function paragraph(inner, pPr = '') {
  return `<w:p>${pPr ? `<w:pPr>${pPr}</w:pPr>` : ''}${inner}</w:p>`;
}

/** 文本 → 段落 XML。空行不生成段落（靠段后距拉开），避免分页时出现半屏空白。 */
export function textToParagraphs(text, template) {
  const out = [];
  let firstContent = true;
  for (const raw of String(text ?? '').split('\n')) {
    const line = raw.trim();
    if (!line) continue;
    if (line.startsWith('## ')) {
      firstContent = false;
      out.push(paragraph(run(line.slice(3).trim()), '<w:pStyle w:val="Heading1"/>'));
      continue;
    }
    if (firstContent && template?.nameColor) {
      out.push(paragraph(run(line), '<w:pStyle w:val="ResumeName"/>'));
      firstContent = false;
      continue;
    }
    firstContent = false;
    if (/^[-–—•·]\s+/.test(line)) {
      const body = line.replace(/^[-–—•·]\s+/, '');
      // 真列表：numPr 引用 numbering.xml 里的定义。
      // 以前是手写「• 」前缀，Word 里改不了符号、也不能多级。
      out.push(
        paragraph(
          run(body),
          '<w:pStyle w:val="ListParagraph"/><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr>',
        ),
      );
      continue;
    }
    out.push(paragraph(run(line)));
  }
  return out.join('');
}

/**
 * 三套排版预设。字段含义：
 * size 是「半磅」（Word 的 w:sz 就是这么记的，21 = 10.5pt）；
 * lineHeight 是行距的 1/240（300 = 1.25 倍）；margins 单位是 twip（1/20 磅）。
 * 只动这几项，不动内容——模板不该改变写了什么。
 */
export const DOCX_TEMPLATES = {
  plain: {
    label: '朴素（默认）',
    font: { ascii: 'Calibri', eastAsia: '等线' },
    size: 21,
    lineHeight: 300,
    spacingAfter: 80,
    margins: { top: 1134, right: 1134, bottom: 1134, left: 1134 },
    header: '',
    footer: '',
    headingStyle: 'line',
  },
  compact: {
    label: '紧凑（内容多时用）',
    font: { ascii: 'Calibri', eastAsia: '微软雅黑' },
    size: 20,
    lineHeight: 276,
    spacingAfter: 56,
    margins: { top: 900, right: 900, bottom: 900, left: 900 },
    header: '',
    footer: '第 %PAGE% 页',
    headingStyle: 'line',
  },
  roomy: {
    label: '舒展（带页眉）',
    font: { ascii: 'Calibri', eastAsia: '宋体' },
    size: 22,
    lineHeight: 360,
    spacingAfter: 120,
    margins: { top: 1440, right: 1440, bottom: 1440, left: 1440 },
    header: '简历',
    footer: '页码',
    headingStyle: 'line',
  },
  ats: {
    label: 'ATS 友好（单栏）', font: { ascii: 'Arial', eastAsia: '等线' },
    size: 21, lineHeight: 290, spacingAfter: 72,
    margins: { top: 1020, right: 1134, bottom: 1020, left: 1134 }, header: '', footer: '',
    headingColor: '111827', nameColor: '111827',
    headingStyle: 'plain',
  },
  blue: {
    label: '商务蓝', font: { ascii: 'Aptos', eastAsia: '微软雅黑' },
    size: 21, lineHeight: 300, spacingAfter: 85,
    margins: { top: 1134, right: 1134, bottom: 1134, left: 1134 }, header: '', footer: '',
    headingColor: '1D4ED8', nameColor: '1D4ED8',
    headingStyle: 'block',
  },
  sidebar: {
    // 用表格实现两栏，很多 ATS 读不到表格里的文字 —— 名字里就写清楚，别只写在文档里
    label: '两栏侧边（左技能 / 右经历）· 不建议网申',
    font: { ascii: 'Aptos', eastAsia: '微软雅黑' },
    size: 20, lineHeight: 280, spacingAfter: 60,
    margins: { top: 1000, right: 1000, bottom: 1000, left: 1000 },
    header: '', footer: '',
    headingColor: '0F766E', nameColor: '0F766E',
    headingStyle: 'line',
    layout: 'sidebar',
    sidebarFill: 'E6EFEC',
  },
  teal: {
    label: '沉静青绿', font: { ascii: 'Calibri', eastAsia: '等线' },
    size: 21, lineHeight: 312, spacingAfter: 92,
    margins: { top: 1180, right: 1180, bottom: 1180, left: 1180 }, header: '', footer: '',
    headingColor: '0F766E', nameColor: '0F766E',
    headingStyle: 'block',
  },
};

export function getDocxTemplate(name) {
  return DOCX_TEMPLATES[name] ?? DOCX_TEMPLATES.plain;
}

// —— 两栏侧边布局 ——
// DOCX 里做「左窄右宽」最稳的是无边框表格，而不是分节两栏（分节两栏会等宽且难控制）。
// 左栏放技能/教育/证书这类短块，右栏放经历 —— 这是现在主流简历最常见的结构。

/** 按 `## 标题` 把文本切成 { 头部, 区块[] }。头部是第一个标题之前的姓名/联系方式。 */
export function splitIntoSections(text) {
  const header = [];
  const sections = [];
  let current = null;
  for (const raw of String(text ?? '').split('\n')) {
    const line = raw.trim();
    if (!line) continue;
    if (line.startsWith('## ')) {
      current = { heading: line.slice(3).trim(), lines: [] };
      sections.push(current);
    } else if (current) {
      current.lines.push(line);
    } else {
      header.push(line);
    }
  }
  return { header, sections };
}

/** 哪些区块放左栏（侧边）。不匹配的一律进右栏（主栏）。 */
const SIDEBAR_HEADING_RE = /技能|证书|语言|教育|联系方式|个人优势|核心能力|资格|荣誉|获奖/i;

/** 一个单元格里的一串段落 */
function cellXml(lines, tpl, { sidebar = false } = {}) {
  const out = [];
  for (const line of lines) {
    if (line.startsWith('## ')) {
      out.push(paragraph(run(line.slice(3).trim()), '<w:pStyle w:val="Heading1"/>'));
      continue;
    }
    if (/^[-–—•·]\s+/.test(line)) {
      const body = line.replace(/^[-–—•·]\s+/, '');
      out.push(
        paragraph(
          run(body),
          '<w:pStyle w:val="ListParagraph"/><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr>',
        ),
      );
      continue;
    }
    // 侧栏里的普通行用小一号灰字，视觉上比主栏弱
    out.push(
      paragraph(
        run(line),
        sidebar ? '<w:spacing w:after="40"/>' : '',
      ),
    );
  }
  return out.join('');
}

/**
 * 两栏正文。返回 { body, ok }：ok=false 表示没法分栏（一侧为空），调用方应退回单栏。
 */
export function sidebarBody(text, tpl) {
  const { header, sections } = splitIntoSections(text);
  const left = sections.filter((s) => SIDEBAR_HEADING_RE.test(s.heading));
  const right = sections.filter((s) => !SIDEBAR_HEADING_RE.test(s.heading));
  // 一侧空着就分不了栏：硬做会得到半页空白，不如退回单栏
  if (!left.length || !right.length) return { ok: false, body: '' };

  const m = tpl.margins;
  const usable = 11906 - m.left - m.right;
  const leftW = Math.round(usable * 0.32);
  const rightW = usable - leftW;

  // 左栏标题去掉下划线：单元格里的段落边框画不到栏宽（比底纹短一截），压在底色上更明显。
  // 底纹本身已经把区块分开了，不需要再画线。
  // keepNext 也要关：Heading1 带 keepNext 会「拉着下一段一起走」，两栏里每个区块标题都是
  // Heading1，一串 keepNext 叠起来可能把整张表推到下一页，首页就空了（N3 的候选因之一）。
  const noBorder = '<w:pBdr><w:top w:val="nil"/><w:left w:val="nil"/><w:bottom w:val="nil"/><w:right w:val="nil"/></w:pBdr><w:keepNext w:val="0"/>';
  const leftXml = left
    .map((s) => `<w:p><w:pPr><w:pStyle w:val="Heading1"/>${noBorder}</w:pPr>${run(s.heading)}</w:p>${cellXml(s.lines, tpl, { sidebar: true })}`)
    .join('');
  const rightXml = right
    .map((s) => `<w:p><w:pPr><w:pStyle w:val="Heading1"/><w:keepNext w:val="0"/></w:pPr>${run(s.heading)}</w:p>${cellXml(s.lines, tpl)}`)
    .join('');

  // 姓名用 ResumeName（大号加粗），后面的联系方式用 ContactLine（灰色小字）。
  // 注意这里不能用 cellXml —— 它不认这两种样式，会被排成普通正文（v1.12 真机截图发现的）。
  const headerXml = header
    .map((line, i) => {
      if (i === 0 && tpl.nameColor) {
        return paragraph(run(line), '<w:pStyle w:val="ResumeName"/>');
      }
      return paragraph(run(line), '<w:pStyle w:val="ContactLine"/>');
    })
    .join('');

  const body = `${headerXml}
    <w:tbl>
      <w:tblPr>
        <w:tblW w:w="${usable}" w:type="dxa"/>
        <w:tblLayout w:type="fixed"/>
        <w:tblBorders>
          <w:top w:val="none" w:sz="0" w:space="0" w:color="auto"/>
          <w:left w:val="none" w:sz="0" w:space="0" w:color="auto"/>
          <w:bottom w:val="none" w:sz="0" w:space="0" w:color="auto"/>
          <w:right w:val="none" w:sz="0" w:space="0" w:color="auto"/>
          <w:insideH w:val="none" w:sz="0" w:space="0" w:color="auto"/>
          <w:insideV w:val="none" w:sz="0" w:space="0" w:color="auto"/>
        </w:tblBorders>
        <w:tblCellMar><w:left w:w="0" w:type="dxa"/><w:right w:w="200" w:type="dxa"/></w:tblCellMar>
      </w:tblPr>
      <w:tblGrid><w:gridCol w:w="${leftW}"/><w:gridCol w:w="${rightW}"/></w:tblGrid>
      <w:tr>
        <w:tc><w:tcPr><w:tcW w:w="${leftW}" w:type="dxa"/>
          <w:shd w:val="clear" w:color="auto" w:fill="${tpl.sidebarFill ?? 'E6EFEC'}"/>
          <w:tcMar><w:left w:w="160" w:type="dxa"/><w:right w:w="160" w:type="dxa"/><w:top w:w="120" w:type="dxa"/></w:tcMar>
        </w:tcPr>${leftXml}</w:tc>
        <w:tc><w:tcPr><w:tcW w:w="${rightW}" w:type="dxa"/></w:tcPr>${rightXml}</w:tc>
      </w:tr>
    </w:tbl>
    <w:p/>`;
  return { ok: true, body };
}

export function documentXml(text, template) {
  const tpl = template ?? DOCX_TEMPLATES.plain;
  const m = tpl.margins;
  // 只有带页眉的模板才引入 r: 命名空间和 headerReference，避免改动默认产物的字节
  const needR = tpl.header || tpl.footer;
  const nsR = needR ? ' xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"' : '';
  const headerRef = tpl.header ? '\n      <w:headerReference w:type="default" r:id="rId2"/>' : '';
  const footerRef = tpl.footer ? '\n      <w:footerReference w:type="default" r:id="rId4"/>' : '';
  const body =
    tpl.layout === 'sidebar'
      ? (() => {
          const sb = sidebarBody(text, tpl);
          return sb.ok ? sb.body : textToParagraphs(text, tpl);
        })()
      : textToParagraphs(text, tpl);

  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"${nsR}>
  <w:body>
    ${body}
    <w:sectPr>${headerRef}${footerRef}
      <w:pgSz w:w="11906" w:h="16838"/>
      <w:pgMar w:top="${m.top}" w:right="${m.right}" w:bottom="${m.bottom}" w:left="${m.left}" w:header="851" w:footer="992" w:gutter="0"/>
    </w:sectPr>
  </w:body>
</w:document>`;
}

/**
 * 区块标题的三种形态：
 * - line：标题下加一条细下边框（最常用，像简历模板里的分区线）
 * - block：标题加浅色底纹（视觉更重，适合分块明显的排版）
 * - plain：只加粗（ATS 解析最安全）
 */
export function headingDecor(tpl) {
  const style = tpl?.headingStyle ?? 'plain';
  const color = tpl?.headingColor ?? '4B5563';
  if (style === 'line') {
    return `<w:pBdr><w:bottom w:val="single" w:sz="6" w:space="2" w:color="${color}"/></w:pBdr>`;
  }
  if (style === 'block') {
    return `<w:shd w:val="clear" w:color="auto" w:fill="F1F5F9"/>`;
  }
  return '';
}

/** 项目符号列表定义。Word 靠 numbering.xml + 段落里的 numPr 才认这是列表。 */
export function numberingXml() {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:abstractNum w:abstractNumId="0">
    <w:multiLevelType w:val="hybridMultilevel"/>
    <w:lvl w:ilvl="0">
      <w:start w:val="1"/>
      <w:numFmt w:val="bullet"/>
      <w:lvlText w:val="•"/>
      <w:lvlJc w:val="left"/>
      <w:pPr><w:ind w:left="420" w:hanging="210"/></w:pPr>
      <w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial" w:hint="default"/></w:rPr>
    </w:lvl>
  </w:abstractNum>
  <w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>
</w:numbering>`;
}

/** 页脚：第 X 页 / 共 Y 页。用 fldSimple 引用 PAGE / NUMPAGES 域，Word 会自己算。 */
export function footerXml() {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:ftr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:p>
    <w:pPr><w:jc w:val="center"/></w:pPr>
    <w:r><w:rPr><w:sz w:val="16"/></w:rPr><w:t xml:space="preserve">第 </w:t></w:r>
    <w:fldSimple w:instr=" PAGE "><w:r><w:rPr><w:sz w:val="16"/></w:rPr><w:t>1</w:t></w:r></w:fldSimple>
    <w:r><w:rPr><w:sz w:val="16"/></w:rPr><w:t xml:space="preserve"> 页 / 共 </w:t></w:r>
    <w:fldSimple w:instr=" NUMPAGES "><w:r><w:rPr><w:sz w:val="16"/></w:rPr><w:t>1</w:t></w:r></w:fldSimple>
    <w:r><w:rPr><w:sz w:val="16"/></w:rPr><w:t xml:space="preserve"> 页</w:t></w:r>
  </w:p>
</w:ftr>`;
}

function stylesXml(template) {
  const tpl = template ?? DOCX_TEMPLATES.plain;
  const f = tpl.font;
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:docDefaults>
    <w:rPrDefault>
      <w:rPr>
        <w:rFonts w:ascii="${f.ascii}" w:hAnsi="${f.ascii}" w:eastAsia="${f.eastAsia}" w:cs="${f.ascii}"/>
        <w:sz w:val="${tpl.size}"/><w:szCs w:val="${tpl.size}"/>
        <w:lang w:val="en-US" w:eastAsia="zh-CN"/>
      </w:rPr>
    </w:rPrDefault>
    <w:pPrDefault>
      <w:pPr><w:spacing w:after="${tpl.spacingAfter}" w:line="${tpl.lineHeight}" w:lineRule="auto"/></w:pPr>
    </w:pPrDefault>
  </w:docDefaults>
  <w:style w:type="paragraph" w:default="1" w:styleId="Normal">
    <w:name w:val="Normal"/>
  </w:style>
  <w:style w:type="paragraph" w:styleId="Heading1">
    <w:name w:val="heading 1"/>
    <w:basedOn w:val="Normal"/>
    <w:next w:val="Normal"/>
    <w:pPr>
      <w:keepNext/><w:spacing w:before="240" w:after="120"/>
      ${headingDecor(tpl)}
      <w:outlineLvl w:val="0"/>
    </w:pPr>
    <w:rPr><w:b/><w:bCs/>${tpl.headingColor ? `<w:color w:val="${tpl.headingColor}"/>` : ''}<w:sz w:val="26"/><w:szCs w:val="26"/></w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="ContactLine"><w:name w:val="Contact Line"/><w:basedOn w:val="Normal"/><w:pPr><w:spacing w:after="120"/></w:pPr><w:rPr><w:color w:val="6B7280"/><w:sz w:val="19"/><w:szCs w:val="19"/></w:rPr></w:style>
  ${tpl.nameColor ? `<w:style w:type="paragraph" w:styleId="ResumeName"><w:name w:val="Resume Name"/><w:basedOn w:val="Normal"/><w:pPr><w:spacing w:after="180"/></w:pPr><w:rPr><w:b/><w:bCs/><w:color w:val="${tpl.nameColor}"/><w:sz w:val="34"/><w:szCs w:val="34"/></w:rPr></w:style>` : ''}
  <w:style w:type="paragraph" w:styleId="ListParagraph">
    <w:name w:val="List Paragraph"/>
    <w:basedOn w:val="Normal"/>
    <w:pPr>
      <w:ind w:left="420" w:hanging="210"/>
      <w:spacing w:after="60"/>
    </w:pPr>
  </w:style>
</w:styles>`;
}

const TWIP_EMU = 635; // 1 twip = 1/20 pt = 635 EMU

/**
 * 估算这份文本在某个模板下会排几页。
 *
 * 这是**估算**：Word 的断行、避头尾、图片环绕都算不进来，只能按「字号 × 行高 × 估算行数」累加。
 * 用途是导出前提示「可能超页」，不是精确排版 —— 所以口径写「估算」。
 * @returns {{pages:number, limit:number, over:number, usedEmu:number, pageEmu:number}}
 */
export function estimateDocxPages(text, templateName = 'plain', limit = 2) {
  const tpl = getDocxTemplate(templateName);
  const m = tpl.margins;
  // A4：11906 × 16838 twip
  const widthEmu = (11906 - m.left - m.right) * TWIP_EMU;
  const pageEmu = (16838 - m.top - m.bottom) * TWIP_EMU;
  const bodySize = tpl.size / 2; // 半磅 → pt
  const lineRatio = tpl.lineHeight / 240; // 行距倍数
  const normalAfterTwip = tpl.spacingAfter ?? 80;
  const normalAfterPt = normalAfterTwip / 20;

  // —— 固定开销（v1.19 补，之前只算了「字号 × 行数」，把这些全漏了）——
  // Heading1：before=240twip(12pt) + after=120twip(6pt)。正文段落本来就有 normalAfterPt 的段后，
  // 所以净增是 12 + (6 - normalAfterPt)，别再重复计一次 after。
  const headingSize = 13; // Heading1 是 26 半磅
  const headingExtraPt = 12 + (6 - normalAfterPt);
  // ResumeName：17pt + after=180twip(9pt)。**只有配了 nameColor 的模板才生成这个样式**
  // （plain / compact / roomy 没有，姓名按正文排）。
  const hasName = Boolean(tpl.nameColor);
  const nameSize = hasName ? 17 : bodySize;
  const nameExtraPt = hasName ? 9 - normalAfterPt : 0;

  let used = 0;
  let contentIndex = 0;
  for (const raw of String(text ?? '').split('\n')) {
    const line = raw.trim();
    if (!line) continue;
    const isHeading = line.startsWith('## ');
    const isBullet = /^[-–—•·]\s+/.test(line);
    const content = isHeading ? line.slice(3).trim() : isBullet ? line.replace(/^[-–—•·]\s+/, '') : line;
    const usable = isBullet ? widthEmu - 420 * TWIP_EMU : widthEmu;

    let size = bodySize;
    let extraPt = 0;
    if (isHeading) {
      size = headingSize;
      extraPt = headingExtraPt;
    } else if (contentIndex === 0 && hasName) {
      size = nameSize;
      extraPt = nameExtraPt;
    }
    contentIndex += 1;

    const chars = size > 0 ? usable / (size * 12700) : 1;
    // 中文按 1 字宽、英文按半字宽，这里用「平均 0.75 字宽」粗估每行能放多少字
    const perLine = Math.max(1, Math.floor(chars / 0.75));
    const rows = Math.max(1, Math.ceil(content.length / perLine));
    used += rows * (size * lineRatio * 12700) + Math.round(extraPt * 12700) + normalAfterTwip * TWIP_EMU;
  }

  // 安全系数：模型按「平均 0.75 字宽」估每行放多少字，但真实排版受字体影响。
  // 实测 7 个模板对照 Word：blue 用 Aptos 渲染更宽，同样内容 Word 排 2 页，
  // 而模型给它算的值比 teal 还低 —— 说明模型抓不住「字体宽度」这个变量。
  // 所以乘一个保守系数：宁可多报一页让人去核对，也不要少报让人以为一页装得下。
  // 取 1.46 是按实测反推的：blue（Aptos）需要 1.46 才能到 2 页，teal 因此会多报一页 ——
  // 这个方向是安全的（用户核对一下即可），反过来会让「以为一页装得下」变成真事故。
  const SAFETY = 1.46;
  const adjusted = used * SAFETY;
  const pages = Math.max(1, Math.ceil(adjusted / pageEmu));
  return {
    pages,
    limit,
    over: Math.max(0, pages - limit),
    usedEmu: Math.round(adjusted),
    pageEmu: Math.round(pageEmu),
    rawEmu: Math.round(used), // 未乘系数的原值，排查「为什么估多了」时用
  };
}

/**
 * @param {{text: string, title?: string, author?: string}} opts
 * @returns {Buffer} .docx
 */
export function buildDocx({ text = '', title = '对齐版简历', author = '', template = 'plain' } = {}) {
  const now = new Date().toISOString().replace(/\.\d+Z$/, 'Z');
  const tpl = getDocxTemplate(template);
  const wantNumbering = true;           // 列表一律走真列表
  const wantFooter = Boolean(tpl.footer); // 页码按模板开关
  const files = [
    {
      name: '[Content_Types].xml',
      data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="${MIME.document}"/>
  <Override PartName="/word/styles.xml" ContentType="${MIME.styles}"/>
  <Override PartName="/docProps/core.xml" ContentType="${MIME.core}"/>
  ${tpl.header ? '<Override PartName="/word/header1.xml" ContentType="' + MIME.header + '"/>' : ''}
  ${wantNumbering ? '<Override PartName="/word/numbering.xml" ContentType="' + MIME.numbering + '"/>' : ''}
  ${wantFooter ? '<Override PartName="/word/footer1.xml" ContentType="' + MIME.footer + '"/>' : ''}
</Types>`,
    },
    {
      name: '_rels/.rels',
      data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>
</Relationships>`,
    },
    {
      name: 'word/_rels/document.xml.rels',
      data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
  ${tpl.header ? '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="header1.xml"/>' : ''}
  ${wantNumbering ? '<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering" Target="numbering.xml"/>' : ''}
  ${wantFooter ? '<Relationship Id="rId4" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer" Target="footer1.xml"/>' : ''}
</Relationships>`,
    },
    { name: 'word/document.xml', data: documentXml(text, tpl) },
    { name: 'word/styles.xml', data: stylesXml(tpl) },
    ...(wantNumbering ? [{ name: 'word/numbering.xml', data: numberingXml() }] : []),
    ...(wantFooter ? [{ name: 'word/footer1.xml', data: footerXml() }] : []),
    ...(tpl.header
      ? [
          {
            name: 'word/header1.xml',
            data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:hdr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:p>
    <w:pPr><w:jc w:val="right"/></w:pPr>
    ${run(tpl.header)}
  </w:p>
</w:hdr>`,
          },
        ]
      : []),
    {
      name: 'docProps/core.xml',
      data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
  <dc:title>${xmlEscape(title)}</dc:title>
  <dc:creator>${xmlEscape(author || '简历 × JD 对齐 Agent')}</dc:creator>
  <cp:lastModifiedBy>${xmlEscape(author || '简历 × JD 对齐 Agent')}</cp:lastModifiedBy>
  <dcterms:created xsi:type="dcterms:W3CDTF">${now}</dcterms:created>
  <dcterms:modified xsi:type="dcterms:W3CDTF">${now}</dcterms:modified>
</cp:coreProperties>`,
    },
  ];
  return zipSync(files);
}
