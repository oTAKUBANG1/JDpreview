// PPT 接口闭环：材料 → 大纲 → 质检 → 存 → 改 → 导出 → 删。
import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createApp } from '../src/server.js';
import { openStore } from '../src/store.js';
import { readZipEntries } from './zipreader.js';

const MATERIAL = `## 背景
上季度转化率 3.2%
新客成本 120 元
## 计划
把落地页跳出率压到 40% 以下`;

async function withServer(fn) {
  const server = createApp({ store: openStore(':memory:') });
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

async function post(base, path, body) {
  const res = await fetch(`${base}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  return { status: res.status, data: await res.json() };
}

test('空材料 → 422，且错误里说清为什么不生成', async () => {
  await withServer(async (base) => {
    const r = await post(base, '/api/decks/outline', { title: '空', material: '   ' });
    assert.equal(r.status, 422);
    assert.equal(r.data.ok, false);
    assert.match(r.data.error, /不替你编内容/);
  });
});

test('材料 → 大纲：分节、压句、带质检结果', async () => {
  await withServer(async (base) => {
    const r = await post(base, '/api/decks/outline', { title: '增长复盘', material: MATERIAL });
    assert.equal(r.status, 200);
    assert.equal(r.data.ok, true);
    assert.equal(r.data.deck.sections.length, 2);
    const contentPages = r.data.deck.pages.filter((p) => p.type === 'content');
    assert.equal(contentPages.length, 2, '两节各一页内容');
    assert.equal(r.data.deck.pages.at(-1).type, 'end', 'full 结构：最后一页是结尾');
    assert.equal(r.data.check.verdict, 'PASS');
    const firstContent = r.data.deck.pages.find((p) => p.type === 'content');
    assert.equal(firstContent.bullets[0], '上季度转化率 3.2%');
    assert.equal(r.data.deck.pages[0].type, 'cover', 'full 结构：第一页是封面');
  });
});

test('质检接口：超量要点会被报出来，而不是被悄悄改掉', async () => {
  await withServer(async (base) => {
    const long = 'x'.repeat(120);
    const r = await post(base, '/api/decks/check', {
      outline: {
        title: 'x',
        sections: [{ title: 's', pages: [{ title: '', bullets: [long, long] }] }],
      },
    });
    assert.equal(r.data.ok, true);
    assert.equal(r.data.check.verdict, 'REVIEW');
    const codes = r.data.check.issues.map((i) => i.code);
    assert.ok(codes.includes('bullet_too_long'));
    assert.ok(codes.includes('bullet_duplicate'));
    assert.equal(r.data.deck.pages[0].bullets[0], long, '质检不改内容');
  });
});

test('保存 → 列表 → 读取 → 更新 → 导出 PPTX → 删除', async () => {
  await withServer(async (base) => {
    const gen = await post(base, '/api/decks/outline', { title: '演示', material: MATERIAL });
    const saved = await post(base, '/api/decks', {
      outline: gen.data.deck,
      material_text: MATERIAL,
    });
    assert.equal(saved.status, 200);
    const id = saved.data.id;
    assert.ok(id > 0);

    const list = await (await fetch(`${base}/api/decks`)).json();
    assert.equal(list.total, 1);
    assert.equal(list.items[0].title, '演示');

    const got = await (await fetch(`${base}/api/decks/${id}`)).json();
    assert.equal(got.deck.outline.pages.filter((p) => p.type === 'content').length, 2);

    // 更新：改标题和第一页第一条
    const outline = JSON.parse(JSON.stringify(gen.data.deck));
    outline.title = '改过的标题';
    outline.pages.find((p) => p.type === 'content').title = '新的页标题';
    const put = await fetch(`${base}/api/decks/${id}`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ outline }),
    });
    assert.equal(put.status, 200);
    const after = await (await fetch(`${base}/api/decks/${id}`)).json();
    assert.equal(after.deck.title, '改过的标题');
    assert.equal(after.deck.outline.pages.find((p) => p.type === 'content').title, '新的页标题');

    const pptx = await fetch(`${base}/api/decks/${id}/pptx`);
    assert.equal(pptx.status, 200);
    assert.match(pptx.headers.get('content-type'), /presentationml\.presentation/);
    // 中文文件名必须走 filename*，不然 Windows 下载是乱码
    assert.match(pptx.headers.get('content-disposition'), /filename\*=UTF-8''/);
    const entries = readZipEntries(Buffer.from(await pptx.arrayBuffer()));
    assert.ok(entries.has('ppt/presentation.xml'));
    assert.ok(entries.has('ppt/slides/slide2.xml'));

    const del = await fetch(`${base}/api/decks/${id}`, { method: 'DELETE' });
    assert.equal(del.status, 200);
    const list2 = await (await fetch(`${base}/api/decks`)).json();
    assert.equal(list2.total, 0);
  });
});

test('未保存也能直接导出 PPTX；空大纲 422', async () => {
  await withServer(async (base) => {
    const gen = await post(base, '/api/decks/outline', { title: '临时', material: MATERIAL });
    const res = await fetch(`${base}/api/decks/pptx`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ outline: gen.data.deck }),
    });
    assert.equal(res.status, 200);
    const buf = Buffer.from(await res.arrayBuffer());
    assert.ok(readZipEntries(buf).has('ppt/presentation.xml'));

    const empty = await fetch(`${base}/api/decks/pptx`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ outline: { title: '空', sections: [] } }),
    });
    assert.equal(empty.status, 422);
  });
});

test('存空大纲被拒；不存在的演示 404', async () => {
  await withServer(async (base) => {
    const bad = await post(base, '/api/decks', { outline: { title: '空', sections: [] } });
    assert.equal(bad.status, 422);
    const missing = await fetch(`${base}/api/decks/99999`);
    assert.equal(missing.status, 404);
  });
});
