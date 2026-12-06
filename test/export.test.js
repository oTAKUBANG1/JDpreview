// 导出与版本库：DOCX 必须是合法 zip（Word 能开），版本增删查必须闭环。
import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { inflateRawSync } from 'node:zlib';
import { buildDocx, estimateDocxPages, splitIntoSections, sidebarBody, getDocxTemplate } from '../src/export/docx.js';
import { buildPptx } from '../src/export/pptx.js';
import { openStore, DEFAULT_OWNER } from '../src/store.js';
import { createApp } from '../src/server.js';
import { SAMPLE_JD, SAMPLE_RESUME } from '../src/samples.js';
import { readZipEntries } from './zipreader.js';

function readZipEntry(buf, name) {
  let off = 0;
  while (off + 30 <= buf.length && buf.readUInt32LE(off) === 0x04034b50) {
    const method = buf.readUInt16LE(off + 8);
    const csize = buf.readUInt32LE(off + 18);
    const nlen = buf.readUInt16LE(off + 26);
    const elen = buf.readUInt16LE(off + 28);
    const fname = buf.slice(off + 30, off + 30 + nlen).toString('utf8');
    const start = off + 30 + nlen + elen;
    const body = buf.slice(start, start + csize);
    if (fname === name) return (method === 8 ? inflateRawSync(body) : body).toString('utf8');
    off = start + csize;
  }
  return null;
}

test('DOCX：是合法 zip，包含 document/styles/rels，且内容不丢行', () => {
  const text = `张三
## 工作经历
- 负责用户访谈，完成 30 份问卷
- 用 SQL 做数据分析`;
  const buf = buildDocx({ text, title: '测试简历' });
  assert.equal(buf.readUInt32LE(0), 0x04034b50, '必须是 zip 头');
  for (const name of ['[Content_Types].xml', 'word/document.xml', 'word/styles.xml', 'word/_rels/document.xml.rels']) {
    assert.ok(readZipEntry(buf, name), `缺少 ${name}`);
  }
  const doc = readZipEntry(buf, 'word/document.xml');
  for (const line of ['张三', '工作经历', '负责用户访谈，完成 30 份问卷', '用 SQL 做数据分析']) {
    assert.ok(doc.includes(line), `document.xml 丢内容：${line}`);
  }
  assert.match(doc, /w:pStyle w:val="Heading1"/);
  assert.match(doc, /<w:sectPr>/);
});

test('DOCX：XML 特殊字符被转义，不会破坏文档', () => {
  const buf = buildDocx({ text: 'A&B <tag> "quote"' });
  const doc = readZipEntry(buf, 'word/document.xml');
  assert.ok(doc.includes('A&amp;B &lt;tag&gt;'));
});

test('版本库：保存 / 列出 / 读取 / 删除闭环', () => {
  const store = openStore(':memory:');
  const saved = store.saveVersion({
    ownerId: DEFAULT_OWNER,
    label: 'AI 产品经理 · 投递版',
    jdTitle: 'AI 产品经理',
    strictness: 'balanced',
    resumeText: SAMPLE_RESUME,
    rewrittenText: '张三\n## 工作经历\n- 内容',
    decisions: { term: { C01: 'reject' } },
    gate: { verdict: 'PASS' },
    ledger: [{ change_id: 'C01' }],
  });
  assert.ok(saved.id > 0);
  assert.equal(store.countVersions({ ownerId: DEFAULT_OWNER }), 1);

  const list = store.listVersions({ ownerId: DEFAULT_OWNER });
  assert.equal(list.length, 1);
  assert.equal(list[0].label, 'AI 产品经理 · 投递版');
  assert.ok(list[0].chars > 0);

  const row = store.getVersion({ ownerId: DEFAULT_OWNER, id: saved.id });
  assert.equal(row.decisions.term.C01, 'reject');
  assert.equal(row.gate.verdict, 'PASS');

  assert.equal(store.deleteVersion({ ownerId: DEFAULT_OWNER, id: saved.id }), true);
  assert.equal(store.getVersion({ ownerId: DEFAULT_OWNER, id: saved.id }), null);
  assert.equal(store.countVersions({ ownerId: DEFAULT_OWNER }), 0);
});

test('版本库：删除不存在的版本返回 false，不抛', () => {
  const store = openStore(':memory:');
  assert.equal(store.deleteVersion({ ownerId: DEFAULT_OWNER, id: 999 }), false);
});

async function withServer(fn, options = {}) {
  const server = createApp({ store: openStore(':memory:'), ...options });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address();
  try {
    return await fn(`http://127.0.0.1:${port}`);
  } finally {
    server.close();
    await once(server, 'close');
  }
}

async function analyzeOnce(base) {
  const res = await fetch(`${base}/api/analyze`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jd_text: SAMPLE_JD, resume_text: SAMPLE_RESUME, strictness: 'balanced', save_jd: false }),
  });
  return res.json();
}

test('接口：compose 按决定重建并返回闸门结果', async () => {
  await withServer(async (base) => {
    const analyzed = await analyzeOnce(base);
    const term = (analyzed.rewrite_json.suggestions || []).find((s) => s.kind === 'term');
    const decisions = term ? { term: { [term.change_id]: 'reject' } } : {};
    const res = await fetch(`${base}/api/compose`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        resume_text: SAMPLE_RESUME,
        jd_json: analyzed.jd_json,
        rewrite_json: analyzed.rewrite_json,
        decisions,
      }),
    });
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.ok, true);
    assert.ok(data.rewritten_resume.length > 100);
    assert.equal(data.gate_json.verdict, 'PASS');
    assert.equal(data.score.fact_consistency, 100);
    if (term) assert.equal(data.rewritten_resume.includes(term.after), false);
  });
});

test('接口：手改写进原文没有的数字 → compose 返回 BLOCK', async () => {
  await withServer(async (base) => {
    const analyzed = await analyzeOnce(base);
    const line = analyzed.rewrite_json.layout.sections
      .flatMap((s) => s.lines)
      .find((l) => l.text.includes('300 家企业客户'));
    assert.ok(line, '示例简历里应有这条经历');
    const res = await fetch(`${base}/api/compose`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        resume_text: SAMPLE_RESUME,
        jd_json: analyzed.jd_json,
        rewrite_json: analyzed.rewrite_json,
        // 原文是「服务 300 家企业客户」，这里改成 9000 家
        decisions: { overrides: { [line.id]: '负责客服工单系统产品设计，服务 9000 家企业客户' } },
      }),
    });
    const data = await res.json();
    assert.equal(data.gate_json.verdict, 'BLOCK');
    assert.ok(data.gate_json.score.fact_consistency < 100);
  });
});

test('接口：版本保存 → 列表 → 导出 docx → 删除', async () => {
  await withServer(async (base) => {
    const analyzed = await analyzeOnce(base);
    const created = await fetch(`${base}/api/versions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        label: 'AI 产品经理 · 投递版',
        jd_title: 'AI 产品经理',
        strictness: 'balanced',
        resume_text: SAMPLE_RESUME,
        rewritten_text: analyzed.rewrite_json.rewritten_resume,
        decisions: {},
        gate: analyzed.gate_json,
        ledger: analyzed.rewrite_json.fact_ledger,
      }),
    });
    assert.equal(created.status, 200);
    const saved = await created.json();
    assert.ok(saved.id > 0);

    const list = await (await fetch(`${base}/api/versions`)).json();
    assert.equal(list.total, 1);
    assert.equal(list.items[0].label, 'AI 产品经理 · 投递版');

    const docx = await fetch(`${base}/api/versions/${saved.id}/docx`);
    assert.equal(docx.status, 200);
    assert.match(docx.headers.get('content-type'), /wordprocessingml/);
    assert.match(docx.headers.get('content-disposition'), /attachment/);
    const buf = Buffer.from(await docx.arrayBuffer());
    assert.equal(buf.readUInt32LE(0), 0x04034b50);

    const del = await fetch(`${base}/api/versions/${saved.id}`, { method: 'DELETE' });
    assert.equal(del.status, 200);
    const after = await (await fetch(`${base}/api/versions`)).json();
    assert.equal(after.total, 0);

    const missing = await fetch(`${base}/api/versions/${saved.id}`);
    assert.equal(missing.status, 404);
  });
});

test('接口：compose 服务端优先级 = 手改 > 术语，账目跟着输出走', async () => {
  await withServer(async (base) => {
    const analyzed = await analyzeOnce(base);
    const term = (analyzed.rewrite_json.suggestions || []).find((s) => s.kind === 'term');
    if (!term) return; // 示例没触发术语替换就跳过，不制造假断言
    const line = analyzed.rewrite_json.layout.sections
      .flatMap((s) => s.lines)
      .find((l) => l.change_id === term.change_id);
    assert.ok(line, '术语建议必须能定位到 layout 的某一行');

    const res = await fetch(`${base}/api/compose`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        resume_text: SAMPLE_RESUME,
        jd_json: analyzed.jd_json,
        rewrite_json: analyzed.rewrite_json,
        decisions: {
          term: { [term.change_id]: 'accept' },
          overrides: { [line.id]: line.text }, // 改回原文
        },
      }),
    });
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.rewritten_resume.includes(term.after), false, '手改优先，不能输出术语替换');
    assert.equal(
      data.fact_ledger.some((e) => e.change_id === term.change_id),
      false,
      '账目不能记输出里不存在的改动',
    );
    assert.equal(data.gate_json.verdict, 'PASS');
  });
});

test('接口：导出当前稿 docx，空文本返回 422', async () => {
  await withServer(async (base) => {
    const ok = await fetch(`${base}/api/export/docx`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: '张三\n## 工作经历\n- 一条', title: '对齐版简历' }),
    });
    assert.equal(ok.status, 200);
    assert.match(ok.headers.get('content-type'), /wordprocessingml/);

    const bad = await fetch(`${base}/api/export/docx`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: '   ' }),
    });
    assert.equal(bad.status, 422);
  });
});

test('接口：删除岗位池里的 JD（数据保护）', async () => {
  await withServer(async (base) => {
    const analyzed = await fetch(`${base}/api/analyze`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jd_text: SAMPLE_JD, resume_text: SAMPLE_RESUME }),
    }).then((r) => r.json());
    assert.ok(analyzed.jd_id > 0);
    const list = await (await fetch(`${base}/api/jds`)).json();
    assert.equal(list.total, 1);

    const del = await fetch(`${base}/api/jds/${analyzed.jd_id}`, { method: 'DELETE' });
    assert.equal(del.status, 200);
    const after = await (await fetch(`${base}/api/jds`)).json();
    assert.equal(after.total, 0);

    const again = await fetch(`${base}/api/jds/${analyzed.jd_id}`, { method: 'DELETE' });
    assert.equal(again.status, 404);
  });
});

// —— v1.5 DOCX 排版模板 ——
test('三套模板产出不同的 XML：字体、字号、页边距确实变了', () => {
  const text = '张三\n## 经历\n- 一条\n- 两条';
  const read = (tpl) => {
    const buf = buildDocx({ text, template: tpl });
    const files = readZipEntries(buf);
    return {
      size: buf.length,
      styles: files.get('word/styles.xml').toString('utf8'),
      doc: files.get('word/document.xml').toString('utf8'),
      names: [...files.keys()],
    };
  };
  const plain = read('plain');
  const compact = read('compact');
  const roomy = read('roomy');

  assert.notEqual(plain.styles, compact.styles, '字体/字号/行距必须不同');
  assert.notEqual(compact.styles, roomy.styles);
  assert.ok(compact.styles.includes('微软雅黑'), '紧凑用雅黑');
  assert.ok(roomy.styles.includes('宋体'), '舒展开宋体');
  assert.ok(plain.styles.includes('等线'), '默认仍是等线（不动老口径）');

  assert.ok(plain.doc.includes('w:top="1134"'));
  assert.ok(compact.doc.includes('w:top="900"'), '紧凑页边距更窄');
  assert.ok(roomy.doc.includes('w:top="1440"'), '舒展页边距更宽');

  // 只有带页眉的模板才多出 header 部件
  assert.equal(plain.names.some((n) => n.includes('header1.xml')), false);
  assert.equal(roomy.names.some((n) => n.includes('header1.xml')), true);
  assert.ok(roomy.doc.includes('w:headerReference'), '页眉必须在 sectPr 里被引用');
  const rels = readZipEntries(buildDocx({ text, template: 'roomy' })).get('word/_rels/document.xml.rels').toString('utf8');
  assert.ok(rels.includes('header1.xml'));
});

test('新增 DOCX 模板在章节标题样式中应用各自强调色', () => {
  const text = '张三\n## 工作经历\n- 负责项目';
  for (const [template, color] of [['ats', '111827'], ['blue', '1D4ED8'], ['teal', '0F766E']]) {
    const styles = readZipEntries(buildDocx({ text, template }))
      .get('word/styles.xml').toString('utf8');
    assert.ok(styles.includes(`<w:color w:val=\"${color}\"/>`), `${template} heading color`);
  }
  const atsDoc = readZipEntries(buildDocx({ text, template: 'ats' }))
    .get('word/document.xml').toString('utf8');
  assert.ok(atsDoc.includes('w:left=\"1134\"'), 'ATS 模板保持标准单栏页边距');
});

test('不传模板时行为与旧版一致（默认 plain）', () => {
  const text = '张三\n## 经历\n- 一条';
  const a = buildDocx({ text });
  const b = buildDocx({ text, template: 'plain' });
  assert.equal(a.length, b.length);
  assert.deepEqual(readZipEntries(a).get('word/document.xml'), readZipEntries(b).get('word/document.xml'));
});

test('未知模板名退回默认，不报错也不产出坏文件', () => {
  const buf = buildDocx({ text: '张三', template: 'evil<script>' });
  assert.ok(readZipEntries(buf).has('word/document.xml'));
  assert.ok(!readZipEntries(buf).get('word/document.xml').toString('utf8').includes('evil'));
});

// —— v1.10.0 DOCX 排版升级 ——
test('列表是真列表：有 numPr 和 numbering 部件，不再手写「• 」', () => {
  const buf = buildDocx({ text: '张三\n## 经历\n- 一件\n- 两件' });
  const files = readZipEntries(buf);
  const doc = files.get('word/document.xml').toString('utf8');
  assert.ok(files.has('word/numbering.xml'), '要有 numbering.xml');
  assert.match(doc, /<w:numPr>/, '段落里要有 numPr');
  assert.match(doc, /<w:numId w:val="1"\/>/);
  assert.equal(doc.includes('>• '), false, '不能再手写项目符号前缀');
});

test('区块标题三变体：line 有下边框，block 有底纹，plain 都没有', () => {
  const read = (tpl) => {
    const files = readZipEntries(buildDocx({ text: '张三\n## 经历\n- 一件', template: tpl }));
    return files.get('word/styles.xml').toString('utf8');
  };
  assert.match(read('plain'), /w:pBdr/, 'plain 用下边框');
  assert.match(read('blue'), /w:shd/, 'blue 用底纹');
  const ats = read('ats');
  assert.equal(ats.includes('w:pBdr'), false);
  assert.equal(ats.includes('w:shd'), false);
});

test('页脚页码：只有开启的模板才有 footer 部件和 footerReference', () => {
  const withFooter = readZipEntries(buildDocx({ text: '张三', template: 'roomy' }));
  assert.ok(withFooter.has('word/footer1.xml'));
  const doc = withFooter.get('word/document.xml').toString('utf8');
  assert.match(doc, /footerReference/);
  const ftr = withFooter.get('word/footer1.xml').toString('utf8');
  assert.match(ftr, /PAGE/);
  assert.match(ftr, /NUMPAGES/);

  const without = readZipEntries(buildDocx({ text: '张三', template: 'plain' }));
  assert.equal(without.has('word/footer1.xml'), false);
  assert.equal(without.get('word/document.xml').toString('utf8').includes('footerReference'), false);
});

test('页数估算：短内容 1 页，长内容会超', () => {
  assert.equal(estimateDocxPages('张三\n## 经历\n- 一条', 'plain').pages, 1);
  const long = Array.from({ length: 200 }, (_, i) => `- 第 ${i + 1} 条工作内容，含一段用于估算的说明文字`).join('\n');
  const r = estimateDocxPages(long, 'plain');
  assert.ok(r.pages >= 3, `200 条应估出 3 页以上，实际 ${r.pages}`);
  assert.ok(r.over > 0, '应超过 2 页上限');
});

test('页数估算：区块标题的固定开销真的计进去了（v1.19 N4）', () => {
  // v1.19 之前只算「字号 × 行数」，把 Heading1 的 before=12pt / after=6pt 全漏了。
  // 这里不比精确页数（那是启发式，钉死会让模板微调必红），只锁「标题确实带来额外开销」。
  const blocks = 6;
  const withHeadings = ['姓名', ...Array.from({ length: blocks }, (_, i) => `## 区块${i}\n一段内容`)].join('\n');
  const plainParas = ['姓名', ...Array.from({ length: blocks }, (_, i) => `区块${i}\n一段内容`)].join('\n');
  const a = estimateDocxPages(withHeadings, 'plain');
  const b = estimateDocxPages(plainParas, 'plain');
  // 每个标题净增至少 14pt（12pt 段前 + 6pt 段后 − 正文本来就有 4pt 段后）
  const mustAddEmu = blocks * 14 * 12700;
  assert.ok(
    a.usedEmu - b.usedEmu >= mustAddEmu,
    `${blocks} 个标题至少应多算 ${mustAddEmu} EMU，实际只多 ${a.usedEmu - b.usedEmu}`,
  );
});

test('页数估算：紧凑模板不该被多报（真机校准点）', () => {
  // 真机实测（2026-12-05，7 个模板对照 Word）：
  //   ats 1 / blue 2 / compact 1 / plain 1 / roomy 2 / sidebar 1 / teal 1
  // 估算修完后 6/7 一致，只有 teal 会多报一页（安全方向，用户核对即可）。
  // 这里挑两个「真机 1 页」的模板当回归点，防止以后加重开销把它们推到 2 页。
  const short = '示例姓名\n138-0000-0000\n## 教育背景\n示例大学\n## 工作经历\n- 一条';
  for (const tpl of ['compact', 'sidebar', 'plain']) {
    assert.equal(estimateDocxPages(short, tpl).pages, 1, `${tpl} 的短内容应估 1 页`);
  }
});

test('接口：/api/check-docx 返回估算结果，空内容 422', async () => {
  await withServer(async (base) => {
    const ok = await fetch(`${base}/api/check-docx`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: '张三\n## 经历\n- 一条', template: 'plain' }),
    });
    assert.equal(ok.status, 200);
    const data = await ok.json();
    assert.equal(data.ok, true);
    assert.equal(typeof data.pages, 'number');

    const bad = await fetch(`${base}/api/check-docx`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: '  ' }),
    });
    assert.equal(bad.status, 422);
  });
});

// —— v1.12.0 两栏侧边布局 ——
test('splitIntoSections：按 ## 切块，第一个标题之前算头部', () => {
  const text = `示例姓名
138-0000-0000

## 工作经历
示例公司 2020-2023
- 一条

## 技能特长
- Java`;
  const { header, sections } = splitIntoSections(text);
  assert.deepEqual(header, ['示例姓名', '138-0000-0000']);
  assert.deepEqual(sections.map((s) => s.heading), ['工作经历', '技能特长']);
  assert.equal(sections[0].lines.length, 2);
});

test('sidebarBody：技能/教育进左栏，经历进右栏', () => {
  const text = `示例姓名
## 工作经历
示例公司
- 一条
## 技能特长
- Java
## 教育背景
示例大学`;
  const sb = sidebarBody(text, getDocxTemplate('sidebar'));
  assert.equal(sb.ok, true);
  assert.ok(sb.body.includes('<w:tbl>'), '要用表格做两栏');
  const [left, right] = sb.body.split('<w:tc>').slice(1);
  assert.ok(left.includes('技能特长') && left.includes('教育背景'), '左栏应放技能和教育');
  assert.ok(right.includes('工作经历'), '右栏应放经历');
  assert.equal(left.includes('工作经历'), false, '经历不能漏到左栏');
});

test('sidebarBody：只有一侧有内容时退回单栏，不留半页空白', () => {
  const onlyWork = `示例姓名
## 工作经历
- 一条`;
  assert.equal(sidebarBody(onlyWork, getDocxTemplate('sidebar')).ok, false);
});

test('sidebar 模板：导出文件里有表格、无边框、两列宽度正确', () => {
  const text = `示例姓名
## 工作经历
- 一条
## 技能特长
- Java`;
  const files = readZipEntries(buildDocx({ text, template: 'sidebar' }));
  const doc = files.get('word/document.xml').toString('utf8');
  assert.match(doc, /<w:tbl>/);
  assert.match(doc, /<w:tblGrid><w:gridCol w:w="\d+"\/><w:gridCol w:w="\d+"\/><\/w:tblGrid>/);
  assert.match(doc, /w:val="none"/, '表格不要边框');
  // 两列宽度加起来应等于可用宽度
  const grid = [...doc.matchAll(/<w:gridCol w:w="(\d+)"\/>/g)].map((m) => Number(m[1]));
  assert.equal(grid.length, 2);
  const usable = 11906 - 1000 - 1000;
  assert.ok(Math.abs(grid[0] + grid[1] - usable) <= 2, `两列合计 ${grid[0] + grid[1]} 应约等于 ${usable}`);
});

// —— v1.16.0 图片：media 存储 + PPTX 嵌入 ——
test('media 存储：保存 / 读取 / 列表 / 删除闭环', async () => {
  const { createMediaStore } = await import('../src/media.js');
  const dir = 'tmp/test-media-store';
  const fs = await import('node:fs');
  fs.rmSync(dir, { recursive: true, force: true });
  const m = createMediaStore(dir);
  const png = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c489', 'hex');
  const saved = m.save({ data: png, mime: 'image/png', name: 'a.png' });
  assert.equal(saved.ok, true);
  assert.equal(m.read(saved.item.id).bytes, png.length);
  assert.equal(m.list().length, 1);
  assert.equal(m.remove(saved.item.id), true);
  assert.equal(m.list().length, 0);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('media 存储：拒绝不支持的格式和超大文件', async () => {
  const { createMediaStore, MAX_BYTES } = await import('../src/media.js');
  const fs = await import('node:fs');
  const dir = 'tmp/test-media-reject';
  fs.rmSync(dir, { recursive: true, force: true });
  const m = createMediaStore(dir);
  assert.equal(m.save({ data: Buffer.from('x'), mime: 'image/gif' }).ok, false, 'GIF 不收');
  assert.equal(m.save({ data: Buffer.from('x'), mime: 'image/svg+xml' }).ok, false, 'SVG 不收');
  assert.equal(m.save({ data: Buffer.alloc(MAX_BYTES + 1), mime: 'image/png' }).ok, false, '超大要拒');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('PPTX 嵌入图片：p:pic + a:blip + media part + contentTypes', async () => {
  const { createMediaStore } = await import('../src/media.js');
  const { normalizeDeck } = await import('../src/deck/outline.js');
  const fs = await import('node:fs');
  const dir = 'tmp/test-media-pptx';
  fs.rmSync(dir, { recursive: true, force: true });
  const media = createMediaStore(dir);
  const png = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c489', 'hex');
  const saved = media.save({ data: png, mime: 'image/png', name: 'x.png' });

  const deck = normalizeDeck({
    title: '图',
    pages: [
      {
        type: 'content',
        layout: 'image-right',
        layoutMode: 'manual',
        title: '带图页',
        bullets: ['a'],
        image: { mediaId: saved.item.id, alt: '示意图' },
      },
    ],
  });
  const files = readZipEntries(buildPptx(deck, { media }));
  const slide = files.get('ppt/slides/slide1.xml').toString('utf8');
  const rels = files.get('ppt/slides/_rels/slide1.xml.rels').toString('utf8');
  const ct = files.get('[Content_Types].xml').toString('utf8');

  assert.match(slide, /<p:pic>/, '要有 p:pic');
  assert.match(slide, /<a:blip r:embed="rId\d+"\/>/, 'blip 要指向关系 id');
  assert.match(rels, /relationships\/image/, 'slide rels 要有图片关系');
  assert.ok([...files.keys()].some((k) => k.startsWith('ppt/media/')), '要有 media part');
  assert.match(ct, /<Default Extension="png" ContentType="image\/png"\/>/, 'contentTypes 要声明 png');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('PPTX 嵌入图片：图片丢了不报错，只是这页没图', async () => {
  const { createMediaStore } = await import('../src/media.js');
  const { normalizeDeck } = await import('../src/deck/outline.js');
  const fs = await import('node:fs');
  const dir = 'tmp/test-media-missing';
  fs.rmSync(dir, { recursive: true, force: true });
  const media = createMediaStore(dir);
  const deck = normalizeDeck({
    title: '图',
    pages: [
      {
        type: 'content',
        layout: 'image-right',
        layoutMode: 'manual',
        title: '缺图页',
        bullets: ['a'],
        image: { mediaId: 'deadbeefdeadbeef', alt: '' },
      },
    ],
  });
  const files = readZipEntries(buildPptx(deck, { media }));
  const slide = files.get('ppt/slides/slide1.xml').toString('utf8');
  assert.equal(slide.includes('<p:pic>'), false, '图没了就不该有 p:pic');
  assert.equal([...files.keys()].some((k) => k.startsWith('ppt/media/')), false);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('清除本机数据要把图片一起清掉', async () => {
  const { createApp } = await import('../src/server.js');
  const { openStore } = await import('../src/store.js');
  const { createMediaStore } = await import('../src/media.js');
  const { once } = await import('node:events');
  const fs = await import('node:fs');
  const dir = 'tmp/test-media-clear';
  fs.rmSync(dir, { recursive: true, force: true });
  const media = createMediaStore(dir);
  media.save({ data: Buffer.from('89504e470d0a1a0a', 'hex'), mime: 'image/png', name: 'a.png' });

  const app = createApp({ store: openStore(':memory:'), media });
  app.listen(0, '127.0.0.1');
  await once(app, 'listening');
  const base = `http://127.0.0.1:${app.address().port}`;
  try {
    assert.equal(media.list().length, 1);
    const res = await fetch(`${base}/api/data`, { method: 'DELETE', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ confirm: '清空' }) });
    const data = await res.json();
    assert.equal(data.ok, true);
    assert.equal(data.cleared.media, 1, '要报告清了几张图');
    assert.equal(media.list().length, 0, '图片必须真的没了');
  } finally {
    app.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// —— v1.17.0 N1+N2：导入保留标题 → sidebar 能分栏 ——
test('有 ## 标题时 sidebar 能分栏，没有时退回单栏（N2 的机制）', () => {
  const withHeadings = `示例姓名
## 教育背景
示例大学 2016-2020
## 工作经历
示例公司 2020-2023
- 一条`;
  const sb = sidebarBody(withHeadings, getDocxTemplate('sidebar'));
  assert.equal(sb.ok, true, '有标题就该能分栏');

  const left = sb.body.split('<w:tc>')[1];
  assert.ok(left.includes('教育背景'), '教育要进左栏');
  assert.equal(left.includes('工作经历'), false, '工作经历不能漏进左栏');

  // 没有标题 → 分不出左右 → 退回单栏。这正是 N2 的现象，
  // v1.17 从根上解决：导入时保留 ## 标题（方案 A）。
  const bare = `示例姓名
示例大学 2016-2020
示例公司 2020-2023`;
  assert.equal(sidebarBody(bare, getDocxTemplate('sidebar')).ok, false);
});

// —— v1.18.0 图片保持比例 ——
test('fitBox：按 contain 缩放并居中，不拉伸', async () => {
  const { fitBox } = await import('../src/export/pptx.js');
  const frame = { x: 100, y: 100, cx: 400, cy: 400 };

  // 宽图进方框：宽度占满，上下留白
  assert.deepEqual(fitBox(frame, { width: 400, height: 200 }), { x: 100, y: 200, cx: 400, cy: 200 });
  // 高图进方框：高度占满，左右留白
  assert.deepEqual(fitBox(frame, { width: 200, height: 400 }), { x: 200, y: 100, cx: 200, cy: 400 });
  // 正方形原图进正方形框：正好填满
  assert.deepEqual(fitBox(frame, { width: 400, height: 400 }), { x: 100, y: 100, cx: 400, cy: 400 });
  // 没尺寸信息时退回原框（等价于老行为，至少不会算错）
  assert.deepEqual(fitBox(frame, null), frame);
  assert.deepEqual(fitBox(frame, { width: 0, height: 0 }), frame);
});

test('PPTX 里图片的宽高比和原图一致（不变形）', async () => {
  const { createMediaStore } = await import('../src/media.js');
  const { normalizeDeck } = await import('../src/deck/outline.js');
  const fs = await import('node:fs');
  const dir = 'tmp/test-image-ratio';
  fs.rmSync(dir, { recursive: true, force: true });
  const media = createMediaStore(dir);
  // 2:1 的图
  const png = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c489', 'hex');
  const saved = media.save({ data: png, mime: 'image/png', name: 'wide.png', width: 400, height: 200 });

  const deck = normalizeDeck({
    title: 't',
    pages: [
      {
        type: 'content',
        layout: 'image-right',
        layoutMode: 'manual',
        title: '图',
        bullets: ['a'],
        image: { mediaId: saved.item.id, alt: '' },
      },
    ],
  });
  const files = readZipEntries(buildPptx(deck, { media }));
  const slide = files.get('ppt/slides/slide1.xml').toString('utf8');
  const pic = slide.slice(slide.indexOf('<p:pic>'));
  const m = pic.match(/<a:off x="(\d+)" y="(\d+)"\/><a:ext cx="(\d+)" cy="(\d+)"\/>/);
  assert.ok(m, '图片要有 xfrm');
  const ratio = Number(m[3]) / Number(m[4]);
  assert.ok(Math.abs(ratio - 2) < 0.01, `宽高比应为 2，实际 ${ratio.toFixed(3)}`);
  fs.rmSync(dir, { recursive: true, force: true });
});
