# MEMORY

## 项目：简历 × JD 对齐 Agent（D:\JDpreview）

**当前状态（2026-12-10）**：v1.23.2，281 用例全绿，**已上线公网**。部署方式：Docker + Caddy（项目自带的 Dockerfile 用 node:22-alpine —— 系统源里的 Node 20 跑不了本项目，`node:sqlite` 要 Node ≥ 22）。应用容器内绑 `0.0.0.0`、宿主机只暴露 `127.0.0.1:3080`，公网入口由 Caddy（host 网络）做 TLS + Basic Auth。每日 03:00 自动备份（VACUUM INTO，保留 14 天）。**运维手册在服务器本地 `/opt/jdpreview-deploy/README.md`，不在仓库里**（仓库公开，不能放 IP/密码）。

- 启动：`node src/server.js` → http://127.0.0.1:3080
  - `/` 项目总览 · `/resume.html` 简历优化 · `/deck.html` PPT 制作 · `/pdf.html` PDF 材料 · `/help.html` 使用说明
  - 演示：`/resume.html?demo=1`（自动填示例跑一遍）
- 测试：`node test/all.js`（不要用 `node --test test/`，见坑 2）；当前 281 条
- 人工验收辅助：`python scripts/verify-pptx.py <文件>`（第三方库复读，不等于真机打开）
- 规格源文件：`C:\Users\PureA1m1ng\Desktop\AI\简历JD对齐Agent-全套Prompt.md`
- UI 设计源：`D:\project-demo\jdpreview-design\WORKBENCH-UI原型.html`（评审产出，只作参考，不入库到 JDpreview）
- 产品边界：简历侧只做「重排 + 白名单术语对齐 + 只删不增的句式整理」，不自由重写；事实一致率一票否决；**用户手改同样过闸门**。PPT 侧**大纲只从用户材料抽取，没有材料就不生成**。
- 下一步：D7 一键清空本机数据 → T8 DOCX 富结构导入 → T10 求职信 → T14 PPTX 导入（需真机验收才改口径）
- 路线文档：`docs/PLAN-求职材料工作台.md`；范围与阶段：`docs/SCOPE-产品工作区.md`

## v1.5 数据结构与规则（改 PPT 先看这里）

| 位置 | 规则 |
|---|---|
| `src/deck/outline.js` | `deck.pages[]` 扁平数组，每页带 `type`（cover/toc/section/content/end）和 `section_title`；`sections` 只存节名，从页面推导；`normalizeDeck` 兼容旧的 `sections[].pages[]` |
| `src/export/pptx.js` | 按 type 出不同版式：封面居中大标题、目录无项目符号清单、章节页只有大标题、结尾页干净收尾 |
| `src/export/docx.js` | `DOCX_TEMPLATES` 三套（plain/compact/roomy），只改字体/字号/行距/页边距/页眉，不改内容；plain 必须与旧输出字节一致 |
| `public/runtime.js` | 按 `/api/health` 的 `bind`/`local_only` + `location.hostname` 出三套运行位置文案；**任何页面都不许写死「数据不出机器」** |
| 草稿与交接 | `localStorage['jdpreview:draft:*']` 存输入框；`sessionStorage['jdpreview:handoff']` 存跨页交接，**生成/分析成功后才删**，「清空」要连草稿一起清 |

## v1.4 外壳结构（改前端先看这里）

| 文件 | 职责 |
|---|---|
| `public/index.html` + `home.js` | 项目总览：三入口 + 最近材料（聚合 `/api/versions` 与 `/api/decks`）+ 数据与隐私 |
| `public/resume.html` | 简历页（原 index.html 内容迁过来）；`app.js` 逻辑未改 |
| `public/pdf.html` + `pdf.js` | PDF 导入取文字 → 核对 → 「送往简历 / PPT」 |
| `public/styles.css` | 浅色设计系统：`--bg:#f5f7fb` `--accent:#5367e8`，230px 侧栏；业务类名全部保留 |
| 跨页交接 | `sessionStorage['jdpreview:handoff'] = {to:'resume'\|'deck', text}`，接受方填完即删；深链 `?version=<id>` / `?deck=<id>` |

「只换皮不动业务」是这次的关键：`.panel/.chip/.sug/.tab/.diff-*/.deck-*` 全部保留，只改颜色和外壳，`app.js`（1200 行）一行没改。

## v1.3 结构（改代码前先看这几处）

| 文件 | 职责 |
|---|---|
| `src/engine/diff.js` | 版本差异：行级 LCS + `pairChanges`（配对成「变动」）+ `pairMoves`（排序表现为移动）+ `attributeChanges`/`attributeRemovals`（账目归因）。只读，不产文本 |
| `src/deck/outline.js` | 材料 → 大纲（`outlineFromMaterial`）、结构校验（`normalizeDeck`）、扁平化（`flattenPages`）、质检（`qualityCheck`） |
| `src/export/pptx.js` | 最小 OOXML：presentation + slideMaster + slideLayout + theme 四件套 + 每页 slide；两套模板、两种画幅 |
| `src/store.js` | `jds` / `resume_versions` / `decks` 三张表，后两张互不相干 |
| `public/deck.html` + `deck.js` | PPT 大纲编辑、页面预览、质检、保存、导出、打印 |
| `public/print.html` | `?doc=resume`（A4 纵向）/ `?doc=deck`（A4 横向讲义） |
| `scripts/verify-pptx.py` | 用 python-pptx / python-docx 独立复读导出文件 |
| `public/app.js` + `deck.js` | 两个工作流的页面脚本；v1.4 换皮时按「保留类名」原则一行未改 |

接口：`POST /api/compose`、`POST /api/export/docx`、`GET|POST /api/versions`、`GET /api/versions/:id(/docx|/diff)`、`DELETE /api/versions/:id`、`DELETE /api/jds/:id`、`POST /api/decks/outline`、`POST /api/decks/check`、`POST /api/decks/pptx`、`GET|POST /api/decks`、`GET|PUT|DELETE /api/decks/:id`、`GET /api/decks/:id/pptx`。

decisions 口径（改这块先读）：`term`/`order` **缺省=采纳**；`phrase` **缺省=不采纳**（删字比换词重，要逐条点）；非空 `overrides` 最高优先。优先级链：手改 > 句式采纳 > 术语/排序 > 默认。

## 简历引擎（v1.2 及以前，v1.3 未改动，仍然有效）

| 文件 | 职责 |
|---|---|
| `src/engine/rewrite.js` | 输出 `layout`（块/行，带稳定 id `L<原行号>`）+ `suggestions`（term/order/phrase 三类）+ `fact_ledger` |
| `src/engine/phrase.js` | v1.2 句式整理：`tidyLine()` 只删不增 + `isDeletionOnly()` 自动校验；规则全部带上下文锚点 |
| `src/engine/compose.js` | `composeFromLayout` / `rebuildLedger` / `applyDecisions`：按 decisions 重拼，拒绝=回原文，手改=记 manual 账，句式采纳=一行一条 phrase 账 |
| `src/export/zip.js` + `docx.js` | 自写 zip（deflate + 中央目录）+ 最小 OOXML（document/styles/rels/core） |
| `public/app.js` | decisions 状态机（term/order/phrase/overrides）、`recompose` 调 `/api/compose`、版本库面板、对比面板 |

## 坑（别再踩）

1. **工作区权限**：`D:\JDpreview` 曾因缺 WRITE_OWNER 导致任何 pwsh 命令都报 `SetNamedSecurityInfoW (Win32 5): grantWrite`。用 DSH 的 diagnose-windows-sandbox-acl 脚本修好后正常；报告留在 `C:\Users\PureA1m1ng\Desktop\JDpreview-acl-reports`。
2. **测试 runner**：沙箱里 `node --test test/` 会 spawn 子进程，stdio 管道被拒（EPERM）。用 `node test/all.js` 单进程导入。
3. **无头浏览器**：受限沙箱下 Chrome/Edge 起不来；本机 danger-full-access 下 `puppeteer-core` + msedge 可以跑（`tmp/ui-check.mjs`）。
4. **PowerShell 发中文**：`Invoke-WebRequest -Body` 默认编码会把中文变问号；改文件也别用 `Get-Content|Set-Content`（GBK 读写会把 UTF-8 中文糟蹋成乱码），用编辑工具或 node。
5. **改完引擎必须重启服务**：Node 不热重载；静态资源不用重启，`src/` 一定要。
6. **layout 行 id 用原简历行号**（`L13`），不是数组下标：重排后仍能定位回原文，闸门溯源靠它。
7. **拒绝 vs 手改的优先级（更正 2026-12-01）**：原写「拒绝时先清掉该行 override，否则手改文本会盖掉『拒绝』的语义」。实为服务端硬规则 **手改 > 采纳/拒绝 > 默认采纳**：两样同时提交时按用户文本走，且该行不再记任何 AI 账目（`compose.js` `rebuildLedger` 里非空 override 直接 `continue`）。前端在拒绝时清 override 仍然保留，但它不再是正确性的唯一保障。
8. **puppeteer 新版没有 `page.waitForTimeout`**，自己写 sleep；且 `window.print()` 在自动化里会阻塞协议调用（打印页测试要 stub 掉）。
9. **账目必须只记输出里真有的改动**：手改文本恰好等于原文时，旧代码会漏进术语分支，把该行术语改动记进账目 —— 稿子没变、账目却说改了。审查发现，已修（v1.1.1）。写这类分支时先用「输出用哪段文本」推一遍账目，别按 `if (改了吗)` 就地判断。
10. **一行只记一条账**：句式整理生效后，术语项不能再单列 —— 它的 `after` 在最终稿里找不到，闸门 V1（`gate.js:38` 要求 `rewritten.includes(after)`）会误判「无依据」并 BLOCK。合并规则写在 `rebuildLedger` 里，`supersedes` 记被吞并的术语 id。
11. **`phrase` 的默认语义与 term 相反**：term/order 缺省=采纳，phrase 缺省=不采纳。写 UI 或服务端新分支时别照抄 term 的判断，否则默认稿会变（v1.1 的「逐字节一致」用例会立刻挂）。
12. **规则顺序有依赖**：句式规则必须先删「主要」再删「我」—— 否则「我主要负责」因 lookahead 看不到「负责」而漏删。改 `phrase.js` 的 RULES 顺序要跑 `tmp/smoke-phrase.mjs`。
13. **PPTX 四件套缺一不可**：presentation + slideMaster + slideLayout + theme。少任何一件，PowerPoint/WPS 都会报「发现内容有问题」；每个 slide 还必须有 `ppt/slides/_rels/slideN.xml.rels` 指向 layout。另外 `[Content_Types].xml` 必须声明**每一个** part（有测试逐条查这个）。
14. **`1.` / `2.` 编号行是枚举项，不是分节标题**：早先按「编号 = 标题」判，结果「1. 落地页跳出率高 / 2. 客服响应慢」被拆成两个空节，内容全被 `if (!sec.items.length) continue` 丢掉（真实踩过，`deck-outline.test.js` 有回归）。现在阿拉伯数字编号一律当内容；中文序号「一、」仍当标题。
15. **diff 必须归一化标记前缀**：原文区块标题是「项目经历」，导出稿是「## 项目经历」，不剥 `## ` / `- ` 的话每个标题都会变成一处「变动」且对不上任何账目（假 orphan）。`bareLine()` 干这个。
16. **排序在文本 diff 里表现为「删一处 + 加一处」**：内容一样的行被搬动位置，LCS 只能表达成一删一加。`pairMoves()` 把文本相同的一删一加认成 move，否则会报「找不到账目的新增」（这不是 bug，是 diff 的表达能力问题，要在归因层补）。orphan 只在 add/change 里统计，move 不算。
17. **结构变了要重跑质检**：加删页/加节之后 `renderAll()` 必须 `scheduleCheck()`，否则面板还显示上一版的 PASS（真实踩过）。同理，质检要「只报不改」——`normalizeDeck` 不许压句，手写的长句只在质检里提示，不能被系统悄悄截断。
18. **改 UTF-8 源码别用 PowerShell 管道**：`Get-Content -Raw | -replace | Set-Content` 会按本机 ANSI 写回，中文直接变乱码且 `read` 工具报 `invalid UTF-8`（v1.3 期间真踩过一次，重写文件才恢复）。更阴的是 `Set-Content -Encoding UTF8` 还会给 `package.json` 加 BOM，`JSON.parse` 直接报 `Unexpected token '﻿'`。改源码只用 `edit` / `write` 工具。
19. **真实 PDF 会把汉字映射到康熙部首区**：某份真实简历里「重庆邮电大学」的「大」码位是 U+2F24（KANGXI RADICAL BIG），看着一样但和 U+5927 不是同一个字符，196 处，词库匹配全失配。导入后必须过 `normalizeImportedText()`（定向 NFKC + 4 条手写简体部首映射）。**不要用全量 NFKC**：它会把全角冒号改成半角，等于改用户原文。
20. **规范变了要同步改测试，别只改代码**：v1.5 把大纲从 `sections[].pages[]` 改成扁平 `pages[]`，13 条测试全挂。结构变动时先跑一遍 `node test/all.js` 看影响面，比逐个猜快得多。
21. **前端测试别用 JS 直接赋 `value`**：`el.value = 'x'` 不触发 `input` 事件，草稿逻辑测不出来，会得出「功能坏了」的错误结论。用 `page.type()` 走真实输入路径。
22. **服务端收参数要跑一遍端到端**：v1.5 前端传了 `pageTemplate`，服务端没接，界面选了「只要内容页」却一直出完整结构。单测覆盖了引擎、接口覆盖了形状，唯独漏了「前端传的字段服务端认不认」。
23. **python-pptx 能读 ≠ PowerPoint 能打开**：这是本项目最贵的一课。从 v1.3 到 v1.6，PPTX 导出一直「python-pptx 复读通过」，但 PowerPoint 打开报 0x80070570（文件损坏）。**验收 Office 文件必须用 Office 本体**（COM 自动化能跑），第三方库复读只能当 A 类结构检查，不能当 C 类真机验收。
24. **PPTX 骨架不要手写**：master / layout / contentTypes 这一层自己拼极易被 PowerPoint 判死，而且报错信息毫无指向性（只说「文件损坏」）。现在用 `scripts/build-pptx-base.mjs` 生成 `assets/pptx-base.pptx`，我们只注入 slide 和主题。想改骨架先跑这个脚本再真机验证。
25. **Office 默认主题的中文字体在 script="Hans"**：`<a:ea typeface=""/>` 是空串，真正生效的是 `<a:font script="Hans" typeface="宋体"/>`。只改 a:ea 没用（这次就踩了，导出全是宋体）。
26. **PowerShell 的 COM 输出会把中文换行搅乱**：逐行打印 slide 文本时中文多行会并到上一行，看起来像「这页没内容」。**验证内容要用 python-pptx 读 XML**，不要信 PowerShell 的文本输出。
27c. **「给了数据」和「让系统决定」要能区分**：样稿写了 `layout: two-col`，但 `layoutMode` 默认 auto，inferLayout 把空要点推成 bullet-list，显式版式被静默忽略（v1.9 QA 的 P1）。默认值应该是「给了明确意图就照做，没给才推断」。
27s. **「小圈子共用」不等于多用户**：三张表没有 user_id，加再多密码也做不到数据隔离。做产品定位时，「谁能用」和「数据是否隔离」是两件事，别混着说。
27p. **WPS 的 COM 会伪装成 Office**：`KWps/KWPP.Application` 的 `Name` 报 `Microsoft Word/PowerPoint`，只看 Name 会以为在测 Office —— **靠 `Path` 判断**（`D:\WPS\...\office6`）。另外 `Presentations.Open` 只吃单参数，传 Office 的四参数会让进程崩（0x800706BA）；WPS 文字的 Document 没有 `Visible` 属性。
27t. **必填参数是防漏改最有效的手段**：把 ownerId 做成必填后，`assertOwner` 立刻揪出 `src/recommend.js` 里一个连 grep 都容易漏的调用点。默认值会把「忘了传」变成「读写所有人数据」，必填则直接炸。
27r. **WAL 模式下 `cp` 主库等于备份了一个空库**：SQLite 开了 WAL，新数据先进 `-wal` 文件，主库可能还是旧的。实测主库 20KB / WAL 659KB，只复制主库 → 表都不存在，恢复时还不报错。**备份要用 `VACUUM INTO`**（scripts/backup.mjs 已实现并自检）。
27q. **PowerShell 脚本存 UTF-8 要带 BOM**：5.1 按 GBK 读无 BOM 文件会把中文字符串截断，报「字符串缺少终止符」。
27o. **校准数据的时间点**：同一个问题（N4 页数估算）我错了两次——先说 124pt≈1.5 页（实际 0.17 页），修完漏算后又用「修之前」的偏差加了个 1.46 系数。修后 blue 的 raw 已是 1.32 页本就该报 2 页，系数成了放大器，把 roomy/teal 推成假的 3 页。**拿旧地图找新路，越修越错**。
27n. **现象在 A 模块，根因可能在 B**：X3 我以为是词库缺「英语能力」，实测 `findCompetencies` 明明能命中——真正问题是 `LABEL_RE` 不认「工作要求」，那句根本没走到匹配。**顺着数据流走一遍再下结论**。
27m. **出审查包必须核对 `git diff --since..HEAD -- src public test` 非空**：我用错误的起点出包，把功能提交整个排除在外，还删掉了含正确 diff 的旧包，理由也写错了。**「包看起来完整」不等于「包里有源码」**。已给脚本加保护：新包源码 diff 章节少于旧包时不删旧包。
27l. **算错了就要认，尤其是数字**：我排期时说「漏算 124pt ≈ 1.5 页」，实际是 0.17 页，差 9 倍——照那个调系数会把本来正确的模板全推成多报。**任何「差多少」的判断都要拿页面实际高度除一遍再写**。
27k. **样例数据只会验证「顺利路径」**：产品经理 JD × 网络工程师简历这种跨行组合，样例里永远没有，所以「必须项全缺」那条判定链路从没被走过；测试里的 JD 也不会写「问题解决能力」这种软话。**真实数据的第一个价值是打穿顺利路径**。
27j. **「移除」的预期是删掉，不是解绑**：配图移除只解除引用、文件还留在盘上，等于用户以为删了其实没删。凡是「删除」操作，都要问一句「数据真的没了吗」。
27i. **「清干净」的承诺要覆盖所有数据形态**：加了 data/media 之后，一键清除必须跟着扩，否则用户以为清干净了、图还在盘上。**先扩数据层再做功能**，反过来就是隐私漏洞上线那天。
27h. **只断言「元素存在」是不够的**：预览元素全掉到画布外，我的 UI 检查却全绿，因为只查了数量和字号，没查坐标。**位置类功能必须断言 top/left 落在容器内**。
27g. **方法加错对象上不会报错，只在调用时炸**：store.clearAll 加到了内部 stmt 对象，而 store 对外返回的是另一个对象，接口 500 才发现。**往闭包里的对象加方法前，先确认它是出口那个对象**。
27f. **DOCX 排版问题结构断言看不出来**：v1.12.0 的 sidebar 我验证了「Word 能开 + 表格 2 列 + 左右归类正确」，但真机上姓名没变大字、左栏下方一片空白 —— 这些只有人眼看截图才发现。**DOCX/PPTX 的视觉验收必须有人眼或截图这一环，XML 断言替代不了**。
27e. **write 覆盖已有文件前必须先 read**：我把新写的测试命名成 `preview.test.js`，直接盖掉了已存在的 JD 预览测试（6 条），直到数字对不上才发现。命名冲突不报错，只会静默丢测试。
27d. **样稿不许用真实数据**：`build-template-samples.mjs` 之前读真实简历，生成的 6 份 DOCX 带着真实姓名/手机/邮箱进了仓库和审查包（v1.9 QA 的 P2）。生成示例的脚本必须内置虚构数据，并在生成后脚本校验一遍。
27b. **干净化函数不能乱用在数值上**：`cleanLine` 会剥掉行首编号，「4.1%」变成「1%」。metrics / steps 这类数值字段只做去空白和截断。
27x. **容器里 `HOST` 必须是 `0.0.0.0`**：按「只绑本机更安全」的直觉设成 `127.0.0.1`，Docker 端口映射会连不进来 —— 映射打的是容器 eth0，不是 loopback。对外安全靠宿主机的 `127.0.0.1:3080:3080`，不靠容器内绑定。
27w. **页面不能断言应用自己不掌握的事实**：部署后 UI 还在显示「服务没有鉴权、没有 HTTPS」。应用看不到反向代理有没有加鉴权，所以只能说「访问控制由反向代理负责，请确认已开启」，不能断言有或没有。**写错了往哪边错都是谎话。**
27v. **仓库是公开的，服务器 IP / 密码不能进 MEMORY 和 docs**：运维手册要放服务器本地，仓库里只留脱敏后的通用步骤。
27u. **`MEMORY.md` 的更新曾经静默失败**（更正 2026-12-06）：v1.13→v1.22 期间我多次声称「MEMORY 已更新」，实际 `.replace()` 的目标字符串不存在，全部静默无效，文件一直停在 v1.12.1。**改记忆文件后必须 grep 回读确认命中**，不能只看脚本没报错。
27t. **必填参数是防漏改最有效的手段**：把 `ownerId` 做成必填后，`assertOwner` 立刻揪出 `src/recommend.js` 的调用点 —— 它在 store 之外，只 grep `server.js` 会漏。默认值会把「忘了传」变成「读写所有人的数据」，必填则直接炸。
27s. **「小圈子共用」不等于多用户**：三张表没有 user_id 时，加再多密码也做不到数据隔离。「谁能用」和「数据是否隔离」是两件事。
27r. **WAL 模式下 `cp` 主库等于备份了一个空库**：新数据先进 `-wal`，主库可能还是旧的。实测主库 20KB / WAL 659KB，只复制主库 → 表都不存在，恢复时还不报错。备份要用 `VACUUM INTO`（`scripts/backup.mjs`）。
27q. **PowerShell 脚本存 UTF-8 要带 BOM**：5.1 按 GBK 读无 BOM 文件会把中文截断，报「字符串缺少终止符」。
27p. **WPS 的 COM 会伪装成 Office**：`KWps/KWPP.Application` 的 `Name` 报 `Microsoft Word/PowerPoint`，只看 Name 会以为在测 Office —— 靠 `Path` 判断。另：`Presentations.Open` 只吃单参数（四参数崩 0x800706BA），WPS 文字的 Document 没有 `Visible`。
27o. **校准数据的时间点**：同一个问题（页数估算）错了两次 —— 先说 124pt≈1.5 页（实际 0.17 页），修完漏算后又用「修之前」的偏差加 1.46 系数，把 roomy/teal 推成假的 3 页。
27n. **现象在 A 模块，根因可能在 B**：X3 以为是词库缺「英语能力」，实测 `findCompetencies` 明明能命中 —— 真问题是 `LABEL_RE` 不认「工作要求」，那句没走到匹配。顺着数据流走一遍再下结论。
27m. **出审查包必须核对源码 diff 非空**：曾用 `--since 9f2ed5f` 出包，把功能提交排除在外。出包前跑 `git diff <since>..HEAD -- src public test` 确认非空。
27a. **字号走两层换算会炸**：版式层传 EMU（44×12700）、渲染层又 ×100 → `sz="55880000"` 超出 OOXML 上限（400000），PowerPoint 直接判文件损坏。**约定：版式层只传 pt，渲染层负责 ×100**。`test/layout.test.js` 有专门断言盯着这个。
27. **用 node 生成 .ps1，不要用 bash heredoc**：heredoc 会把 PowerShell 的 {} 和 $ 弄坏（报「Try 语句缺少 Catch」）。写 ps1 用 `fs.writeFileSync` + 数组 join。
28. **别名不是越多越好，得有分级**：给「自动化测试」加别名「自动化」，真实简历里的「自动化学院奖学金」「自动化（本科）」直接被判成测试经历。现在别名分两级——`aliases` 出现即算，`weakAliases` 要求 ±24 字内出现语境词。**给一个宽泛的短词当别名之前，先想它会在哪些无关场景出现。**
29. **补别名必须做反向验证**：真实简历对齐度 71→100 看着很爽，但那可能只是「把所有分数都抬高」。必须同时跑「不相关简历 × 同一 JD」，对齐度还是 0 才算数。这条写进 `test/synonym.test.js` 了。
30. **改词库会连带改权重**：别名让某能力在 JD 里多命中一次，`mentions > 1` 就会 +1 权重，可能把 should 顶成 must。改完跑全量测试，别只看新用例。
31. **审查包的「接口变化」要对正则转义宽容**：`server.js` 的路由常写成 `/^\/api\/versions\/(\d+).../`，字面量过滤器 `/\/api\//` 一条都抓不到（`\/api\` 里没有 `/api/` 子串）。要写成 `/\\?\/api[\\/(]/` —— 注意字符类里反斜杠必须写 `\\`，写成 `[\/(]` 只匹配 `/` 和 `(`（这次连修两遍才对，两遍都记在 git log 里）。

## 发版纪律（用户 2026-12-01 定）

每次动版本号都要出审查包，交审查方（GPT）看过再推远端：

```bash
node test/all.js
npm run review -- --since <上版 tag/commit>
# → reviews/v<版本>-<短哈希>.md（>40KB 时另有 .compact.md）
```

包里所有段落都由 `scripts/review-bundle.mjs` 从 git + 测试实跑生成，不许写手写摘要冒充证据。审查意见回来后先落 commit，再改代码，再出一版新包。

## 决策记录

- 2026-11-04：用户选 B 方案（方案包 + 可运行 Web MVP）。执行排到 18:00 时间窗。
- 2026-11-04：否掉"全量同义词替换"，只保留 14 对语义等价词，避免替换改变事实。
- 2026-11-04：LLM 接入留到 v0.2；MVP 的差异点是"可验证"，不是"写得好看"。
- 2026-11-30：MVP 先不接 LLM（纯规则补完闭环）；简历源格式选「DOCX 可编辑 + 浏览器打印出 PDF」，不引 puppeteer 做服务端渲染。
- 2026-11-30：版本存 decisions 而不是只存文本——回滚靠重拼，结果可复现。
- 2026-12-01：审查提出「手改回原文 + 采纳术语」账目不一致，确认是后端边界，不是 UI 必现。定性为 bug 而非取舍：账目是闸门的输入，账目说谎等于闸门审的东西本身是假的。
- 2026-12-01：reject 与 override 同时提交时选「手改优先」，不选「reject 优先」。理由：reject 是否掉 AI 建议，override 是用户自己敲的字；按 reject 走会静默丢掉人写的文本。该优先级写进服务端与 README，不再依赖前端清状态。
- 2026-12-01：**PPT 首期不做 PPTX 导入**。理由：任意 PPTX 保真编辑要版式解析 + 形状树重建，短期做不到；先承诺「只从材料生成新演示」，口径干净。将来若做，只承诺「文字可读、可改、结构大致保留」。
- 2026-12-01：PPT 大纲宁可报错也不生成。`outlineFromMaterial` 空材料直接 422，理由和简历闸门同源——宁可少做，不许编。截断只发生在自动抽取那一步，手写的句子原样保留（只提示太长）。
- 2026-12-01：PDF 导出继续走浏览器打印，不引服务端排版引擎。取舍写在 `docs/SCOPE-产品工作区.md` 第六节：分页/字形的不确定性摆到界面上说清，而不是假装「点一下就和预览一样」。
- 2026-12-01：PPT 与简历的数据表彻底分开（`decks` / `resume_versions`），跨流只通过导航层。理由：两条流的事实约束不同（一个是闸门 V1–V5，一个是「只从材料抽取」），共用存储会让约束互相污染。
- 2026-12-01：**采纳评审的 UI 原型**（浅色 + 左侧栏 + 四页面）。做法是「只换皮不动业务」：`styles.css` 整体重写成浅色设计系统，业务类名一个没改，所以 `app.js` / `deck.js` 不用动。理由：1200 行前端状态机为了换皮去改名，风险远大于收益。
- 2026-12-01：首页从简历页改成项目总览，简历搬到 `/resume.html`。理由：四个工作区并列时，把其中一个当首页会让人以为其它三个是附属功能。
- 2026-12-01：**不做「大纲确认后才生成页面」**。原型里有这道门槛，但当前没有 LLM 生成环节，页面就是大纲的即时渲染，加确认步骤是假动作。等真接了生成服务再补。
- 2026-12-01：**PDF 页不列「历史导出文件」**。浏览器不给网页枚举本地目录的权限，页面上直接写明这是能力边界，而不是摆一个假列表。
- 2026-12-01：**不做「项目」聚合实体**。总览只是把两张表并排展示，跨材料引用等真需要时再建，避免现在就引入一层空壳模型。

## 发布状态（2026-12-06）

- **v1.23.0**，278 用例全绿，本地 = 远端。
- v1.13 → v1.23 共 11 个版本，两条主线：**接模型**（v1.21）和**按公网标准加固**（v1.22.x）。
- 真机：13 个导出文件在 Office 全过；**WPS 也验过**（6 PPTX + 7 DOCX + 带图 + PDF）。
- 审查包在 `reviews/`。

## 交接摘要（2026-12-06）

**停在哪**：功能做完了，等域名备案后部署。**第 2 步（多用户接 ownerId 来源）已决定推迟** —— 没部署就无法验证，单人部署时也不生效。

**下一步（按顺序）**：
1. 备案下来 → 按 `docs/DEPLOY-部署与鉴权.md` 部署（Nginx + Basic Auth + HTTPS；Caddy 只在验证过 `header_up` 传头后才用）
2. 部署后跑一次 curl 确认 `X-Remote-User` 通不通（文档第 0 步）
3. **真实场景用一轮**（正常投递，不是跨行极端案例）—— 进度表最后一条验证缺口
4. 真有第二个人要用，再做第 2 步

**别踩的**：备份用 `scripts/backup.mjs` 不是 `cp`；服务只绑 `127.0.0.1`，公网入口交给反代；`data/llm.json` 是明文 API Key，别再 cat 出来。
