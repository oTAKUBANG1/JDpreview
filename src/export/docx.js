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
      out.push(
        paragraph(`${run('• ')}${run(body)}`, '<w:pStyle w:val="ListParagraph"/>'),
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
  },
  compact: {
    label: '紧凑（内容多时用）',
    font: { ascii: 'Calibri', eastAsia: '微软雅黑' },
    size: 20,
    lineHeight: 276,
    spacingAfter: 56,
    margins: { top: 900, right: 900, bottom: 900, left: 900 },
    header: '',
  },
  roomy: {
    label: '舒展（带页眉）',
    font: { ascii: 'Calibri', eastAsia: '宋体' },
    size: 22,
    lineHeight: 360,
    spacingAfter: 120,
    margins: { top: 1440, right: 1440, bottom: 1440, left: 1440 },
    header: '简历',
  },
  ats: {
    label: 'ATS 友好（单栏）', font: { ascii: 'Arial', eastAsia: '等线' },
    size: 21, lineHeight: 290, spacingAfter: 72,
    margins: { top: 1020, right: 1134, bottom: 1020, left: 1134 }, header: '', headingColor: '111827', nameColor: '111827',
  },
  blue: {
    label: '商务蓝', font: { ascii: 'Aptos', eastAsia: '微软雅黑' },
    size: 21, lineHeight: 300, spacingAfter: 85,
    margins: { top: 1134, right: 1134, bottom: 1134, left: 1134 }, header: '', headingColor: '1D4ED8', nameColor: '1D4ED8',
  },
  teal: {
    label: '沉静青绿', font: { ascii: 'Calibri', eastAsia: '等线' },
    size: 21, lineHeight: 312, spacingAfter: 92,
    margins: { top: 1180, right: 1180, bottom: 1180, left: 1180 }, header: '', headingColor: '0F766E', nameColor: '0F766E',
  },
};

export function getDocxTemplate(name) {
  return DOCX_TEMPLATES[name] ?? DOCX_TEMPLATES.plain;
}

export function documentXml(text, template) {
  const tpl = template ?? DOCX_TEMPLATES.plain;
  const m = tpl.margins;
  // 只有带页眉的模板才引入 r: 命名空间和 headerReference，避免改动默认产物的字节
  const nsR = tpl.header ? ' xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"' : '';
  const headerRef = tpl.header ? '\n      <w:headerReference w:type="default" r:id="rId2"/>' : '';
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"${nsR}>
  <w:body>
    ${textToParagraphs(text, tpl)}
    <w:sectPr>${headerRef}
      <w:pgSz w:w="11906" w:h="16838"/>
      <w:pgMar w:top="${m.top}" w:right="${m.right}" w:bottom="${m.bottom}" w:left="${m.left}" w:header="851" w:footer="992" w:gutter="0"/>
    </w:sectPr>
  </w:body>
</w:document>`;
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
      <w:outlineLvl w:val="0"/>
    </w:pPr>
    <w:rPr><w:b/><w:bCs/>${tpl.headingColor ? `<w:color w:val="${tpl.headingColor}"/>` : ''}<w:sz w:val="26"/><w:szCs w:val="26"/></w:rPr>
  </w:style>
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

/**
 * @param {{text: string, title?: string, author?: string}} opts
 * @returns {Buffer} .docx
 */
export function buildDocx({ text = '', title = '对齐版简历', author = '', template = 'plain' } = {}) {
  const now = new Date().toISOString().replace(/\.\d+Z$/, 'Z');
  const tpl = getDocxTemplate(template);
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
</Relationships>`,
    },
    { name: 'word/document.xml', data: documentXml(text, tpl) },
    { name: 'word/styles.xml', data: stylesXml(tpl) },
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
