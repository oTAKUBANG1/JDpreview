// JD 岗位池 + 简历版本库：把用户贴过的 JD 匿名入库，去重、脱敏、记时效，供简历 → 岗位推荐使用。
// 只存 JD 文本，不存简历；JD 里常带 HR 手机号/邮箱，入库前统一打码。
// v1.1 增：resume_versions —— 按职位保存的对齐版简历（含逐条决定与闸门结果），可列出/回滚/删除。

import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { createHash } from 'node:crypto';

const DEFAULT_PATH = process.env.JD_DB ?? 'data/jdpool.sqlite';

export function scrubPii(text) {
  return String(text ?? '')
    .replace(/(?:\+?86[-\s]?)?1[3-9]\d{9}/g, '[手机号已隐藏]')
    .replace(/[\w.+-]+@[\w-]+\.[\w.]+/g, '[邮箱已隐藏]')
    .replace(/(微信|WeChat|wechat|QQ|qq)\s*[:：]?\s*[A-Za-z0-9_-]{5,}/g, '$1：[已隐藏]')
    .replace(/\b\d{17}[\dXx]\b/g, '[证件号已隐藏]');
}

function normalize(text) {
  return String(text ?? '')
    .toLowerCase()
    .replace(/\s+/g, '')
    .replace(/[，。；：、,.;:!?！？\-—_（）()【】[\]「」“”"']/g, '');
}

export function fingerprint(title, company, text) {
  const basis = `${normalize(title)}|${normalize(company)}|${normalize(text).slice(0, 400)}`;
  return createHash('sha256').update(basis).digest('hex').slice(0, 32);
}

export function openStore(path = DEFAULT_PATH) {
  if (path !== ':memory:') mkdirSync(dirname(resolve(path)), { recursive: true });
  const db = new DatabaseSync(path);
  try {
    db.exec('PRAGMA journal_mode = WAL');
  } catch {
    // 内存库不支持 WAL，忽略
  }
  db.exec(`
    CREATE TABLE IF NOT EXISTS jds (
      id INTEGER PRIMARY KEY,
      fingerprint TEXT UNIQUE NOT NULL,
      title TEXT NOT NULL DEFAULT '',
      company TEXT NOT NULL DEFAULT '',
      text TEXT NOT NULL,
      jd_json TEXT NOT NULL,
      first_seen TEXT NOT NULL,
      last_seen TEXT NOT NULL,
      paste_count INTEGER NOT NULL DEFAULT 1
    );
    CREATE INDEX IF NOT EXISTS idx_jds_last_seen ON jds(last_seen);
  `);
  // 简历版本：label 由用户命名（默认「岗位名 · 时间」），decisions 存逐条采纳/拒绝，
  // 这样「回滚」不是复制文本，而是把当时的决定重新拼一遍，结果可复现。
  db.exec(`
    CREATE TABLE IF NOT EXISTS resume_versions (
      id INTEGER PRIMARY KEY,
      label TEXT NOT NULL DEFAULT '',
      jd_id INTEGER,
      jd_title TEXT NOT NULL DEFAULT '',
      strictness TEXT NOT NULL DEFAULT 'balanced',
      resume_text TEXT NOT NULL,
      rewritten_text TEXT NOT NULL,
      decisions_json TEXT NOT NULL DEFAULT '{}',
      gate_json TEXT NOT NULL DEFAULT '{}',
      ledger_json TEXT NOT NULL DEFAULT '[]',
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_versions_created ON resume_versions(created_at);
  `);
  // PPT 演示（v1.3）：和简历表完全分开，两边互不读对方的数据。
  // outline_json 存整份大纲（节 → 页 → 要点），material_text 存原始材料，方便「来源可追溯」。
  db.exec(`
    CREATE TABLE IF NOT EXISTS decks (
      id INTEGER PRIMARY KEY,
      title TEXT NOT NULL DEFAULT '',
      template TEXT NOT NULL DEFAULT 'plain',
      aspect TEXT NOT NULL DEFAULT '16:9',
      outline_json TEXT NOT NULL,
      material_text TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_decks_updated ON decks(updated_at);
  `);

  const stmt = {
    find: db.prepare('SELECT id FROM jds WHERE fingerprint = ?'),
    insert: db.prepare(
      `INSERT INTO jds (fingerprint, title, company, text, jd_json, first_seen, last_seen, paste_count)
       VALUES (?, ?, ?, ?, ?, ?, ?, 1)`,
    ),
    touch: db.prepare(
      'UPDATE jds SET last_seen = ?, paste_count = paste_count + 1, text = ?, jd_json = ? WHERE id = ?',
    ),
    list: db.prepare('SELECT * FROM jds WHERE last_seen >= ? ORDER BY last_seen DESC LIMIT ?'),
    all: db.prepare('SELECT * FROM jds ORDER BY last_seen DESC LIMIT ?'),
    byId: db.prepare('SELECT * FROM jds WHERE id = ?'),
    del: db.prepare('DELETE FROM jds WHERE id = ?'),
    count: db.prepare('SELECT COUNT(*) AS c FROM jds'),
    vInsert: db.prepare(
      `INSERT INTO resume_versions
       (label, jd_id, jd_title, strictness, resume_text, rewritten_text, decisions_json, gate_json, ledger_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ),
    vList: db.prepare(
      'SELECT id, label, jd_id, jd_title, strictness, created_at, length(rewritten_text) AS chars FROM resume_versions ORDER BY created_at DESC LIMIT ?',
    ),
    vGet: db.prepare('SELECT * FROM resume_versions WHERE id = ?'),
    vDel: db.prepare('DELETE FROM resume_versions WHERE id = ?'),
    vCount: db.prepare('SELECT COUNT(*) AS c FROM resume_versions'),
    dInsert: db.prepare(
      `INSERT INTO decks (title, template, aspect, outline_json, material_text, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    ),
    dUpdate: db.prepare(
      'UPDATE decks SET title = ?, template = ?, aspect = ?, outline_json = ?, material_text = ?, updated_at = ? WHERE id = ?',
    ),
    dList: db.prepare(
      'SELECT id, title, template, aspect, updated_at, created_at, length(material_text) AS material_chars FROM decks ORDER BY updated_at DESC LIMIT ?',
    ),
    dGet: db.prepare('SELECT * FROM decks WHERE id = ?'),
    dDel: db.prepare('DELETE FROM decks WHERE id = ?'),
    dCount: db.prepare('SELECT COUNT(*) AS c FROM decks'),
  };

  return {
    /** 入库/更新。同一个 JD 再贴一次只更新 last_seen 与 paste_count。 */
    upsertJd({ text, jdJson, sourceUrl = '', now = new Date() }) {
      const safeText = scrubPii(text);
      const title = jdJson?.role_summary?.title ?? '';
      const company = (String(safeText).match(/(?:公司|企业)\s*[:：]\s*([^\n]{2,20})/)?.[1] ?? '').trim();
      const fp = fingerprint(title, company, safeText);
      const iso = now.toISOString();
      const found = stmt.find.get(fp);
      const payload = JSON.stringify(jdJson ?? {});
      if (found) {
        stmt.touch.run(iso, safeText, payload, found.id);
        return { id: found.id, created: false };
      }
      stmt.insert.run(fp, title, company, safeText, payload, iso, iso);
      return { id: Number(stmt.find.get(fp).id), created: true };
    },

    /** 时效内（默认 30 天）的岗位，按最近出现时间倒序 */
    listActive({ days = 30, limit = 200, now = new Date() } = {}) {
      const cutoff = new Date(now.getTime() - days * 86400000).toISOString();
      return stmt.list.all(cutoff, limit);
    },

    listAll({ limit = 200 } = {}) {
      return stmt.all.all(limit);
    },

    getById(id) {
      return stmt.byId.get(id);
    },

    count() {
      return Number(stmt.count.get().c);
    },

    /** 数据保护：删掉岗位池里的一条 JD（幂等） */
    deleteJd(id) {
      return Number(stmt.del.run(Number(id)).changes ?? 0) > 0;
    },

    /** 保存一份职位专属简历版本 */
    saveVersion({
      label = '',
      jdId = null,
      jdTitle = '',
      strictness = 'balanced',
      resumeText = '',
      rewrittenText = '',
      decisions = {},
      gate = {},
      ledger = [],
      now = new Date(),
    } = {}) {
      const iso = now.toISOString();
      const fallback = `${jdTitle || '未命名岗位'} · ${iso.slice(0, 16).replace('T', ' ')}`;
      const finalLabel = String(label ?? '').trim().slice(0, 80) || fallback;
      stmt.vInsert.run(
        finalLabel,
        jdId == null ? null : Number(jdId),
        String(jdTitle ?? '').slice(0, 120),
        String(strictness ?? 'balanced'),
        String(resumeText ?? ''),
        String(rewrittenText ?? ''),
        JSON.stringify(decisions ?? {}),
        JSON.stringify(gate ?? {}),
        JSON.stringify(ledger ?? []),
        iso,
      );
      const id = Number(db.prepare('SELECT last_insert_rowid() AS id').get().id);
      return { id, label: finalLabel, created_at: iso };
    },

    listVersions({ limit = 50 } = {}) {
      return stmt.vList.all(Math.max(1, Math.min(200, Number(limit) || 50)));
    },

    getVersion(id) {
      const row = stmt.vGet.get(Number(id));
      if (!row) return null;
      return {
        id: row.id,
        label: row.label,
        jd_id: row.jd_id,
        jd_title: row.jd_title,
        strictness: row.strictness,
        resume_text: row.resume_text,
        rewritten_text: row.rewritten_text,
        decisions: JSON.parse(row.decisions_json || '{}'),
        gate: JSON.parse(row.gate_json || '{}'),
        ledger: JSON.parse(row.ledger_json || '[]'),
        created_at: row.created_at,
      };
    },

    deleteVersion(id) {
      return Number(stmt.vDel.run(Number(id)).changes ?? 0) > 0;
    },

    countVersions() {
      return Number(stmt.vCount.get().c);
    },

    // —— PPT 演示（v1.3） ——
    // 存的是大纲 JSON 本身，不是渲染结果：改一页 = 改 JSON 的一个字段，不用重排全篇。
    saveDeck({ outline = {}, materialText = '', now = new Date() } = {}) {
      const iso = now.toISOString();
      const payload = JSON.stringify(outline);
      stmt.dInsert.run(
        String(outline.title ?? '').slice(0, 120),
        String(outline.template ?? 'plain'),
        String(outline.aspect ?? '16:9'),
        payload,
        String(materialText ?? ''),
        iso,
        iso,
      );
      const id = Number(db.prepare('SELECT last_insert_rowid() AS id').get().id);
      return { id, title: outline.title ?? '', created_at: iso };
    },

    updateDeck(id, { outline = {}, materialText = '', now = new Date() } = {}) {
      const iso = now.toISOString();
      const changes = Number(
        stmt.dUpdate.run(
          String(outline.title ?? '').slice(0, 120),
          String(outline.template ?? 'plain'),
          String(outline.aspect ?? '16:9'),
          JSON.stringify(outline),
          String(materialText ?? ''),
          iso,
          Number(id),
        ).changes ?? 0,
      );
      return changes > 0;
    },

    listDecks({ limit = 50 } = {}) {
      return stmt.dList.all(Math.max(1, Math.min(200, Number(limit) || 50)));
    },

    getDeck(id) {
      const row = stmt.dGet.get(Number(id));
      if (!row) return null;
      let outline = null;
      try {
        outline = JSON.parse(row.outline_json);
      } catch {
        outline = null;
      }
      return {
        id: row.id,
        title: row.title,
        template: row.template,
        aspect: row.aspect,
        outline,
        material_text: row.material_text,
        created_at: row.created_at,
        updated_at: row.updated_at,
      };
    },

    deleteDeck(id) {
      return Number(stmt.dDel.run(Number(id)).changes ?? 0) > 0;
    },

    countDecks() {
      return Number(stmt.dCount.get().c);
    },

    /** 清空全部本地数据。返回各表删了多少行，好让界面说清楚删了什么。 */
    clearAll() {
      const counts = {
        jds: Number(db.prepare('DELETE FROM jds').run().changes ?? 0),
        versions: Number(db.prepare('DELETE FROM resume_versions').run().changes ?? 0),
        decks: Number(db.prepare('DELETE FROM decks').run().changes ?? 0),
      };
      // DELETE 不会缩小文件，VACUUM 把空间还给磁盘 —— 用户点「清除」是想让数据真的没了。
      // 内存库或 WAL 被占时 VACUUM 可能失败，但不影响「数据已删除」这个事实。
      try {
        db.exec('VACUUM');
      } catch {
        /* 忽略 */
      }
      return counts;
    },

    close() {
      db.close();
    },
  };
}
