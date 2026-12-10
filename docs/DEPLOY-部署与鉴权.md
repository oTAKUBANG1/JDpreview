# 部署文档：阿里云服务器 + 域名 + 鉴权

> 目标：把这个本地工具放到阿里云服务器上，通过域名访问，**并且只有你本人能进**。
> 读者：会一点 Linux 命令，但不想研究反向代理细节的人。
> 照着从上往下做，每一步都有验证命令。

---

## 零、开始之前先想清楚的三个前提

### ① 备案是硬门槛

阿里云**中国大陆地域**的服务器，用域名走 80/443 **必须先备案**，否则会被拦截。

| 情况 | 要不要备案 |
|---|---|
| 大陆地域（杭州/北京/上海…）+ 域名 | **要**，没备案域名打不开 |
| 香港/新加坡等境外地域 + 域名 | 不用备案，但国内访问慢 |
| 只有 IP，不用域名 | 不用备案，但没法上 HTTPS 证书（可以用自签，浏览器会警告） |

**你说「等域名过备案」，说明走的是大陆地域。那备案号下来之前不要开 80/443。**

### ② 这个工具是给「单人」设计的，不是多用户系统

三张表（`jds` / `resume_versions` / `decks`）**都没有 user_id**，所以：

- 只有一个「默认用户」，没有账号体系
- **加再多密码也做不到数据隔离** —— 所有登录的人看到的是同一份数据

所以定位只能是：**单人使用，或完全互信的小圈子共用**（比如你和家人，彼此不介意看到对方简历）。如果要做多人各自独立的简历库，那是改数据模型的事，不是加个登录页能解决的。

### ③ 这个工具没有任何鉴权

服务代码里没有登录，所有接口都开放。放公网后任何人知道地址就能：

- 读你所有简历版本（`GET /api/versions`）
- 清空你的全部数据（`DELETE /api/data`）
- 改你的模型配置（`PUT /api/llm/config`）

**所以必须由反向代理挡一层**。这是本方案的核心，不是可选项。

### ④ 数据在哪

| 路径 | 内容 |
|---|---|
| `data/jdpool.sqlite` | JD 池、简历版本、PPT 演示 |
| `data/media/` | 上传的配图 |
| `data/llm.json` | 模型配置（**含明文 API Key**） |

**这三个要一起备份**。换服务器时整目录搬走。

---

## 一、阿里云控制台（5 分钟）

### 1.1 安全组放行端口

**只有备案下来之后才开 80/443。** 备案没下来先别开，否则可能被阿里云拦截并提示。

进「云服务器 ECS → 实例 → 安全组 → 配置规则 → 入方向」：

| 端口 | 授权对象 | 用途 |
|---|---|---|
| 22 | 你的公网 IP/32 | SSH（**别开 0.0.0.0/0**） |
| 80 | 0.0.0.0/0 | HTTP（跳 HTTPS 用） |
| 443 | 0.0.0.0/0 | HTTPS |

### 1.2 域名解析

「云解析 DNS → 域名 → 解析设置 → 添加记录」：

| 记录类型 | 主机记录 | 记录值 |
|---|---|---|
| A | `@` 或 `app` | 你的服务器公网 IP |

等 1-10 分钟生效，验证：`ping 你的域名` 能解析到 IP。

---

## 二、服务器环境（10 分钟）

以下以 **Ubuntu 22.04** 为例；Alibaba Cloud Linux 3 / CentOS 8 的命令差异会标注。

### 2.1 基础包

```bash
# Ubuntu / Debian
sudo apt update && sudo apt install -y curl git unzip

# Alibaba Cloud Linux / CentOS
sudo dnf install -y curl git unzip
```

### 2.2 装 Node 20+

这个项目要求 Node ≥ 20（用了 `node:sqlite`）。

```bash
# 用 NodeSource 官方源（Ubuntu/Debian）
curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash -
sudo apt install -y nodejs

# Alibaba Cloud Linux / CentOS
curl -fsSL https://rpm.nodesource.com/setup_20.x | sudo bash -
sudo dnf install -y nodejs
```

**验证**：

```bash
node -v    # 应该是 v20.x 或更高
```

> ⚠️ 如果 `node -v` 低于 20，服务会起不来（`node:sqlite` 不存在）。别跳过这步。

### 2.3 建一个专用用户

别用 root 跑服务。

```bash
sudo useradd -m -s /bin/bash jd
```

---

## 三、部署代码（10 分钟）

### 3.1 拉代码

```bash
sudo -u jd -i
cd ~
git clone https://github.com/oTAKUBANG1/JDpreview.git app
cd app
```

### 3.2 装依赖

只有开发依赖（测试/截图用），运行时零依赖：

```bash
npm install --omit=dev
```

**不需要** `npm run vendor`（那是 PDF/OCR 用的，可选）。

### 3.3 首次启动验证

```bash
node src/server.js
```

应该看到：

```
求职材料工作台已启动: http://127.0.0.1:3080
```

**另开一个 SSH 窗口**验证：

```bash
curl -s http://127.0.0.1:3080/api/health
# {"ok":true,"version":"1.22.1","bind":"127.0.0.1","local_only":true,...}
```

`local_only: true` 说明只监听本机 —— **这是对的，别改**。

按 `Ctrl+C` 停掉。

---

## 四、做成系统服务（5 分钟）

让它开机自启、崩了自动重启。

```bash
sudo tee /etc/systemd/system/jdpreview.service > /dev/null <<'EOF'
[Unit]
Description=JDpreview 求职材料工作台
After=network.target

[Service]
Type=simple
User=jd
WorkingDirectory=/home/jd/app
# 只监听本机，公网入口交给反向代理
Environment=HOST=127.0.0.1
Environment=PORT=3080
ExecStart=/usr/bin/node src/server.js
Restart=always
RestartSec=3
# 日志
StandardOutput=journal
StandardError=journal

[Install]
WantedBy=multi-user.target
EOF
```

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now jdpreview
sudo systemctl status jdpreview --no-pager
```

**验证**：

```bash
curl -s http://127.0.0.1:3080/api/health | head -c 80
```

看日志：`sudo journalctl -u jdpreview -f`

---

## 五、反向代理 + HTTPS + 密码（10 分钟）

两种方案选一个。**我推荐 Caddy**：自动申请和续期证书，配置只有五行。

### 方案 A：Caddy（推荐）

#### A1. 安装

```bash
sudo apt install -y debian-keyring debian-archive-keyring apt-transport-https
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | sudo gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' | sudo tee /etc/apt/sources.list.d/caddy-stable.list
sudo apt update && sudo apt install -y caddy
```

#### A2. 生成密码哈希

```bash
caddy hash-password --plaintext '你的密码'
# 输出类似 $2a$14$xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
```

**把那串哈希复制下来**。

#### A3. 写配置

```bash
sudo tee /etc/caddy/Caddyfile > /dev/null <<'EOF'
你的域名.com {
    basicauth {
        你的用户名 粘贴刚才的哈希
    }
    reverse_proxy 127.0.0.1:3080
}
EOF
```

#### A4. 先自检，再重启

**别直接 reload。** 占位符 `请替换成你自己的bcrypt哈希` 不是合法 bcrypt，
忘了替换会导致 Caddy 起不来、或者起来了但永远登不进（还会以为是证书问题）。

```bash
# 硬校验：占位符还在就不许启动
if grep -q '请替换' /etc/caddy/Caddyfile; then
  echo "❌ Caddyfile 里还留着占位符，先换成 caddy hash-password 生成的真哈希"
  exit 1
fi

# 再校验语法
caddy validate --config /etc/caddy/Caddyfile
```

两条都过了再重启：

```bash
sudo systemctl reload caddy
sudo systemctl status caddy --no-pager
```

Caddy 会自动向 Let's Encrypt 申请证书（需要 80 端口可达、域名已解析）。看日志确认：

```bash
sudo journalctl -u caddy -n 30 --no-pager | grep -i "certificate\|tls"
```

---

### 方案 B：Nginx

#### B1. 安装

```bash
sudo apt install -y nginx apache2-utils
```

#### B2. 生成密码文件

```bash
sudo htpasswd -c /etc/nginx/.htpasswd 你的用户名
# 输入两次密码
```

#### B3. 先用 HTTP 拿到证书

```bash
sudo apt install -y certbot python3-certbot-nginx
sudo certbot --nginx -d 你的域名.com --agree-tos -m 你的邮箱 --redirect
```

certbot 会自动改 nginx 配置加 443 和跳转。

#### B4. 在生成的配置里加 Basic Auth

编辑 `/etc/nginx/sites-available/default`（或 certbot 改的那个块），在 `location /` 里加两行：

```nginx
location / {
    auth_basic           "restricted";
    auth_basic_user_file /etc/nginx/.htpasswd;

    proxy_pass           http://127.0.0.1:3080;
    proxy_set_header     Host $host;
    proxy_set_header     X-Real-IP $remote_addr;
    proxy_set_header     X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header     X-Forwarded-Proto $scheme;
}
```

```bash
# 同样先确认密码文件不是空的
test -s /etc/nginx/.htpasswd && sudo nginx -t && sudo systemctl reload nginx \
  || echo "❌ .htpasswd 不存在或为空"
```

---

## 六、验证（5 分钟）

### 6.1 浏览器访问

打开 `https://你的域名.com`，应该：

1. 弹出账号密码框
2. 输对后进到工作台
3. 地址栏有小锁（HTTPS 生效）

### 6.2 验证「没密码进不来」

```bash
curl -s -o /dev/null -w "%{http_code}\n" https://你的域名.com/
# 401  ← 正确，说明鉴权生效

curl -s -o /dev/null -w "%{http_code}\n" -u 用户名:密码 https://你的域名.com/
# 200  ← 正确
```

### 6.3 验证「Node 没直接暴露」

从**另一台机器**试（不能在这台服务器上试，因为本机访问本机永远是通的）：

```bash
curl -s -m 3 http://你的服务器IP:3080/api/health
# 应该超时或拒绝连接
```

如果**能连上**，说明安全组开了 3080 或者服务监听了 0.0.0.0 —— **立刻关掉**。

---

## 六·五、备选路线：Docker + Caddy（项目已自带）

仓库里本来就有 `Dockerfile` / `compose.yaml` / `Caddyfile`，走这条路比裸机装 Node 更省事。

**为什么这条路线更稳**：`Dockerfile` 用的是 `node:22-alpine`，而系统源里的 Node 20 **跑不了**这个项目
（`node:sqlite` 要 Node ≥ 22）。用容器就不用管宿主机版本。

```bash
# 宿主机只装 Docker，不装 Node
git clone <repo> /opt/jdpreview
mkdir -p /opt/jdpreview-deploy

# 1. 生成口令哈希
docker run --rm caddy:2 caddy hash-password --plaintext '你的密码'

# 2. 写 Caddyfile（把域名和哈希换成自己的）
#    注意：Caddyfile 在仓库里是模板，basic_auth 那行是占位符，直接 cp 会起不来
#    —— 部署前务必：
grep -q '请替换' /path/to/Caddyfile && { echo "❌ 占位符还在"; exit 1; }
docker run --rm -v "$PWD/Caddyfile:/etc/caddy/Caddyfile:ro" caddy:2 \
  caddy validate --config /etc/caddy/Caddyfile

# 3. 起服务（app 绑容器内 0.0.0.0，宿主机只暴露 127.0.0.1:3080）
docker compose up -d

# 4. 验证
curl -s -o /dev/null -w "%{http_code}\n" https://你的域名/          # 401
curl -s -o /dev/null -w "%{http_code}\n" -u 用户名:密码 https://你的域名/   # 200
```

**容器内的一个坑**：`HOST` 必须是 `0.0.0.0`。如果按「只绑本机」的直觉设成 `127.0.0.1`，
端口映射会连不进来（映射打的是容器 eth0，不是 loopback）。对外安全靠宿主机的
`127.0.0.1:3080:3080`，不靠容器内的绑定。

---

## 七、备案号（已实现，配环境变量即可）

工信部要求：**网站首页底部中间位置**放置备案号，并链接到 `http://beian.miit.gov.cn/`。

代码已经做好了，**不用改 HTML**，配一个环境变量就行。

### 7.1 改 systemd 配置

编辑 `/etc/systemd/system/jdpreview.service`，在 `[Service]` 段加上：

```ini
Environment=ICP_LICENSE=蜀ICP备2024000000号-1
```

（把 `蜀ICP备2024000000号-1` 换成你备案通知里的号）

然后：

```bash
sudo systemctl daemon-reload
sudo systemctl restart jdpreview
```

### 7.2 验证

```bash
curl -s https://你的域名/ | grep -o 'beian.miit.gov.cn'
# 应该输出 beian.miit.gov.cn

curl -s https://你的域名/ | grep -o '蜀ICP备[0-9]*号-[0-9]*'
# 应该输出你的备案号
```

浏览器打开首页，**滚到最底部**：备案号应该居中显示，点击跳到工信部网站。

### 7.3 三个页面的行为

- 五个页面（总览 / 简历 / PPT / PDF / 说明）都会显示，但**只有首页是硬要求**
- 没配 `ICP_LICENSE` 时**完全不显示**（不会留空行，也不会出现假备案号）—— 本地开发就保持不配
- 备案号做了 HTML 转义，配置值里带 `<` `>` 不会破坏页面

### 7.4 如果备案号要改

只改 systemd 的 `Environment=` 行 + `restart`，代码不用动。

---

## 七·五、安全头的真实防护边界（别误读）

应用层带上了这几个头，但**它们各自能挡什么、不能挡什么，要说清楚**：

| 头 | 真实作用 | 挡不住什么 |
|---|---|---|
| `X-Content-Type-Options: nosniff` | 防止浏览器把 JSON/文本当脚本执行 | 真正的 XSS |
| `X-Frame-Options: DENY` | **有效**：别的站点不能用 iframe 嵌你的页面（防点击劫持） | 直接访问 |
| `Referrer-Policy: no-referrer` | 跳转到外部站点时不留来源地址 | —— |
| `Content-Security-Policy` | `default-src 'self'` + `connect-src 'self'`：**能挡住把数据外传到第三方域名**；`frame-ancestors 'none'`：**有效**防嵌入 | **XSS** |

### ⚠️ 关于 CSP 里那个 `'unsafe-inline'`

页面里有内联 `<script type="module">` 和内联样式，所以 `script-src` 必须带 `'unsafe-inline'`。

**这意味着 CSP 目前基本挡不住 XSS** —— 一旦有人能往页面注入脚本，`unsafe-inline` 就放行了。

**现在真正在起作用的是三条**：

1. `connect-src 'self'` —— 注入的脚本**没法把数据发到外部域名**
2. `frame-ancestors 'none'` / `X-Frame-Options: DENY` —— 防嵌套点击劫持
3. `default-src 'self'` —— 加载不到外部的脚本/图片/框架

**别把「有 CSP」当成「防住 XSS」**。要真正防 XSS，得先把内联脚本改成外部文件（去掉 `'unsafe-inline'`），那是十几处改动的活，不是配置问题。

好消息是：这工具**没有用户间的内容共享**（每人只填自己的简历/JD），XSS 的攻击面主要来自「攻击者能让你粘贴恶意内容」，而纯文本渲染本来就不执行脚本。

---

## 八、上线检查清单

打勾再上线：

- [ ] 备案已通过，域名能解析到服务器 IP
- [ ] 安全组只开了 22（限自己 IP）/ 80 / 443
- [ ] `HOST=127.0.0.1`，`curl 服务器IP:3080` 从外部**连不上**
- [ ] HTTPS 生效，浏览器有小锁
- [ ] 打开首页弹账号密码框，输对能进
- [ ] **未认证访问返回 401**
- [ ] 响应头齐全：`curl -sI https://域名/ | grep -i "x-frame\|content-security"`
- [ ] `data/users.json` 在 `.gitignore` 覆盖范围内（该文件以后才会有，但别把它挪出 `data/`）
- [ ] 页面底部有备案号且链接正确：`curl -s https://域名/ | grep -o "beian.miit.gov.cn"`
- [ ] `data/` 目录已备份（sqlite + media + llm.json）
- [ ] 知道怎么看日志：`sudo journalctl -u jdpreview -f`

---

## 九、日常运维

### 备份数据

**⛔ 不要 `cp data/jdpool.sqlite`。**

这个库开了 WAL 模式：新数据先写进 `jdpool.sqlite-wal`，主库文件可能还是空的。实测本机库主库 20KB、WAL 659KB，只复制主库会得到**表都不存在**的残缺库（`resume_versions` / `decks` 直接没有），而且恢复时不报错。

正确做法用项目自带的脚本：

```bash
cd /home/jd/app
node scripts/backup.mjs /home/jd/backup
```

它会用 `VACUUM INTO` 生成一份**完整独立**的库（含 WAL 里没落盘的内容），并自检三张表的行数。

配成每天自动：

```bash
sudo -u jd crontab -e
# 加这两行：
0 3 * * * cd /home/jd/app && node scripts/backup.mjs /home/jd/backup >> /home/jd/backup/backup.log 2>&1
30 3 * * * find /home/jd/backup -name 'jdpool-*.sqlite' -mtime +14 -delete
```

**图片要另外拷**：配图在 `data/media/`，不在 sqlite 里。

```bash
# 加进同一条 cron：
0 3 * * * tar czf /home/jd/backup/media-$(date +\%F).tgz -C /home/jd/app/data media
```

**注意**：`data/llm.json` 里有明文 API Key，备份文件别传到公共地方。

### 恢复

```bash
sudo systemctl stop jdpreview
sudo -u jd cp /home/jd/backup/jdpool-2026-12-06_03-00-00.sqlite /home/jd/app/data/jdpool.sqlite
# 删掉旧的 WAL/SHM，否则会和恢复的库对不上
sudo -u jd rm -f /home/jd/app/data/jdpool.sqlite-wal /home/jd/app/data/jdpool.sqlite-shm
sudo systemctl start jdpreview
```

### 更新代码

```bash
sudo -u jd -i
cd ~/app
git pull
sudo systemctl restart jdpreview
```

### 看日志 / 重启 / 停止

```bash
sudo journalctl -u jdpreview -n 100 --no-pager   # 最近 100 行
sudo journalctl -u jdpreview -f                  # 实时跟随
sudo systemctl restart jdpreview                 # 重启
sudo systemctl stop jdpreview                    # 停止
```

### 常见故障

| 现象 | 排查 |
|---|---|
| 502 Bad Gateway | Node 没起来：`sudo systemctl status jdpreview` |
| 页面打不开、证书报错 | `sudo journalctl -u caddy -n 50`（或 nginx）看证书申请失败原因 |
| 一直是 401 | 密码错，或 `.htpasswd` 路径不对 |
| 中文乱码 | 服务用 UTF-8，检查反代有没有加 `charset utf-8;` |
| `node:sqlite` 报错 | Node 版本低于 20，按 2.2 重装 |

---

## 十、如果你不想用密码，还有别的选择

| 方案 | 优点 | 缺点 |
|---|---|---|
| **Basic Auth**（本文档） | 最简单，零代码改动 | 每次访问弹框；密码明文传输（**靠 HTTPS 保护**） |
| IP 白名单 | 不用记密码 | 你的 IP 变了就进不去 |
| 只在内网 / 只自己用 | 最安全 | 出去就访问不了 |
| 改成代码里加登录 | 体验好 | **要改代码，工作量约一天** |

**我的建议**：先 Basic Auth 上线，够用之后再考虑要不要做真登录。
