// 运行位置与数据位置：这几句话必须跟着**实际部署**走，不能写死在页面里。
// 起因：v1.4 的首页无条件显示「本地运行 · 数据不出机器」，但服务端监听地址来自 HOST 环境变量，
// 设成 0.0.0.0 部署到云上时这句话就是假的。现在由 /api/health 报出 bind / local_only，前端据此换口径。
//
// 三种情形，三种说法，不许混：
//   1. 监听回环 + 从本机访问  → 本地运行，数据不出机器
//   2. 监听 0.0.0.0 等 + 从本机访问 → 数据在本机，但别的机器也能连进来（且没有鉴权）
//   3. 从别的机器访问 → 数据存在那台服务器上，不是在你本地

const esc = (s) =>
  String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

const LOOPBACK_NAMES = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

export async function loadRuntime() {
  let data = null;
  try {
    data = await fetch('/api/health').then((r) => r.json());
  } catch {
    data = null;
  }
  // 拿不到 health 就按「本地、未知」处理：宁可少说，不要瞎说「数据不出机器」
  const localOnly = data?.local_only === true;
  const bind = data?.bind ?? '127.0.0.1';
  const remoteClient = !LOOPBACK_NAMES.has(location.hostname);
  return {
    version: data?.version ?? '',
    bind,
    localOnly,
    remoteClient,
    known: Boolean(data),
    outbound: data?.outbound ?? {},
  };
}

export function runtimeBadge(rt) {
  if (rt.remoteClient) return `远程访问 ${location.hostname} · 数据在服务器上`;
  if (rt.localOnly) return `本地运行${rt.version ? ` · v${rt.version}` : ''} · 数据不出机器`;
  return `监听 ${rt.bind}${rt.version ? ` · v${rt.version}` : ''} · 数据在本机，可被其他机器访问`;
}

export function runtimeNote(rt) {
  // 应用自己不掌握「有没有鉴权」——那是反向代理的事，这里不能瞎断言。
  // 但 HTTPS 可以从 location.protocol 看出来，所以分两句说。
  const https = typeof location !== 'undefined' && location.protocol === 'https:';
  if (rt.remoteClient) {
    return `<b>⌑ 你正在远程访问</b>
      数据存在运行服务的这台机器上（监听 <code>${esc(rt.bind)}</code>），<b>不在你本地</b>。
      ${
        https
          ? '当前是 <b>HTTPS</b> 访问。访问控制由反向代理负责（应用自身不做登录）——确认代理那层已经开了口令或 IP 白名单。'
          : '<b>当前不是 HTTPS</b>。对外暴露前请在反向代理上补 HTTPS 和访问控制——应用自身不做登录。'
      }`;
  }
  if (!rt.localOnly) {
    return `<b>⌑ 正在监听 ${esc(rt.bind)}</b>
      别的机器可以连进来。应用自身不做登录，访问控制要靠反向代理或防火墙。
      数据仍在这台机器的 <code>data/jdpool.sqlite</code>（不加密）。
      对外暴露前请先补鉴权，或改回 <code>HOST=127.0.0.1</code>。`;
  }
  return `<b>⌑ 隐私与本机数据</b>
    全部数据存在本机 <code>data/jdpool.sqlite</code>，不加密、不上传，也没有任何遥测。
    唯一的出网动作是你主动贴链接时的「链接导入」。`;
}

/** 把页面上所有 [data-runtime] / [data-runtime-badge] 按真实部署填好 */
export async function applyRuntime() {
  const rt = await loadRuntime();
  document.querySelectorAll('[data-runtime]').forEach((el) => {
    el.innerHTML = runtimeNote(rt);
  });
  document.querySelectorAll('[data-runtime-badge]').forEach((el) => {
    el.textContent = runtimeBadge(rt);
  });
  document.documentElement.dataset.localOnly = String(rt.localOnly);
  document.documentElement.dataset.remoteClient = String(rt.remoteClient);
  return rt;
}
