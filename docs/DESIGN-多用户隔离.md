# 多用户数据隔离：设计方案（v2）

> 现状：三张表（`jds` / `resume_versions` / `decks`）都**没有 owner 字段**，只有一个隐含的「默认用户」。
> 加密码不等于隔离 —— 所有登录的人看到的还是同一份数据。
>
> **认证交给反向代理**：代理验完密码，把用户名通过请求头传给应用。应用不存密码、不做登录页、不维护 session。
> 本文给的是**改造方案**，不是已完成的工作。

---

## 一、目标

| 要 | 不要 |
|---|---|
| 两个人分别登录，各自只看到自己的简历版本和 JD 池 | 注册、邮箱验证、找回密码 |
| 配图也分开（不能靠猜 URL 拿到别人的图） | 社交登录、权限角色、审计日志 |

**一句话**：几个人各自登录、数据互不可见。

---

## 二、认证：由反向代理负责（`X-Remote-User` 请求头）

### 为什么不用 `users.json` + 登录页

原方案要在服务器上手动维护账号文件、存密码哈希、做登录页和 session 表 —— 加起来 2–3 天，而且「加个人」要去 SSH 编辑 JSON。

**改成复用代理已有的账号体系**：Caddy / Nginx 的 Basic Auth 本来就区分用户名，代理认证通过后把用户名传下来。

```
浏览器 → 反向代理（Basic Auth，多个用户）→ 应用(127.0.0.1:3080, 读 X-Remote-User)
```

加人 = 往 `.htpasswd` 加一行 + reload。**没有配置文件、没有登录页、没有密码存储、没有 session 表。**

### 部署用 Nginx（推荐）

```nginx
location / {
    auth_basic           "restricted";
    auth_basic_user_file /etc/nginx/.htpasswd;

    proxy_pass           http://127.0.0.1:3080;
    proxy_set_header     Host $host;
    proxy_set_header     X-Real-IP $remote_addr;
    # $remote_user 就是 Basic Auth 通过的用户名，二十年稳定用法
    proxy_set_header     X-Remote-User $remote_user;
}
```

### Caddy 备选：**必须放在 `header_up` 里**

```caddyfile
reverse_proxy 127.0.0.1:3080 {
    header_up X-Remote-User {http.auth.user.id}   # ✅ 这样写
}
# header { X-Remote-User {http.auth.user.id} }    # ❌ 社区报告此处不解析
```

**这个坑是阻塞级的**：占位符若不解析，应用收到的是字面量 `{http.auth.user.id}` —— **所有用户拿到同一个 ownerId**。不报错、不崩溃、功能看着正常，只是悄悄变成共用数据。这类失败最难发现。

**⚠️ 本机验证未完成**：开发机上下载的 Caddy 包损坏（解压报「找不到中央目录结尾记录」），可执行文件无法运行，未能实测。所以**部署默认走 Nginx**；如果你一定要用 Caddy，先做下面的验证。

### 第 0 步：上线前必做的验证（15 分钟）

```bash
# 1. 起一个只回显请求头的服务
node -e "require('http').createServer((q,s)=>{console.log(JSON.stringify(q.headers['x-remote-user']));s.end('ok')}).listen(3099)"

# 2. 反代指向它，用两个不同账号各访问一次
curl -u hunter:密码 http://127.0.0.1:8080/   # 应输出 "hunter"
curl -u daddy:密码  http://127.0.0.1:8080/   # 应输出 "daddy"
```

**两次输出不同才算通过。** 只要出现 `"{http.auth.user.id}"` 或两次都一样，就换回 Nginx。

---

## 三、`isLoopbackHost` 复用：信任边界与降级

`isLoopbackHost` 判断的是「服务绑在哪」而不是「请求从哪来」。绑 `127.0.0.1` 时只有本机能连，本机跑的是代理，**信任边界成立**。

但要加一条硬规则：

> **绑定非回环地址时，忽略 `X-Remote-User`，回退 `u_default`，并打告警日志。**

将来有人把 `HOST` 改成 `0.0.0.0` 调试时，头就变成可伪造的了（任何人都能自称任意用户）。这时必须：

1. 忽略这个头（不能信）
2. 回退 `u_default`
3. **写一条明显的告警日志** —— 别静默降级

现有代码里绑非回环已经会告警，把这条判断复用过去。

---

## 四、用户名必须过白名单（这是外部输入）

`X-Remote-User` 的值会：
- 成为 `owner_id`，写进每一行数据
- **拼进路径** `data/media/<ownerId>/...`

代理传来的头是**外部输入**，进路径前必须校验，否则 `../` 或 `/` 就是路径穿越。

```js
// 只允许字母数字下划线短横，1-32 位；
// 空值或其他一律回退 u_default 并告警，绝不把原始值拼进路径
const USER_RE = /^[a-zA-Z0-9_-]{1,32}$/;
function ownerFromHeader(req) {
  const raw = req.headers['x-remote-user'];
  if (typeof raw !== 'string') return 'u_default';
  const name = raw.trim().toLowerCase();          // 大小写统一，避免 Hunter/hunter 变成两个人
  if (!USER_RE.test(name)) return 'u_default';    // 不合规一律降级，不猜
  return name;
}
```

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

### 必须一起改：指纹唯一性

`jds.fingerprint` 现在是**全局 `UNIQUE`** —— B 用户贴 A 用户贴过的 JD，会被判成「已存在」然后**直接看不到**。

要改成 `UNIQUE(owner_id, fingerprint)`（原列级 `UNIQUE` 约束要一并去掉，否则组合索引不起作用）。

### 迁移必须幂等

`ADD COLUMN` 在 SQLite 里不可逆，重复执行会报错：

```js
const cols = db.prepare('PRAGMA table_info(jds)').all().map((c) => c.name);
if (!cols.includes('owner_id')) db.exec("ALTER TABLE jds ADD COLUMN owner_id TEXT NOT NULL DEFAULT 'u_default'");
```

三个表各判一次，脚本可反复跑。

### 迁移前必须备份

```bash
node scripts/backup.mjs /path/to/backup    # VACUUM INTO，含 WAL 内容
```

### 回滚路径

| 场景 | 怎么回 |
|---|---|
| 代码回滚到旧版 | 直接切回旧版本重启 —— **加列是向后兼容的**，旧代码忽略多出来的列，能正常跑 |
| 彻底回到迁移前 | 停服务 → 用备份覆盖 → 删 `-wal`/`-shm` → 启动（见 `DEPLOY` 的「恢复」节） |

---

## 六、最关键的工程约束：漏改一处就是泄露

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

读到别人的数据是泄露，**删掉别人的数据是不可逆事故**。

```js
clearAll({ ownerId }) {
  if (!ownerId) throw new Error('clearAll 必须带 ownerId');  // 绝不能「清全库」
  db.exec('DELETE FROM jds WHERE owner_id = ?', ownerId);
  ...
}
```

**换方案没有降低这个风险** —— 它和认证方式无关。

### `sessions` / `users` 表

新方案下**这两张表都不存在**（认证在代理层）。所以 `clearAll` 只需要管三张业务表。

但语义仍要写死：**清空业务数据 ≠ 删账号 / 踢下线**。将来若真加了任何身份相关表，必须显式排除在 `clearAll` 之外，并用测试锁住。

---

## 七、配图的隔离

文件名是 `randomUUID`，猜不到；但打开 `data/media/` 能看到所有人的图。

| 方案 | 做法 | 取舍 |
|---|---|---|
| A | `data/media/<ownerId>/<uuid>.<ext>` | 目录即边界，最可靠 |
| B | 路径不变，元数据加 owner_id，读取时校验 | 不搬文件，但目录混在一起 |

**推荐 A**，且 `ownerId` 必须过第四节的白名单才能拼进路径。

---

## 八、隔离测试要断言什么

用固定两个账号 `u_test_a` / `u_test_b`（**不能都传 `u_default`，那样证明不了隔离**）：

| # | 断言 | 优先级 |
|---|---|---|
| 1 | **A 执行 `clearAll` 后，B 的三张表行数一个都没变** | 🔴 最高（唯一不可逆操作） |
| 2 | A 读不到 B 的简历版本列表 | 🔴 高 |
| 3 | A 按 id 直接取 B 的版本 → 空/404，不是拿到数据 | 🔴 高 |
| 4 | A 读不到 B 的 JD 池 / 演示 | 🔴 高 |
| 5 | 同一个 JD 文本分别入库给 A 和 B → 两条都和各自指纹匹配，互不影响 | 🟡 中（验证指纹唯一性改造） |
| 6 | 不给 `ownerId` 调用任何 store 方法 → **抛错**（不是返回空） | 🟡 中 |
| 7 | **单人回归**：现有 `data/` 副本跑「分析 → 保存 → 导出」，`u_default` 下行为零变化 | 🔴 高（见下） |

第 7 条特别重要：`ownerId` 必填会动**所有调用点**，最容易出的事故不是泄露，而是「单人反而用不了」。

---

## 九、三步走

| 步 | 内容 | 估时 |
|---|---|---|
| **第 0 步** | 代理传头验证（Caddy 用户必做；Nginx 可跳过） | 15 分钟 |
| **第 1 步** | 三张表加 `owner_id` + 指纹组合唯一 + store 层必填 + **真隔离测试**（`u_test_a`/`u_test_b`）+ 单人回归 | 半天 |
| **第 2 步** | 从 `X-Remote-User` 取 ownerId（缺省 `u_default`，绑非回环时忽略并告警） | 1–2 小时 |

**顺序不能反**：验证成本最低但决定文档怎么写，反过来会返工。

---

## 十、排期：隔离不卡上线

现在的定位是「单人 / 互信共用」，**Basic Auth + 口令完全够用**。

1. 先部署上线，单人版跑稳
2. 再做第 1 步（数据模型 + 隔离测试，不影响线上行为）
3. 最后做第 2 步（接 ownerId 来源）

---

## 已确认的决定

| 问题 | 结论 |
|---|---|
| 账号怎么加 | 不用应用内配置，复用代理的 `.htpasswd` |
| 密码怎么存 | 应用不存；代理层用 bcrypt（`htpasswd -B` 或 `caddy hash-password`） |
| 认证协议 | **Nginx 的 `$remote_user`**（稳定）；Caddy 仅在验证通过后使用 |
| 隔离何时做 | 上线稳定之后，不与部署撞车 |
