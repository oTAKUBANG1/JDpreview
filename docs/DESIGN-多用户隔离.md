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

## 二、认证方案：配置文件里的账号，不做注册页

理由：注册流程意味着「谁能注册」这个安全边界要自己管（邀请码、验证码、防刷）。私人工具不需要，**账号由管理员在服务器上手动加**，反而更安全。

`data/users.json`：

```json
{
  "users": [
    { "id": "u_me", "name": "我", "password_hash": "$2b$10$..." },
    { "id": "u_family", "name": "家人", "password_hash": "$2b$10$..." }
  ]
}
```

- 加人 = 编辑这个文件，重启服务
- `password_hash` 用 `bcrypt` 或 Node 内置 `crypto.scrypt`（**推荐 scrypt：零依赖**，这个项目一直坚持零运行时依赖）
- 只有一个用户时不弹登录（兼容现在的单人用法）

---

## 三、会话：服务端 session 表 + HttpOnly Cookie

```
sessions(token TEXT PRIMARY KEY, user_id TEXT NOT NULL, created_at TEXT, expires_at TEXT)
```

- token：`crypto.randomBytes(32).toString('hex')`
- Cookie：`HttpOnly; Secure; SameSite=Lax; Path=/`
- 有效期 30 天，每次请求续期（滑动过期）
- 退出登录 = 删 session 行

**为什么不用 JWT**：JWT 撤销麻烦（要维护黑名单），而服务端 session 删一行就下线，对私人工具更直观。

---

## 四、表结构改造

三张表都加一列，旧数据归给默认账号：

```sql
ALTER TABLE jds             ADD COLUMN owner_id TEXT NOT NULL DEFAULT 'u_default';
ALTER TABLE resume_versions ADD COLUMN owner_id TEXT NOT NULL DEFAULT 'u_default';
ALTER TABLE decks           ADD COLUMN owner_id TEXT NOT NULL DEFAULT 'u_default';

CREATE INDEX idx_jds_owner      ON jds(owner_id, last_seen);
CREATE INDEX idx_versions_owner ON resume_versions(owner_id, created_at);
CREATE INDEX idx_decks_owner    ON decks(owner_id, updated_at);
```

**迁移是安全的**：现有 5 条 JD / 1 条版本 / 1 条演示全部落到 `u_default`，你登录后照常看到。

⚠️ **`jds.fingerprint` 现在是 `UNIQUE`** —— 多人时同一个 JD 会被第二个人判成「已存在」而看不到。要改成 `UNIQUE(owner_id, fingerprint)`。这个必须一起改，不然 B 用户贴 A 用户贴过的 JD 会直接消失。

---

## 五、最关键的工程约束：漏改一处就是数据泄露

这是这类改造最容易出事的地方。设计方案里最重要的一条：

> **把 `ownerId` 做成 store 方法的必填参数，不传就抛错。**

```js
// ❌ 危险的写法：默认值会把「忘了传」变成「读所有人的」
listVersions({ ownerId = '' } = {}) { ... }

// ✅ 安全的写法：不传直接炸，漏改的地方立刻暴露
listVersions({ ownerId }) {
  if (!ownerId) throw new Error('listVersions 必须带 ownerId');
  ...
}
```

**宁可上线前炸一次，也不能上线后静默泄露。**

现有 store 大约十几个方法（`jds.insert/find/list`、`versions.save/list/get/remove`、`decks.save/list/get/remove`、`clearAll`…），每个都要过一遍。

---

## 六、配图的隔离

现在文件是 `data/media/<uuid>.<ext>`，打开 `data/media/` 就能看到所有人的图。

两个改法：

| 方案 | 做法 | 取舍 |
|---|---|---|
| A | 改路径为 `data/media/<ownerId>/<uuid>.<ext>` | 直观，迁移要搬文件 |
| B | 路径不变，元数据 JSON 里加 `owner_id`，读取时校验 | 不用搬文件，但目录还是混在一起 |

**推荐 A**：目录本身就是隔离边界，比「记得校验元数据」更可靠。

---

## 七、UI 要加的东西

1. **登录页**（`/login.html`）：用户名 + 密码，cookie 登录
2. **顶栏右上角**：当前用户名 + 退出
3. **未登录访问任何页面** → 跳登录页（API 返回 401）

现有 5 个页面都要加，但都是一个中间件的事（服务端判断 session，没登录就 302 到 `/login.html`）。

---

## 八、工作量估算

| 步骤 | 内容 | 估时 |
|---|---|---|
| 1 | `users.json` 读取 + scrypt 密码校验 + session 表 | 4h |
| 2 | 登录页 + 中间件 + 退出 | 3h |
| 3 | 三张表加 owner_id + 唯一索引改造 + 迁移 | 4h |
| 4 | store 层所有方法加 ownerId（含必填校验） | 5h |
| 5 | 媒体目录按用户分 | 3h |
| 6 | 隔离测试（A 看不到 B 的数据、猜 URL 拿不到图） | 4h |
| **合计** | | **约 23h，2–3 个工作日** |

---

## 九、风险与取舍

| 风险 | 应对 |
|---|---|
| **漏改一个查询 → 跨用户泄露** | ownerId 必填 + 隔离测试全覆盖（每个 store 方法至少一条「A 读不到 B」） |
| 旧数据丢失 | 迁移只加列不删数据，`u_default` 兜底；先备份再迁 |
| 登录挡住自己 | 保留「只有一个用户时不弹登录」的兼容分支 |
| 密码明文存配置文件 | scrypt 哈希，不可逆；配置文件权限 600 |

---

## 十、我的建议

**分两步走，别一次全上。**

**第一步（半天）**：只做「表加 owner_id + store 层必填校验 + 隔离测试」，
但**先不接登录**，所有人仍然用 `u_default`。

这一步交付的价值：**数据模型就位、隔离测试建好**。将来接登录只是换个 ownerId 的来源，
不会在改数据模型时手脚并用。

**第二步（1.5–2 天）**：接登录、会话、媒体分目录、UI。

这样即使第二步因为别的事拖了，第一步的成果也不会浪费，而且不会出现「改了一半、跑不起来」的状态。

---

## 需要你确认的三件事

1. **账号怎么加？** 我建议配置文件手动加（不做注册页）。你能接受吗？
2. **密码存法**：用 Node 内置 `crypto.scrypt`（零依赖，和项目风格一致）还是引入 `bcrypt`？
3. **先做第一步还是直接上全量？** 我建议先做第一步。
