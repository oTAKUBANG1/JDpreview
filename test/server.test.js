import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createApp, isLoopbackHost } from '../src/server.js';
import { openStore, DEFAULT_OWNER } from '../src/store.js';
import { parseJD } from '../src/engine/jdParse.js';
import { SAMPLE_JD, SAMPLE_RESUME } from '../src/samples.js';

async function withServer(fn, options = {}) {
  const server = createApp({
    store: openStore(':memory:'),
    // 测试用独立的空配置：不读用户真实的 data/llm.json，
    // 否则「配了模型」会改变 health 的 external_model，测试跟着环境漂。
    llmConfigPath: 'tmp/test-llm-config.json',
    ...options,
  });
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

test('健康检查与页面可访问', async () => {
  await withServer(async (base) => {
    const health = await fetch(`${base}/api/health`);
    assert.equal(health.status, 200);
    const data = await health.json();
    assert.equal(data.ok, true);
    // 运行位置是运行时事实：前端据此决定能不能说「数据不出机器」
    assert.equal(typeof data.bind, 'string');
    assert.equal(data.local_only, true, '默认监听 127.0.0.1，应报本地');
    assert.equal(data.outbound.external_model, false);
    assert.equal(data.outbound.link_import, true);

    // 首页是项目总览；简历工作流在 /resume.html
    const home = await fetch(`${base}/`);
    assert.equal(home.status, 200);
    const homeHtml = await home.text();
    assert.match(homeHtml, /项目总览/);
    assert.match(homeHtml, /求职材料工作台/);
    // 徽标和「隐私与本机数据」左卡片已按用户要求删掉；
    // 但「本地运行」这类写死的运行位置文案也不许回来（部署到服务器上就是假的）
    assert.doesNotMatch(homeHtml, /data-runtime-badge/, '运行位置徽标已移除');
    assert.doesNotMatch(homeHtml, /本地运行 · 数据不出机器/, '写死的「本地运行」文案必须去掉');
    assert.doesNotMatch(homeHtml, /服务默认只监听 127\.0\.0\.1/, '部署运维建议不该出现在用户页面');
    for (const href of ['/resume.html', '/deck.html', '/pdf.html']) {
      assert.ok(homeHtml.includes(`href="${href}"`), `总览侧栏缺少 ${href}`);
    }

    const resume = await fetch(`${base}/resume.html`);
    assert.equal(resume.status, 200);
    const resumeHtml = await resume.text();
    assert.match(resumeHtml, /简历优化/);
    assert.match(resumeHtml, /id="jd"/);
    assert.doesNotMatch(resumeHtml, /data-runtime/, '左卡片已移除');

    for (const name of ['/deck.html', '/pdf.html']) {
      const res = await fetch(`${base}${name}`);
      assert.equal(res.status, 200, `${name} 打不开`);
      assert.match(res.headers.get('content-type'), /text\/html/);
    }

    const css = await fetch(`${base}/styles.css`);
    assert.equal(css.status, 200);
    assert.match(css.headers.get('content-type'), /text\/css/);

    // runtime.js 已删除（运行位置徽标和左卡片按用户要求去掉）
    for (const js of ['/home.js', '/pdf.js', '/app.js', '/deck.js']) {
      const res = await fetch(`${base}${js}`);
      assert.equal(res.status, 200, `${js} 取不到`);
      assert.match(res.headers.get('content-type'), /javascript/);
    }
  });
});

test('监听非回环地址时，health 必须报 local_only=false', async () => {
  // 这一条防的是 v1.4 那个坑：部署到云上还说「数据不出机器」
  await withServer(
    async (base) => {
      const data = await (await fetch(`${base}/api/health`)).json();
      assert.equal(data.bind, '0.0.0.0');
      assert.equal(data.local_only, false, '监听 0.0.0.0 时不能自称本地');
    },
    { host: '0.0.0.0' },
  );
  for (const [host, want] of [
    ['127.0.0.1', true],
    ['localhost', true],
    ['::1', true],
    ['0.0.0.0', false],
    ['::', false],
    ['192.168.1.9', false],
  ]) {
    assert.equal(isLoopbackHost(host), want, host);
  }
});

test('分析接口返回完整交付结构', async () => {
  await withServer(async (base) => {
    const res = await fetch(`${base}/api/analyze`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jd_text: SAMPLE_JD, resume_text: SAMPLE_RESUME, strictness: 'balanced' }),
    });
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.ok, true);
    for (const key of ['jd_json', 'rewrite_json', 'gate_json', 'score', 'conclusion', 'impact', 'meta']) {
      assert.ok(key in data, `缺少字段 ${key}`);
    }
    assert.ok(data.rewrite_json.rewritten_resume.length > 100);
    assert.ok(Array.isArray(data.gate_json.violations));
    assert.ok(data.elapsed_ms >= 0);
  });
});

test('空 JD 返回 422 与可读错误', async () => {
  await withServer(async (base) => {
    const res = await fetch(`${base}/api/analyze`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jd_text: '', resume_text: SAMPLE_RESUME }),
    });
    assert.equal(res.status, 422);
    const data = await res.json();
    assert.equal(data.ok, false);
    assert.match(data.error, /JD/);
  });
});

test('非法 JSON 返回 500 而不是崩服务', async () => {
  await withServer(async (base) => {
    const res = await fetch(`${base}/api/analyze`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{bad json',
    });
    assert.equal(res.status, 500);
    assert.match((await res.json()).error, /JSON/);
  });
});

test('静态资源路径穿越被挡住', async () => {
  await withServer(async (base) => {
    const res = await fetch(`${base}/../src/server.js`);
    assert.ok([403, 404].includes(res.status));
  });
});

test('链接导入接口：私网地址返回 422 与可读错误', async () => {
  await withServer(async (base) => {
    const res = await fetch(`${base}/api/fetch-url`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ url: 'http://127.0.0.1:3080/api/health' }),
    });
    assert.equal(res.status, 422);
    const data = await res.json();
    assert.equal(data.ok, false);
    assert.match(data.error, /内网或本机/);
  });
});

test('分析会自动把 JD 入池，推荐接口能返回它', async () => {
  const store = openStore(':memory:');
  await withServer(
    async (base) => {
      const analyzed = await fetch(`${base}/api/analyze`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jd_text: SAMPLE_JD, resume_text: SAMPLE_RESUME }),
      });
      assert.equal(analyzed.status, 200);
      const result = await analyzed.json();
      assert.ok(result.jd_id > 0, '返回体应带 jd_id');

      const list = await fetch(`${base}/api/jds`);
      assert.equal((await list.json()).total, 1);

      const rec = await fetch(`${base}/api/recommend`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ resume_text: SAMPLE_RESUME, limit: 3 }),
      });
      const data = await rec.json();
      assert.equal(data.ok, true);
      assert.equal(data.pool_size, 1);
      assert.equal(data.items[0].title, 'AI 产品经理');
    },
    { store },
  );
});

test('关闭入池开关后不落库', async () => {
  const store = openStore(':memory:');
  await withServer(
    async (base) => {
      await fetch(`${base}/api/analyze`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jd_text: SAMPLE_JD, resume_text: SAMPLE_RESUME, save_jd: false }),
      });
      assert.equal(store.count({ ownerId: DEFAULT_OWNER }), 0);
    },
    { store },
  );
});

test('推荐接口空简历返回 422', async () => {
  await withServer(async (base) => {
    const res = await fetch(`${base}/api/recommend`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ resume_text: '  ' }),
    });
    assert.equal(res.status, 422);
  });
});

test('档案接口：正常返回结构，空简历 422', async () => {
  await withServer(async (base) => {
    const ok = await fetch(`${base}/api/profile`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ resume_text: SAMPLE_RESUME }),
    });
    assert.equal(ok.status, 200);
    const data = await ok.json();
    assert.equal(data.profile.basics.degree, '本科');
    assert.ok(data.profile.skills.length > 0);

    const bad = await fetch(`${base}/api/profile`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ resume_text: '' }),
    });
    assert.equal(bad.status, 422);
  });
});

// —— 版本差异对比（T6） ——
async function saveAnalyzedVersion(base, label) {
  const analyzed = await (
    await fetch(`${base}/api/analyze`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        jd_text: SAMPLE_JD,
        resume_text: SAMPLE_RESUME,
        strictness: 'balanced',
        save_jd: false,
      }),
    })
  ).json();
  const composed = await (
    await fetch(`${base}/api/compose`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        resume_text: SAMPLE_RESUME,
        jd_json: analyzed.jd_json,
        rewrite_json: analyzed.rewrite_json,
        decisions: {},
      }),
    })
  ).json();
  const saved = await (
    await fetch(`${base}/api/versions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        label,
        resume_text: SAMPLE_RESUME,
        rewritten_text: composed.rewritten_resume,
        decisions: {},
        gate: composed.gate_json,
        ledger: composed.fact_ledger,
      }),
    })
  ).json();
  return { analyzed, composed, saved };
}

test('版本对比接口：默认对比原始简历，变动行能指回账目', async () => {
  await withServer(async (base) => {
    const { composed, saved } = await saveAnalyzedVersion(base, '对比用 A');
    const res = await fetch(`${base}/api/versions/${saved.id}/diff?against=raw`);
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.ok, true);
    assert.equal(data.against, 'raw');
    assert.equal(data.before.label, '原始简历');
    assert.ok(data.stats.changed + data.stats.added > 0, '对齐版应当与原简历有差异');
    assert.equal(data.orphan_changes, 0, '每处变动都要有账');
    const attributed = data.ops.filter((op) => op.change_id);
    assert.ok(attributed.length > 0);
    const ids = new Set(composed.fact_ledger.map((e) => e.change_id));
    assert.ok(attributed.every((op) => ids.has(op.change_id)), 'change_id 必须来自这版真实账目');
  });
});

test('版本对比接口：可以拿另一版当基线；不存在的基线返回 404', async () => {
  await withServer(async (base) => {
    const a = await saveAnalyzedVersion(base, '对比用 B1');
    const b = await saveAnalyzedVersion(base, '对比用 B2');
    const res = await fetch(`${base}/api/versions/${b.saved.id}/diff?against=${a.saved.id}`);
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.before.label, '对比用 B1');
    assert.equal(data.after.label, '对比用 B2');
    assert.equal(data.stats.changed + data.stats.added + data.stats.removed, 0, '同样的决定应产出同样的稿');

    const missing = await fetch(`${base}/api/versions/${b.saved.id}/diff?against=999999`);
    assert.equal(missing.status, 404);
  });
});

// —— v1.14.0 清除本机数据（D7）——
test('DELETE /api/data 清空数据并如实返回删除数量', async () => {
  await withServer(async (base) => {
    // 用 decks 造数据：它的入参最简单，不依赖 JD/简历解析链
    const made = await fetch(`${base}/api/decks`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        title: '待清空的演示',
        outline: { title: '演示', pages: [{ type: 'content', title: 'A', bullets: ['x'] }] },
      }),
    });
    assert.equal(made.status, 200);

    const before = await (await fetch(`${base}/api/decks`)).json();
    assert.ok(before.items.length >= 1, '清空前应该有演示');

    const res = await fetch(`${base}/api/data`, { method: 'DELETE', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ confirm: '清空' }) });
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.ok, true);
    assert.ok(data.cleared.decks >= 1, '应报告删了演示');
    assert.equal(typeof data.cleared.jds, 'number');
    assert.equal(typeof data.cleared.versions, 'number');

    const after = await (await fetch(`${base}/api/decks`)).json();
    assert.equal(after.items.length, 0, '清空后不该还有演示');
  });
});

test('DELETE /api/data 可以重复调用（幂等）', async () => {
  await withServer(async (base) => {
    const first = await fetch(`${base}/api/data`, { method: 'DELETE', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ confirm: '清空' }) });
    assert.equal(first.status, 200);
    const second = await fetch(`${base}/api/data`, { method: 'DELETE', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ confirm: '清空' }) });
    assert.equal(second.status, 200);
    const data = await second.json();
    assert.equal(data.cleared.decks, 0, '已经空了，再删就是 0');
  });
});

// —— v1.22.3：CSRF 确认 + 安全响应头 ——
test('DELETE /api/data 不带确认词一律拒绝（防 CSRF）', async () => {
  await withServer(async (base) => {
    // 没有 body
    const noBody = await fetch(`${base}/api/data`, { method: 'DELETE' });
    assert.equal(noBody.status, 400, '裸 DELETE 必须被拒');

    // confirm 写错
    const wrong = await fetch(`${base}/api/data`, {
      method: 'DELETE',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ confirm: 'delete' }),
    });
    assert.equal(wrong.status, 400, '确认词不对必须被拒');

    // 对了才放行
    const ok = await fetch(`${base}/api/data`, {
      method: 'DELETE',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ confirm: '清空' }),
    });
    assert.equal(ok.status, 200);
  });
});

test('响应带 nosniff / frame-options / CSP', async () => {
  await withServer(async (base) => {
    const api = await fetch(`${base}/api/health`);
    assert.equal(api.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(api.headers.get('x-frame-options'), 'DENY');
    assert.match(api.headers.get('content-security-policy') ?? '', /frame-ancestors 'none'/);

    const page = await fetch(`${base}/resume.html`);
    assert.equal(page.headers.get('x-content-type-options'), 'nosniff');
    assert.ok(page.headers.get('content-security-policy'), '页面也要带 CSP');
  });
});

test('导出附件也带统一安全头（同一响应对象不能两套标准）', async () => {
  await withServer(async (base) => {
    const res = await fetch(`${base}/api/export/docx?template=plain`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: '张三\n手机：13800000000\n\n## 教育背景\n示例大学 2016-2020' }),
    });
    assert.equal(res.status, 200, '导出应成功');
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(res.headers.get('x-frame-options'), 'DENY', '附件也要防 iframe 嵌套');
    assert.ok(res.headers.get('content-security-policy'), '附件也要带 CSP');
  });
});

// —— v1.23.1：备案号注入 ——
test('备案号：没配 ICP_LICENSE 时不显示（不留空行、不出现假备案号）', async () => {
  const before = process.env.ICP_LICENSE;
  delete process.env.ICP_LICENSE;
  try {
    await withServer(async (base) => {
      const html = await (await fetch(`${base}/`)).text();
      assert.equal(html.includes('beian.miit.gov.cn'), false, '没配就不该出现备案链接');
      assert.ok(html.includes('data-icp'), '占位还在（CSS :empty 会隐藏）');
    });
  } finally {
    if (before === undefined) delete process.env.ICP_LICENSE;
    else process.env.ICP_LICENSE = before;
  }
});

test('备案号：配了就注入到首页底部，链接到 beian.miit.gov.cn', async () => {
  const before = process.env.ICP_LICENSE;
  process.env.ICP_LICENSE = '蜀ICP备2024000000号-1';
  try {
    await withServer(async (base) => {
      const html = await (await fetch(`${base}/`)).text();
      assert.ok(html.includes('蜀ICP备2024000000号-1'), '备案号要出现');
      assert.match(html, /<a href="http:\/\/beian\.miit\.gov\.cn\/"[^>]*>/, '必须是链接');
      assert.match(html, /target="_blank"/);
      assert.match(html, /rel="noopener noreferrer"/, '外链要带 rel');
      // 五个页面都要有
      for (const page of ['/resume.html', '/deck.html', '/pdf.html', '/help.html']) {
        const h = await (await fetch(`${base}${page}`)).text();
        assert.ok(h.includes('蜀ICP备2024000000号-1'), `${page} 也该有备案号`);
      }
    });
  } finally {
    if (before === undefined) delete process.env.ICP_LICENSE;
    else process.env.ICP_LICENSE = before;
  }
});

test('备案号：HTML 特殊字符要转义（配置值也是外部输入）', async () => {
  const before = process.env.ICP_LICENSE;
  process.env.ICP_LICENSE = 'X<script>alert(1)</script>';
  try {
    await withServer(async (base) => {
      const html = await (await fetch(`${base}/`)).text();
      assert.equal(html.includes('<script>alert(1)</script>'), false, '不能原样注入脚本');
      assert.ok(html.includes('&lt;script&gt;'), '应该被转义');
    });
  } finally {
    if (before === undefined) delete process.env.ICP_LICENSE;
    else process.env.ICP_LICENSE = before;
  }
});

// —— v1.23.4：用户页面不许出现内部实现细节 ——
test('用户页面不暴露内部路径和运行细节', async () => {
  await withServer(async (base) => {
    for (const page of ['/', '/resume.html', '/deck.html', '/pdf.html', '/help.html']) {
      const html = await (await fetch(`${base}${page}`)).text();
      assert.doesNotMatch(html, /jdpool\.sqlite/, `${page} 不该出现数据库文件名`);
      assert.doesNotMatch(html, /127\.0\.0\.1/, `${page} 不该出现监听地址`);
      assert.doesNotMatch(html, /事实核对过/, `${page} 不该有自封的「事实核对过」标签`);
      // 「一键清空还没做」是错的 —— 早就做了，入口在使用说明页底部
      assert.doesNotMatch(html, /一键清空还没做|整库清空要停服务/, `${page} 不该有关于清空功能的错误说法`);
    }
  });
});

// —— v1.24.0：公安联网备案号 ——
test('公安备案号：没配不显示，配了注入并链接到平台', async () => {
  const beforeIcp = process.env.ICP_LICENSE;
  const beforeMps = process.env.MPS_BEIAN;
  process.env.ICP_LICENSE = '琼ICP备2026017814号';
  delete process.env.MPS_BEIAN;
  try {
    await withServer(async (base) => {
      let html = await (await fetch(`${base}/`)).text();
      assert.equal(html.includes('beian.mps.gov.cn'), false, '没配就不该出现公安备案链接');
      assert.ok(html.includes('data-mps'), '占位还在（CSS :empty 隐藏）');
    });
  } finally {
    if (beforeIcp === undefined) delete process.env.ICP_LICENSE; else process.env.ICP_LICENSE = beforeIcp;
    if (beforeMps === undefined) delete process.env.MPS_BEIAN; else process.env.MPS_BEIAN = beforeMps;
  }
});

test('公安备案号：配了就出现在五个页面，且和 ICP 备案号并存', async () => {
  const beforeIcp = process.env.ICP_LICENSE;
  const beforeMps = process.env.MPS_BEIAN;
  process.env.ICP_LICENSE = '琼ICP备2026017814号';
  process.env.MPS_BEIAN = '琼公网安备 46010000000000号';
  try {
    await withServer(async (base) => {
      for (const page of ['/', '/resume.html', '/deck.html', '/pdf.html', '/help.html']) {
        const html = await (await fetch(`${base}${page}`)).text();
        assert.ok(html.includes('琼公网安备'), `${page} 缺公安备案号`);
        assert.ok(html.includes('琼ICP备2026017814号'), `${page} ICP 备案号不该被顶掉`);
        assert.match(html, /beian\.mps\.gov\.cn/, `${page} 公安备案要链到平台`);
      }
      // 号码里的数字要出现在查询参数里
      const home = await (await fetch(`${base}/`)).text();
      assert.match(home, /code=46010000000000/);
    });
  } finally {
    if (beforeIcp === undefined) delete process.env.ICP_LICENSE; else process.env.ICP_LICENSE = beforeIcp;
    if (beforeMps === undefined) delete process.env.MPS_BEIAN; else process.env.MPS_BEIAN = beforeMps;
  }
});

test('公安备案号：特殊字符要转义', async () => {
  const beforeMps = process.env.MPS_BEIAN;
  process.env.MPS_BEIAN = '<img src=x onerror=alert(1)>';
  try {
    await withServer(async (base) => {
      const html = await (await fetch(`${base}/`)).text();
      assert.equal(html.includes('<img src=x onerror'), false, '不能原样注入');
      assert.ok(html.includes('&lt;img'), '应该被转义');
    });
  } finally {
    if (beforeMps === undefined) delete process.env.MPS_BEIAN; else process.env.MPS_BEIAN = beforeMps;
  }
});
