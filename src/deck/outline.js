// PPT 大纲：把「用户给的材料」切成 节 → 页 → 要点。
//
import { renderPage, LAYOUT_IDS } from './layouts/index.js';
import { palette, SLIDE_SIZE as DESIGN_SLIDE_SIZE } from './design/tokens.js';
import { findOverflow } from './design/measure.js';

// 一条铁律：**这里不生成材料里没有的文字**。
// - 所有标题和要点都来自材料原文，允许的处理只有三种：去标记（#/-/1.）、去编号、超长截断。
// - 没有材料就出不来大纲，直接报错，不拿「AI 脑补」凑页数。
// - 页数、每页要点数、每页字数这些是**结构约束**，只影响怎么切，不影响写什么。
// 所以大纲在任何时候都能回答「这句话出自材料的哪一行」——`source_line` 就是干这个的。

export const LIMITS = {
  maxBulletsPerPage: 6,
  maxBulletChars: 60,
  maxTitleChars: 40,
  maxPagesPerSection: 8,
  maxPages: 40,
  maxSections: 12,
};

// 页面类型：封面 / 目录 / 章节过渡 / 内容 / 结尾
export const PAGE_TYPES = ['cover', 'toc', 'section', 'content', 'end'];
export const PAGE_TYPE_LABEL = {
  cover: '封面',
  toc: '目录',
  section: '章节',
  content: '内容',
  end: '结尾',
};
// 结构页：文字由模板给（封面=演示标题、目录=节名、章节页=节名），本来就不带要点
const STRUCT_ONLY_PAGES = new Set(['cover', 'section', 'end']);

/** 去掉材料里的排版标记，只留内容本身 */
export function cleanLine(raw) {
  return String(raw ?? '')
    .trim()
    .replace(/^#{1,6}\s+/, '')
    .replace(/^[-–—•·*+]\s+/, '')
    .replace(/^\d+[.、)]\s*/, '')
    .replace(/^[（(]\d+[)）]\s*/, '')
    .replace(/^[一二三四五六七八九十]+[、.]\s*/, '')
    .trim();
}

/**
 * 这一行像不像一个小标题（分节的依据）。
 *
 * 判断顺序很重要，也踩过坑：`1.` / `2.` 这种阿拉伯数字编号在材料里绝大多数是**枚举要点**，
 * 不是分节标题。早先把它当标题，结果「1. 落地页跳出率高 / 2. 客服响应慢」被拆成两个空节，
 * 内容全被丢掉。所以现在编号行一律先按内容处理。
 */
export function isHeading(raw, nextRaw = '') {
  const text = String(raw ?? '').trim();
  if (!text) return false;
  if (/^#+\s+/.test(text)) return true; // markdown 标题，最明确
  const bare = cleanLine(text);
  if (!bare || bare.length > 24) return false;
  if (/[。；;！!？?]$/.test(bare)) return false; // 带句末标点是内容
  if (/^[一二三四五六七八九十]+[、.]\s*/.test(text)) return true; // 中文序号基本只做分级
  // 列表项本身不是标题（哪怕是 `1. 标题样式` 的写法）
  if (/^[-–—•·*+]\s+/.test(text) || /^\d+[.、)]\s*/.test(text)) return false;
  // 纯短行：只有下一行是列表项时才算标题，否则它自己就是一条内容
  const next = String(nextRaw ?? '').trim();
  const nextIsItem = /^[-–—•·*+]\s+/.test(next) || /^\d+[.、)]\s*/.test(next);
  return nextIsItem;
}

/** 超长要点按标点截断；没有标点才硬截并加省略号 —— 截断不改写，只是取前半句 */
export function clipText(text, limit = LIMITS.maxBulletChars) {
  const value = String(text ?? '').trim();
  if (value.length <= limit) return value;
  const cut = value.slice(0, limit);
  const lastMark = Math.max(
    cut.lastIndexOf('，'),
    cut.lastIndexOf('；'),
    cut.lastIndexOf('。'),
    cut.lastIndexOf('、'),
    cut.lastIndexOf(','),
    cut.lastIndexOf(';'),
  );
  if (lastMark >= limit / 3) return cut.slice(0, lastMark).trim();
  return `${cut.trim()}…`;
}

function newId(prefix, index) {
  return `${prefix}${index + 1}`;
}

/**
 * 材料 → 大纲。
 * @param {{title?:string, material:string}} input
 * @returns {{ok:true, deck:object, notes:string[]} | {ok:false, error:string}}
 */
export function outlineFromMaterial({ title = '', material = '', pageTemplate = 'full' } = {}) {
  const rawLines = String(material ?? '').split('\n');
  const lines = rawLines
    .map((raw, index) => ({ raw, index: index + 1 }))
    .filter(({ raw }) => cleanLine(raw));

  if (!lines.length) {
    return {
      ok: false,
      error: '没有材料就没有大纲：本系统只从你给的文字里抽取，不替你编内容。请先粘贴大纲草稿、会议纪要或资料。',
    };
  }

  const deckTitle = String(title ?? '').trim().slice(0, LIMITS.maxTitleChars) || '未命名演示';
  // header：材料开头、第一个小标题之前的内容（通常是背景/概述）
  const sections = [];
  let current = null;

  const contents = lines.map((line) => cleanLine(line.raw));
  lines.forEach((line, i) => {
    if (isHeading(line.raw, lines[i + 1]?.raw ?? '')) {
      current = {
        title: clipText(contents[i], LIMITS.maxTitleChars),
        items: [],
        source_line: line.index,
      };
      sections.push(current);
      return;
    }
    if (!current) {
      current = { title: '', items: [], source_line: line.index, leading: true };
      sections.push(current);
    }
    current.items.push({ text: contents[i], source_line: line.index });
  });

  // 开头的无标题段：用演示标题兜底（不是新造文字，是把用户自己填的标题拿来当节名）
  if (sections[0]?.leading && !sections[0].title) sections[0].title = deckTitle;

  const notes = [];
  const out = [];
  if (sections.length > LIMITS.maxSections) {
    notes.push(`材料里有 ${sections.length} 个分节，超过 ${LIMITS.maxSections} 节上限，多余的已略去`);
  }
  for (const sec of sections.slice(0, LIMITS.maxSections)) {
    if (!sec.items.length) continue;
    const pages = [];
    for (let i = 0; i < sec.items.length; i += LIMITS.maxBulletsPerPage) {
      const chunk = sec.items.slice(i, i + LIMITS.maxBulletsPerPage);
      if (pages.length >= LIMITS.maxPagesPerSection) {
        notes.push(`「${sec.title}」超过 ${LIMITS.maxPagesPerSection} 页，多余条目已略去（原文仍在材料里）`);
        break;
      }
      const bullets = chunk.map((item) => clipText(item.text));
      pages.push({
        id: '',
        type: 'content',
        title: pages.length === 0 ? sec.title : `${sec.title}（续）`,
        bullets,
        source_lines: chunk.map((item) => item.source_line),
      });
    }
    if (!pages.length) continue;
    out.push({ id: '', title: sec.title, pages });
  }

  if (!out.length) return { ok: false, error: '材料里没有可用的内容行，无法抽取大纲。' };

  // 全局页号上限
  let pageCount = 0;
  for (const sec of out) {
    if (pageCount >= LIMITS.maxPages) {
      sec.pages = [];
      continue;
    }
    const room = LIMITS.maxPages - pageCount;
    if (sec.pages.length > room) sec.pages = sec.pages.slice(0, room);
    pageCount += sec.pages.length;
  }
  const trimmed = out.filter((sec) => sec.pages.length);
  if (trimmed.length < out.length) notes.push(`总页数超过 ${LIMITS.maxPages} 页，超出的已略去`);

  const mode = pageTemplate === 'simple' ? 'simple' : 'full';
  const pages = mode === 'full' ? withStructurePages(trimmed, deckTitle) : flattenSections(trimmed);

  return {
    ok: true,
    notes,
    deck: normalizeDeck({
      title: deckTitle,
      subtitle: '',
      template: 'plain',
      aspect: '16:9',
      pageTemplate: mode,
      sections: trimmed.map((s) => ({ title: s.title })),
      pages,
      source: { chars: String(material).length, lines: lines.length },
    }),
  };
}

/** simple：只有内容页，按节顺序平铺 */
function flattenSections(sections) {
  const pages = [];
  for (const sec of sections) {
    for (const page of sec.pages) {
      pages.push({ ...page, section_title: sec.title });
    }
  }
  return pages;
}

/**
 * full：封面 + 目录 + （每节：章节页 + 内容页）+ 结尾。
 *
 * 这几页的文字来源要说清楚，不能算「编造」但也不能含糊：
 * - 封面标题 = 你自己填的演示标题；副标题默认空，留给你写
 * - 目录 = 各节标题，一个字都没新加
 * - 章节页 = 该节标题
 * - 结尾页标题留空，等你自己填
 * 只有「目录」这个词和页码是模板自带的结构词，不是事实主张。
 */
function withStructurePages(sections, deckTitle) {
  const pages = [{ type: 'cover', title: deckTitle, bullets: [], source_lines: [] }];
  if (sections.length) {
    pages.push({
      type: 'toc',
      title: '目录',
      bullets: sections.map((s, i) => `${i + 1}. ${s.title}`),
      source_lines: [],
    });
  }
  for (const sec of sections) {
    if (sec.title) pages.push({ type: 'section', title: sec.title, bullets: [], source_lines: [], section_title: sec.title });
    for (const page of sec.pages) {
      pages.push({ ...page, section_title: sec.title });
    }
  }
  pages.push({ type: 'end', title: '', bullets: [], source_lines: [] });
  return pages;
}

// 硬上限：只用来挡住明显异常（粘贴了一整段长文），不是排版目标。
// 超长但不超过它的内容**原样保留**——用户手写的句子不能被系统悄悄截断，只在质检里提示。
const HARD_BULLET_CHARS = 200;
const HARD_TITLE_CHARS = 120;

function safeLine(value, hardLimit) {
  const clean = cleanLine(value);
  return clean.length > hardLimit ? clean.slice(0, hardLimit) : clean;
}

/**
 * 规范化 / 校验一份大纲（UI 编辑后的回传、以及库里读出来的历史数据都要过这里）。
 * 未知字段一律丢掉，id 重排，避免前端塞进来的东西污染导出。
 * 注意这里**不做压句**：截断只发生在 outlineFromMaterial（自动抽取那一步）。
 */
export function normalizeDeck(raw = {}) {
  const title = safeLine(raw.title ?? '', HARD_TITLE_CHARS) || '未命名演示';
  const subtitle = safeLine(raw.subtitle ?? '', HARD_TITLE_CHARS);
  const template = ['plain', 'accent', 'cobalt', 'forest', 'editorial'].includes(raw.template) ? raw.template : 'plain';
  const aspect = raw.aspect === '4:3' ? '4:3' : '16:9';
  const pageTemplate = raw.pageTemplate === 'simple' ? 'simple' : 'full';

  // 两种输入都收：新的扁平 pages，和 v1.4 及以前的 sections[].pages[]。
  // 库里已经存了旧结构的演示，读出来还得能编辑，不能因为换结构就打不开。
  const incoming = [];
  if (Array.isArray(raw.pages) && raw.pages.length) {
    for (const page of raw.pages) incoming.push({ ...page, section_title: page?.section_title ?? '' });
  } else {
    for (const sec of Array.isArray(raw.sections) ? raw.sections : []) {
      const secTitle = safeLine(sec?.title ?? '', HARD_TITLE_CHARS);
      for (const page of Array.isArray(sec?.pages) ? sec.pages : []) {
        incoming.push({ ...page, section_title: secTitle });
      }
    }
  }

  const pages = [];
  const sectionOrder = [];
  for (const page of incoming) {
    const type = PAGE_TYPES.includes(page?.type) ? page.type : 'content';
    // 目录页装的是节标题，条数上限跟着节数走；其余页按每页要点上限
    const maxBullets = type === 'toc' ? LIMITS.maxSections : LIMITS.maxBulletsPerPage;
    const bullets = (Array.isArray(page?.bullets) ? page.bullets : [])
      .map((b) => safeLine(b, HARD_BULLET_CHARS))
      .filter(Boolean)
      .slice(0, maxBullets);
    const sectionTitle = safeLine(page?.section_title ?? '', HARD_TITLE_CHARS);
    if (sectionTitle && !sectionOrder.includes(sectionTitle)) sectionOrder.push(sectionTitle);
    // 版式字段：layout 必须在注册表里，否则清空交给自动推断；layoutMode 只认 auto/manual
    const layout = LAYOUT_IDS.includes(page?.layout) ? page.layout : '';
    // 「给了版式」本身就是一种意图：没明说 auto 就按手动处理。
    // v1.9 的 bug 就出在这 —— 样稿写了 layout:'two-col'，但 layoutMode 默认 auto，
    // 于是 inferLayout 把它推成 bullet-list，两栏数据白给了。
    const layoutMode =
      page?.layoutMode === 'manual' ? 'manual' : page?.layoutMode === 'auto' ? 'auto' : layout ? 'manual' : 'auto';
    // 注意：这里**不能**用 safeLine —— 它内部会 cleanLine，把行首的「4.」当编号剥掉，
    // 「4.1%」会变成「1%」（v1.8 第 2 轮真机上就是这个 bug）。数值只做去空白和截断。
    const plain = (v, max) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
    const metrics = (Array.isArray(page?.metrics) ? page.metrics : [])
      .map((m) => ({ value: plain(m?.value, 24), label: plain(m?.label, 40) }))
      .filter((m) => m.value || m.label)
      .slice(0, 3);
    const steps = (Array.isArray(page?.steps) ? page.steps : [])
      .map((x) => ({ when: plain(x?.when, 24), what: plain(x?.what, 60) }))
      .filter((x) => x.when || x.what)
      .slice(0, 5);
    // 两栏数据：two-col 版式读 page.columns，不保留白名单就会「只有标题、两栏全空」
    const columns = (Array.isArray(page?.columns) ? page.columns : [])
      .map((c) => ({
        title: plain(c?.title, 40),
        bullets: (Array.isArray(c?.bullets) ? c.bullets : [])
          .map((b) => plain(b, 200))
          .filter(Boolean)
          .slice(0, 6),
      }))
      .filter((c) => c.title || c.bullets.length)
      .slice(0, 4);
    // 表格数据：headers 一行 + rows 多行，每格限长，最多 12 行 6 列
    const tableRaw = page?.table && typeof page.table === 'object' ? page.table : null;
    const table = tableRaw
      ? {
          headers: (Array.isArray(tableRaw.headers) ? tableRaw.headers : [])
            .map((h) => plain(h, 20))
            .filter(Boolean)
            .slice(0, 6),
          rows: (Array.isArray(tableRaw.rows) ? tableRaw.rows : [])
            .map((r) => (Array.isArray(r) ? r : []).map((c) => plain(c, 60)).slice(0, 6))
            .filter((r) => r.some(Boolean))
            .slice(0, 12),
          widths: (Array.isArray(tableRaw.widths) ? tableRaw.widths : []).map((w) => Number(w) || 1).slice(0, 6),
        }
      : null;
    // 图片：只存 mediaId，不存路径（路径是存储层的事，结构里不该出现）
    const imageRaw = page?.image && typeof page.image === 'object' ? page.image : null;
    const image = imageRaw
      ? {
          mediaId: String(imageRaw.mediaId ?? '').replace(/[^a-f0-9]/gi, '').slice(0, 32),
          alt: plain(imageRaw.alt, 120),
        }
      : null;
    const quoteRaw = page?.quote && typeof page.quote === 'object' ? page.quote : null;
    const quote = quoteRaw
      ? { text: safeLine(quoteRaw.text ?? '', 120), source: safeLine(quoteRaw.source ?? '', 40) }
      : null;

    pages.push({
      id: '',
      type,
      title: safeLine(page?.title ?? '', HARD_TITLE_CHARS),
      bullets,
      section_title: sectionTitle,
      layout,
      layoutMode,
      metrics,
      steps,
      columns,
      table,
      image,
      quote,
      imageAlt: safeLine(page?.imageAlt ?? '', 60),
      source_lines: Array.isArray(page?.source_lines) ? page.source_lines.slice(0, 20) : [],
    });
  }

  // id 一律由服务端重排：UI 传来的 id 不可信，重复 id 会让「改这一页」改到别人头上
  pages.forEach((page, i) => {
    page.id = newId('P', i);
  });

  return {
    title,
    subtitle,
    template,
    aspect,
    pageTemplate,
    sections: sectionOrder.slice(0, LIMITS.maxSections).map((t, i) => ({
      id: newId('S', i),
      title: t,
    })),
    pages,
    total_pages: pages.length,
    source: {
      chars: Number(raw.source?.chars ?? 0) || 0,
      lines: Number(raw.source?.lines ?? 0) || 0,
    },
  };
}

/** 大纲 → 一页一页的扁平列表（渲染和导出都按这个顺序） */
export function flattenPages(deck) {
  if (Array.isArray(deck?.pages)) {
    return deck.pages.map((page) => ({ ...page, section_title: page.section_title ?? '' }));
  }
  // 兼容 v1.4 及以前的结构（库里可能还存着）
  const pages = [];
  for (const sec of deck?.sections ?? []) {
    for (const page of sec.pages ?? []) {
      pages.push({ ...page, section_title: sec.title, section_id: sec.id });
    }
  }
  return pages;
}

// 结构页：文字由模板给（封面=标题、目录=节名、章节页=节名），本来就不带要点
// （定义已上移到 LIMITS 附近，这里不再重复）

/**
 * 规则化质检：只报告问题，不自动改写。
 * 因为所有文字都来自材料，这里查的是「能不能上屏」的结构问题，不是内容对错。
 */
export function qualityCheck(deck) {
  const issues = [];
  const pages = flattenPages(deck);
  if (!pages.length) {
    issues.push({ level: 'fatal', code: 'deck_empty', page_id: '', message: '一个页面都没有，先填材料再生成大纲。' });
    return { verdict: 'BLOCK', issues, pages: 0 };
  }
  if (pages.length > LIMITS.maxPages) {
    issues.push({ level: 'fatal', code: 'page_overflow', page_id: '', message: `共 ${pages.length} 页，超过 ${LIMITS.maxPages} 页上限。` });
  }
  for (const page of pages) {
    if (!page.title) {
      // 结尾页标题留空是设计如此（等用户自己写），只对内容页报
      if (page.type !== 'end') {
        issues.push({ level: 'warn', code: 'page_title_empty', page_id: page.id, message: '这一页没有标题。' });
      }
    } else if (page.title.length > LIMITS.maxTitleChars) {
      issues.push({ level: 'warn', code: 'page_title_long', page_id: page.id, message: `标题 ${page.title.length} 字，超过 ${LIMITS.maxTitleChars} 字。` });
    }
    // 封面/章节/结尾本来就不该有要点；目录和内容页才要求
    if (!STRUCT_ONLY_PAGES.has(page.type) && !page.bullets.length) {
      issues.push({ level: 'warn', code: 'page_bullets_empty', page_id: page.id, message: '这一页没有要点。' });
    }
    if (page.bullets.length > LIMITS.maxBulletsPerPage && page.type !== 'toc') {
      issues.push({ level: 'warn', code: 'page_bullets_overflow', page_id: page.id, message: `${page.bullets.length} 条要点超过 ${LIMITS.maxBulletsPerPage} 条，上屏会挤。` });
    }
    const seen = new Set();
    for (const bullet of page.bullets) {
      if (!bullet) {
        issues.push({ level: 'warn', code: 'bullet_empty', page_id: page.id, message: '有一条空要点。' });
        continue;
      }
      if (bullet.length > LIMITS.maxBulletChars) {
        issues.push({ level: 'warn', code: 'bullet_too_long', page_id: page.id, message: `要点 ${bullet.length} 字，超过 ${LIMITS.maxBulletChars} 字：${bullet.slice(0, 12)}…` });
      }
      if (seen.has(bullet)) {
        issues.push({ level: 'warn', code: 'bullet_duplicate', page_id: page.id, message: `这一页有重复要点：${bullet.slice(0, 12)}…` });
      }
      seen.add(bullet);
    }
  }
  // 渲染一遍拿到真实文本框尺寸，再估算内容装不装得下。
  // 这是**估算**：OOXML 没有布局引擎，行高断行由 Office 决定，所以口径是「疑似装不下」。
  const size = DESIGN_SLIDE_SIZE[deck.aspect] ?? DESIGN_SLIDE_SIZE['16:9'];
  const colors = palette(deck.template);
  const ctx = { size, colors, template: deck.template, subtitle: deck.subtitle || '' };
  for (const page of pages) {
    let rendered;
    try {
      rendered = renderPage(page, ctx);
    } catch {
      continue; // 版式渲染失败不该让质检挂掉，交给别的地方报
    }
    for (const o of findOverflow(rendered.shapes)) {
      const overPt = Math.round(o.overEmu / 12700);
      issues.push({
        level: o.ratio > 0.15 ? 'fatal' : 'warn',
        code: 'content_overflow',
        page_id: page.id,
        message:
          o.ratio > 0.15
            ? `这一页的「${o.shape}」装不下：估算需要多 ${overPt}pt（约 ${Math.ceil(o.overEmu / (20 * 1.5 * 12700))} 行），建议删要点或拆页`
            : `这一页的「${o.shape}」可能略挤：估算多 ${overPt}pt，建议缩短文字`,
      });
    }
  }

  const fatal = issues.filter((i) => i.level === 'fatal').length;
  const warn = issues.filter((i) => i.level === 'warn').length;
  return {
    verdict: fatal ? 'BLOCK' : warn ? 'REVIEW' : 'PASS',
    issues,
    pages: pages.length,
    bullets: pages.reduce((sum, p) => sum + p.bullets.length, 0),
  };
}
