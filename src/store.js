// JD 岗位池 + 简历版本库：把用户贴过的 JD 匿名入库，去重、脱敏、记时效，供简历 → 岗位推荐使用。
// 只存 JD 文本，不存简历；JD 里常带 HR 手机号/邮箱，入库前统一打码。
// v1.1 增：resume_versions —— 按职位保存的对齐版简历（含逐条决定与闸门结果），可列出/回滚/删除。
//
// v1.23 增：多用户隔离。三张表都带 owner_id，**每个方法都必须显式传 ownerId**。
//
// 为什么不用默认值（`ownerId = 'u_default'`）兜底：
// 那样任何一处忘了传，都会静默变成「读写默认用户的数据」——多人用时就是串号。
// 这里改成不传就抛错：宁可上线前炸一次，也不能上线后静默泄露。

import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { createHash } from 'node:crypto';

const DEFAULT_PATH = process.env.JD_DB ?? 'data/jdpool.sqlite';

/** 单人模式的默认归属。没接代理时所有数据都落在这里，行为和 v1.22 一样。 */
export const DEFAULT_OWNER = 'u_default';

/**
 * 合法的 owner 标识。
 *
 * 这个值有两个去处：数据库的 owner_id 列，以及（第二步）`data/media/<ownerId>/` 路径。
 * 所以它必须是**外部输入进路径前**的白名单 —— 否则用户名里的 `../` 就是路径穿越。
 */
export const OWNER_RE = /^[a-zA-Z0-9_-]{1,32}$/;

/**
 * 校验 ownerId。所有 store 方法的入口都过一遍。
 * 不合法（含 undefined / 空串 / 带路径分隔符）一律抛错，不降级 —— 降级就是串号。
 */
export function assertOwner(ownerId, method = 'store 方法') {
  if (typeof ownerId !== 'string' || !OWNER_RE.test(ownerId)) {
    throw new Error(`${method} 必须带合法的 ownerId（收到 ${JSON.stringify(ownerId)}）`);
  }
  return ownerId;
}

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

const tableColumns = (db, table) =>
  db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);

/**
 * 建表 + 迁移。
 *
 * 迁移要求：**幂等**（可反复执行）、**不丢数据**、**向后兼容**（旧代码也能读）。
 * SQLite 的 ADD COLUMN 不可逆，所以每一步都先查 PRAGMA 再决定做不做。
 */
function migrate(db) {
  // ① 新库直接按新结构建；老库这里什么也不会发生（表已存在），走下面的迁移
  db.exec(`
    CREATE TABLE IF NOT EXISTS jds (
      id INTEGER PRIMARY KEY,
      owner_id TEXT NOT NULL DEFAULT '${DEFAULT_OWNER}',
      fingerprint TEXT NOT NULL,
      title TEXT NOT NULL DEFAULT '',
      company TEXT NOT NULL DEFAULT '',
      text TEXT NOT NULL,
      jd_json TEXT NOT NULL,
      first_seen TEXT NOT NULL,
      last_seen TEXT NOT NULL,
      paste_count INTEGER NOT NULL DEFAULT 1
    );
    CREATE TABLE IF NOT EXISTS resume_versions (
      id INTEGER PRIMARY KEY,
      owner_id TEXT NOT NULL DEFAULT '${DEFAULT_OWNER}',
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
    CREATE TABLE IF NOT EXISTS decks (
      id INTEGER PRIMARY KEY,
      owner_id TEXT NOT NULL DEFAULT '${DEFAULT_OWNER}',
      title TEXT NOT NULL DEFAULT '',
      template TEXT NOT NULL DEFAULT 'plain',
      aspect TEXT NOT NULL DEFAULT '16:9',
      outline_json TEXT NOT NULL,
      material_text TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
  `);

  // ② jds 的旧结构是 `fingerprint TEXT UNIQUE`（列级约束，全局唯一）。
  //    多人时这会让 B 贴 A 贴过的 JD 被判成「已存在」然后直接看不到 —— 必须拆成
  //    UNIQUE(owner_id, fingerprint)。列级 UNIQUE 删不掉，只能重建表。
  const jdsCols = tableColumns(db, 'jds');
  const hasOwner = jdsCols.includes('owner_id');
  const legacyIndexes = db
    .prepare("SELECT name FROM sqlite_master WHERE type='index' AND tbl_name='jds'")
    .all()
    .map((r) => r.name);
  // sqlite_autoindex_jds_1 就是那列级 UNIQUE 自动建的
  const hasLegacyUnique = legacyIndexes.some((n) => String(n).startsWith('sqlite_autoindex_jds'));

  if (!hasOwner || hasLegacyUnique) {
    // 老库（或半迁移状态）→ 重建 jds，数据原样搬过去，owner 归默认
    db.exec('BEGIN');
    try {
      db.exec(`
        CREATE TABLE jds__new (
          id INTEGER PRIMARY KEY,
          owner_id TEXT NOT NULL DEFAULT '${DEFAULT_OWNER}',
          fingerprint TEXT NOT NULL,
          title TEXT NOT NULL DEFAULT '',
          company TEXT NOT NULL DEFAULT '',
          text TEXT NOT NULL,
          jd_json TEXT NOT NULL,
          first_seen TEXT NOT NULL,
          last_seen TEXT NOT NULL,
          paste_count INTEGER NOT NULL DEFAULT 1
        );
      `);
      const ownerExpr = hasOwner ? "COALESCE(owner_id, 'u_default')" : "'u_default'";
      db.exec(`
        INSERT INTO jds__new (id, owner_id, fingerprint, title, company, text, jd_json, first_seen, last_seen, paste_count)
        SELECT id, ${ownerExpr}, fingerprint, title, company, text, jd_json, first_seen, last_seen, paste_count
        FROM jds;
      `);
      db.exec('DROP TABLE jds');
      db.exec('ALTER TABLE jds__new RENAME TO jds');
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  }

  // ③ 另外两张表只加列就够了（add column 向后兼容）
  for (const table of ['resume_versions', 'decks']) {
    if (!tableColumns(db, table).includes('owner_id')) {
      db.exec(`ALTER TABLE ${table} ADD COLUMN owner_id TEXT NOT NULL DEFAULT '${DEFAULT_OWNER}'`);
    }
  }

  // ④ 索引：都带上 owner_id 打头，按用户过滤时能走索引
  db.exec(`
    CREATE UNIQUE INDEX IF NOT EXISTS idx_jds_owner_fp ON jds(owner_id, fingerprint);
    CREATE INDEX IF NOT EXISTS idx_jds_owner_seen ON jds(owner_id, last_seen);
    CREATE INDEX IF NOT EXISTS idx_versions_owner ON resume_versions(owner_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_decks_owner ON decks(owner_id, updated_at);
  `);
}

export function openStore(path = DEFAULT_PATH) {
  if (path !== ':memory:') mkdirSync(dirname(resolve(path)), { recursive: true });
  const db = new DatabaseSync(path);
  try {
    db.exec('PRAGMA journal_mode = WAL');
  } catch {
    // 内存库不支持 WAL，忽略
  }
  migrate(db);

  // 所有语句都带 owner_id：这不是「顺手加的过滤」，是隔离本身
  const stmt = {
    find: db.prepare('SELECT id FROM jds WHERE owner_id = ? AND fingerprint = ?'),
    insert: db.prepare(
      `INSERT INTO jds (owner_id, fingerprint, title, company, text, jd_json, first_seen, last_seen, paste_count)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1)`,
    ),
    touch: db.prepare(
      'UPDATE jds SET last_seen = ?, paste_count = paste_count + 1, text = ?, jd_json = ? WHERE id = ? AND owner_id = ?',
    ),
    list: db.prepare(
      'SELECT * FROM jds WHERE owner_id = ? AND last_seen >= ? ORDER BY last_seen DESC LIMIT ?',
    ),
    all: db.prepare('SELECT * FROM jds WHERE owner_id = ? ORDER BY last_seen DESC LIMIT ?'),
    byId: db.prepare('SELECT * FROM jds WHERE id = ? AND owner_id = ?'),
    del: db.prepare('DELETE FROM jds WHERE id = ? AND owner_id = ?'),
    count: db.prepare('SELECT COUNT(*) AS c FROM jds WHERE owner_id = ?'),
    vInsert: db.prepare(
      `INSERT INTO resume_versions
       (owner_id, label, jd_id, jd_title, strictness, resume_text, rewritten_text, decisions_json, gate_json, ledger_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ),
    vList: db.prepare(
      'SELECT id, label, jd_id, jd_title, strictness, created_at, length(rewritten_text) AS chars FROM resume_versions WHERE owner_id = ? ORDER BY created_at DESC LIMIT ?',
    ),
    vGet: db.prepare('SELECT * FROM resume_versions WHERE id = ? AND owner_id = ?'),
    vDel: db.prepare('DELETE FROM resume_versions WHERE id = ? AND owner_id = ?'),
    vCount: db.prepare('SELECT COUNT(*) AS c FROM resume_versions WHERE owner_id = ?'),
    dInsert: db.prepare(
      `INSERT INTO decks (owner_id, title, template, aspect, outline_json, material_text, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ),
    dUpdate: db.prepare(
      'UPDATE decks SET title = ?, template = ?, aspect = ?, outline_json = ?, material_text = ?, updated_at = ? WHERE id = ? AND owner_id = ?',
    ),
    dList: db.prepare(
      'SELECT id, title, template, aspect, updated_at, created_at, length(material_text) AS material_chars FROM decks WHERE owner_id = ? ORDER BY updated_at DESC LIMIT ?',
    ),
    dGet: db.prepare('SELECT * FROM decks WHERE id = ? AND owner_id = ?'),
    dDel: db.prepare('DELETE FROM decks WHERE id = ? AND owner_id = ?'),
    dCount: db.prepare('SELECT COUNT(*) AS c FROM decks WHERE owner_id = ?'),
  };

  return {
    /** 入库/更新。同一个 JD 再贴一次只更新 last_seen 与 paste_count（同一用户内）。 */
    upsertJd({ ownerId, text, jdJson, sourceUrl = '', now = new Date() }) {
      assertOwner(ownerId, 'upsertJd');
      const safeText = scrubPii(text);
      const title = jdJson?.role_summary?.title ?? '';
      const company = (String(safeText).match(/(?:公司|企业)\s*[:：]\s*([^\n]{2,20})/)?.[1] ?? '').trim();
      const fp = fingerprint(title, company, safeText);
      const iso = now.toISOString();
      const found = stmt.find.get(ownerId, fp);
      const payload = JSON.stringify(jdJson ?? {});
      if (found) {
        stmt.touch.run(iso, safeText, payload, found.id, ownerId);
        return { id: found.id, created: false };
      }
      stmt.insert.run(ownerId, fp, title, company, safeText, payload, iso, iso);
      return { id: Number(stmt.find.get(ownerId, fp).id), created: true };
    },

    /** 时效内（默认 30 天）的岗位，按最近出现时间倒序 */
    listActive({ ownerId, days = 30, limit = 200, now = new Date() } = {}) {
      assertOwner(ownerId, 'listActive');
      const cutoff = new Date(now.getTime() - days * 86400000).toISOString();
      return stmt.list.all(ownerId, cutoff, limit);
    },

    listAll({ ownerId, limit = 200 } = {}) {
      assertOwner(ownerId, 'listAll');
      return stmt.all.all(ownerId, limit);
    },

    getById({ ownerId, id } = {}) {
      assertOwner(ownerId, 'getById');
      return stmt.byId.get(Number(id), ownerId);
    },

    count({ ownerId } = {}) {
      assertOwner(ownerId, 'count');
      return Number(stmt.count.get(ownerId).c);
    },

    /** 数据保护：删掉岗位池里的一条 JD（幂等，只能删自己的） */
    deleteJd({ ownerId, id } = {}) {
      assertOwner(ownerId, 'deleteJd');
      return Number(stmt.del.run(Number(id), ownerId).changes ?? 0) > 0;
    },

    /** 保存一份职位专属简历版本 */
    saveVersion({
      ownerId,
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
      assertOwner(ownerId, 'saveVersion');
      const iso = now.toISOString();
      const fallback = `${jdTitle || '未命名岗位'} · ${iso.slice(0, 16).replace('T', ' ')}`;
      const finalLabel = String(label ?? '').trim().slice(0, 80) || fallback;
      stmt.vInsert.run(
        ownerId,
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

    listVersions({ ownerId, limit = 50 } = {}) {
      assertOwner(ownerId, 'listVersions');
      return stmt.vList.all(ownerId, Math.max(1, Math.min(200, Number(limit) || 50)));
    },

    getVersion({ ownerId, id } = {}) {
      assertOwner(ownerId, 'getVersion');
      const row = stmt.vGet.get(Number(id), ownerId);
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

    deleteVersion({ ownerId, id } = {}) {
      assertOwner(ownerId, 'deleteVersion');
      return Number(stmt.vDel.run(Number(id), ownerId).changes ?? 0) > 0;
    },

    countVersions({ ownerId } = {}) {
      assertOwner(ownerId, 'countVersions');
      return Number(stmt.vCount.get(ownerId).c);
    },

    // —— PPT 演示（v1.3） ——
    // 存的是大纲 JSON 本身，不是渲染结果：改一页 = 改 JSON 的一个字段，不用重排全篇。
    saveDeck({ ownerId, outline = {}, materialText = '', now = new Date() } = {}) {
      assertOwner(ownerId, 'saveDeck');
      const iso = now.toISOString();
      const payload = JSON.stringify(outline);
      stmt.dInsert.run(
        ownerId,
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

    updateDeck({ ownerId, id, outline = {}, materialText = '', now = new Date() } = {}) {
      assertOwner(ownerId, 'updateDeck');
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
          ownerId,
        ).changes ?? 0,
      );
      return changes > 0;
    },

    listDecks({ ownerId, limit = 50 } = {}) {
      assertOwner(ownerId, 'listDecks');
      return stmt.dList.all(ownerId, Math.max(1, Math.min(200, Number(limit) || 50)));
    },

    getDeck({ ownerId, id } = {}) {
      assertOwner(ownerId, 'getDeck');
      const row = stmt.dGet.get(Number(id), ownerId);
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

    deleteDeck({ ownerId, id } = {}) {
      assertOwner(ownerId, 'deleteDeck');
      return Number(stmt.dDel.run(Number(id), ownerId).changes ?? 0) > 0;
    },

    countDecks({ ownerId } = {}) {
      assertOwner(ownerId, 'countDecks');
      return Number(stmt.dCount.get(ownerId).c);
    },

    /**
     * 清空**这个用户**的全部业务数据。返回各表删了多少行，好让界面说清楚删了什么。
     *
     * ⚠️ 这是整个隔离改造里最危险的一处：读到别人的数据是泄露，
     * **删掉别人的数据是不可逆事故**。所以：
     * 1. ownerId 必填，不合法直接抛错 —— 绝不能退化成「清全库」
     * 2. 三条 DELETE 全部带 WHERE owner_id
     */
    clearAll({ ownerId } = {}) {
      assertOwner(ownerId, 'clearAll');
      const counts = {
        jds: Number(db.prepare('DELETE FROM jds WHERE owner_id = ?').run(ownerId).changes ?? 0),
        versions: Number(db.prepare('DELETE FROM resume_versions WHERE owner_id = ?').run(ownerId).changes ?? 0),
        decks: Number(db.prepare('DELETE FROM decks WHERE owner_id = ?').run(ownerId).changes ?? 0),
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
