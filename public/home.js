// 项目总览：把本机已保存的简历版本和 PPT 演示并排列出来，点进去就是对应工作区。
// 只读聚合，不复制任何业务逻辑——列表里的每条都来自它自己的表。

const $ = (sel) => document.querySelector(sel);
const esc = (s) =>
  String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

function when(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const diff = Date.now() - d.getTime();
  if (diff < 60_000) return '刚刚';
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`;
  return d.toLocaleDateString();
}

async function loadRecent() {
  const box = $('#recentList');
  try {
    const [versions, decks] = await Promise.all([
      fetch('/api/versions').then((r) => r.json()),
      fetch('/api/decks').then((r) => r.json()),
    ]);
    const items = [
      ...(versions.items ?? []).map((v) => ({
        kind: '简历版本',
        title: v.label || '未命名版本',
        note: `${v.jd_title || '未关联岗位'} · ${v.chars} 字`,
        at: v.created_at,
        href: `/resume.html?version=${v.id}`,
      })),
      ...(decks.items ?? []).map((d) => ({
        kind: 'PPT 演示',
        title: d.title || '未命名演示',
        note: `${d.template} · ${d.aspect}`,
        at: d.updated_at,
        href: `/deck.html?deck=${d.id}`,
      })),
    ].sort((a, b) => String(b.at).localeCompare(String(a.at)));

    if (!items.length) {
      box.innerHTML =
        '<p class="empty">还没有保存过材料。去简历工作区跑一次分析，或者到 PPT 工作区用一段材料生成大纲，保存后会出现在这里。</p>';
      return;
    }

    box.innerHTML = items
      .slice(0, 8)
      .map(
        (it) => `<div class="file">
        <span>
          <b>${esc(it.title)}</b><br />
          <span class="muted">${esc(it.kind)} · ${esc(it.note)} · ${esc(when(it.at))}</span>
        </span>
        <a class="btn small" href="${esc(it.href)}">打开</a>
      </div>`,
      )
      .join('');
  } catch (err) {
    box.innerHTML = `<p class="empty">读取失败：${esc(err.message)}。服务没起来的话先运行 <code>node src/server.js</code>。</p>`;
  }
}

$('#refreshHome').addEventListener('click', loadRecent);

fetch('/api/health')
  .then((r) => r.json())
  .then((d) => {
    if (d?.version) $('#healthBadge').textContent = `本地运行 · v${d.version} · 数据不出机器`;
  })
  .catch(() => {});

loadRecent();
