// 导出与版本库：DOCX 必须是合法 zip（Word 能开），版本增删查必须闭环。
import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { inflateRawSync } from 'node:zlib';
import { buildDocx } from '../src/export/docx.js';
import { openStore } from '../src/store.js';
import { createApp } from '../src/server.js';
import { SAMPLE_JD, SAMPLE_RESUME } from '../src/samples.js';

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
  assert.equal(store.countVersions(), 1);

  const list = store.listVersions();
  assert.equal(list.length, 1);
  assert.equal(list[0].label, 'AI 产品经理 · 投递版');
  assert.ok(list[0].chars > 0);

  const row = store.getVersion(saved.id);
  assert.equal(row.decisions.term.C01, 'reject');
  assert.equal(row.gate.verdict, 'PASS');

  assert.equal(store.deleteVersion(saved.id), true);
  assert.equal(store.getVersion(saved.id), null);
  assert.equal(store.countVersions(), 0);
});

test('版本库：删除不存在的版本返回 false，不抛', () => {
  const store = openStore(':memory:');
  assert.equal(store.deleteVersion(999), false);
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
