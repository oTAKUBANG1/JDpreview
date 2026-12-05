# 复核审查意见 · JDpreview v1.13.0

> 审查角色：外部复核（只读）。**本次未修改任何代码与核心文件**，以下方案均待人工确认后再执行。
> 复核时间：2026-12-04 · 基线：`master` @ `af1aa3c`（v1.13.0 审查包）

---

## 一、复核范围与方法

| 项 | 内容 |
|---|---|
| 版本核对 | `git log` / `git status` / `git branch -vv`：本地与 `origin/master` 一致，仅两份 `WORKBENCH-*` 文档未跟踪 |
| 基线复跑 | `node test/all.js` → **210 通过 / 0 失败**（与审查包声明一致，可信） |
| 代码走查 | `src/`（server / store / fetcher / engine / export / deck 版式）、`public/`（deck.js / print.html / app.js 转义）、`test/` |
| 实证手段 | 编写临时只读脚本，在**不改仓库文件**的前提下调用真实模块，复现下列问题（脚本位于系统临时目录，不在项目内） |
| 未做 | 未启动服务做真浏览器截图验收；未在 PowerPoint / Word 中打开新导出的文件 |

**结论一句话**：服务端与规则引擎质量稳定，210 用例可信；但**前端两条链路（网页预览、PPT 讲义打印）自 v1.11 / v1.5 起已实质失效**，而测试与审查包都没覆盖到，原因是测试只断言「接口返回的结构」，不断言「页面真的画出来了」。

---

## 二、问题清单

### P0-1 网页预览所有元素位置错乱（很可能整页空白）

**位置**：`public/deck.js:257`

```js
const geo = `left:${Math.round(b.x * scale)}px;top:${Math.round(b.top ?? b.y) }px;`
  .replace(/top:d+px;/, `top:${Math.round(b.y * scale)}px;`);
```

**问题**：用于「把未缩放的 y 换成缩放后 y」的正则写成了 `/top:d+px;/`。`d+` 是字符 `d` 重复，不是数字，因此**永远匹配不上**，`replace` 是空操作。

**实证**（实际运行该表达式，`scale≈0.000982`，`y=1371600`）：

```
实际输出: left:673px;top:1371600px;
应有输出: left:673px;top:1347px;
正则 /top:d+px;/ 能否匹配 "top:1347px;": false
```

**影响**：`x` 做了缩放、`y` 没有。EMU 数量级是百万级，元素 `top` 会被推到画布下方极远处；而 `.pv-slide` 带 `overflow:hidden`（`styles.css:747`），结果是**元素被裁掉，预览只剩背景色**。表格页同时叠加 P1-3，问题更明显。正确写法应是 `top:${Math.round(b.y * scale)}px;`，无需 `replace`。

**为何没被测出**：`test/render-consistency.test.js` 只比对「`/api/decks/render` 返回的 shape 数与 `renderPage` 一致」，属服务端结构断言；`shapeHtml` 这段 DOM 拼接**无任何测试覆盖**（`scripts/browser-verify.mjs` 只截简历页的 `#previewBody`）。

**建议方案（待确认）**：
1. 直接算缩放后的 y，删掉 `replace`（最小改动，1 行）；
2. 补一条前端测试：将 `shapeHtml` 抽成可导出的纯函数，断言 `top ≈ y*scale`、且不含原始 EMU 量级数字；
3. 人工用真浏览器打开 `/deck.html`，截图确认一页预览正常后再发版。

---

### P0-2 PPT「打印 / PDF」始终显示「这份演示没有页面」

**位置**：`public/print.html:106`

```js
for (const sec of deck.sections ?? []) for (const page of sec.pages ?? []) pages.push(page);
```

**问题**：v1.5 起大纲结构从 `sections[].pages[]` 改成扁平 `pages[]`（`MEMORY.md` 坑 20 有记录），`print.html` 是 v1.3 的代码（`git log` 显示该文件最后一次改动是 `788e0c8`），**迁移时漏改**。现在 `deck.sections` 只剩 `[{id,title}]`，`sec.pages` 恒为 `undefined`。

**实证**（真实调用 `normalizeDeck` 后复刻该取页逻辑）：

```
deck.pages 条数 = 2
deck.sections = []
打印页实际拿到的页数 = 0
打印页是否会显示「这份演示没有页面」= true
```

**影响**：README「导出」表格与 `help.html` 都对用户承诺「PPT → A4 横向讲义 PDF」。点击后会走到 `print.html:116` 的空态分支，功能事实不可用。走 `sessionStorage` 直传和走 `?id=` 拉取两条路径都经过同一 `renderDeck`，**两条都坏**。

**建议方案（待确认）**：`renderDeck` 改为读 `deck.pages ?? []`（与 `flattenPages` 口径一致）；同时补一条断言「给定含 2 页的大纲，打印页能产出 2 个 `<section>`」。

---

### P1-3 「表格」版式在界面上是死选项，选了会静默退回要点列表

**位置**：`public/deck.js:106`（下拉里有 `table`）、`src/deck/layouts/table.js:24`、`src/deck/outline.js:315`

**问题**：编辑界面只能改 `page.title` 和 `page.bullets`（`deck.js` 里搜不到 `table` / `columns` / `metrics` / `steps` 任何写入点，仅第 106 行有下拉项）。而表格数据来自 `page.table.{headers,rows}`，界面**没有任何入口**能填。

**实证**（模拟「只填标题+要点，再手选表格」）：

```
选「table」→ 实际版式=bullet-list / 屏上文字=["一页内容","要点一…","要点二…"] / 质检=PASS
```

**影响**：用户按 v1.13.0 的 Release 说明选了「表格」，得到的是要点页，**且无任何提示**。同类问题也出现在 `timeline` / `big-number`（手选后因无 `metrics`/`steps` 数据退回 `bullet-list`）。这与项目一贯的「不静默、宁可报错」原则相悖。

**建议方案（待确认，二选一）**：
- **A（小改，推荐）**：手选版式后，若渲染实际退回，在页卡片上显示一行提示（如「当前内容没有表格数据，已按要点页显示」），并在质检里出一条 `warn`；
- **B（大改）**：给 `table` 做最简单的编辑入口（一个多行文本框，按 `|` 或 Tab 分行分列解析），`metrics`/`steps` 同理。属于新功能，建议单独立项。

> 备查：`normalizeDeck` 已保证 `columns` 能从自动抽取得到，所以 `two-col` 可用；`quote` 见 P1-4。

### P1-4 「引用」版式会静默丢弃该页全部要点

**位置**：`src/deck/layouts/quote.js:14-15`

```js
const q = page.quote ?? {};
const body = String(q.text ?? page.title ?? '').trim();
```

**问题**：该版式只读 `quote.text`，退回时用 `page.title` 顶替；**`page.bullets` 完全不参与渲染**。用户手选「引用」后，原有的几条要点在预览和 PPTX 里一起消失。

**实证**：

```
选「quote」→ 屏上文字=["「一页内容」"]   ← 两条要点消失
质检=PASS                              ← 未报警
```

**影响**：内容静默丢失，且质检给 PASS，用户很可能直接把文件发出去。

**建议方案（待确认）**：手选 `quote` 且存在 `bullets` 时，在质检中出 `warn`（「引用页不显示要点，N 条内容不会出现在页面上」）；或渲染时把首条要点作为引文、其余保留在备注位。**不建议**静默删除。

### P1-5 预览完全不支持表格（修好 P0-1 后表格页仍是空白）

**位置**：`public/deck.js:255-278`

**问题**：`shapeHtml` 只处理 `rect` 和「默认当 text」两种分支，没有 `table` 分支。表格 shape 没有 `paragraphs`，于是渲染成一个**空文本框**。

**实证**（复刻 `shapeHtml` 渲染真实表格页）：

```
text  → <div class="pv-text" style="...">十二行</div>
table → <div class="pv-text" style="left:54px;top:1475740px;width:852px;height:381px;"></div>   ← 空
```

**影响**：v1.13.0 的核心新特性（表格）在「网页预览与导出同源」这条承诺上不成立。

**建议方案（待确认）**：`shapeHtml` 增加 `table` 分支，按 `widths` / `rowH` 画 CSS 表格（视觉近似即可，口径仍以 PPTX 为准）。

### P1-6 表头首列为空时，表头与数据错位一列

**位置**：`src/deck/outline.js:318-321`

```js
headers: (Array.isArray(tableRaw.headers) ? tableRaw.headers : [])
  .map((h) => plain(h, 20))
  .filter(Boolean)      // ← 把空表头删掉，后续列整体左移
  .slice(0, 6),
```

**问题**：`filter(Boolean)` 会删除空字符串表头。表格左上角留空是常见排版（例如「指标 / 方案A / 方案B」里第一格常空），删掉后表头少一格，`table.js:44` 的列宽按 `cols` 算，表头格与数据格**对不齐**。

**实证**：

```
输入 headers = ["", "成本", "周期"]
清洗后 headers = ["成本","周期"]
渲染：表头格数 = 2 / 数据格数 = 3 → 列错位 = true
```

**影响**：数据被错误归到相邻列，属「内容正确性」问题，比版式问题严重。

**建议方案（待确认）**：只 `trim`，不 `filter(Boolean)`；空表头保留为空格占位（`filter` 的作用是「全空就不画表头」，可改为判断 `headers.some(h => h)`）。

### P2-7 表格页质检误报「这一页没有要点」

**位置**：`src/deck/outline.js:418`

**实证**：`表格页质检 = REVIEW ["page_bullets_empty"]`。表格页本来就用 `table` 数据而非 `bullets`，属规则口径未同步新版式。

**建议**：`qualityCheck` 对 `table`/`quote`/`big-number`/`timeline` 页改用「对应数据是否存在」判断空页。

### P2-8 文档状态滞后

- `docs/PROJECT_STATUS.md:115` 「版本状态」一节仍写 v1.2.0，与文件头 v1.13.0 不一致；
- `MEMORY.md:5` 当前状态停在 v1.12.1，未记 v1.12.2 / v1.13.0；
- `docs/PROJECT_STATUS.md:105` 关键指标仍写「测试 102/102」，实际 210。

不影响运行，但会误导下一位接手人。

---

## 三、值得肯定的部分（不必改）

- `src/engine/compose.js` 的优先级链（手改 > 句式 > 术语/排序 > 默认）与账目合并逻辑写得严谨，`supersedes` 那处注释解释了为什么不能单列条款，是踩过坑后的正确写法；
- `src/engine/gate.js` V1–V5 用原简历当唯一裁判、`fact_consistency` 一票否决的设计，与「不编造」的产品承诺一致；
- `src/fetcher.js` 的 SSRF 防护经实测：逐跳校验、私网/回环/链路本地/CGNAT 全覆盖、DNS 解析后再校验，重定向也复查；
- `serveStatic` 路径校验实测安全：`/../package.json`、`..%2f`、`..%5c`、`%2e%2e`、`..\` 全部 404，无目录穿越；
- `store.js` 的 PII 打码（手机/邮箱/微信/证件号）在入库前执行，只存 JD 不存简历的口径与文档一致。

---

## 四、测试体系的结构性盲区（比单个 bug 更值得处理）

210 用例全绿，但上面 6 个问题一个都没拦住，原因是三类测试缺失：

| 盲区 | 现有做法 | 后果 |
|---|---|---|
| 前端 DOM 无断言 | 只测 `/api/decks/render` 返回结构 | `shapeHtml` 的坐标算错、表格不画，全绿 |
| 静态页无断言 | `print.html` 无任何测试 | 结构迁移漏改，全绿 |
| 版式「手选后实际用了哪个」无断言 | `layout.test.js` 测了「缺数据退回」的**返回值** | 退回这件事在 UI 上无提示，用户体验层面无覆盖 |

**建议（待确认，优先级最高的一条）**：把 `shapeHtml` 从 `deck.js` 抽到一个可 `import` 的模块（如 `public/render-dom.js`），用纯字符串断言即可覆盖，不必引入浏览器。`print.html` 同理，把取页逻辑抽成 `pickPages(deck)` 单测。

---

## 五、未验证事项（不做任何「已通过」的暗示）

以下均**未**由本次复核确认，发版前建议补：

1. 预览修复后，真浏览器（Edge/Chrome）中的实际观感——本次只有静态推断 + 数值复现，`overflow:hidden` 的最终表现需截图确认；
2. 修复后导出的 `.pptx` 在 **PowerPoint 本体**中的打开与版式观感（本项目最贵的一课：python-pptx 能读 ≠ PowerPoint 能开）；
3. `sidebar` DOCX 的视觉排版（`CHANGELOG` v1.12.0 已自认只有 B 类证据）；
4. 表格 12 行 × 6 列的极值组合在真机上的行高观感。本次只验证了「行高合计 = 框高，不溢出」（16:9 / 4:3 各测 3/8/12 行，均 `溢出=false`），但**单元格内文字换行后实际行高会撑高**，估算层未覆盖表格；
5. 服务在 `HOST=0.0.0.0` 下的实际暴露面（无鉴权，代码里有告警文案，但未跑）。

---

## 六、建议的下一步（按性价比排序，均需你点头）

| 顺序 | 事项 | 预估改动 | 理由 |
|---|---|---|---|
| 1 | 修 P0-1 预览坐标（1 行） | 极小 | 当前预览实质不可用，属回归 |
| 2 | 修 P0-2 打印页取页（1 行） | 极小 | 对外承诺的功能事实失效 |
| 3 | 抽 `shapeHtml` / `pickPages` 并补纯字符串测试 | 小 | 堵住本次 6 个问题的共同根因 |
| 4 | 修 P1-6 表头空串错位 | 小 | 属数据正确性 |
| 5 | P1-3/1-4/1-5 的提示与预览支持 | 中 | 体验一致性；建议与 3 一起做 |
| 6 | P2-7 质检口径 + P2-8 文档同步 | 小 | 收尾 |

> 建议按项目既有纪律走：先出 commit 记录审查意见 → 再改代码 → `node test/all.js` → `npm run review` 出新审查包 → 交你复核 → 你同意后才 `git push`。

---

## 七、声明

- 本次**未修改**任何源码、测试、配置或数据文件；仅在系统临时目录写入 6 个一次性核查脚本（`check-top / check-table / check-print / check-layouts / check-header / check-rowh`），未进入项目目录。
- 未启动长驻服务，未写入 `data/jdpool.sqlite`。
- 上述「实证」均为在只读前提下调用真实模块的输出原文，未做改写。