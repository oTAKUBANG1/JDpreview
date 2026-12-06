// 多用户数据隔离测试。
//
// 这是整个隔离改造真正交付的东西 —— 没有这组断言，「加了 owner_id」只是改了表结构，
// 证明不了任何隔离。
//
// 用两个测试账号 u_test_a / u_test_b，**不能都传 u_default**：
// 只有一个用户时，隔离测试什么都证明不了。
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { rmSync } from 'node:fs';
import { openStore, assertOwner, DEFAULT_OWNER, OWNER_RE, fingerprint } from '../src/store.js';

const A = 'u_test_a';
const B = 'u_test_b';

/** 每个用例独立的临时库，互不污染 */
function freshStore() {
  return openStore(':memory:');
}

const SAMPLE_JD_JSON = {
  role_summary: { title: '产品经理' },
  core_competencies: [{ name: '需求分析', level: 'must' }],
  hard_requirements: [],
};

function seed(store, ownerId, tag = '') {
  const jd = store.upsertJd({ ownerId, text: `产品经理 ${tag} 岗位职责：负责需求分析`, jdJson: SAMPLE_JD_JSON });
  const ver = store.saveVersion({ ownerId, label: `${ownerId} 的版本`, jdTitle: '产品经理', resumeText: `简历 ${tag}`, rewrittenText: `改写 ${tag}` });
  const deck = store.saveDeck({ ownerId, outline: { title: `${ownerId} 的演示` }, materialText: `材料 ${tag}` });
  return { jdId: jd.id, verId: ver.id, deckId: deck.id };
}

// ---------- 1. 最危险的一条：clearAll ----------

test('隔离：A 执行 clearAll 后，B 的三张表行数一个都没变', () => {
  const store = freshStore();
  seed(store, A, 'A');
  seed(store, B, 'B');

  const before = {
    jds: store.count({ ownerId: B }),
    versions: store.countVersions({ ownerId: B }),
    decks: store.countDecks({ ownerId: B }),
  };

  const removed = store.clearAll({ ownerId: A });
  assert.ok(removed.jds >= 1, 'A 自己的数据应该被删');

  // 读到别人的数据是泄露，删掉别人的数据是不可逆事故 —— 这条最关键
  assert.deepEqual(
    {
      jds: store.count({ ownerId: B }),
      versions: store.countVersions({ ownerId: B }),
      decks: store.countDecks({ ownerId: B }),
    },
    before,
    'B 的行数必须一个都没变',
  );

  // 反向确认：A 确实被清空了
  assert.equal(store.count({ ownerId: A }), 0);
  assert.equal(store.countVersions({ ownerId: A }), 0);
  assert.equal(store.countDecks({ ownerId: A }), 0);
  store.close();
});

test('隔离：clearAll 不传 ownerId 必须抛错，绝不能退化成清全库', () => {
  const store = freshStore();
  seed(store, A, 'A');
  seed(store, B, 'B');

  assert.throws(() => store.clearAll(), /ownerId/);
  assert.throws(() => store.clearAll({}), /ownerId/);
  // 抛完之后数据还在（说明没执行删除）
  assert.equal(store.count({ ownerId: A }), 1);
  assert.equal(store.count({ ownerId: B }), 1);
  store.close();
});

// ---------- 2/3. 简历版本 ----------

test('隔离：A 列不出 B 的简历版本', () => {
  const store = freshStore();
  const a = seed(store, A, 'A');
  const b = seed(store, B, 'B');

  const listA = store.listVersions({ ownerId: A });
  assert.equal(listA.length, 1);
  assert.equal(listA[0].id, a.verId);
  assert.equal(listA.some((v) => v.id === b.verId), false, 'A 的列表里不该出现 B 的版本');

  assert.equal(store.countVersions({ ownerId: A }), 1);
  store.close();
});

test('隔离：A 按 id 直接取 B 的版本 → 空（而不是拿到数据）', () => {
  const store = freshStore();
  const b = seed(store, B, 'B');

  assert.equal(store.getVersion({ ownerId: A, id: b.verId }), null, '猜 id 也拿不到');
  assert.ok(store.getVersion({ ownerId: B, id: b.verId }), 'B 自己能取到');
  store.close();
});

test('隔离：A 按 id 删不掉 B 的版本', () => {
  const store = freshStore();
  const b = seed(store, B, 'B');

  assert.equal(store.deleteVersion({ ownerId: A, id: b.verId }), false, '不该删成功');
  assert.ok(store.getVersion({ ownerId: B, id: b.verId }), 'B 的版本还在');
  store.close();
});

// ---------- 4. JD 池 / 演示 ----------

test('隔离：A 读不到 B 的 JD 池和演示', () => {
  const store = freshStore();
  const a = seed(store, A, 'A');
  const b = seed(store, B, 'B');

  const jdsA = store.listAll({ ownerId: A });
  assert.equal(jdsA.length, 1);
  assert.equal(jdsA[0].id, a.jdId);
  assert.equal(store.getById({ ownerId: A, id: b.jdId }), undefined, '猜 id 也拿不到 JD');

  const decksA = store.listDecks({ ownerId: A });
  assert.equal(decksA.length, 1);
  assert.equal(decksA[0].id, a.deckId);
  assert.equal(store.getDeck({ ownerId: A, id: b.deckId }), null);
  assert.equal(store.deleteDeck({ ownerId: A, id: b.deckId }), false);
  assert.equal(store.updateDeck({ ownerId: A, id: b.deckId, outline: { title: '改' } }), false);
  store.close();
});

// ---------- 5. 指纹唯一性改造 ----------

test('隔离：同一份 JD 文本，A 和 B 各存一条，互不影响', () => {
  const store = freshStore();
  const text = '产品经理\n岗位职责：负责需求分析\n任职要求：本科';

  // 改造前 fingerprint 是全局 UNIQUE —— B 贴同一份 JD 会被判「已存在」然后看不到。
  // 现在是 UNIQUE(owner_id, fingerprint)，两人各有一条。
  const a = store.upsertJd({ ownerId: A, text, jdJson: SAMPLE_JD_JSON });
  const b = store.upsertJd({ ownerId: B, text, jdJson: SAMPLE_JD_JSON });

  assert.notEqual(a.id, b.id, '应该是两条独立记录');
  assert.equal(a.created, true);
  assert.equal(b.created, true);
  assert.equal(store.count({ ownerId: A }), 1);
  assert.equal(store.count({ ownerId: B }), 1);

  // 同一个人重复贴仍然去重
  const again = store.upsertJd({ ownerId: A, text, jdJson: SAMPLE_JD_JSON });
  assert.equal(again.id, a.id);
  assert.equal(again.created, false);
  store.close();
});

test('指纹相同但 owner 不同，组合唯一索引允许共存', () => {
  const store = freshStore();
  const fp = fingerprint('产品经理', '', '同一份文本');
  assert.ok(fp.length > 0);
  // 两条不同 owner 的记录，走的是同一个指纹 → 证明唯一性已按 (owner, fingerprint) 组合
  const a = store.upsertJd({ ownerId: A, text: '同一份文本', jdJson: SAMPLE_JD_JSON });
  const b = store.upsertJd({ ownerId: B, text: '同一份文本', jdJson: SAMPLE_JD_JSON });
  assert.notEqual(a.id, b.id);
  store.close();
});

// ---------- 6. 必填校验（防漏改） ----------

test('任何 store 方法不传 ownerId 都抛错，不静默降级', () => {
  const store = freshStore();
  const cases = [
    () => store.upsertJd({ text: 'x', jdJson: {} }),
    () => store.listActive({}),
    () => store.listAll({}),
    () => store.getById({ id: 1 }),
    () => store.count({}),
    () => store.deleteJd({ id: 1 }),
    () => store.saveVersion({}),
    () => store.listVersions({}),
    () => store.getVersion({ id: 1 }),
    () => store.deleteVersion({ id: 1 }),
    () => store.countVersions({}),
    () => store.saveDeck({}),
    () => store.updateDeck({ id: 1 }),
    () => store.listDecks({}),
    () => store.getDeck({ id: 1 }),
    () => store.deleteDeck({ id: 1 }),
    () => store.countDecks({}),
    () => store.clearAll({}),
  ];
  for (const fn of cases) {
    assert.throws(fn, /ownerId/, '漏传 ownerId 必须炸，不能返回别人的数据');
  }
  store.close();
});

test('非法 ownerId 一律拒绝（会拼进路径，必须白名单）', () => {
  // 这些值如果被放过，第二步拼进 data/media/<ownerId>/ 就是路径穿越
  for (const bad of ['../etc', 'a/b', '..', '', ' ', 'a'.repeat(33), '中文名', 'u test']) {
    assert.equal(OWNER_RE.test(bad), false, `${JSON.stringify(bad)} 不该通过白名单`);
    assert.throws(() => assertOwner(bad), /ownerId/);
  }
  for (const good of [A, B, DEFAULT_OWNER, 'u-1', 'UPPER', 'a_b-c']) {
    assert.equal(assertOwner(good), good);
  }
});

// ---------- 7. 单人回归 ----------

test('单人回归：u_default 下行为和改造前一致（存 → 取 → 列 → 删）', () => {
  const store = freshStore();

  const jd = store.upsertJd({ ownerId: DEFAULT_OWNER, text: '产品经理\n要求本科', jdJson: SAMPLE_JD_JSON });
  assert.equal(jd.created, true);

  const again = store.upsertJd({ ownerId: DEFAULT_OWNER, text: '产品经理\n要求本科', jdJson: SAMPLE_JD_JSON });
  assert.equal(again.id, jd.id, '同一份 JD 仍然去重');
  assert.equal(again.created, false);

  assert.equal(store.count({ ownerId: DEFAULT_OWNER }), 1);
  assert.equal(store.listActive({ ownerId: DEFAULT_OWNER }).length, 1);

  const ver = store.saveVersion({ ownerId: DEFAULT_OWNER, jdTitle: '产品经理', resumeText: 'r', rewrittenText: 'w' });
  assert.ok(ver.id > 0);
  assert.equal(store.listVersions({ ownerId: DEFAULT_OWNER }).length, 1);
  assert.equal(store.getVersion({ ownerId: DEFAULT_OWNER, id: ver.id }).rewritten_text, 'w');

  const deck = store.saveDeck({ ownerId: DEFAULT_OWNER, outline: { title: '演示' }, materialText: '材料' });
  assert.equal(store.listDecks({ ownerId: DEFAULT_OWNER }).length, 1);
  assert.equal(store.getDeck({ ownerId: DEFAULT_OWNER, id: deck.id }).title, '演示');

  assert.equal(store.deleteVersion({ ownerId: DEFAULT_OWNER, id: ver.id }), true);
  assert.equal(store.countVersions({ ownerId: DEFAULT_OWNER }), 0);
  store.close();
});

test('迁移：老库（无 owner_id）打开后数据保留，全部归 u_default', () => {
  const path = `tmp/mig-test-old-${process.pid}.sqlite`;
  for (const f of [path, `${path}-wal`, `${path}-shm`]) {
    try { rmSync(f); } catch { /* 不存在就算了 */ }
  }

  // 手工造一个 v1.22 结构的老库（fingerprint 列级 UNIQUE，没有 owner_id）
  const old = new DatabaseSync(path);
  old.exec(`
    CREATE TABLE jds (
      id INTEGER PRIMARY KEY, fingerprint TEXT UNIQUE NOT NULL,
      title TEXT NOT NULL DEFAULT '', company TEXT NOT NULL DEFAULT '',
      text TEXT NOT NULL, jd_json TEXT NOT NULL,
      first_seen TEXT NOT NULL, last_seen TEXT NOT NULL, paste_count INTEGER NOT NULL DEFAULT 1
    );
    CREATE TABLE resume_versions (
      id INTEGER PRIMARY KEY, label TEXT NOT NULL DEFAULT '', jd_id INTEGER,
      jd_title TEXT NOT NULL DEFAULT '', strictness TEXT NOT NULL DEFAULT 'balanced',
      resume_text TEXT NOT NULL, rewritten_text TEXT NOT NULL,
      decisions_json TEXT NOT NULL DEFAULT '{}', gate_json TEXT NOT NULL DEFAULT '{}',
      ledger_json TEXT NOT NULL DEFAULT '[]', created_at TEXT NOT NULL
    );
    CREATE TABLE decks (
      id INTEGER PRIMARY KEY, title TEXT NOT NULL DEFAULT '', template TEXT NOT NULL DEFAULT 'plain',
      aspect TEXT NOT NULL DEFAULT '16:9', outline_json TEXT NOT NULL,
      material_text TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL, updated_at TEXT NOT NULL
    );
  `);
  old.prepare('INSERT INTO jds (fingerprint,title,text,jd_json,first_seen,last_seen) VALUES (?,?,?,?,?,?)')
     .run('fp1', '老 JD', '老文本', '{}', '2026-01-01', '2026-01-01');
  old.prepare('INSERT INTO resume_versions (label,resume_text,rewritten_text,created_at) VALUES (?,?,?,?)')
     .run('老版本', 'r', 'w', '2026-01-01');
  old.prepare('INSERT INTO decks (title,outline_json,created_at,updated_at) VALUES (?,?,?,?)')
     .run('老演示', '{}', '2026-01-01', '2026-01-01');
  old.close();

  // 打开 → 迁移
  const store = openStore(path);
  assert.equal(store.count({ ownerId: DEFAULT_OWNER }), 1, '老数据要保留并归到默认用户');
  assert.equal(store.countVersions({ ownerId: DEFAULT_OWNER }), 1);
  assert.equal(store.countDecks({ ownerId: DEFAULT_OWNER }), 1);
  assert.equal(store.listAll({ ownerId: DEFAULT_OWNER })[0].title, '老 JD', '内容不能变');
  store.close();

  // 再开一次证明幂等
  const store2 = openStore(path);
  assert.equal(store2.count({ ownerId: DEFAULT_OWNER }), 1);
  store2.close();
});
