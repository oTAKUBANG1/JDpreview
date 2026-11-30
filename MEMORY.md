# MEMORY

## 项目：简历 × JD 对齐 Agent（D:\JDpreview）

**当前状态（2026-12-01）**：v1.2.0。v1.1 的「逐条采纳 + 版本库 + DOCX/PDF」之上加了「句式整理」（只删不增、默认不采纳），110 用例全绿，Edge 真浏览器走查通过。

- 启动：`node src/server.js` → http://127.0.0.1:3080（`PORT` 可改）
- 测试：`node test/all.js`（不要用 `node --test test/`，见坑 2）
- 规格源文件：`C:\Users\PureA1m1ng\Desktop\AI\简历JD对齐Agent-全套Prompt.md`
- 产品边界：改写只做「重排 + 白名单术语对齐 + 只删不增的句式整理」，不自由重写；事实一致率一票否决；**用户手改同样过闸门**
- 下一步：T6 版本差异对比 → T7 DOCX 模板层 → T8 富结构导入 → T9 同义匹配 → P2（求职信/PPTX）
- 路线文档：`docs/PLAN-求职材料工作台.md`（差距表 10 行 + P0 T1–T4 ✅ + P1 T5 ✅ / T6–T9 + P2，每项带验收标准）。下一轮从 T6 起。

## v1.2 结构（改代码前先看这几处）

| 文件 | 职责 |
|---|---|
| `src/engine/rewrite.js` | 输出 `layout`（块/行，带稳定 id `L<原行号>`）+ `suggestions`（term/order 两类）+ `fact_ledger` |
| `src/engine/phrase.js` | v1.2 句式整理：`tidyLine()` 只删不增 + `isDeletionOnly()` 自动校验；规则全部带上下文锚点 |
| `src/engine/compose.js` | `composeFromLayout` / `rebuildLedger` / `applyDecisions`：按 decisions 重拼，拒绝=回原文，手改=记 manual 账，句式采纳=一行一条 phrase 账 |
| `src/store.js` | `jds` 表 + `resume_versions` 表（存 resume_text/rewritten_text/decisions/gate/ledger） |
| `src/export/zip.js` + `docx.js` | 自写 zip（deflate + 中央目录）+ 最小 OOXML（document/styles/rels/core） |
| `public/print.html` | A4 打印版式，`@page` + `break-inside: avoid`，浏览器另存 PDF |
| `public/app.js` | decisions 状态机（term/order/overrides）、`recompose` 调 `/api/compose`、版本库面板 |

接口：`POST /api/compose`、`POST /api/export/docx`、`GET|POST /api/versions`、`GET /api/versions/:id`、`GET /api/versions/:id/docx`、`DELETE /api/versions/:id`、`DELETE /api/jds/:id`。

decisions 口径（改这块先读）：`term`/`order` **缺省=采纳**；`phrase` **缺省=不采纳**（删字比换词重，要逐条点）；非空 `overrides` 最高优先。优先级链：手改 > 句式采纳 > 术语/排序 > 默认。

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
