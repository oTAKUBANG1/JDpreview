import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { htmlToText, extractJdSection, fetchPage, isPrivateAddress } from '../src/fetcher.js';
import { docxXmlToText, docxXmlToMarkup, normalizeImportedText } from '../public/importers.js';

const HTML = `<!doctype html><html><head><title>AI 产品经理 - 某公司</title>
<script>var x=1;</script><style>.a{color:red}</style></head>
<body><nav>导航</nav>
<h1>AI 产品经理</h1>
<h2>岗位职责</h2>
<p>1. 负责 AI 应用产品规划；</p><p>2. 推动大模型能力落地。</p>
<h2>任职要求</h2>
<p>1. 本科及以上学历，3 年以上产品经验；</p>
<p>2. 熟悉 Prompt 工程。</p>
<div>公司介绍：我们是一家……</div>
<footer>© 2026</footer></body></html>`;

test('HTML 转文本：去掉脚本样式，块级标签转换行', () => {
  const text = htmlToText(HTML);
  assert.equal(text.includes('var x=1'), false);
  assert.equal(text.includes('color:red'), false);
  assert.ok(text.includes('岗位职责'));
  assert.ok(text.includes('任职要求'));
});

test('从整页里截出 JD 段，去掉公司介绍', () => {
  const text = extractJdSection(htmlToText(HTML));
  assert.ok(text.startsWith('岗位职责'));
  assert.ok(text.includes('熟悉 Prompt 工程'));
  assert.equal(text.includes('公司介绍'), false);
});

test('私网地址判定', () => {
  for (const ip of ['127.0.0.1', '10.0.0.1', '172.16.3.4', '192.168.1.1', '169.254.169.254', '::1', 'fd00::1']) {
    assert.equal(isPrivateAddress(ip), true, ip);
  }
  for (const ip of ['1.1.1.1', '8.8.8.8', '2001:4860:4860::8888']) {
    assert.equal(isPrivateAddress(ip), false, ip);
  }
});

test('SSRF：本机地址直接拒绝', async () => {
  await assert.rejects(() => fetchPage('http://127.0.0.1:3080/'), /内网或本机/);
});

test('只允许 http(s)', async () => {
  await assert.rejects(() => fetchPage('file:///C:/Windows/win.ini'), /http/);
});

async function withStub(handler, fn) {
  const server = createServer(handler);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address();
  try {
    return await fn(port);
  } finally {
    server.close();
    await once(server, 'close');
  }
}

test('抓取页面并返回 JD 文本（测试用 allowPrivate 放行本机）', async () => {
  await withStub(
    (req, res) => {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(HTML);
    },
    async (port) => {
      const result = await fetchPage(`http://127.0.0.1:${port}/job/1`, { allowPrivate: true });
      assert.equal(result.ok, true);
      assert.equal(result.title, 'AI 产品经理 - 某公司');
      assert.ok(result.text.includes('岗位职责'));
      assert.ok(result.text.length > 50);
    },
  );
});

test('登录墙 / 反爬：403 给出可操作提示', async () => {
  await withStub(
    (req, res) => {
      res.writeHead(403, { 'content-type': 'text/html; charset=utf-8' });
      res.end('<html>security check</html>');
    },
    async (port) => {
      await assert.rejects(
        () => fetchPage(`http://127.0.0.1:${port}/`, { allowPrivate: true }),
        /需要登录或禁止抓取/,
      );
    },
  );
});

test('DOCX 正文 XML 转文本：段落换行、去标签、解实体', () => {
  const xml =
    '<w:document><w:body>' +
    '<w:p><w:r><w:t>负责客服工单系统</w:t></w:r><w:r><w:t xml:space="preserve">，覆盖 300 家企业</w:t></w:r></w:p>' +
    '<w:p><w:r><w:t>提升 20%</w:t></w:r></w:p>' +
    '<w:p><w:r><w:t>&amp; 其他</w:t></w:r></w:p>' +
    '</w:body></w:document>';
  const text = docxXmlToText(xml);
  assert.equal(text, '负责客服工单系统，覆盖 300 家企业\n提升 20%\n& 其他');
});

// —— 真实 PDF 的异形字归一化 ——
// 背景：某份真实简历里「重庆邮电大学」「工作经验」「网络工程师」这些字，
// 提取出来看着一样，实际码位落在康熙部首区（U+2F00–U+2FDF）。人眼无感，词库匹配全失配。
test('康熙部首区字符被还原成标准汉字', () => {
  // ⼤(U+2F24) ⾃(U+2F83) ⼯(U+2F2F) ⽹(U+2F79) 都是部首区的同形字
  const raw = '\u2F24\u2F83\u2F2F\u2F79';
  assert.notEqual(raw, '大自工网', '前提：这些码位和标准汉字不是同一个字符');
  const r = normalizeImportedText(raw);
  assert.equal(r.text, '大自工网');
  assert.equal(r.fixed, 4);
  assert.deepEqual(r.remaining, []);
});

test('NFKC 覆盖不到的简体部首形有手写映射', () => {
  const cases = [
    ['\u2ED3', '长'],
    ['\u2ED4', '门'],
    ['\u2ED8', '青'],
    ['\u2EDB', '风'],
  ];
  for (const [raw, want] of cases) {
    assert.notEqual(raw.normalize('NFKC'), want, `前提：NFKC 不处理 ${raw}`);
    assert.equal(normalizeImportedText(raw).text, want);
  }
  // 真实语句里的效果
  const r = normalizeImportedText('共\u2ED8团员、\u2EDB险点、部\u2ED4、成\u2ED3');
  assert.equal(r.text, '共青团员、风险点、部门、成长');
});

test('归一化不碰标点和正常汉字', () => {
  const text = '相关课程：自动控制原理/计算机网络；\n工作经验 3 年';
  const r = normalizeImportedText(text);
  assert.equal(r.text, text, '全角冒号、斜杠、分号都必须原样保留');
  assert.equal(r.fixed, 0);
});

test('认不出的异形字只报告、不猜', () => {
  // U+2E80（CJK RADICAL REPEAT）既不在手写表里，NFKC 也不处理
  const raw = '正常文字\u2E80结尾';
  const r = normalizeImportedText(raw);
  assert.equal(r.text, raw, '认不出就保持原样，不能瞎映射');
  assert.deepEqual(r.remaining, ['\u2E80']);
  assert.equal(r.fixed, 0);
});

test('整段真实简历片段：异形字还原后能和正常写法比对', () => {
  const raw = '\u5DE5\u4F5C\u7ECF\u9A8C\n\u7F51\u7EDC\u5DE5\u7A0B\u5E08';
  const r = normalizeImportedText(raw);
  assert.equal(r.text.includes('工作经验'), true);
  assert.equal(r.text.includes('网络工程师'), true);
});

// —— v1.14.0 DOCX 富结构导入（T8）——
test('docxXmlToMarkup：标题转 ##，列表转 -，其余原样', () => {
  const xml = `
    <w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>工作经历</w:t></w:r></w:p>
    <w:p><w:r><w:t>示例公司 2020-2023</w:t></w:r></w:p>
    <w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr><w:r><w:t>主导重构</w:t></w:r></w:p>
    <w:p><w:pPr><w:pStyle w:val="Heading2"/></w:pPr><w:r><w:t>项目 A</w:t></w:r></w:p>
  `;
  const out = docxXmlToMarkup(xml, { structured: true });
  assert.match(out, /^## 工作经历$/m, 'Heading1 要变成 ##');
  assert.match(out, /^示例公司 2020-2023$/m, '普通段落原样保留');
  assert.match(out, /^- 主导重构$/m, '列表要变成 - ');
  assert.match(out, /^### 项目 A$/m, 'Heading2 要变成 ###');
});

test('docxXmlToMarkup：structured=false 时不加 ##（简历场景）', () => {
  const xml = `<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>工作经历</w:t></w:r></w:p>`;
  const out = docxXmlToMarkup(xml, { structured: false });
  assert.equal(out, '工作经历', '不能给简历加 ##');
  assert.equal(out.includes('#'), false);
});

test('docxXmlToMarkup：认不出的样式当普通段落，不瞎猜', () => {
  const xml = `<w:p><w:pPr><w:pStyle w:val="MyWeirdStyle"/></w:pPr><w:r><w:t>一段话</w:t></w:r></w:p>`;
  assert.equal(docxXmlToMarkup(xml, { structured: true }), '一段话');
});

test('docxXmlToMarkup：不把域代码当正文', () => {
  const xml = `
    <w:p>
      <w:r><w:t>第 </w:t></w:r>
      <w:r><w:instrText> PAGE </w:instrText></w:r>
      <w:r><w:t> 页</w:t></w:r>
    </w:p>`;
  const out = docxXmlToMarkup(xml, { structured: true });
  assert.equal(out, '第 页', '连续空格会合并成一个');
  assert.equal(out.includes('PAGE'), false, '域代码不能混进正文');
});

test('docxXmlToMarkup：空段落跳过，多个 <w:t> 拼成一段', () => {
  const xml = `
    <w:p><w:r><w:t>前</w:t></w:r><w:r><w:t>后</w:t></w:r></w:p>
    <w:p><w:r><w:t> </w:t></w:r></w:p>`;
  const out = docxXmlToMarkup(xml, { structured: true });
  assert.equal(out, '前后');
});
