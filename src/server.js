// 零依赖 HTTP 服务：静态页面 + 一个分析接口。
// 不引框架是刻意的：MVP 要求克隆下来就能 `node src/server.js` 跑，不依赖网络装包。

import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { analyze } from './engine/pipeline.js';
import { gate } from './engine/gate.js';
import { applyDecisions } from './engine/compose.js';
import { buildDocx, estimateDocxPages } from './export/docx.js';
import { buildPptx, PPTX_MIME } from './export/pptx.js';
import { outlineFromMaterial, normalizeDeck, qualityCheck, flattenPages } from './deck/outline.js';
import { renderPage } from './deck/layouts/index.js';
import { palette, SLIDE_SIZE } from './deck/design/tokens.js';
import { fitBox } from './deck/design/fit.js';
import { buildDiff, attributeRemovals } from './engine/diff.js';
import { fetchPage } from './fetcher.js';
import { openStore, DEFAULT_OWNER } from './store.js';
import { createMediaStore, MAX_BYTES, ALLOWED_MIME } from './media.js';
import { createLlm, isUsable } from './llm/index.js';
import { createConfigStore } from './llm/config.js';
import { enhanceJdParse } from './llm/jdParse.js';
import { recommendJobs } from './recommend.js';
import { buildProfile } from './engine/profile.js';
import { previewJd } from './preview.js';
import { SAMPLE_JD, SAMPLE_RESUME, TRAP_JD, TRAP_RESUME } from './samples.js';

const ROOT = resolve(fileURLToPath(new URL('../public', import.meta.url)));

// 监听地址决定「数据是不是只在这台机器上」这句话成不成立，所以它是运行时事实，不是文案常量。
// 默认只监听回环；`HOST=0.0.0.0` 会让服务在局域网/公网可达 —— 那时前端不许再说「数据不出机器」。
const DEFAULT_HOST = process.env.HOST ?? '127.0.0.1';
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '::ffff:127.0.0.1']);

export function isLoopbackHost(host) {
  return LOOPBACK_HOSTS.has(String(host ?? '').trim());
}
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.wasm': 'application/wasm',
  '.gz': 'application/gzip',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
};
const MAX_BODY = 2 * 1024 * 1024;

/**
 * 所有响应该带的安全头。
 *
 * nosniff：防止浏览器把 JSON 当脚本执行（尤其是有人用旧 IE 时）。
 * X-Frame-Options：这工具不该被别的站点用 iframe 嵌进去（防点击劫持）。
 * CSP 这块刻意放宽：页面里有内联 <script type="module">、内联样式、
 * 以及 blob:/data: 的导入预览，收太紧会直接白屏。等做了非内联改造再收紧。
 */
const SECURITY_HEADERS = {
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'referrer-policy': 'no-referrer',
  // 后面跟着 'unsafe-inline' 是为了兼容现有的内联脚本/样式；先保证功能不坏
  'content-security-policy':
    "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'",
};

/**
 * 备案号（工信部要求：网站首页底部中间位置，链接到 beian.miit.gov.cn）。
 *
 * 走环境变量而不是写死在 HTML 里：
 * - 本地开发/测试不配就不显示，不会在截图上出现假备案号
 * - 换服务器/换备案号只改一行配置
 * - 服务端注入而不是前端 JS 插入 —— 备案检查是看静态 HTML，别指望脚本跑通
 */
// 每次都读 process.env 而不是模块加载时定死：测试要在同一个进程里验「配了」和「没配」两种状态。
function icpLicense() {
  return (process.env.ICP_LICENSE ?? '').trim();
}

function icpSnippet() {
  const ICP_LICENSE = icpLicense();
  if (!ICP_LICENSE) return '';
  const text = ICP_LICENSE.replace(/[<>&"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' })[c]);
  return `<a href="http://beian.miit.gov.cn/" target="_blank" rel="noopener noreferrer">${text}</a>`;
}

/** 把页面里的占位替换成真备案号；没配就留空（CSS 的 :empty 会隐藏） */
function injectIcp(html) {
  const tpl = '<div class="icp-slot" data-icp></div>';
  if (!html.includes(tpl)) return html;
  return html.replace(tpl, icpSnippet() ? `<div class="icp-slot">${icpSnippet()}</div>` : tpl);
}

const escapeHtml = (t) =>
  String(t ?? '').replace(/[<>&"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' })[c]);

/**
 * 公安联网备案号（和 ICP 备案是两件事，通过后也要在底部展示）。
 *
 * 值形如「琼公网安备 4601XXXXXXXX号」。链接指向全国互联网安全管理服务平台。
 * 平台改过域名和查询参数，如果当地要求固定链接，改这里的 href 即可。
 */
function mpsSnippet() {
  const BEIAN = (process.env.MPS_BEIAN ?? '').trim();
  if (!BEIAN) return '';
  // 从号码里抠出纯数字当查询参数；抠不出就不带参数，只链到平台首页
  const code = (BEIAN.match(/(\d{6,})/) ?? [])[1] ?? '';
  const href = code
    ? `https://beian.mps.gov.cn/#/query/webSearch?code=${encodeURIComponent(code)}`
    : 'https://beian.mps.gov.cn/';
  return `<a href="${href}" target="_blank" rel="noopener noreferrer">${escapeHtml(BEIAN)}</a>`;
}

function injectMps(html) {
  const tpl = '<div class="mps-slot" data-mps></div>';
  if (!html.includes(tpl)) return html;
  return html.replace(tpl, mpsSnippet() ? `<div class="mps-slot">${mpsSnippet()}</div>` : tpl);
}

function json(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    ...SECURITY_HEADERS,
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store',
  });
  res.end(body);
}

// 导出文件：中文文件名走 filename*，不然 Windows 上下载会变成乱码
function attachment(res, buf, filename, mime) {
  const ascii = filename.replace(/[^\x20-\x7e]/g, '_');
  // 附件响应也要套同一套安全头。之前这里只带了 nosniff，
  // 同一个响应对象却有两套标准 —— 这种不一致迟早出事。
  res.writeHead(200, {
    ...SECURITY_HEADERS,
    'content-type': mime,
    'content-length': buf.length,
    'content-disposition': `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(filename)}`,
    'cache-control': 'no-store',
  });
  res.end(buf);
}

const DOCX_MIME =
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

async function readBody(req) {
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY) throw new Error('请求体超过 2MB 限制');
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks).toString('utf8');
  if (!raw) return {};
  return JSON.parse(raw);
}

async function serveStatic(res, urlPath) {
  const rel = urlPath === '/' ? '/index.html' : urlPath;
  const safe = normalize(rel).replace(/^([/\\])+/, '');
  const filePath = join(ROOT, safe);
  if (!filePath.startsWith(ROOT)) {
    res.writeHead(403).end('forbidden');
    return;
  }
  try {
    let data = await readFile(filePath);
    // 备案号只在 HTML 上注入
    if (extname(filePath).toLowerCase() === '.html') {
      data = Buffer.from(injectMps(injectIcp(data.toString('utf8'))), 'utf8');
    }
    res.writeHead(200, {
      ...SECURITY_HEADERS,
      'content-type': MIME[extname(filePath).toLowerCase()] ?? 'application/octet-stream',
      'content-length': data.length,
      'cache-control': 'no-cache',
    });
    res.end(data);
  } catch {
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }).end('not found');
  }
}

/**
 * 当前请求的归属用户。
 *
 * 第 1 步（本版）：固定返回默认用户 —— 行为和 v1.22 完全一样，只是数据行多了 owner_id。
 * 第 2 步才会从反向代理传来的 `X-Remote-User` 取，并加两条硬约束：
 *   - 绑定非回环地址时忽略该头（那样它可被伪造），回退默认并打告警
 *   - 值必须过 OWNER_RE 白名单才能用（它会拼进 media 路径）
 *
 * 单独抽成函数就是为了让第 2 步只改这一处，不用再走一遍所有调用点。
 */
function currentOwner(_req) {
  return DEFAULT_OWNER;
}

export function createApp(options = {}) {
  const store = options.store ?? openStore();
  // 图片走独立目录：它不是「记录」，是文件；和 sqlite 放一起备份/迁移都别扭
  const mediaDir = options.mediaDir ?? process.env.JD_MEDIA ?? 'data/media';
  const media = options.media ?? createMediaStore(mediaDir);
  // 模型配置：默认不接。存在 data/llm.json，只在本机
  const llmConfig = options.llmConfig ?? createConfigStore(options.llmConfigPath ?? 'data/llm.json');
  const bindHost = options.host ?? DEFAULT_HOST;
  return createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    try {
      // 浏览器会自动请求 /favicon.ico；本地工具不提供图标，
      // 返回 204 而不是 404，免得每次开页面控制台都挂一条红色错误。
      if (req.method === 'GET' && url.pathname === '/favicon.ico') {
        res.writeHead(204, { 'cache-control': 'public, max-age=86400' });
        return res.end();
      }
      if (req.method === 'GET' && url.pathname === '/api/health') {
        return json(res, 200, {
          ok: true,
          version: '1.24.0',
          // 运行位置：前端据此决定要不要说「数据不出机器」
          bind: bindHost,
          local_only: isLoopbackHost(bindHost),
          // 出网能力也如实报：现在只有用户主动贴链接时才会抓那一页，没有外部模型
          outbound: { link_import: true, external_model: isUsable(llmConfig.read()) },
        });
      }
      if (req.method === 'GET' && url.pathname === '/api/samples') {
        return json(res, 200, {
          normal: { jd: SAMPLE_JD, resume: SAMPLE_RESUME },
          trap: { jd: TRAP_JD, resume: TRAP_RESUME },
        });
      }
      if (req.method === 'POST' && url.pathname === '/api/fetch-url') {
        const body = await readBody(req);
        try {
          const data = await fetchPage(String(body.url ?? ''));
          return json(res, 200, data);
        } catch (err) {
          return json(res, 422, { ok: false, error: err.message });
        }
      }
      if (req.method === 'GET' && url.pathname === '/api/jds') {
        const rows = store.listActive({ ownerId: currentOwner(req), limit: 20 });
        return json(res, 200, {
          ok: true,
          total: store.count({ ownerId: currentOwner(req) }),
          items: rows.map((r) => ({
            id: r.id,
            title: JSON.parse(r.jd_json).role_summary?.title ?? r.title,
            last_seen: r.last_seen,
            paste_count: r.paste_count,
          })),
        });
      }
      if (req.method === 'POST' && url.pathname === '/api/preview') {
        const body = await readBody(req);
        const result = previewJd(String(body.jd_text ?? ''));
        return json(res, result.ok ? 200 : 422, result.ok ? result : { ok: false, error: result.error });
      }
      if (req.method === 'POST' && url.pathname === '/api/profile') {
        const body = await readBody(req);
        const resumeText = String(body.resume_text ?? '');
        if (!resumeText.trim()) return json(res, 422, { ok: false, error: '请先填写简历原文' });
        return json(res, 200, { ok: true, profile: buildProfile(resumeText) });
      }
      if (req.method === 'POST' && url.pathname === '/api/recommend') {
        const body = await readBody(req);
        const resumeText = String(body.resume_text ?? '');
        if (!resumeText.trim()) return json(res, 422, { ok: false, error: '请先填写简历原文' });
        const limit = Math.max(1, Math.min(6, Number(body.limit ?? 3)));
        const result = recommendJobs(store, resumeText, { ownerId: currentOwner(req), limit });
        return json(res, 200, { ok: true, ...result });
      }
      if (req.method === 'POST' && url.pathname === '/api/analyze') {
        const body = await readBody(req);
        const started = Date.now();
        const result = analyze({
          jd_text: String(body.jd_text ?? ''),
          resume_text: String(body.resume_text ?? ''),
          target_role: String(body.target_role ?? ''),
          strictness: ['strict', 'balanced', 'aggressive'].includes(body.strictness)
            ? body.strictness
            : 'strict',
          max_round: Number(body.max_round ?? 3),
        });
        // JD 匿名入池，供其他成员推荐使用；save_jd=false 时完全不落库
        if (result.ok && body.save_jd !== false) {
          try {
            result.jd_id = store.upsertJd({ ownerId: currentOwner(req), text: String(body.jd_text ?? ''), jdJson: result.jd_json }).id;
          } catch {
            result.jd_id = null;
          }
        }
        return json(res, result.ok ? 200 : 422, { ...result, elapsed_ms: Date.now() - started });
      }

      // —— 逐条采纳/拒绝/改字之后重新拼装，并再跑一遍闸门 ——
      // 重点：这里的闸门用的仍是「原简历」，所以手改出来的新事实一样会被拦。
      if (req.method === 'POST' && url.pathname === '/api/compose') {
        const body = await readBody(req);
        const resumeText = String(body.resume_text ?? '');
        const jdJson = body.jd_json ?? null;
        const rewriteJson = body.rewrite_json ?? null;
        if (!resumeText.trim() || !jdJson || !rewriteJson) {
          return json(res, 422, { ok: false, error: '缺少简历原文、JD 解析或改写结果' });
        }
        const applied = applyDecisions({
          resume_text: resumeText,
          jd_json: jdJson,
          rewrite_json: rewriteJson,
          decisions: body.decisions ?? {},
        });
        const gateJson = gate({
          resume_text: resumeText,
          jd_json: jdJson,
          rewrite_json: { ...rewriteJson, ...applied },
        });
        return json(res, 200, { ok: true, ...applied, gate_json: gateJson, score: gateJson.score });
      }

      // —— 导出 DOCX（未保存也能导） ——
      if (req.method === 'POST' && url.pathname === '/api/export/docx') {
        const body = await readBody(req);
        const text = String(body.text ?? '');
        if (!text.trim()) return json(res, 422, { ok: false, error: '没有可导出的简历内容' });
        const title = String(body.title ?? '对齐版简历');
        const buf = buildDocx({
          text,
          title,
          template: String(body.template ?? 'plain'),
        });
        return attachment(res, buf, `${title.replace(/[\\/:*?"<>|]/g, '_')}.docx`, DOCX_MIME);
      }

      // —— 大模型配置（OpenAI 兼容）——
      // key 只存本机 data/llm.json，不上传、不进 sqlite；
      // GET 永远不返回明文，只说「有没有配」。
      if (req.method === 'GET' && url.pathname === '/api/llm/config') {
        return json(res, 200, { ok: true, config: llmConfig.public() });
      }
      if (req.method === 'PUT' && url.pathname === '/api/llm/config') {
        const body = await readBody(req);
        const next = llmConfig.write(body);
        return json(res, 200, { ok: true, config: llmConfig.public(next) });
      }
      // 测试连接：真发一次最小请求，让用户在保存前就知道 key 对不对
      if (req.method === 'POST' && url.pathname === '/api/llm/test') {
        const body = await readBody(req);
        // 允许用「临时配置」测试（还没保存时先试），没传就用已存的
        const temp = body?.base_url || body?.api_key ? body : null;
        const cfg = temp ? { ...llmConfig.read(), ...temp, enabled: true } : llmConfig.read();
        const llm = createLlm(cfg);
        if (!llm) return json(res, 422, { ok: false, error: '配置不完整：需要 base_url、api_key、model' });
        const started = Date.now();
        try {
          const out = await llm.completeJson({
            system: '你是一个连通性测试接口。只输出 JSON：{"ok":true}',
            user: 'ping',
            timeoutMs: 15000,
          });
          return json(res, 200, { ok: true, elapsed_ms: Date.now() - started, echo: out });
        } catch (err) {
          return json(res, 200, { ok: false, error: err.message || '连接失败' });
        }
      }
      // 用模型增强 JD 解析（先给独立入口，不动主分析流程）
      if (req.method === 'POST' && url.pathname === '/api/llm/parse-jd') {
        const body = await readBody(req);
        const text = String(body.jd_text ?? '');
        if (!text.trim()) return json(res, 422, { ok: false, error: '没有 JD 内容' });
        const llm = createLlm(llmConfig.read());
        if (!llm) return json(res, 422, { ok: false, error: '还没配置模型，请先在设置里填 base_url / api_key / model' });

        const { parseJD } = await import('./engine/jdParse.js');
        const ruleResult = parseJD(text);
        const started = Date.now();
        const out = await enhanceJdParse(text, ruleResult, llm);

        // 对比视图要看到的四样东西：规则抽到什么、模型补了什么、
        // 模型给的哪些被校验拦了（带原因）、模型原本想给什么。
        return json(res, 200, {
          ok: true,
          elapsed_ms: Date.now() - started,
          degraded: out.degraded, // 非空表示模型失败退回了规则引擎
          counts: {
            rule_competencies: (ruleResult.core_competencies ?? []).length,
            model_proposed: out.proposed?.competencies?.length ?? 0,
            accepted: out.added?.competencies ?? 0,
            dropped: out.dropped?.length ?? 0,
          },
          rule: {
            title: ruleResult.role_summary?.title ?? '',
            competencies: (ruleResult.core_competencies ?? []).map((c) => ({
              name: c.name,
              level: c.level,
              quote: c.jd_quote ?? '',
            })),
            hard: (ruleResult.hard_requirements ?? []).map((h) => ({ text: h.text })),
          },
          result: {
            title: out.result.role_summary?.title ?? '',
            core_competencies: out.result.core_competencies ?? [],
            hard_requirements: out.result.hard_requirements ?? [],
          },
          added: out.addedCompetencies ?? [],
          dropped: out.dropped ?? [],
          proposed: out.proposed ?? { competencies: [], hard: [] },
        });
      }

      // —— 图片（本地媒体）——
      // 上传走 JSON base64：前端已经压过一轮，体积可控；省掉 multipart 解析器
      if (req.method === 'POST' && url.pathname === '/api/media') {
        const body = await readBody(req, { limit: MAX_BYTES * 2 });
        const mime = String(body.mime ?? '');
        const base64 = String(body.data ?? '');
        if (!ALLOWED_MIME[mime]) return json(res, 422, { ok: false, error: `不支持的图片格式：${mime || '未知'}` });
        if (!base64) return json(res, 422, { ok: false, error: '没有图片数据' });
        let data;
        try {
          data = Buffer.from(base64, 'base64');
        } catch {
          return json(res, 422, { ok: false, error: '图片数据不是合法 base64' });
        }
        const saved = media.save({
          data,
          mime,
          name: String(body.name ?? ''),
          width: Number(body.width) || 0,
          height: Number(body.height) || 0,
        });
        if (!saved.ok) return json(res, 422, saved);
        return json(res, 200, { ok: true, item: saved.item, url: `/api/media/${saved.item.id}` });
      }
      if (req.method === 'GET' && url.pathname === '/api/media') {
        const items = media.list().map((m) => ({ ...m, url: `/api/media/${m.id}` }));
        return json(res, 200, { ok: true, items, total: items.length, bytes: media.totalBytes() });
      }
      const mediaMatch = url.pathname.match(/^\/api\/media\/([a-f0-9]{8,32})$/);
      if (mediaMatch) {
        const id = mediaMatch[1];
        if (req.method === 'DELETE') {
          return json(res, 200, { ok: true, removed: media.remove(id) });
        }
        if (req.method === 'GET') {
          const found = media.read(id);
          if (!found) return json(res, 404, { ok: false, error: '图片不存在' });
          res.writeHead(200, {
            'x-content-type-options': 'nosniff',
            'content-type': found.mime,
            'content-length': found.buffer.length,
            // 图片 id 是内容地址，可以长缓存
            'cache-control': 'private, max-age=86400',
          });
          return res.end(found.buffer);
        }
      }

      // —— 清空本机数据（D7）——
      // 界面上写着「数据都存在本机」，那就得给一个真正删掉的入口。
      if (req.method === 'DELETE' && url.pathname === '/api/data') {
        // 防 CSRF：这种不可逆操作要求请求体里带确认词。
        // Basic Auth 挡不住「浏览器自动带凭据」的跨站请求，加一道显式确认更稳。
        const body = await readBody(req).catch(() => ({}));
        if (String(body?.confirm ?? '') !== '清空') {
          return json(res, 400, { ok: false, error: '清空数据需要确认：请求体带上 {"confirm":"清空"}' });
        }
        const cleared = store.clearAll({ ownerId: currentOwner(req) });
        // 图片是另一类用户数据，漏掉它就会出现「用户以为清干净了、图还在盘上」
        cleared.media = media.clearAll();
        return json(res, 200, { ok: true, cleared });
      }

      // —— 导出前估算页数：超页时提示，不阻止导出 ——
      if (req.method === 'POST' && url.pathname === '/api/check-docx') {
        const body = await readBody(req);
        const text = String(body.text ?? '');
        if (!text.trim()) return json(res, 422, { ok: false, error: '没有可估算的简历内容' });
        const limit = Math.max(1, Math.min(9, Number(body.limit ?? 2)));
        return json(res, 200, {
          ok: true,
          ...estimateDocxPages(text, String(body.template ?? 'plain'), limit),
        });
      }

      // —— 简历版本库（保存 / 列出 / 读取 / 导出 / 删除） ——
      if (req.method === 'GET' && url.pathname === '/api/versions') {
        return json(res, 200, {
          ok: true,
          total: store.countVersions({ ownerId: currentOwner(req) }),
          items: store.listVersions({ ownerId: currentOwner(req), limit: 50 }),
        });
      }
      if (req.method === 'POST' && url.pathname === '/api/versions') {
        const body = await readBody(req);
        const rewritten = String(body.rewritten_text ?? '');
        if (!rewritten.trim()) return json(res, 422, { ok: false, error: '没有可保存的简历内容' });
        const saved = store.saveVersion({
          ownerId: currentOwner(req),
          label: String(body.label ?? ''),
          jdId: body.jd_id ?? null,
          jdTitle: String(body.jd_title ?? ''),
          strictness: String(body.strictness ?? 'balanced'),
          resumeText: String(body.resume_text ?? ''),
          rewrittenText: rewritten,
          decisions: body.decisions ?? {},
          gate: body.gate ?? {},
          ledger: body.ledger ?? [],
        });
        return json(res, 200, { ok: true, ...saved });
      }
      const versionMatch = url.pathname.match(/^\/api\/versions\/(\d+)(\/(docx|diff))?$/);
      if (versionMatch) {
        const id = Number(versionMatch[1]);
        const row = store.getVersion({ ownerId: currentOwner(req), id });
        if (!row) return json(res, 404, { ok: false, error: '版本不存在' });

        // —— 版本差异：只读对比，不改稿 ——
        // against=raw（默认）：原简历 vs 该版本；against=<id>：另一个版本 vs 该版本。
        // 改动行一律用「目标版本」的账目归因，所以点开就能知道这行来自 C01 / P01 / M01。
        if (req.method === 'GET' && versionMatch[3] === 'diff') {
          const against = String(url.searchParams.get('against') ?? 'raw');
          let beforeText = row.resume_text;
          let beforeLabel = '原始简历';
          let beforeLedger = [];
          if (against !== 'raw') {
            const other = store.getVersion({ ownerId: currentOwner(req), id: Number(against) });
            if (!other) return json(res, 404, { ok: false, error: '用于对比的版本不存在' });
            beforeText = other.rewritten_text;
            beforeLabel = other.label;
            beforeLedger = other.ledger;
          }
          const diff = buildDiff({
            beforeText,
            beforeLabel,
            afterText: row.rewritten_text,
            afterLabel: row.label,
            ledger: row.ledger,
          });
          // 删除行只能用「基线版本」的账目解释：它在这一版里已经没了
          if (beforeLedger.length) {
            attributeRemovals(
              diff.ops.filter((op) => op.op === 'del'),
              beforeLedger,
            );
          }
          return json(res, 200, {
            ok: true,
            id: row.id,
            label: row.label,
            against,
            ...diff,
          });
        }

        if (req.method === 'GET' && versionMatch[2]) {
          const buf = buildDocx({ text: row.rewritten_text, title: row.label });
          return attachment(res, buf, `${row.label.replace(/[\\/:*?"<>|]/g, '_')}.docx`, DOCX_MIME);
        }
        if (req.method === 'GET') return json(res, 200, { ok: true, version: row });
        if (req.method === 'DELETE') {
          store.deleteVersion({ ownerId: currentOwner(req), id });
          return json(res, 200, { ok: true, deleted: id });
        }
      }

      // —— PPT：材料 → 大纲 → 页面 → 质检 → PPTX ——
      // 全程不生成材料里没有的文字（见 deck/outline.js 的注释）。这里只做输入校验和落库。
      if (req.method === 'POST' && url.pathname === '/api/decks/outline') {
        const body = await readBody(req);
        const result = outlineFromMaterial({
          title: String(body.title ?? ''),
          material: String(body.material ?? ''),
          pageTemplate: body.pageTemplate === 'simple' ? 'simple' : 'full',
        });
        if (!result.ok) return json(res, 422, { ok: false, error: result.error });
        return json(res, 200, {
          ok: true,
          deck: result.deck,
          notes: result.notes,
          check: qualityCheck(result.deck),
        });
      }
      if (req.method === 'POST' && url.pathname === '/api/decks/check') {
        const body = await readBody(req);
        const deck = normalizeDeck(body.outline ?? body.deck ?? {});
        return json(res, 200, { ok: true, deck, check: qualityCheck(deck) });
      }
      // —— 预览渲染：把大纲渲成「与格式无关的结构」，网页预览据此画 DOM ——
      // 为什么放服务端：版式逻辑只该有一份，前端再实现一遍迟早和导出对不上。
      if (req.method === 'POST' && url.pathname === '/api/decks/render') {
        const body = await readBody(req);
        const deck = normalizeDeck(body.outline ?? {});
        const size = SLIDE_SIZE[deck.aspect] ?? SLIDE_SIZE['16:9'];
        const colors = palette(deck.template);
        const ctx = { size, colors, template: deck.template, subtitle: deck.subtitle || '' };
        const pages = flattenPages(deck).map((page, i) => {
          const out = renderPage(page, ctx);
          // 图片在结构里只有 mediaId，前端要的是能直接放进 <img src> 的地址。
          // 同时把 box 换成**按比例缩过的框**，和导出用同一个 fitBox ——
          // 否则预览用原框 + CSS contain、导出用缩后框，几何不同源（v1.11 的原则）。
          const shapes = out.shapes.map((shape) => {
            if (shape.kind !== 'image' || !shape.mediaId) return shape;
            const meta = media.meta(shape.mediaId);
            const fitted = fitBox(shape.box, meta ? { width: meta.width, height: meta.height } : null);
            return { ...shape, src: `/api/media/${shape.mediaId}`, box: fitted };
          });
          return { index: i, id: page.id, type: page.type, layout: out.layout, bg: out.bg, shapes };
        });
        return json(res, 200, { ok: true, size, pages, total: pages.length });
      }
      if (req.method === 'GET' && url.pathname === '/api/decks') {
        return json(res, 200, { ok: true, total: store.countDecks({ ownerId: currentOwner(req) }), items: store.listDecks({ ownerId: currentOwner(req), limit: 50 }) });
      }
      if (req.method === 'POST' && url.pathname === '/api/decks') {
        const body = await readBody(req);
        const deck = normalizeDeck(body.outline ?? {});
        if (!deck.total_pages) return json(res, 422, { ok: false, error: '大纲里还没有页面，存不了' });
        const saved = store.saveDeck({ ownerId: currentOwner(req), outline: deck, materialText: String(body.material_text ?? '') });
        return json(res, 200, { ok: true, ...saved, deck });
      }
      // 未保存也能导：导出按提交上来的大纲走，避免「先存再导」多一步
      if (req.method === 'POST' && url.pathname === '/api/decks/pptx') {
        const body = await readBody(req);
        const deck = normalizeDeck(body.outline ?? {});
        if (!deck.total_pages) return json(res, 422, { ok: false, error: '大纲里还没有页面，导不出' });
        const buf = buildPptx(deck, { media });
        const name = `${(deck.title || '演示').replace(/[\\/:*?"<>|]/g, '_')}.pptx`;
        return attachment(res, buf, name, PPTX_MIME);
      }
      const deckMatch = url.pathname.match(/^\/api\/decks\/(\d+)(\/pptx)?$/);
      if (deckMatch) {
        const id = Number(deckMatch[1]);
        const row = store.getDeck({ ownerId: currentOwner(req), id });
        if (!row) return json(res, 404, { ok: false, error: '演示不存在' });
        if (req.method === 'GET' && deckMatch[2]) {
          const deck = normalizeDeck(row.outline ?? {});
          const buf = buildPptx(deck, { media });
          const name = `${(deck.title || '演示').replace(/[\\/:*?"<>|]/g, '_')}.pptx`;
          return attachment(res, buf, name, PPTX_MIME);
        }
        if (req.method === 'GET') return json(res, 200, { ok: true, deck: row });
        if (req.method === 'PUT') {
          const body = await readBody(req);
          const deck = normalizeDeck(body.outline ?? row.outline ?? {});
          const ok = store.updateDeck({ ownerId: currentOwner(req), id,
            outline: deck,
            materialText: body.material_text ?? row.material_text ?? '',
          });
          return json(res, ok ? 200 : 404, ok ? { ok: true, id, deck } : { ok: false, error: '演示不存在' });
        }
        if (req.method === 'DELETE') {
          store.deleteDeck({ ownerId: currentOwner(req), id });
          return json(res, 200, { ok: true, deleted: id });
        }
      }

      // —— 数据保护：删除岗位池里的一条 JD ——
      const jdMatch = url.pathname.match(/^\/api\/jds\/(\d+)$/);
      if (jdMatch && req.method === 'DELETE') {
        const id = Number(jdMatch[1]);
        const ok = store.deleteJd({ ownerId: currentOwner(req), id });
        return json(res, ok ? 200 : 404, ok ? { ok: true, deleted: id } : { ok: false, error: '记录不存在' });
      }

      if (req.method === 'GET' || req.method === 'HEAD') {
        return serveStatic(res, url.pathname);
      }
      return json(res, 405, { ok: false, error: 'method not allowed' });
    } catch (err) {
      const message = err instanceof SyntaxError ? '请求体不是合法 JSON' : err.message;
      return json(res, 500, { ok: false, error: message });
    }
  });
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const port = Number(process.env.PORT ?? 3080);
  const host = DEFAULT_HOST;
  // 关服务时要能把 sqlite 关干净。WAL 模式下不 close 就退出，
  // -wal 文件可能留下没 checkpoint 的内容；正常退出能让数据完整落盘。
  const store = openStore();
  const media = createMediaStore(process.env.JD_MEDIA ?? 'data/media');
  const llmConfig = createConfigStore(process.env.JD_LLM_CONFIG ?? 'data/llm.json');

  const server = createApp({ host, store, media, llmConfig }).listen(port, host, () => {
    console.log(`求职材料工作台已启动: http://${host === '0.0.0.0' ? '127.0.0.1' : host}:${port}`);
    if (!isLoopbackHost(host)) {
      // 别让人以为这是「本地工具」：它已经能被别的机器访问，而且没有鉴权
      console.warn(
        `⚠ 正在监听 ${host}：其他机器可以访问本服务，而它没有鉴权、没有 HTTPS。\n` +
          '  只适合单人可信环境；对外暴露前请先补鉴权，或改回 HOST=127.0.0.1。',
      );
    }
  });

  // systemd stop / Ctrl+C 都会发这个。收尾做三件事：
  // 停接新连接 → 关数据库（让 WAL 落盘）→ 退出。
  let shuttingDown = false;
  const shutdown = (signal) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`收到 ${signal}，正在关闭…`);
    server.close(() => {
      try {
        store.close();
      } catch {
        /* 已经关了就不管 */
      }
      console.log('已关闭');
      process.exit(0);
    });
    // 兜底：10 秒还没关完就强制退出，别让 systemd 一直等
    setTimeout(() => process.exit(1), 10000).unref();
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}
