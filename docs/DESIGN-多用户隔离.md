# 多用户数据隔离：设计方案

> 现状：三张表（`jds` / `resume_versions` / `decks`）都**没有 owner 字段**，只有一个隐含的「默认用户」。
> 加密码不等于隔离 —— 所有登录的人看到的还是同一份数据。
>
> 本文给的是**改造方案**，不是已完成的工作。等你确认方向再动手。

---

## 一、先明确目标

| 目标 | 要 / 不要 |
|---|---|
| 两个人分别登录，各自只看到自己的简历版本和 JD 池 | ✅ 要 |
| 配图也分开（不能靠猜 URL 就拿到别人的图） | ✅ 要 |
| 注册、邮箱验证、找回密码 | ❌ 不要（这是私人工具，不是 SaaS） |
| 社交登录、权限角色、审计日志 | ❌ 不要 |

**一句话**：几个人各自登录、数据互不可见，就够了。

---

## 二、认证：配置文件里的账号，不做注册页

注册流程意味着「谁能注册」这个安全边界要自己管（邀请码、验证码、防刷），是**长期负担**而不是功能。私人工具的账号由管理员在服务器上手动加，反而更安全。

`data/users.json`：

```json
{
  "users": [
    { "id": "u_me", "name": "我", "password": "<salt>:<hash>" },
    { "id": "u_family", "name": "家人", "password": "<salt>:<hash>" }
  ]
}
```

### 四条硬规则

| # | 规则 | 为什么 |
|---|---|---|
| 1 | 文件权限 **600**（`chmod 600 data/users.json`） | 同机其他账号读不到哈希 |
| 2 | **必须留在 `data/` 里**（该目录已在 `.gitignore`） | 挪出去就会被提交进仓库 |
| 3 | `id` 用**固定短标识**（`u_me`），不用邮箱 | `owner_id` 会写进每一行数据；邮箱进了库就删不掉 |
| 4 | 文件损坏 / 解析失败 → **拒绝启动** | 退回「无用户模式」等于免登录，是最坏的降级 |

第 4 条特别重要：宁可起不来让人去修，也不能静默退化成「谁都能进」。

---

## 三、密码：`crypto.scrypt`（零依赖）

选它而不是 bcrypt：零依赖符合项目风格，而且 **scrypt 是 memory-hard**，抗 GPU 爆破优于 bcrypt。

### 两个实现坑

```js
import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';

// ① 每个用户独立随机盐，存成 salt:hash（都转 hex）
function hashPassword(plain) {
  const salt = randomBytes(16).toString('hex');
  const hash = scryptSync(plain, salt, 64).toString('hex');
  return `${salt}:${hash}`;
}

// ② 比对必须用 timingSafeEqual —— 普通 === 会因提前返回而泄露信息
function verifyPassword(plain, stored) {
  const [salt, hash] = String(stored ?? '').split(':');
  if (!salt || !hash) return false;
  const actual = scryptSync(plain, salt, 64);
  const expected = Buffer.from(hash, 'hex');
  if (actual.length !== expected.length) return false;   // 长度不同要提前挡，timingSafeEqual 会抛
  return timingSafeEqual(actual, expected);
}
```

**注意**：设计文档早先版本里举例写的是 `$2b$10$`（bcrypt 格式），那是笔误 —— 定了 scrypt 就用上面的 `salt:hash`。

---

## 四、会话：服务端 session 表 + HttpOnly Cookie

```
sessions(token TEXT PRIMARY KEY, user_id TEXT NOT NULL, created_at TEXT, expires_at TEXT)
```

- token：`randomBytes(32).toString('hex')`
- Cookie：`HttpOnly; Secure; SameSite=Lax; Path=/`
- 30 天，每次请求滑动续期
- 退出登录 = 删 session 行

**为什么不用 JWT**：JWT 撤销要维护黑名单；服务端 session 删一行就下线，对私人工具更直观。

---

## 五、表结构改造

```sql
ALTER TABLE jds             ADD COLUMN owner_id TEXT NOT NULL DEFAULT 'u_default';
ALTER TABLE resume_versions ADD COLUMN owner_id TEXT NOT NULL DEFAULT 'u_default';
ALTER TABLE decks           ADD COLUMN owner_id TEXT NOT NULL DEFAULT 'u_default';

CREATE INDEX idx_jds_owner      ON jds(owner_id, last_seen);
CREATE INDEX idx_versions_owner ON resume_versions(owner_id, created_at);
CREATE INDEX idx_decks_owner    ON decks(owner_id, updated_at);
```

### 必须一起改的：指纹唯一性

`jds.fingerprint` 现在是**全局 `UNIQUE`** —— 多人时 B 用户贴 A 用户贴过的 JD，会被判成「已存在」然后**直接看不到**。要改成：

```sql
-- SQLite 不能直接改约束，要重建表
CREATE UNIQUE INDEX idx_jds_owner_fp ON jds(owner_id, fingerprint);
```

（原 `fingerprint TEXT UNIQUE` 的列级约束要一并去掉，否则新的组合索引不起作用。）

### 迁移必须幂等

`ADD COLUMN` 在 SQLite 里**不可逆**，重复执行会报错。所以先查：

```js
const cols = db.prepare("PRAGMA table_info(jds)").all().map((c) => c.name);
if (!cols.includes('owner_id')) db.exec("ALTER TABLE jds ADD COLUMN owner_id TEXT NOT NULL DEFAULT 'u_default'");
```

三个表都这么判一次，脚本可以反复跑。

### 迁移前必须备份

```bash
node scripts/backup.mjs /path/to/backup    # VACUUM INTO，含 WAL 内容
```

### 回滚路径

`ADD COLUMN` 本身不能撤销，但**数据没有丢**（只多了一列）。回滚分两种：

| 场景 | 怎么回 |
|---|---|
| 代码回滚到旧版 | 直接 `git checkout <旧版本>` + 重启。旧代码不认 `owner_id` 列，SQLite 允许「表里多一列但 SELECT * 不用它」，**能正常跑** |
| 想彻底回到迁移前 | 用迁移前的备份覆盖：停服务 → 拷回备份 → 删 `-wal`/`-shm` → 启动（步骤见 `DEPLOY-部署与鉴权.md` 的「恢复」节） |

**关键认知**：加列是向后兼容的，所以最坏情况是「新版数据里有 owner_id，旧版忽略它」，不会崩。

---

## 六、最关键的工程约束：漏改一处就是泄露

这是这类改造最容易出事的地方。

> **把 `ownerId` 做成 store 方法的必填参数，不传就抛错。**

```js
// ❌ 默认值会把「忘了传」变成「读所有人的」
listVersions({ ownerId = '' } = {}) { ... }

// ✅ 不传直接炸，漏改的地方立刻暴露
listVersions({ ownerId }) {
  if (!ownerId) throw new Error('listVersions 必须带 ownerId');
  ...
}
```

**宁可上线前炸一次，也不能上线后静默泄露。**

### 最危险的漏改点：`clearAll()`

读到别人的数据是泄露，**删掉别人的数据是不可逆事故**。这一处优先级最高。

```js
// 必须带 WHERE
clearAll({ ownerId }) {
  if (!ownerId) throw new Error('clearAll 必须带 ownerId');  // 不传就炸，绝不能「清全库」
  db.exec(`DELETE FROM jds WHERE owner_id = ?`, ownerId);
  ...
}
```

**如果这里漏了 `WHERE`，A 点「清空」会把 B 的数据一起删掉。** 数据没了就是没了，备份也未必及时。

### `sessions` 表要排除在 `clearAll` 之外

`clearAll` 的语义是「清空这个用户的**业务数据**」（JD 池、简历版本、演示），不是「清空一切」。

- **不触碰 `sessions`**：清了会让用户莫名其妙被登出，且 B 的会话本来就不该被 A 影响
- **不触碰 `users`**：清业务数据不等于删账号

这两条要用测试锁住，别靠记性。

---

## 七、配图的隔离

现在文件是 `data/media/<uuid>.<ext>`，打开目录就能看到所有人的图。

| 方案 | 做法 | 取舍 |
|---|---|---|
| A | 改路径为 `data/media/<ownerId>/<uuid>.<ext>` | 目录本身就是边界，迁移要搬文件 |
| B | 路径不变，元数据 JSON 加 `owner_id`，读取时校验 | 不用搬文件，但目录混在一起 |

**推荐 A**：目录边界比「记得校验元数据」可靠。

---

## 八、UI 要加的东西

1. **登录页** `/login.html`：用户名 + 密码
2. **顶栏右上角**：当前用户名 + 退出
3. **未登录访问任何页面** → 跳登录页（API 返回 401）
4. **只有一个用户时不弹登录**（兼容现在的单人用法）

---

## 九、隔离测试要断言什么

固定两个测试账号 `u_test_a` / `u_test_b`（**不要都用 `u_default`，那样证明不了隔离**），至少覆盖：

| # | 断言 | 优先级 |
|---|---|---|
| 1 | **A 执行 `clearAll` 后，B 的行数不变** | 🔴 最高（不可逆） |
| 2 | A 的 `clearAll` 不删 `sessions` / `users` 行 | 🔴 高 |
| 3 | A 读不到 B 的简历版本列表 | 🔴 高 |
| 4 | A 按 id 直接取 B 的版本 → 空/404，不是拿到数据 | 🔴 高 |
| 5 | A 读不到 B 的 JD 池 | 🟡 中 |
| 6 | A 读不到 B 的演示 | 🟡 中 |
| 7 | 同一个 JD 文本分别入库给 A 和 B → 两条都和各自指纹匹配，互不影响 | 🟡 中（验证指纹唯一性改造） |
| 8 | 不给 `ownerId` 调用任何 store 方法 → **抛错**（不是返回空） | 🟡 中（防漏改） |

第 1 条比「A 读不到 B」更关键 —— 读错能发现，删错没法挽回。

---

## 十、工作量

| 步骤 | 内容 | 估时 |
|---|---|---|
| 1 | `users.json` 读取 + scrypt 校验 + session 表 | 4h |
| 2 | 登录页 + 中间件 + 退出 | 3h |
| 3 | 三张表加 owner_id + 指纹唯一性改造 + 幂等迁移 | 4h |
| 4 | store 层所有方法加 ownerId（含必填校验） | 5h |
| 5 | 媒体目录按用户分 | 3h |
| 6 | 隔离测试（上面 8 条） | 4h |
| **合计** | | **约 23h，2–3 个工作日** |

---

## 十一、分两步走（第一步就交付真隔离测试）

### 第一步（半天）：数据模型 + 真隔离测试，先不接登录

- 三张表加 `owner_id`
- store 层 `ownerId` 必填
- 指纹改成 `UNIQUE(owner_id, fingerprint)`
- **测试直接用 `u_test_a` / `u_test_b` 造两份数据验隔离**

⚠️ 这一步**不能**全部传 `u_default` —— 只有一个用户时，隔离测试什么都证明不了。既然 ownerId 本来就是必填的，用两个测试账号成本几乎为零，但交付的是**真隔离证明**，不是等第二步才有意义。

### 第二步（1.5–2 天）：接登录

- `users.json` + scrypt + session
- 登录页、中间件、退出
- 媒体分目录
- 把第一步测试里的 `u_test_*` 换成真实登录态

---

## 十二、排期判断：隔离不卡上线

现在的定位是「单人 / 互信共用」，**Basic Auth + 口令完全够用**。

所以顺序应该是：

1. **先把单人版跑稳**（部署、备案、真实使用）
2. **再做第一步**（数据模型 + 隔离测试，不影响线上行为）
3. **最后做第二步**（登录）

隔离是「以后要做」，不是「上线前必须做」。

---

## 需要你确认的三件事

1. **账号怎么加？** 配置文件手动加（不做注册页）—— 你已同意，四条硬规则见第二节。
2. **密码存法**：`crypto.scrypt` —— 你已确认，两个实现坑见第三节。
3. **第一步什么时候做？** 我建议等线上稳定之后再动，不要和部署撞在一起。
