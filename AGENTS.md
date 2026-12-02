# AGENTS.md — 接手必读

网格交易台账：本地优先（IndexedDB，无后端），React + Dexie + SheetJS + animal-island-ui。
规则来源是用户的 Excel 台账口径（62 行基准数据钉死在测试里），改口径前先读本文「关键口径」。
**上手与逐类讲解看 `docs/使用手册.md`；明细/批次/订单的类型体系速查看 `docs/detail-kinds.md`；「一笔数量拆多次何时算完成」的唯一权威文档是 `docs/交易生命周期与完成口径.md`（普通买单 / 回本链 / 底仓做T 三类的状态机、完成判据、代码锚点、数字算例与改动检查清单）——理解数据先读这三篇，本文是公式与决策记录。**

## 工程原则（2026-11-24）：可维护性 · 解耦性 · 可复用性

改动要同时兼顾这三项，不为省事牺牲其中任何一项：

- **可维护性**：业务口径单源，只写在 `domain/*`（纯函数、无 IO、无 React）并配单测；改口径先改 domain 与基准测试（`io/baseline.spec.ts` 是红线），决策与例外记录进本文对应小节，不散落成代码注释里的孤证。
- **解耦性**：数据流单向——io 解析 → `store/useApp.tsx`（唯一写库层）→ 纯派生 Ledger → pages 只消费。pages 禁止绕过 store 写库、禁止手改派生对象；展示组件不直接碰 Dexie；`domain/*` 不依赖 React 与 IO。**分层已落成 ESLint 门禁**（`eslint.config.js` 的 `no-restricted-imports`）：domain 非 spec 文件禁 import react / store / ui / components / pages / io / xlsx / dexie，pages 与 components 禁直接 import `store/db` 或 `dexie`——违规在 `npm run lint` 与 CI 直接报错，不是口头约定。
- **可复用性**：跨页面/跨弹层的能力先抽到 `ui/*`（`scrollHold`、`Select`、`DateField`、`transitions`、`bookingDraft` 等）再复用；同一口径（金额分、回补覆盖、挂单排序等）只实现一次、多入口共用同一函数，禁止复制粘贴改出两套口径。
- 三者冲突时优先保「口径单源 + 解耦」；抽象只在出现第二个真实使用方时才抽，不为假想复用提前造轮子。

## 当前优化口径（2026-10-28，优先于历史描述）
- 修复 PWA「导入备份没有反应」：恢复改稳健文件读取 + 快照失败不阻断（2026-12-02，V9.87，用户口径「pwa项目目前下载备份没问题，但是导入没有反应，修复」）：根因是「从 JSON 恢复」的 onChange 用的是 `f.text()`，**个别手机 WebView / 旧版 iOS Safari / 微信内置浏览器没有 `File.prototype.text()`（也没有 `arrayBuffer()`）**，调用即同步抛 `TypeError`，又被 `void …then()` 吞掉，界面就「点了选文件毫无反应」（下载走 Blob，不受影响，所以「下载正常、导入没反应」）。修法：新增 `src/ui/readFile.ts` 的 `readFileAsText(file)` / `readFileAsArrayBuffer(file)`——优先用原生方法，缺失或同步抛错时退回 `FileReader`（readAsText / readAsArrayBuffer），读失败 reject 到调用方 catch。`ManageBackup.tsx` 的恢复流程整体改成 `void (async () => { … })()`：① 读取单独 try/catch，失败弹「读取备份文件失败」而不是静默；② 恢复前的 S4 快照导出单独 try/catch，**快照导出失败不再阻断恢复**（否则用户永远恢复不了），仅提示「当前数据已被备份覆盖」；③ `restoreBackup` 失败才弹「恢复失败（当前数据未动）」。完整台账 Excel 恢复的 `file.arrayBuffer()` 也换 `readFileAsArrayBuffer`。纯 IO 兜底、不改任何账务口径与备份结构。回归：`e2e/smoke.mjs`（493 PASS）、`e2e/importValidation.mjs`（34 checks PASS，含 xlsx/csv 往返恢复校验）、`e2e/accounting.mjs`；探针实测「导入 62 → 清空 0 → 删掉 `File.prototype.text` 后仍恢复回 62 且弹『备份已恢复』」（修复前该场景静默失败）。
- 昨收改用不限流报价接口 + 当天缓存 + 时段口径，买卖推荐按昨收涨跌停区间（2026-12-02，V9.86，用户口径：「昨收价应该通过不限流的api并且做出缓存，当天只运行一次，日内不再更新…开盘时间取昨日收盘价，已收盘则按收盘价」「推荐买单和卖单应该根据昨收价的涨跌停范围，推荐今日可以实现的挂单」）：① 数据源改为轻量报价 `https://push2.eastmoney.com/api/qt/stock/get?secid=<secid>&fields=f43,f57,f58,f60,f86,f107,f292`（f43 现价分、f60 昨收分、f86 报价时间、f292 小数位；ACAO 反射任意 Origin，浏览器可直连；原日K `push2his.../kline/get` 现从本机 fetch failed 作废）。② 纯口径全在 `src/domain/prevClose.ts`：`parseQuote`（坏值 null 不抛）、`QuoteSnapshot`、`pickCloseFromQuote(quote, now)`——**报价日==今天 且 now('HH:MM')<'15:00'（含盘前集合竞价/盘中/午休）→ 用 f60(昨收)，date=previousTradingDate(今天)；否则（已收盘/非交易日）→ 用 f43(最新价=最近收盘)，date=报价日**；盘中缺 f60 返回 null，绝不用现价冒充昨收；`previousTradingDate`/`localIsoDate` 跳周末。③ 抓取在 `src/ui/stockQuote.ts`：`fetchPreviousClose(stock, now, {force})`，localStorage 缓存 key `grid-trading:prev-close-cache-v1` 按 secid 记 `{fetchedOn,date,closeCents}`，**同一本地日期命中直接返回、不再联网（当天只运行一次）**，`force` 绕过（供「自动获取昨收」按钮）；`navigator.webdriver===true`（e2e 无头）直接 return null，保证测试确定性与不访问真实行情。④ `src/pages/OrdersPage.tsx` 的 `applyAutoClose` 改为**取到即确认**（除手工值跳过外，直接写 `closes`+`closeDates`+`confirmedCents` → `computedRange` 生效，买卖推荐即按昨收涨跌停区间分拣；不再有 prefill-only/enroll 分支）。⑤ 存储只在 localStorage 会话，备份 schemaVersion 不变。回归：`prevClose.spec.ts`（24 tests）、`e2e/smoke.mjs`（493 PASS）、`e2e/buyRecommendations.mjs`（22 PASS）。实测柳工 14:37 → 取 f60=782 昨收、date 2026-12-01、缓存命中 0ms、force 重取；导入后挂单页自动确认 7.82、区间 7.04~7.70。
- 明细按「分支类型」配色 + 完成态 + 「第 N 次卖出」（2026-12-02，V9.85，用户口径：一眼分清常规买单待卖/先卖后买/回本链是否完成，且常规卖与回本链显示「当前价格将要第 N 次卖出」）：纯派生 `src/domain/tradeKind.ts`（`TradeKind='normal'|'sellFirst'|'chain'|'baseT'|'simpleT'`；`resolveTradeKind` 互斥优先级 baseT>simpleT>chain>sellFirst>normal；`sellCountsByLot` 键 lotId、排除 `hedgedFromSellRow` 的挂钩合成卖出；`sellOrdinalsByRow` 按 soldAt 升序空日期最前、同日行号，键 sourceRow→{n,total}），单测 `src/domain/tradeKind.spec.ts`。`TradeItem` 新增 props `kind/done/statusText/ordinalText`，Card 打 `data-kind`/`data-done`，行首 `.kind-chip` 类型徽标 + `.tag-row` 里 `status-chip`（完成绿/未完成橙）+ `ordinal-chip`（`data-testid="sell-ordinal"`）。`TradesPage` 每行按 anchorChain/memberChain/baseT/simpleT/sellFirst 判定 kind，完成态取 `baseTDoneOf`/`chain.done`/`rebuyStatus!=='pending'`/`!holding`；次数：常规持仓批次显示「第 c+1 次卖出」（c=已真实卖出数），回本链价位槽显示「下次第 cycles+1 次卖出」；页顶加 `<details data-testid="kind-legend">` 颜色图例。配色（`styles.css`）：常规蓝 `#2f6fd6`/先卖后买橙 `#c45905`/回本链紫 `#7c4dff`/底仓做T青 `#0f9aa6`/单纯做T灰蓝 `#5b7a99`；`.trade-item[data-done='1']{opacity:.62}`。不影响任何账务/派生（纯展示，价格树 hover 不传 kind 仍回退旧红/蓝边框）。回归：`tradeKind.spec.ts`、`e2e/smoke.mjs`。
- 挂单页区块顺序改为「应该卖出 → 应该买入 → 锦上添花」（2026-12-02，V9.84，用户口径：「将锦上添花移至最下面，将应该卖出放在最上面，下面是应该买入」）：`src/pages/OrdersPage.tsx` 渲染把 `[data-testid="should-sell-card"]` 提到 `[data-testid="must-buy-card"]` 之前、`[data-testid="bonus-card"]` 保留最后；`copyList()`（复制清单）与 `exportCsv()`（挂单 CSV）顺序同步改为 应该卖出 → 应该买入 → 锦上添花（取代 V9.80 的 买入→卖出→锦上添花）。回归：`e2e/smoke.mjs`（三组标题、锦上添花在应该卖出下方、挂单页无 split-open 均 PASS 493）。
- 回补成交逐笔可编辑/删除与明细可读性（2026-12-02，V9.83，用户口径）：① 先卖后买「记成交」记下的每一笔回补成交（RebuyExecution）都能在挂单页台账（`[data-testid="rebuy-exec-list"]`，每行 `data-exec-id`）与明细抽屉「关联成交」里逐笔「编辑」「删除」——点开 `src/components/RebuyExecModal.tsx`（改股数/回补价/日期→`editRebuy` 原地改；删除两段确认→`removeRebuy` 回滚单据）；删除后待回补按剩余重算（卖 400 买 200 删掉这 200 → 又需买 400），编辑/删除后都按新价重算（走既有 `editRebuy`/`removeRebuy`，`domain/ledger.ts` 的 `o.remainingQty = max(0, baseQty + rewardQty - execQty)` 天然恢复，无需改派生）。行内「删除」直接以确认态打开弹窗（`startDelete`）。② 明细行 `.trade-item .path`（「具体做了什么」）改 `font-weight:600;color:#1a1a1a` 正黑加粗。③ 底仓做T已完成回补的行加 `.trade-item.base-t-done-row{opacity:.7;border-left:2px solid var(--down,#2f8f5b)}`（`TradeItem` 按 `baseTDone` 打类）。④ 挂单页隐藏「拆分」按钮（原 `data-action="split-open"` 两处与 `SplitModal` 入口删除），拆分只在明细抽屉编辑弹窗内。回归：`e2e/smoke.mjs`（挂单页无 split-open；[8] 同价合并/[8.5] 记成交撤销仍 PASS）、`e2e/baseTChildren.mjs`；临时探针实测卖 400+回补 200 → 改价生效 → 删除后待回补恢复 全绿。

- 自动获取前一交易日收盘价（昨收）V9.82（2026-11-28）：挂单页「昨收」按公开 API（东方财富日K）自动填充，**取严格早于今天的最后一个交易日收盘**（fqt=1 前复权，盘中不管、不取当日实时/盘中价）。只预填文本、不自动写 `confirmedCents`（首次见到的股票需点「确认」）；`ordersSession.closeDates` 记录自动来源交易日，跨日「在册」股自动确认免点击，手工值（onChange / onClear / ManageMoney.saveYesterday 删除 closeDates）不被覆盖；输入框旁「自动获取昨收」按钮（`data-action="auto-close"`）强制刷新并入册并确认。无代码的股票（自定义 T/U）不发网络请求。口径全在 `src/domain/prevClose.ts` 纯函数（`pickPreviousTradingClose` / `parseKlineCloses` / `deriveSecid`）+ 单测 `src/domain/prevClose.spec.ts`；抓取在 `src/ui/stockQuote.ts`（secid 优先 stock.code → 名称中 6 位数字 → 估值快照 name→code，AbortController 12s 超时）；`DEFAULT_STOCKS` 四只补 code。存储只在 localStorage 会话加 `closeDates`，备份 schemaVersion 不变。回归：`prevClose.spec.ts`、`e2e/smoke.mjs`（493 PASS）。
- 统计日历做T盈利与应该买入分类边框（2026-11-24，V9.81，用户口径）：① 统计页日历格第三行不再显示「回补 N 次」，改为**当日卖出已回补得到的做T盈利金额**（`StatsPage.tsx` 的 `cal-base-t` 用 `compactYuan(baseTProfitCents)`），金额样式与常规已完成订单一致（跟随当日盈亏色，`.cal-day-stat .bt { color: inherit; font-variant-numeric: tabular-nums }`）；回补次数只留在 tooltip（`data-base-t-count`）。② 挂单页「应该买入」并列显示**回本链已完成部分**：`OrdersPage.tsx` 的 `chainDoneBuys` 收集仍开着（`closedByUserAt === null`，且 `plannedQty > 0` 或有未回补待买行）的链里已经真实买回的批次——先卖后买待买单的回补成交（`executions`，按 `exec:<id>` 去重）+ 归链买入 / 回补批次（branch 非 sell）；行只读（无改单/记成交），显示买入价 × 数量 + 日期 + 「回本链已完成」。③ 右侧 2px 分类边框（占满行高）：**回本链已完成** `#f4f5f6`（`.line.chain-done-buy`），**先卖后买未回补** `#c45905`（`.line.pending-buy.sell-first-open`，`buySuggestionLine` 按 `r.sellFirst` 打类）。④ 待买行与已完成行按价格降序并列（`mustRender`，同价待买在前），卡头副标题标「回本链已完成 N 笔」。回归：`e2e/statistics.mjs`（格子金额 `+2000` / `+5000`）、`e2e/gridStrategies.mjs`（部分回补后浅灰/橙右边框）、`e2e/smoke.mjs`。

- 挂单页同价合并、卖出全量列出与删除连续拆档入口（2026-11-24，V9.80，用户口径）：① **同价买单只合并同一分区内**——`src/domain/suggestions.ts` 的 V9.55 二次归并桶从「分区+策略身份+股票+价」改为「分区+股票+价」，显式低位回本/底仓做T 与默认单同价并成一条（跨「应该买入 / 锦上添花」仍不合并）；行级不再挂单一模式标签，置 `mixedStrategy`，模式在来源明细里逐条标。② **应该卖出不再把区间外行折进「区间外」小节**：全部按价升序列出、行上标「区间内 / 越界」（买入侧仍保留区间外折叠）；合并卖出行下方逐条列「第 N 笔 · 买入价 · 数量」（`data-testid="sell-merge-members"`）。③ **待卖目标与成交价推定分开**（`src/domain/ledger.ts` 的 `lotTarget`）：部分卖出且 E 列为空时，剩余份额仍按「买入价+间隔」给目标，`sell.priceCents` 保持 null（不捏造成交价），保证正常已买入批次一定有卖出推荐；无间隔时仍标 needsPrice。④ **删除挂单页「连续拆档与策略」区块与 `src/components/GridPlanner.tsx`**：策略口径（`buildLadder`/`saveGridLadder`/低位回本/底仓做T 单向切换）保留供已有策略档结算，单笔拆分走明细抽屉与挂单页「拆分」；`e2e/gridStrategies.mjs` 改直调 store 并断言入口不存在。⑤ **锦上添花移到应该卖出下方**，复制清单与挂单 CSV 顺序改为 应该买入 → 应该卖出 → 锦上添花（V9.58 的三组顺序作废；V9.84 起整体改为 应该卖出 → 应该买入 → 锦上添花）。回归：`gridStrategy.spec.ts`、`orderOriginal.spec.ts`（同价合并）、`regressions.spec.ts`（部分卖出推导卖出目标）、`e2e/smoke.mjs`、`e2e/gridStrategies.mjs`。

- 底仓做T拆分改「子单」模型（2026-11-24，用户口径，取代上方 V9.76 单事件聚合）：底仓做T详情不再走「拆档→记成交」两步/待买挂单，改点「拆分」直接弹 `BaseTChildModal`（`src/components/BaseTChildModal.tsx`）——用户点拆分时填的回补价/股数带入弹窗（没填则留空由用户填，**禁止走 `deriveBuyQty` 的 6000 元固定 200 股**），只需再选日期，确认即调 `recordRebuy(...,date?)`（`src/store/useApp.tsx` 末尾新增可选 `dateIso`，落在那天中午 `T12:00:00` 定虚拟批次 buyDate）生成一笔真实回补子单（RebuyExecution→`lot:exec:*`，走 saveBooking/价格树/盈亏全套），默认为已完成、**只在父底仓做T记录详情展示**（`data-base-t-child`），不进明细列表。子单笔数=`baseTRowSummary.fillCount`（`src/domain/gridStrategy.ts` 新增）。统计日历的 baseT 事件改为**每笔回补成交各一个 event**（`src/domain/statistics.ts`：id=`${sell.id}:baseT:${index++}:${date}`、date=卖出日、qty=该笔量、buyPrice=该笔买价、profit=(卖−该笔买)×该笔量），笔数=回补笔数、逐笔价差累加（用户示例：10卖1000，9买回400+400→卖出日做T2笔共800元；再8回补200→3笔共1200元）；`baseTSellCount`/`baseTSellAmountCents`/`baseTProfitCents` 按 event 累加，`pendingRebuyCount` 仅 fills 空才计。全部回补（remainingQty===0 且 boughtQty===sell.qty）时行卡右上角显示 ✅（`TradeItem` 新 prop `baseTDone` / `data-testid="base-t-done"`）、抽屉 footer 显示已完成提示（V9.79 起 `data-testid="base-t-done-hint"`，不再是旧的 `base-t-locked` 锁定条）、hideDone 默认也保留该行可见。**V9.79 用户口径：手误填错必须能改**——全部回补的行不再提供左滑删除，左滑改露「编辑」（`TradeItem` 新 prop `onSwipeEdit`，`.trade-swipe-action.edit` 蓝色，与 `onSwipeDelete` 互斥），点开详情逐笔改子单：父详情「做T回补子单」每行有「修改」按钮（`data-action="base-t-child-edit"`）→ `BaseTChildModal` 传 `editing` 预填现值 → store 新增 `editRebuy(id,{qty,priceCents,dateIso})` 原地改这一条 RebuyExecution（不新增批次、虚拟批次 `lot:exec:<id>` 按新值重算；校验来源 order 的 baseQty/rewardQty 额度、奖励预算按「扣掉自己那笔支出」重算、多分配回执与后续卖出/拆档拦截，写审计「修改回补成交」）；**买入日期允许晚于卖出日**（V9.47.1 口径，不校验先后；日期含糊时回本链价位槽 fail-closed 不归链属允许后果）。备份 schemaVersion 不变（日期走 exec.at，无新字段）。回归：`statistics.spec.ts`、`e2e/baseTChildren.mjs`（拆分带入/仅选日期/子单隐藏/父详情展示/日历按笔数/✅后仍可改子单日期）、`e2e/statistics.mjs`、`e2e/gridStrategies.mjs`、`e2e/smoke.mjs`。
- 明细「先卖后买」筛选与挂单页未回本链阴影（2026-11-24，V9.79）：① 明细状态筛选新增 `sellFirst`（`src/pages/TradesPage.tsx` 的 `STATUS_KEYS` / `statusMatch(r, key, sellFirstRows)`）——命中 `r.sell.sellBeforeBuy || ownLotCoverQty>0`，外加 `sellFirstRows` 集合补进**底仓做T 的卖出行**（`ledger.sells[].strategyMode==='baseT'`）与**回本链牵连的全部行**（`chainRows` = 锚点 + `relatedSellRows` + 各分支 `memberRows`）。链上归属批次是普通买入、没有「先卖后买」标签，所以必须靠集合补；筛选只展示、不改账。回归 `e2e/smoke.mjs`（筛选「先卖后买」→ 只收这类行 + 含回本链行 → 清掉）。③ 同批（2026-11-24）交互三项：**挂单页收起后的摘要条点击改成直接展开换股下拉**（`OrdersPage` 的 `orders-compact-select` 用 `ui/Select` 的 `triggerTestId="orders-compact"`，不再回顶；`e2e/motion.mjs` 与 `e2e/smoke.mjs` 的断言已同步）；**右下角 `BackTop`**（`App.tsx`，`animal-island-ui` 的返回顶部，`visibilityHeight={400}`，`.app-backtop` 固定在底部导航上方、z-index 低于弹层）；**弹窗 placeholder 即默认值**（股价/数量/股票三字段留空点确认即取 placeholder，`inputOrDefault`）。② 挂单页对**还没回本**的回本链（`!done && closedByUserAt===null`）所牵连的明细行，对应买单/卖单都加 `#ff7043` 橙色阴影：`OrdersPage.tsx` 的 `openChainRows`（`{rows:Set<number>, lots:Set<string>}`）汇总锚点/关联裸卖/分支 `row`+`rootSellRow`+`memberRows`，**回补虚拟批次没有真实行号（`lot:exec:*`，`sourceRow` 从 200000 起）**，所以额外收 `lot:exec:<id>` 进 `lots`，`sellLine` 用 `lotIds` 命中；`buySuggestionLine`/`sbBuyLine`/`sellLine` 打 `.chain-open` + `data-chain-open="1"`，样式在 `styles.css`（`box-shadow` 不占布局，可与左侧状态条、底仓做T 红框叠加）。已回本/人工结束的链不加。回归 `e2e/smoke.mjs`（`[10]` 建链后 `rows>0 && shadowed===rows && buy>0 && sell>0`）。
- 明细弱化行号与先卖后买双模式（2026-11-20）：明细页删除「按第几笔查找」输入与其 `nos` 路由/筛选链路（旧链接残留的 `nos` 直接忽略），`src/domain/recordSelection.ts` 一并移除；详情抽屉不再展示「Excel 第 N 行」标签，行号只保留在导入解析、导入错误提示和导出追溯里。先卖后买详情新增「回本链 / 底仓做T」滑块：默认左侧回本链（蓝，沿用最高成本高位自动关联），右侧底仓做T（红）不进入回本链、不再要求先关联高位批次；V9.75 起改为**单向**：回本链可切到底仓做T，切过去后不能再退回回本链（`setSellGridMode(<row>,'repair')` 直接报错，滑块回本链按钮锁定），已记回补成交也不阻止切入。切入底仓做T时**买回多少就按已买回份额计多少「做T盈利」**（明细、行卡右上角、底仓提示块同源 `baseTRowSummary`，部分回补也有价差、同时给出待买量；V9.76 恢复 V9.72 展示口径），未买回数量直接进待买清单并在挂单页整圈加粗边框（`.line.base-t-buy` / `data-base-t-buy`）；回补价 P 为空时自动写「卖出价 − 该股默认间隔」并记 record 审计，之后可在明细编辑里改，已有 P 则尊重原值。模式仍存 `extraTargets` 的 `grid-mode:<行>` 标记档（`strategy.sellRow`、qty 0、mode baseT），备份结构不变；`baseTRootRows` 从 `defaultHedges` 自动关联中排除，只有标记档显式指向的真实批次仍参与库存扣减。导出修复：`ui/csv.ts` 下载锚点先挂 DOM、URL 延迟 60s 回收（PWA 独立模式不再「只弹提示不落地」），JSON 不再加 BOM（否则恢复时 `JSON.parse` 失败），CSV 仍带 BOM；`restoreBackup` 会剥掉旧备份开头的 BOM。管理首页顶部移除「安装应用」卡片，连同 `ManageInstall.tsx`、`ui/appInstall.ts`、`ui/installHelp.ts` 与 `e2e/pwaInstall.mjs` 一起删除，安装改由浏览器菜单完成。回归：`gridStrategy.spec.ts`、`nav.spec.ts`、`e2e/tradeFilters.mjs`、`e2e/gridStrategies.mjs`（新增单向切换锁定、加粗待买行、默认 P 与待买档断言）。V9.71 修「所有明细都显示改过」：`buildManualRecord` 原来通过 `applyEdits` 建草稿时被写入 `editedAt`，新建行也被当成改过；现在创建后显式摘掉，且明细标签改由 `domain/edit.ts` 的 `editedFromCreation` 判定——取该行最早一条 `edit`/`import-update` 审计的 `oldValue` 作为新建值，只有当前值与新建值不同才显示；改回原值时标签自动消失，旧库里只有创建审计的 `editedAt` 也不再误报。回归 `edit.spec.ts`、`manual.spec.ts`。V9.75/V9.76：统计日历的 `baseT` 事件**只要买回了就计做T价差**——显式底仓做T的先卖后买按**卖出日期**、以已买回份额计实际价差（V9.76 用户口径，恢复 V9.72 展示方式），后续继续买回累加成整笔，部分回补即产生事件（`pendingRebuyCount` 不再计入）；`baseTRowSummary` 部分回补返回已实现价差与 `remainingQty`。日历格只显示「回补 N 次」（`data-testid="cal-base-t"`，`baseTRebuyCount`），做T盈利并入当日实现盈利——V9.79 起不再显示卖出金额/做T笔数（`sellAmountCents`/`baseTSellCount`/`baseTSellAmountCents` 不再渲染）；tooltip 给做T盈利；日历明细标签「底仓做T · 做T买回均价」，点行按 nanoId 定位该卖出行；该事件同时进入日/月/年累计。统计日历改用东八区「今天」（`Date.now()+8h` 的 ISO 日期），移除 `ezgrid.statsCal` 月份记忆，每次打开统计页都回到今天所在月（V9.65 的旧行为作废）；`e2e/statistics.mjs`、`e2e/smoke.mjs` 改为显式翻到数据月份。挂单页新增左右滑切股票（左滑上一只、右滑下一只，第一只/最后一只到头即停）：`#orders-page.orders-swipe-area` 上处理 pointer 事件，10px 起步、横纵比 1.4、末端横移 ≥64px 且纵向 ≤40px 才生效；起点排除输入框/按钮/链接/横向筛选项/`.trade-swipe`/Select 面板，`touch-action: pan-y` + `.filter-chips` 恢复 auto 保留原生横向滚动。回归：`statistics.spec.ts`（部分回补即结算已买回份额、全部回补累加成整笔）、`e2e/statistics.mjs`、`e2e/smoke.mjs`。V9.73 交互打磨：明细卡片加轻阴影，左滑删除按钮始终渲染（`tabIndex=-1`/`aria-hidden` 收起），按 `|dx|/76` 进度从 `scale(.48)`+透明长大到整行高、带随进度增强的浮起阴影；滑动后浏览器补发的 click 用 `suppressClick` 吞掉，避免刚露出的按钮被立刻收回；`body button` 的全局扁平规则改为 `:not(.trade-swipe-action)`，否则 `!important` 会把行内缩放/阴影覆盖掉。统计页「近12个月盈利」上移到「网格进行度」之前，每个柱下增加当月具体数值（`compactYuan`，圆整到元，红盈绿亏），柱图外包 `.trend-plot` 保证百分比高度仍按绘图区计算。V9.74：新增行动画改为从下方 22px 浮起 + 浮起阴影（`row-arrive`/`row-glow`），与删除按钮同一悬浮手感；左滑露出后向右滑收回改为 `baseDx + mx` 连续计算，不再从 0 重新起算导致第一下直接弹回，松手仍按半程阈值吸附并由 CSS transition 收尾。

- 本地可靠性与回本链优化（2026-11-05）：普通CSV/XLSX解析提供`validationIssues`（源行/字段/原值/原因），非法股数、日期、超范围价量与关键乘积整批拒绝；`domain/importValidation.ts`在公共`commitImport`独立重检，不能靠skip或手造预览绕过。股数允许null/0/非负安全整数，不自动取整；文本科学计数法须精确表示整数。1904数值日期按工作簿标记转1900内部序列，文本不位移，未缓存公式原语义保留。`backup.prepareBackup`对结构14执行完整表/字段/设置/安全主键与来源校验，旧≤13先明确迁移；JSON/完整Excel共用校验，不改结构14或Dexie表。`store/readSnapshot.ts`在同一只读事务取输入与计算设置，普通读取不改备份时间；显式导出才更新。`liveQuery`同步相同新版多标签、相同内容保留React引用，清空/删除/回滚等使用完整事务；升级前旧页面仍须刷新。链自动亏损库存保留原归属，份额所有权沿第二代实际回补继承；有execution.at按closedAt精确划界，只有日期的历史批次不猜同日时刻。分支成本按真实份额加权，节省逐份基础回补算，奖励股不抵基础，仍不入盈利/奖励。按股票/行/来源建索引的Node小样本median证据见`audit/2026-11-05/chain-perf.json`，不称p95或真机性能。回归`importValidation.spec.ts`、`snapshotContract.spec.ts`、`chainRegression.spec.ts`及`e2e/importValidation.mjs`、`e2e/dataConsistency.mjs`。

- 页面恢复与发布门槛（2026-11-05）：`PageErrorBoundary`只围住页面，异常后保留导航、显式重试、直接`exportBackup`与版本/管理入口；重试重建主页面lazy及嵌套指南实例，不自动刷新或清站点数据。`e2e/errorRecovery.mjs`故障注入真实模块下载/渲染异常并验证备份与320px。`.github/workflows/quality.yml`被PR和部署复用，依次跑单测/lint/子路径build/核心浏览器专项；deploy只上传该轮已检查产物，fetch-depth=5保留更新说明。Ubuntu显式`CHROME_PATH`，新`e2e/lib/browser.mjs`用动态端口、独立profile、CDP超时与清理。accounting探针从main转译import解析实际React依赖URL，不再锁定node_modules缓存路径。当前仅本地配置，不能写成远端CI或生产已发布。

- 价位累计盈利与再买奖励（2026-11-04，用户确认）：按同股同实际买入成本价累计；未完成/待关联回本链的份额不进可奖励盈利，人工结束不等于回本。完成后只释放`max(chain.netCents,0)`，多实际成本价位按后续正净贡献用整数分比例分配，总额不能超过链净超额；回补节省不入池。`chainBuild.profitSlices`复用真实份额归属，`rewardProfit.ts`统一给`ledger.groups.grossProfitCents`，不修改总账/链盈亏。余额=累计可奖励盈利−已买奖励实际费用，每够一手加100，多手全加；原回补订单FIFO先授、下一轮只用同池未授余额，不双领。明细列表/抽屉显示价位累计、已占用、可用、回本占用；推荐标含盈利奖励。下一轮奖励保存`RawRecord.profitRewardQty/profitRewardGroupKey`，仅基础股消耗`nextRoundOfRow`，基础买完可保留奖励尾量；旧回补沿原execution奖励字段扣费，同组所有来源在统一store事务中按实际价校验现金。改单只缩奖励不放大，整手且按最终价限额；部分成交全行基础优先再奖励。JSON结构14/完整Excel新增两元数据列，旧≤13缺省0，现有Dexie表不变；撤销恢复同步预算。新成交入口拒绝超预算奖励，历史实际库存不因预算缩水而删除，亮预算检查。升级后其它已开页面需手动刷新再记账。回归`levelRewards.spec.ts`、`rewardProfit.spec.ts`、`chainProfitSlices.spec.ts`、`profitRecommendations.spec.ts`、`rewardPurchase.spec.ts`及`e2e/levelRewards.mjs`。

- 概览个股筹码分布（2026-11-04）：`components/ChipDistribution.tsx`置于当前个股价格树下方，随股票Tab切换，展示「成交最高频次范围为」及「大量未完成买单范围」，来源为`domain/chipDistribution.ts`纯统计，不写DB/备份/账务。频次按全部历史实际买卖：复用`booking.tradeFacts`一次回执多分配算1笔，历史同行买卖各1笔，实际回补计买；先以当前ledger真实lot/sell及有效exec门控，排除软删断链、孤立执行、合成挂钩，缺价/混价/非法数量单列未纳入。未完成买单=实际成本下lot.remainingQty>0，含回补，按剩余股数集中度，不读targets/改单。两维分别用跨度≤股票interval的滑窗找最大频次/股数，端点为实际价位，无有效间隔按同价；并列频次按成交股数/窄跨度/低价，持仓按批次数/窄跨度/低价。显示占有效成交/剩余库存比例、可展开双列价位条形；默认挂载10档再分批20档，纯来源ID跳明细。沙盒同源传预览records/ledger并标含模拟，未落库模拟混入的来源不跳成实盘子集。回归`chipDistribution.spec.ts`及`e2e/chipDistribution.mjs`。

- 显式PWA安装（2026-11-04；2026-11-20 已移除，见上条）：管理首页顶部`ManageInstall`提供「安装应用」，不增加管理菜单section（当时 8 项；V9.79 删「校验」后为 7 项）。`main.tsx`同步启动`ui/appInstall.ts`，全局缓存一次性`beforeinstallprompt`，仅用户点击时同步调用prompt，不能等打开管理页才监听；取消/失败回落安装指引，accepted只表示确认，appinstalled或独立窗口信号才显示已安装。新事件及已安装状态不受旧Promise回写干扰，不用localStorage猜安装状态。无原生事件时按钮展开iOS/安卓/电脑/Safari或内置浏览器指引；部分独立应用可能不共用网站数据，提示先备份、安装后核对恢复，不改账务/DB/备份格式，不清站点数据。说明和官方来源见`docs/版本检查与更新.md`；回归`appInstall.spec.ts`、`e2e/pwaInstall.mjs`（模拟浏览器安装事件，不冒充真机系统安装）。

- 明细来源与筛选（2026-11-04；2026-11-20 序号筛选已移除，见上条）：挂单合并行传全部实际贡献来源，`TradesQuery.id` 继续用逗号列表（去空白、去重），点击单来源仍单笔；`ui/tradeLinks.ts` 把回补虚拟批次追到真实卖出记录，无法完整追溯时不退成全股票列表。明细可逐笔移除来源、单独取消来源限定；`nos` 按展示序号支持 `2、5、8-10`，不是Excel行号，应用序号替换来源限定，其余条件叠加，精确指定的完成/软删记录可见。非法序号不应用，非法URL序号不放大为全量；`domain/recordSelection.ts` 最多5000笔。价格/日期区间可在折叠筛选里手动设置，价格匹配原四价之一，日期仍卖出日优先、买入日兜底；多状态仍取交集。全部筛选只展示，URL可刷新/返回。回归 `recordSelection.spec.ts`、`recordIds.spec.ts`、`tradeLinks.spec.ts`、`e2e/tradeFilters.mjs`。

- 挂单原推荐对照（2026-11-04）：买卖推荐行以小字显示「原推荐x股·金额」，为不应用改单的当前原派生剩余价量，不是历史成交全量。合并按原档原价量累计，拆档不重复母单，部分成交随剩余重算。只展示，当前挂单/成交/复制/CSV仍用改单后价量；不改账务、备份。

- 回本次数展示（2026-11-04）：`RepairChainCard`右侧重复的「还差金额」改为「剩余x次可以回本」。`domain/repairEstimate.ts`纯展示估算，剩余次数=ceil(当前gap/每轮参考盈利)，每轮按anchorQty股；参考最近归属低位实际盈利价差，缺少时回退低位批次原目标、根先卖单回补计划，并展示价量及来源。缺成本/非正价差不造次数，已回本显示完成。禁止把branches历史qty相加或按含根卖单的cycles平均，禁止把回补节省抵亏；账务/备份不变。回归`repairEstimate.spec.ts`。

- 默认方式与收益统计（2026-11-04）：先卖后买默认「低位回本」，沿既有最高成本未占用批次自动关联；显式「底仓做T」、人工指定及解除覆盖保留。`strategyIsDefault`仅派生，默认单保留旧推荐key/改单身份，不与显式策略混组。`domain/statistics.ts`单独生成日历/年/月累计/月度/趋势的网格收益：普通先买后卖只计正盈利；先卖后买基础股全部实际回补后，在最后所需回补日一次计实际卖买价差，未回补/部分回补不计，奖励不抵基础股。来源由`chain.realCoverSlicesBySell`与`rebuyFills.ts`同源展开，不用计划价或挂钩交割冒充回补。高位原亏损保留在总账及回本链，表现价差不加总账/链/奖励池；账务汇总、价格树和成交流水仍核真实账务。日历回补行标「回补完成」，跨日/月跳转按原始记录ID（多来源逗号分隔）查找。回归：`statistics.spec.ts`、`rebuyFills.spec.ts`、`node e2e/statistics.mjs http://127.0.0.1:5173`。

- 策略名称（2026-11-04）：两种高位卖出后回补的方式固定称为「低位回本」（`repair`，低位循环实际盈亏归原回本链）和「底仓做T」（`baseT`，买回后恢复原高位卖出目标，策略价差单列）。界面、提示与当前指南统一使用这两个名称，展示名集中在`domain/gridStrategy.ts`的`GRID_MODE_LABEL`；不改存储标识、历史成交、计算或备份格式。

- M00历史基线（2026-11-04）：按源码`0d0791a`建立业务复现、Node/独立浏览器性能及CPU热点证据，见`docs/M00现状与性能基线-2026-11-04.md`、`audit/2026-11-04/README.md`。该轮只建立基线，曾因输入—备份阻断将下一轮改为B02.1；B02.1已于2026-11-05完成，后续按路线图M01剩余入口继续。指南文档数现为20；新增文案后仍需subset-fonts。大规模复杂关系的超时不能写成测得p95。

- 管理页【规划用钱】（2026-11-04）：`#/manage?section=money`（`pages/manage/ManageMoney.tsx` + `domain/moneyPlan.ts`，纯展示无 Dexie/备份变更）。输入当前可用资金（localStorage `ezgrid.moneyPlan`，不进台账备份）；每只启用股票一张卡：股价/PE/PB 三条温度带（复用 ValuationBand）+ 现价 + 整手可买 + 值博率，**按值博率排序**（已低于P20 最优 → 比率≥2 → 1–2 → <1 → 已过中位 → 无数据；偏低（中位下方）仍排在已过中位之前）。现价=挂单页已确认昨收，未确认回退快照收盘；页内「更新昨收」与挂单页写同一 `ordersSession.confirmedCents`（跨页联动）。**值博率 =（5年中位价−现价）÷（现价−5年P20价）**，≥2 值博/1–2 一般/<1 偏低；现价≤P20 标「优」不报数值（分母失真），≥中位标「低」。可买股数 = floor(资金÷现价÷100)×100，不足一手买 0 股。锚点价 P20/P50/P80 由快照收盘分位插值（`valuationAnchors`）。改文案后重跑 subset-fonts。口径见 `docs/规划用钱.md`；单测 `moneyPlan.spec.ts`；专项 `node e2e/moneyPlan.mjs http://127.0.0.1:5173`；smoke 管理入口数钉 **7**（V9.79 删掉「校验」入口后从 8 变 7）。
- 持续优化规划（2026-11-03）：`docs/云端同步与持续优化路线图.md` 是云同步、性能与易用性多轮任务的维护入口，管理 → 操作指南 → 完整文档可离线阅读，深链 `#/manage?section=guide&doc=optimization-roadmap`。用户已选择临时9位PIN绑定设备、首版手动上传/下载核对恢复；Supabase为待验证推荐，云功能尚未实现。执行时先读任务状态与下一轮入口，按证据更新，禁止把计划或历史测试通过当作新功能完成。
- 加载与运行时性能优化（2026-11-03，实测与口径见 `docs/优化建议-动效性能加载更新-2026-11.md`）：① **字体语料子集化**——`npm run subset-fonts`（scripts/subsetFonts.mjs 扫 src+docs 全部用字，subset-font 纯 Node）生成 `src/assets/fonts/noto-sans-sc-{400,700}-subset.woff2` 入库（~180KB/档）；vite 插件 `stripChineseFontFaces`（原 stripChineseFont500 扩展）把库 CSS 里 Noto Sans SC 的中文+latin 全部 @font-face 剥掉，styles.css 顶部自声明子集唯一声明——**别恢复库字体**；语料外新字由字体栈系统字体兜底（管理页「使用系统字体」开关整体切走），新增含新汉字的文案后要重跑 subset-fonts。② **五页面 React.lazy 拆包**（App.tsx + PageSuspense，index 410→145KB，预缓存 4669→2734KiB）；新增页面照抄 lazy 模式。③ **TreeTrunk 数据更新不重挂**：levels/effYear 走 ref（`levelsRef/effYearRef`），主 effect deps=`[stockName, style, effYear]`，数据更新只 bump 重画、**pan/zoom 视角保持**；groupLevels 按 (levels,gap) 进 `groupCache`，数轴风渐变按 (ctx,H) 模块级缓存，手绘沸腾加 reduced-motion 闸——**改树逻辑别把 levels 加回 deps**。④ reduced-motion 块补 `.app-select-panel`。⑤ `version.json` 带 `releaseNotes`（git log -5 --pretty=%s），管理 → 版本与更新 有新版时展示「本次更新」（`[data-testid="release-notes"]`）。e2e guide.mjs 文档数现钉 **20** 篇（新增文档要同步改这个断言）。

- 概览估值温度带（2026-11-03）：概览「回本链」下方 `[data-testid="overview-valuation"]` 展示当前股票 股价/PE-TTM/PB-MRQ 近 5 年百分位温度带（`components/ValuationBand.tsx` + `domain/valuation.ts`，纯展示不进台账，无 Dexie/备份变更）。现价用挂单页已确认昨收，未确认回退快照收盘并在副标题注明；PE/PB 现值 = 快照末值 ×（现价/快照末收盘），百分位**严格小于**口径、只在正值基准上算，快照末 PE/PB 非正 → 显示「亏损 · 失效」。数据为静态快照 `src/domain/valuationData.json`（147KB，?raw 动态 import 独立 chunk、随 PWA 预缓存），`npm run refresh-valuation`（scripts/fetchValuation.mjs 抓东方财富日 K 前复权 + RPT_VALUEANALYSIS_DET；**除权除息后必须重跑**，脚本 STOCKS 清单维护 应用内股票名↔交易所代码 映射——应用内叫「安道麦」不是「安道麦A」）。Tag 不透传 data-*：分区徽标 testid 加在包裹层。口径与判读见 `docs/估值温度带.md`；单测 `valuation.spec.ts`；专项 `node e2e/valuation.mjs http://127.0.0.1:5173`。

- 连续拆档双模式（2026-11-02）：挂单页 `GridPlanner` 预览并原子保存 `extraTargets.strategy`（mode/回补价/后续卖价/组身份），原始records不改。`domain/gridStrategy.ts`只拆自动未占用份额或指定策略档剩余；再拆缩减原档未成交余额，保留成交来源。策略卖档独立显示，买建议按模式隔离。repair回补低位循环进原链；baseT回补以实际成本批次恢复原高位目标，不进回本链，不重复加策略价差/授予奖励。旧裸卖无回补及真实覆盖、且完整关联一个高位批次时可明确切baseT；旧数据不自动迁移，已回补不切模式。做T恢复库存仅继续做T，不自动迁回本。JSON结构13/Excel保存策略，兼容旧结构，无新增Dexie表。操作见 `docs/拆档与先卖后买双模式规划.md`；专项 `node e2e/gridStrategies.mjs http://127.0.0.1:5173`。

- 买入推荐（2026-11-02）：`domain/buyWindow.ts` 取当前股票仍有未卖份额的最低实际买入成本（含回补批次；沙盒取预览库存）。应该买入/锦上添花仅推荐最终价格严格低于该价、且位于已确认涨跌幅区间内的档位；同价和更高价不进入推荐或区间外明细。页面展示参考价、减股票间隔的下一档参考与今日交集。缺昨收/区间时不出今日买入推荐，无持仓时只按日内区间筛选。复制、挂单CSV与沙盒遵守同一上限，原欠股/库存/台账不变；完整台账核对表保留全部候选，不受会话行情过滤。被筛掉的改单在参考卡单独提供计划管理入口（无成交入口）。专项回归：`node e2e/buyRecommendations.mjs http://127.0.0.1:5173`。

- 已明确归属的低位库存，后续任意卖价的实际盈利或亏损均按归属份额累计到原回本链；寻找价位槽的匹配条件不再限制归属后的卖价。回补节省仍不计盈利。
- 人工结束阻止新库存自动归链，不抹除已有库存的归属；已有归属库存之后卖出仍更新原链。结束后新增回补不自动继承。
- 买入建议在合并前区分欠股回补与可选再买，两组即使同价、改单撞价也不得合并。计划身份必须隔离，旧歧义计划不得同时应用两组。
- 当前场景与验收指南放在 `docs/网格交易场景与核对.md`；该目录保留使用指南、当前业务规则和专项格式说明，文件名按主题命名，历史版本只作追溯，不作为现行操作规则。改口径同步更新场景和测试。

## 界面动效（2026-10-29，替代 V9.42/V9.44/V9.60 的滚动收高方案）

- 按钮默认扁平：导航、Tab、筛选、日历与辅助操作不带阴影/按压位移；仅关键执行操作显式标 `data-emphasis="true"`，由 `styles.css` 提供下沿实心阴影（默认4px/悬停5px/按下1px，禁用或加载时无阴影）。`type="primary"` 仅配色，不代表阴影。保留危险色、选中及焦点状态。此规则于2026-11-02替代全站按钮加阴影的旧规则。统计页优先展示成交日历与月度成交，其他模块放在其后。

- 明细/挂单顶部使用 `ui/scrollHeader.ts`：完整设置保留原占位，原生 sticky 负 top 随滚动移出，摘要只交叉淡入。禁止再在滚动时切换高度、padding 或 React 状态；摘要/完整设置用 `inert` 隔离键盘焦点，弹层固定 body 时保持当前摘要状态。
- 页面与面板切换统一调用 `ui/transitions.ts`；滚入展示与原生 details 展开由 `ui/pageMotion.ts` 管理。模块首次展示后不重新隐藏；尊重 `prefers-reduced-motion`，不支持 View Transition 时自动降级。
- 规则、实测数据与维护说明见 `docs/界面动效与滚动.md`；回归：`node e2e/motion.mjs http://127.0.0.1:5173`。

## 命令

版本更新（2026-10-29）：`scripts/buildVersion.ts` 同时生成编译内版本、`version.json`及带构建号的SW消息脚本；版本按内容摘要比较。`ui/appUpdate.ts`统一注册SW、联网检查、手动接管和刷新后校验；禁止恢复“普通刷新即生效”提示、后台强制重载所有标签，或用清空IndexedDB/整站数据实现更新。管理 → 版本与更新显示当前/线上/上次检查与强制更新。说明见 `docs/版本检查与更新.md`；回归 `node e2e/updates.mjs`（独立生产A→B双标签升级）。

记账流程（2026-10-29）：`domain/booking.ts` 投影真实成交；`bookingReceipts` 保存一次操作和多份分配，JSON schemaVersion 12 / Dexie v11。新成交复用 `ui/bookingDraft.ts` 的草稿编号，写入统一走 store 的 `saveBooking`；不把合成高位卖出或生成的库存当新成交。欠股与可选再买使用分开的 `buy:cover` / `buy:optional` 身份，来源贡献同步缩量；合并改单与成交均原子保存。管理 → 成交流水提供凭据核对与整笔撤销；有后续成交或软删除历史引用时阻止删除来源。普通导入歧义需要显式选择，禁止按队列猜更新。操作说明见 `docs/成交记录与核对.md`；专项回归 `node e2e/booking.mjs http://127.0.0.1:5173`。

管理 → 操作指南提供43个处理问题、108个核对场景及本地完整文档；正文唯一来源为 `docs/*.md`，`src/help/content.ts` 建立索引，页面懒加载。新增/修正规则要同步操作指南和操作边界，不能把历史审计快照当当前无缺陷结论。指南路由使用 `#/manage?section=guide`，问题/文档可分享与刷新，搜索只替换历史。回归：`node e2e/guide.mjs http://127.0.0.1:5173`；生产包加 `--offline` 验证离线阅读。O01 选股混单已修复，待处理业务问题见 `docs/操作边界与核对.md`。

```bash
npm run dev        # 127.0.0.1:5173
npm test           # vitest（domain 纯函数 + 真实 xlsx fixture 回归；数量以本次输出为准）
npm run lint       # eslint
npm run build      # tsc --noEmit && vite build；GITHUB_PAGES=true 时启用 /EzGridApp/ 子路径 base
npm run refresh-valuation  # 重新抓取东方财富近5年日线+PE/PB，重写 src/domain/valuationData.json（除权除息后必须）
npm run subset-fonts       # 重新生成 Noto Sans SC 中文 400/700 子集字体（新增含新汉字文案后跑）
node e2e/smoke.mjs http://127.0.0.1:5173   # 无头 Chrome CDP，489 项断言，需先起 dev
                   # 数据种子 = tests/fixtures 经 CDP DOM.setFileInputFiles 塞进上传框（站点不带示例数据）
node e2e/accounting.mjs http://127.0.0.1:5173 # 独立浏览器：真实 IndexedDB、多轮回补/卖出/分链/防重复
```

Windows 坑：后台起的 vite 在 TaskStop 后会留僵尸进程占 5173/5174，跑 e2e 前先
`netstat -ano | grep 517` 并 `taskkill //PID <pid> //F`。**`smoke.mjs` 已改用
`e2e/lib/browser.mjs` 的 `openBrowser`（`--remote-debugging-port=0` + 读
`DevToolsActivePort`）**，不再固定 9444——固定端口遇到残留 chrome 时新浏览器绑不上，
脚本会静默连到那只僵尸进程上，表现是一串假失败或中途挂住；`motion.mjs` 等旧脚本仍是固定
端口（9450 等），撞了先 `taskkill //IM chrome.exe //T //F`。e2e 里点画布前必须
`scrollIntoView` 再取坐标；概览 V9.41 起已无吸顶块（明细/挂单的 `[data-sticky]` 仍在）。
Bash 工具提交输出偶尔乱码是控制台代码页显示问题，`git log` 里实际是好的。

部署：push 到 main → GitHub Actions先跑共用质量门槛，只发布该轮已检查产物到
https://a985987819.github.io/EzGridApp/ 。本机没装 gh CLI，用 GitHub API 查 run 状态
（公开仓库免认证）；取日志/重跑可用 `git credential fill` 里的本机凭据（别打印 token）。
Pages 站点已手动创建过（`build_type: workflow`），工作流的 GITHUB_TOKEN 无权建站点——
站点 404 时先查 `has_pages`，别再从 configure-pages 一路试错。

## 架构与数据流

```
Excel/CSV ──io/parseWorkbook──▶ RawRecord（落 IndexedDB records 表）
                                     │
store/useApp（唯一写库入口，全部动作写 auditLogs）
  buildLedger(records, stocks, {executions, plans, extraTargets})
                                     │ 纯派生、每次重算、绝不落库
                                     ▼
   Ledger { lots, sells, targets, orders, groups, byStock, daily, monthly,
            anomalies, checks, totals }
                                     ▼
   pages 只消费 Ledger，不持有任何派生状态
```

- `domain/*` 纯函数、无 IO、无 React——所有口径只允许写在这里。
- `store/useApp.tsx` 是唯一写库层；任何数据变更必须走它的 action（自动写审计）。
- pages 里禁止手改派生对象、禁止绕过 store 直接操作 db。

## 当前口径（2026-10-27）：先卖后买自动关联与实际回本

**本节优先于下方历史版本记录中的 P 列预记盈利、裸卖只允许人工挂钩、回补后不可改挂等旧规则。** 完整规则与真实 CSV 数值见 [先卖后买与回本链](docs/先卖后买与回本链需求.md)。

- `domain/sellFirst.ts` 统一识别卖出早于/同日买入、无买入价及只有卖出日期的记录；子卖出不重复分类。回补价 = P 列 > 同行已确认实际回补价 > 卖出价 − 股票间隔。日期不明不猜已回补。
- 默认按卖出日期、行号，优先关联同股、当时已买、最高价的未完成高位批次，人工关联优先；`ledger.effectiveHedges` 纯派生，股数不重用。人工解除存空覆盖；无 DB schema 变化。
- 所有先卖后买均可见链；未关联成本时显示待关联。原始亏损 + 后续已完成同价低位网格盈利 = 实际链盈亏；计划价差和初始回补节省不入盈利/奖励。关联高位、根卖单、低位买入、子卖出详情均显示全部相关链。
- 同行后买完整保留库存，同行/独立真实买入/回补成交覆盖只扣一次；缺价不生成无效订单，但敞口仍保留。人工结束、归属及历史分链继续兼容。
- 用户 CSV：6 笔先卖后买、2100 股已回补、仅第 60 行欠 500 股 @8.01；高位亏损合计 −5176 元，后续完成盈利 0。旧 XLSX 新基准：盈利 7970 元、待卖 15200 股、待买/敞口各 2000 股。

## 关键口径（改动前必读，出处都在 domain/）

**挂单排序（2026-10-27）**：买单按最终挂单价降序、卖单按最终挂单价升序，同价按稳定身份兜底；保留「应该买入 / 锦上添花 / 应该卖出」分组。覆盖真实挂单、沙盒、区间外、复制与 CSV；逐笔回补台账按回补价降序。此条替代下方 V9.54 的先卖后买优先 / 价格升序旧排序，先卖后买标记与分组不变。`suggestions.compareBuyPrice` / `mergeTargetRows` 为排序入口。

| 主题 | 口径 |
| --- | --- |
| 精度 | 一切价格金额整数「分」（`money.ts`），禁浮点判定；`toCents` 非法输入返回 null 绝不 NaN |
| 行身份 | 主键 `sourceRow`（Excel 行号；手动行从 100000 起）；`importKey` = 内容字段 join（P9 幂等键，**内容一变 key 就变**）；`nanoId` = cyrb53(importKey)，明细/跨页跳转的行级 id，撞哈希按行号序加 -2/-3 |
| 记录序号 V9.43 | 界面统一叫「第 N 笔」，Excel 行号退成**追溯信息**（只出现在明细抽屉的「Excel 第 N 行」标签、导出 CSV 的「Excel行号」列、导入预览）。序号是**纯派生**（`domain/recordNo.ts`，不落库、不改主键）：按录入时间排序——导入批次取 `batchId = batch:<ts>`、手动行取 `importKey = manual:...:<ts>`，同批/同毫秒按 `sourceRow` 二次排序；老备份没有 `batchId` 的行视为最早。软删除的行仍占号（不重排）；后导入的批次整体追加在已录入数据之后（即使 Excel 行号更小）。`useApp` 暴露 `recordNo: RecordNoIndex`（`of(row)` / `total`），明细卡、抽屉标题、挂单待买/待卖、概览、统计日历、挂钩面板、回本链统一用它；明细排序首项改「录入顺序」，导出第一列「序号」。虚拟行标签：200000 段「回补批次」、300000 段「模拟批次」 |
| E 列双义 | `targetPriceCents` 既是持仓的待卖目标价、也是已成交行的成交价（D1） |
| 待卖 R1 | 批次剩余 × E；手动拆分目标（extraTargets）先占额度，超剩余截断并标 anomaly |
| 待买 R2 | 只认 P 列 `earlyBuyPriceCents`；`rebuyStatus`: pending/repaid；`exposure` = 卖出无买入批次（真空头）。**V9.47.1 例外（用户口径）**：先卖后买**允许卖出日期早于买入日期**，闭环只看份额——`sellDate ≤ buyDate` 且本行有买入批次时，`ownLotCoverQty = min(批次量, 卖出量)` 那截就是回补本身，`rebuyStatus` 按 `卖出量 − ownLotCoverQty` 决定，待买单只挂没买回来的差额（同日买卖也算先卖后买：A股 T+1 当日买的不能当日卖；卖出日期空着 → 无法判序，保守地保留整张单）。先买后卖（买入日更早）不受影响，P 列仍是「下一轮打算什么价买回」。老 fixture 里没有「既有批次又填 P 列」的行，所以 BASELINE 的 rebuyCount=4 / exposureQty=2000 不变 |
| 回补价 R3 | 手填 > 关联买入价 > 卖出价−该股间隔（`manual.ts` deriveRebuyPrice） |
| 奖励 R4/R5 | 组池 key = `股票\|成本分`（**V9.32 起单一账户**，原来的 `账户\|` 前缀已删）；gross=全部真实卖出盈利；容量=floor((gross−used)/每手成本)；FIFO 授给最早还能买的单；`doneRewardQty` 已成交不可撤；used 按成交时价组永久归属（P4）。另有检查「Σ已买回的奖励手数 ≤ Σ组容量」（V9.33）：容量被挂钩/改数缩水到装不下已买回奖励时亮黄灯。已全部回补的单子不再领新奖励。老库/老备份的成交键带 `acc:xxx\|` 前缀——`ledger.ts` 的 `stripAccountPrefix` 统一剥掉（只改派生副本） |
| 回补成交 R6 | 记成交 → **自动生成回补批次**（v9.20 用户决策 B，取代旧 D5「不新增批次」）：虚拟批次不落库、撤销成交即消失；目标价 = 成交价 + 该股间隔，自动出现在待卖清单/价格树；缺间隔配置 → 待补价格异常。id 形如 `lot:exec:*`，sourceRow 用 200000+ 段位避开 Excel/手动行号；明细页看不到该行（它不是 record），挂单/树/概览都可见 |
| 先卖后买挂钩 H | V9.26（2026-10-25 决策 E）：裸卖（无批次卖出）**人工指定**挂到一只或多只**未卖的高位批次**，合计股数 = 卖出量（`hedges` 表 `hedge:<sellRow>`，Dexie v6）。**纯派生**（ledger.ts）：活跃 = 裸卖未回补——被挂份额退出待卖、按（卖价−买价）暂记负盈利挂到批次行（synthetic sell `sell:hedged:*`，`hedgedFromSellRow` 标记，不重复计卖出量/金额/笔数、不进组池）；裸卖自身盈利暂缓（`hedgedHold`，profitCents null）；敞口按差额计（挂住的股已交割）。**记回补成交 → 买回那截永久了结（V9.36 用户拍板）**：被挂份额按卖出价兑现（synthetic sell `sell:closed:*` + `hedgeClosed`），批次**不再复活**、退出待卖，亏损留在合计盈利里；回补批次成为唯一实盘批次。撤销成交 / 删掉回补又自动回到「挂住」状态——不写任何解除记录。一直不买回 = 暂记负盈利即真实亏损（计入合计盈利）。候选批次限定：同股票、真实未卖出、有剩余、扣除其它活跃挂钩占用；超挂截断（hedgeOverflow）、挂不满（hedgeMismatch）、挂错行（hedgeInvalid）都标异常。**UI（V9.30）**：绑定面板抽成 `components/HedgeBinder.tsx`（逻辑 + 校验 + 保存/解除），两处部署——明细抽屉内联、行上标签点开的 `HedgeSheet` 弹层；入口标签 「裸卖待挂钩」/「已挂钩 · 改挂」（明细行 `[data-hedge=<row>]`、挂单页待买行 `.hedge-entry`）；能不能挂统一走 `domain/hedge.ts` 的 `isHedgeable(rec, execQty)`（V9.32：**不看有没有待买订单**，没填 P 列的裸卖也有入口）。挂单页判断可挂**不能看 `o.exposure`**（全额挂住后它已置否），要看「记录没买入价 + soldQty>0 + execQty=0」。面板默认只列**高位买单**（买价 > 卖价，挂上去才是亏损），可切「显示全部」；行上按买价降序、列表自己滚（max-height 42vh），底部固定「已分配 x/y 股 · 记亏 ¥z」+ 保存/解除。**V9.32 修 bug**：`cap` 原来写的是 `remainingQty − used`，而 `remainingQty` 在前面每挂一条时已经扣过 → 同一批次被两张裸卖挂时第二张可用量被重复扣减（500 股挂 200+300 只挂上 300）。现在 `cap` 直接用当前 `remainingQty`，`hedge.spec.ts` 有对应用例。**V9.33/V9.36 部分买回**：可挂量按「还没买回 = 卖出量 − 已回补」算；已买回那截永久了结（份额不再回来），剩下继续挂着；被挂那部分不再按 P 列算盈利（整笔挂住才是 `hedgedHold` + profit null，行上显示「暂缓」）。挂钩按 `at` 先后应用（先挂先占）。`exposureExecBaseQty` 改成按「记录是不是裸卖」判定（部分买回 + 剩余全挂住时 exposure 已置否，但买回那截仍是空头回补基础股）。新增检查「Σ已买回的奖励手数 ≤ Σ组容量」（`doneRewardQty` 折手，容量按组池，池没了按 0 → 缩水会亮黄灯）。面板：异常红条（`hedgeInvalid/Overflow/Mismatch` 就地显示）、缺成交价拦保存、可切「允许挂不满」、一键「自动挂满」、清空=解除。**V9.36 回本链**（`ledger.repairChains` + `components/RepairChainCard.tsx`）：了结时的亏损 Σ(卖价−成本)×股数 记在 `chain:<锚行>` 上，回补价差 Σ(卖价−回补价)×股数 逐轮累加为 `recoveredCents`；`effectiveCostCents`（成本 − 回血/股）与 `gapCents`（还差多少，归零 = `done`）给界面用。**回血不进「已实现盈利」**——回补批次的成本本来就是回补价，再记一次等于双算。界面：明细行标「高位已了结 · 还差 ¥x」、抽屉与概览渲染进度卡（`[data-testid="chain-section"]` / `overview-chains`）——**这套 V9.36 口径已在 V9.46 整体重写，见下一行**。`exposureExecBaseQty` 再改一次：已了结那截不再扣（批次份额已不在待卖，没有双算） |
| 回本链 V9.46 | **主口径**：一条链的累计盈亏 = 最初高位卖出的亏损 + **归属于它的后续买卖已实现净盈利**。链在**亏着清仓那笔成交当场成立**（`domain/chain.ts` 的 `collectSeeds`：真实批次 `remainingQty === 0` 且按成本算出亏损 `< 0`；来源两种——`hedgeClosed` 的合成卖出、正常卖出把批次卖光），一直不买回亏损也留在账上。**只累计已完成的买卖**：买回后还没卖出 → 只进「当前持仓」，不算回本；**回补节省**（Σ(高位卖价 − 回补价) × 股数，`RepairBranch.savingCents`）**只展示、绝不计入进度**——「卖 7 买 5 省的 1000」和「5 买 7 卖赚的 1000」一起算，界面会显示已回本而现金仍少 500（用户明确要求，别改回去）。字段：`lossCents` 原始亏损 / `profitCents` 后续净盈利（= Σ归属交易已实现盈利，含回补虚拟批次**后来卖出**那截，走 `branchOf()`）/ `netCents = loss + profit` / `gapCents = max(0, −net)` / `done = net >= 0` / `covered ∈ [0,1]`（进度条宽）/ `holdingQty`（Σ分支剩余）/ `plannedQty = max(0, 锚点股数 − Σ分支股数)` / `unallocatedLossCents`。**每份盈亏只归属一次**：`chainLinks` 的 memberRows 收编独立交易，`chain.ts` 把亏损按股数摊到各分支（`raw = round(loss × 分支股数 / 锚点股数)`，夹在 `[loss, 0]` 防超分）得 `netCents = 分摊亏损 + 已实现盈利`；**全局「已实现盈利」仍每笔只算一次**（`ledger.totals` 不动，链卡只展示归属）。**归属可人工指定 / 自动继承**：`components/ChainBinder.tsx` 在锚点抽屉里勾选同股票真实批次 → `setChainMembers`（一笔只进一条链，抢占时从旧链移出）；「＋ 新增一笔归入本链」由 `TradesPage.startAddIntoChain` 记 `pendingChainAnchor`，落库后立刻并进 memberRows。用户「结束这条链」写 `closedAt`（历史与归属都留着，之后再做的算独立交易）、「重新打开」清掉。**只存关联**：`chainLinks` 表 `chainlink:<锚行>`（Dexie v9、备份 schemaVersion 9、`validateBackup.checkChainLinks`），records 一分不动、派生每次重算；审计 `entity: 'chain'`。界面：`RepairChainCard` 四个数字（原始亏损 / 后续净盈利 / 链累计盈亏 / 还差多少）+ 进度条 +「当前持有 x 股 · 计划再买回 y 股」+ 分支列表（`本笔回本` 标签、回补批次那支标「回补批次」、节省额单独一行并注明不计入）；明细行 `TradeItem` 加 `data-chain="anchor|member"`（标签「回本链 · 还差 ¥x」/「已回本」/「归入回本链」），**锚点与归属行不再被默认 hideDone 隐藏**（还欠着账不算完成 → 62 行里可见从 33 变 35，e2e 已钉）；概览只渲染未结束且未回本的链（`overview-chains`），已结束/已回本的折成一行提示（`overview-chains-closed`）。单测 `domain/chain.spec.ts`（13 条，含用户「10 买 7 卖 / 5 买 7 卖」的例子与回补节省），e2e `[10]`/`[11]` 覆盖建链 → 归属 → 撤销 → 结束 → 重开 |
| 回本链 V9.49 价位槽 | **全自动归属、不落库、不用手动勾**（V9.46 的人工归属退成可选项，`chainLinks` 仍保留）。链之后**同股、同卖出价**的裸卖（先卖后买订单 C/D）自动挂回这条链，按它的 P 列各开一个**价位槽**；之后所有同股、**买入价正好等于该档**的买入（回补成交的虚拟批次、明细新增、导入）自动进槽，盈亏一路累加——用户原话「之后的每个 5 买都自动关联到 10 买 7 卖」。根裸卖的盈利按 P 列（空头回补）算、槽内批次按自己卖出时算，**各算一次不重复**；根的空头收益本身就是回补节省，不再另记 `savingCents`。槽的 `cover` 量直接扣待买单 `baseQty` → 回补完成自动 `repaid`、敞口自动关（用户拍板「不手动关」），会连带影响待买剩余金额 / 组池奖励 / 守恒式输入。`plannedQty` 有槽时只看槽里还欠多少（A/B 视为已完成）；没槽时沿用 V9.46 的「锚点股数 − 已归属买入」。多链共享同一价位 → 归给**锚点卖出日期最近**的那条；锚点批次不被别的链收编；有挂钩合成成交的裸卖走 V9.36 老路。`sell.rebuyPriceCents` 在 ledger 里提前算好（P 列 > 卖出价 − 间隔），链与待买共用同一口径。UI：`RepairBranch.kind='sell'`（`rootSellRow` / `cycles` / `memberRows`），链卡分支行写「7.00 卖 → 5.00 买回 · 卖了 x 次」，完成态文案 **【已不亏钱】**；明细行 `data-chain="branch"` 标「回本链 · 同价回补」并豁免 `hideDone`；挂单页待买行加 `[data-testid="rebuy-of"]`「回补 第 N 笔」+ `rebuy-chain`。单测 `chain.spec.ts` 新增 3 条（用户完整例 → 累计 +500 已不亏钱 / 未回补仍挂单欠 500 / 买入日期早于再卖不归链），baseline 19 条不动 |
| 挂单拆分 V9.50 | **卖单也能拆买**：先卖后买的单子可按价位拆成多笔买入（`buyTargets` 表 `buytarget:<卖单行>:<ts>`，Dexie v10、备份 schemaVersion 11、`validateBackup.checkBuyTargets`），与 V6 的 `extraTargets`（买单拆卖）对称。派生出的 `ledger.buySplits` 是**待买展示档**：没拆 = 整单一条（价 = 计划价 > P 列），拆了按 `at` 顺序分段、组池奖励并到最后一档（成交落档与总量约束见下一行 V9.51.1）；**合计 > 欠量 → 按欠量截断并标 `buyTargetOverflow`**。挂单页「今日挂单 / 可挂买」、买入建议（`buildBuySuggestions` 的输入从 orders 换成 buySplits，同价仍合并成一条）、概览的敞口列表**只认拆出来的档**；记成交按档取价、取量（账务仍是 `RebuyOrder`，orderId 不变，`BuySource.splitKey` 防同一卖单两档被当成重复来源）。编辑锁（用户拍板）：已落库的**买入份额 / 卖出份额只读**（表单 `disabled` + 「成交数量不可改」），只放开对手价（买单改目标售价、卖单改回补价）；「补买入」的空买入侧仍可填。拆出来的档用 `data-split-key` / `data-buy-split` / `[data-testid="buy-split-section"]` 标记，留空回退默认值的规则照旧 |
| 缺陷修复 V9.51.1 | 审查 V9.49/V9.50 时发现的四处口径问题，已修：① **链结束后的交易不再自动归链**——`collectPriceSlots` 拿 `chainLinks.closedAt` 的本地日期做边界，之后再卖 7 / 再买 5 都算独立交易（结束前的历史槽根与已发生的买回照旧生效），`plannedQty` 同时归 0；② **计划量扣已成交**——`slotPending` 只累加「还没买回」的股数，原来把已有回补成交的也算进「计划再买回」；③ **拆分档成交按价格落档**——`buildBuySplits` 先把每笔回补成交落到同价档位（价格对不上才按顺序补），避免 6 元档吞掉 5 元的成交；④ **拆分档总量受 `remainingQty` 约束**——被回本链同价买回盖住的那截不会再挂出来，拆分上限改用「卖出量 − 本行买入」（不是扣完链覆盖的 `baseQty`），链覆盖不再被误报成 `buyTargetOverflow`；⑤ 明细「买入拆分」的上限与账务同口径（`baseQty − 已拆`），「还没回补」显示不含组池奖励。回归：`chain.spec` 加「结束链后不归链」、`regressions.spec` 加「成交按价格落档」，272 条全绿 |
| 挂单改单 / 部分成交 V9.53 | **推荐挂单可以硬改，也可以只成交一部分**。① 买单建议（`buy:` 段）与卖单（`sell:` 段）每行都有「**改单**」按钮（`data-action="suggestion-plan"` / `sell-plan`，原来的「计划」改名），弹窗标题「改这一笔挂单」，价量存 `plans` 表（P8：**永不参与计算**，不回写 records / orders，不动盈亏与守恒式）——只影响这一行显示、今日挂单区间判断、复制清单 / CSV、以及「记成交 / 记卖出」的默认价量。买单建议的 key 是 `buy:股票:派生价`（`buildBuySuggestions` 在合并后统一套用一次计划：`qty = min(建议量, 计划量)`、`priceCents = 计划价`、`edited = true`，行上标「已改单」），所以改价后 key 仍然稳定、不会丢关联；**数量只允许往下夹**（往上会记不进去）。② 部分成交：`记成交` 走 `openExec`（单来源）或 `recordBuySuggestion`（多来源合并），`记卖出` 走 `recordLotSales`，三者都用 `Math.min(left, source.qty)` 按列表顺序分配，成交数量填小一点就是部分成交，剩余继续挂着；弹窗文案已写明「这条挂单 x 股：成交量填小一点就是部分成交」。③ 卖单的计划价量由 `mergeTargetRows` 套用（价 = 计划价、量 = min(来源量, 计划量)），所以挂单页的 `今日可挂卖`/越界判断/金额合计与行显示的 `卖 x × y` 都是改后的口径；待卖总量 / 守恒式仍按 ledger 原始 `targets`（计划不进账）。单测 `regressions.spec`「V9.53 推荐买单可以硬改价量，来源不变且数量不放大」；e2e `[8.2]` 改点 `[data-action="sell-plan"]` |
| 挂单页排序 / 来源展开 V9.54 | **先卖后买的待买排最前 + 默认展开来源**。① 标记：`RebuyOrder.sellFirst` / `BuySplit.sellFirst` / `BuySuggestion.sellFirst` 三层同源，口径写在 `ledger.ts` —— `sell.sellBeforeBuy \|\| ownLotCoverQty > 0`（卖出日早于或等于买入日、或压根没有买入批次的裸卖；先买后卖走 P 列的不算）。② 排序：`buildBuySuggestions` 末尾统一 `sellFirst` 优先、组内仍按价格升序、`key` 兜底稳定——今日挂单「可挂买」、待买卡、复制清单、CSV 一起生效；待买卡「逐笔回补状态与撤销」用稳定排序同口径（`orderedRebuys`），沙盒的 `buyToday` 也一样。③ 标示：买建议行 tag「先卖后买」（`data-testid="suggestion-sell-first"`，行上有 `data-sell-first="1"`），逐笔待买行在 `先卖后买` 与 `空头敞口 / 回补再买入` 之间二选一、敞口仍单独补一个红 tag；来源明细里把 `待回补` 改称 `先卖后买`。④ 推荐的「N 笔来源 · 查看明细」改成 `<details open>` 默认展开。单测 `regressions.spec`「V9.54 先卖后买的待买排最前」5 条。**V9.58 起逐笔回补收进挂单页底部「台账」折叠区，见「挂单页三组 V9.58」** |
| 编辑弹层保滚动 V9.55 | **用户明确要求：所有编辑弹窗都不许改变页面滚动位置**——「改完还要翻回去找太麻烦」。根因：animal-island-ui 的 `Modal` / `Drawer` 打开时给 body 写 `overflow:hidden`，本项目是普通文档流，文档高度当场塌成一屏、`window.scrollY` 被清零，关掉回不到原位。做法：`ui/scrollHold.ts` 的 `useScrollHold(open)`——**用 `useLayoutEffect` 抢在库锁 body 之前记下 `scrollY`**（换成 `useEffect` 就只能记到 0，这个坑别踩），全部弹层关掉后 rAF + 400ms 内最多 5 次重试补回来（库清 `overflow`、文档高度恢复后才滚得动）。**嵌套弹层要传合并后的布尔值**（抽屉里再开弹窗时 body 还锁着，中间那层不许抢着滚）；已被别的弹层锁住时直接沿用已有锚点。已接入：明细抽屉 + 新增弹窗 + 挂钩弹层（`TradesPage`）、记成交 / 改单 / 记回补 / 沙盒 / 两张挂钩弹层（`OrdersPage`）、新增股票（`ManageStocks`）。**以后新增任何 Modal/Drawer 都要接上，别再手写 scrollY**。**V9.57 补「锁定期钉住 body」**：光关后补滚不够——弹层开着的整个期间背景塌成一屏、遮罩底下显示的是页顶（开/关一次背景就跳上去再跳回来），iOS 上 `overflow:hidden` 还挡不住触摸拖遮罩。现在锁住时给 body 上 `position:fixed; top:-Y`（弹层门户都是 fixed 定位不受宿主影响），背景纹丝不动；恢复要**等库清掉 `overflow`** 才摘钉子（钉子挂着时文档高度恒为一屏，`scrollHeight` 判断永远不成立，别用它），**摘钉 + `scrollTo` 必须同一帧**，否则背景闪一下页顶；重入（回滚没落地又开新弹层）时钉子保持、回滚让给下一轮。`styles.css` 给所有 `[class*='animal-body']` 补了 `overscroll-behavior: contain`（原来只有抽屉有，Modal 内滚到头会把滚动链交给文档） |
| 改单撞价合并 V9.55 | **改单把两条待买改到同一个价，要重新合成一条**：数量相加、金额按最终价重算，**来源分开展示**（`sources` 一条不少）。第一层合并按「派生价」（改单前），所以在 `buildBuySuggestions` 套完计划之后又按（股票 + 最终价）归了一次组——`hit.members` 记住成员清单（每条成员原来的行身份 + 它自己那份数量），**行身份优先留「本来就落在这个价」的那条**（`buy:股票:价`），否则沿用第一条，保证计划不丢、不会改完刷新又弹回去。**改单/清除必须按份写回**（`OrdersPage.savePlan`）：合并行的计划价要写到每个成员身份上（同一个价）、数量按份额比例分（每份至少 1 股，`setPlan` 不收 0，合计 = 填的计划量），否则只有半边动、合并行立刻被拆回两行；「清除改单」要把成员的计划一起清掉。待卖那边 `mergeTargetRows` 本来就在套完计划后按有效价归组（`sell:股票:价`），不用改。单测 `regressions.spec`「V9.55 改单撞价后重新合并」3 条 |
| 价位槽认不出先后就不归链 V9.56 | **审计发现的口径漏洞（会击穿守恒式）**：V9.49 的「链之后同股同卖的裸卖 → 价位槽」两条 `after` 判断原来都写成 `日期为 null 也放行`。真实后果：R60–63 是老裸卖、卖出日期是 `=TODAY()` 公式没有缓存值（`soldAt === null`）→ 被当成「链之后的同价再卖」，槽又把**历史同价批次**（`buyDate` 空或更早）当成「已买回」→ `chainCover` 把这笔裸卖的待买自动关掉 → 敞口凭空少 500 股、**守恒式亮红灯**，链还因为这笔空头收益被顶成「已不亏钱」（概览把卡片折成一行）。修法：两条 after 判断都改成 **fail-closed**（`x.closeDate !== null && s.soldAt !== null && s.soldAt >= x.closeDate`；批次同理）——认不出先后就**不归链**，待买单留着；想归链可以人工指定（V9.46 `chainLinks`）。和 V9.47.1「卖出日期空着 → 保守地保留整张单」同一口径。修完 e2e 从 455 PASS / 4 FAIL 变成 **459 PASS / 0 FAIL**；单测 `chain.spec` 补 2 条（空日期裸卖、空日期批次） |
| 审计小修 V9.56 | 同一轮审计里修掉的（都带单测或 e2e 覆盖）：① **记回补成交连点两下会记两笔**——`execOrder` 弹窗原来没有在途保护（部分成交时第二次仍过 `remainingQty` 校验），加 `savingExec` 并禁用按钮。② **合并买入行改单会把量砍半**——预填用了「某个成员」的计划量（两条各 400 合成 800 时预填 400，「打开→不动→保存」就变 400），合并行改用整行现价现量。③ **来源列表重复 React key**——同一张卖单拆两档共用 `sourceRow`，撞价并进同一条建议后 `kind+row` 重复，key 带上 `splitKey`/股数。④ **待卖「合计」口径不一致**——合计走 `view.targets`（真实价）而行/预期收益已是计划口径，改成按行金额相加（V9.53 本来就这么写）。⑤ **`new Date('2026/1/5T12:00:00')` = Invalid → `at: NaN` 落库**（日期框认斜杠/点号写法），回补批次 `buyDate` 变 `NaN-NaN-NaN`、导出的备份因 NaN→null 连自己都恢复不了；统一先 `serialToIso` 补零再拼时间并兜有限性检查。⑥ **卖单「清除改单」没反应**——行 key 是当前价派生的，改完价换身份，只删当前 key 删不到任何计划；`TargetRow.planRefs` 记下这一行读过的整串计划身份，清除时逐个删。⑦ `ui/scrollHold` 重入丢锚点（400ms 内又开别的弹层会把半路位置当锚点）、`useFlashOnAppear` 定时器被顶掉导致闪灯常亮、`?price=` 空串被当成 0 分筛选——都修了 |
| 行关联 / 删除拦截 / 备份外键 V9.56 | 三处「行没了但关联还在」的洞：① **回滚导入只删 records**，而 `hedges/buyTargets/extraTargets/merges/chainLinks/plans` 全以行号为外键、导入又会**复用 Excel 行号** → 旧挂钩/拆分档/计划价静默套到下一次导入的另一笔交易上。现在 `domain/unlink.ts` 的 `cleanupRowLinks(rows, tables)`（纯函数、单测 `unlink.spec`）在同一个事务里清干净：卖出那笔没了整条挂钩作废、只删了被挂的批次就摘掉那条 item、合并组剩不到 2 笔就散组（挂在组上的 `merge:<id>@价` 计划一起清）、回本链锚点没了整条删而成员没了只摘成员（保留「已结束」）；价格型计划身份（`sell:股票:价`）认不出属于哪一行，**宁可不删也不误删**。批次里还记过回补成交的直接拦（先撤销）。② **软删被挂钩占着的批次**原来不拦，`ledger` 里 `lotByRow.get(it.row)` 找不到就 `continue`，挂账凭空消失、盈利从「暂缓」变回按 P 列结算——现在 `softDelete` 直接报错并点名「第 N 笔」和股数。③ **恢复备份只校验结构不校验引用**（`hedges` 指向不存在的行 → 静默失效、`soldLotId` 找不到成本 → 该笔盈亏变 null 不计入，界面却说恢复成功）：`validateBackup` 末尾加 `checkReferences`，悬空引用整包拒绝；`lot:exec:*` 虚拟批次与价格型 refId 认不出，不拦。**老备份若含悬空引用会被拒**，这是有意的（`ManageImport` 的回滚确认文案已写明会清哪些关联，错误也会弹出来不再静默） |
| 挂单页三组 V9.58 | **挂单页首屏按「钱在哪」重排（用户口径：先买后卖的钱都在股票里，手头现金只有卖出拿回来的那部分）**。买入侧分两组：**【应该买入】** = 先卖后买/带敞口的欠股（`domain/suggestions.ts` 的 `splitBuySuggestions`：`sellFirst \|\| 敞口`，敞口判定是防御性的——域内 `exposure` 实际只出现在先卖后买行）；**【锦上添花】** = 已完成批次的下一轮应买 + 先买后卖行里 P 列填了价的待回补（行上「P 列再买」标签）；**【应该卖出】** = 全部未卖份额（`targetRows`）。原「今日挂单 / 待买 / 待卖 / 敞口提示」四卡与 `next-round-buy` 小节删除；**越界档无法成交，折叠成一行摘要**（`must-out` / `bonus-out` / `sell-out`：N 档 · X 股 · 价格界，点开有完整行、可改单拉回区间内）；**逐笔回补状态与撤销收进底部 `[data-testid="rebuy-ledger"]` 折叠区，默认收起**——**e2e / 程序读它之前必须先 `d.open = true`，收起的 `<details>` 拿不到 innerText**。行渲染统一：真实走 `buySuggestionLine`（每行必有身份标签：先卖后买 / 下一轮 / P 列再买；全部来源是 next 的行带 `data-buy-level` 保深链，整行可点跳明细——`closest('button, summary, a, input, label')` 命中则不跳），沙盒走抽出来的 `sbBuyLine` / `sellLine`（沙盒不用 `buildBuySuggestions`：模拟行要保留「记为成交/删除」，模拟与真实同价不并条）；组池「可分配」与敞口提示并进应该买入卡脚；沙盒「＋ 模拟待买/待卖」挪进沙盒面板；复制清单/CSV 按三组顺序重排（CSV 类型列 = 应该买入/锦上添花/应该卖出）。下一轮档从「不给记成交」改为**可直接记成交**（它本来就是建议行，走 V9.49 的 `recordBuySuggestion` 路径）。单测 `regressions.spec` 2 条；e2e `[8]`/`[8.1.1]`/`[8.1.3]`/`[9.x]`/`[12.5]` 断言同步改写，smoke 与 accounting 全绿 |
| 回补覆盖统一 V9.57 | **所有「这笔卖还欠多少股」只在 `domain/cover.ts` 算一次**：`owed = 卖出量 − 本行买入覆盖`（V9.47.1）；`baseQty = owed − 同价真实买入覆盖`（V9.49 价位槽）；`openBaseQty = baseQty − 回补成交基础股`；`openExposureQty = max(0, owed − 真实覆盖 − 成交基础股 − 挂钩股)`；`deductQty = max(0, 成交基础股 − 已了结挂钩股) + 真实覆盖`（守恒式扣减）。**回补成交生成的虚拟批次不参与 cover**——它已经由 `execQty` 扣一次，再算进 cover 就是把同一笔股数减两遍（症状：order `baseQty` 600 / 真实欠 1000、敞口 200 / 真实 600、链计划 200 / 真实 600、守恒式 −200 vs −600）。**真实同价买入必须进守恒式扣减**（症状：targetQty 500 − 敞口 0 − 0 = 500，而净持仓 0）。`buildRepairChains` 改为返回 `{ chains, realCoverBySell }`，删掉 out 参数；`chainCover` 变量不复存在。价位槽按锚点**实际卖出过的价位**匹配（不再用加权均价）；「已结束」判据放进 `find`，已结束的同价链不再挡住另一条未结束的链。链分支的已实现盈亏包含 `hedgeClosed`（`realizedProfitOf` 与 ChainBinder 同源，原来成员的永久了结亏损不进链）。「记卖出」子成交已有待买的批次不再排下一轮（`buyBoard` 的 `childOrderLotIds`）；挂钩 UI 的「已买回」用 base `execQty − doneRewardQty`；`resetAll` 补清 `buyTargets`；备份校验补 `records.soldLotId / nextRoundOfRow` 外键。人工归属面板收进 `[data-testid="chain-manual"]` 折叠区（自动价位槽优先）。测试 301 条，smoke 460 PASS |
| 加载性能与收放动画 V9.60 | **预缓存 5082→3950 KiB（−22%）**：① `vite.config.ts` 的 `stripChineseFont500` 插件把 animal-island-ui 字体里中文 500 字重一档（~1.1MB）从库样式剥掉——**必须 `enforce: 'pre'`**：vite:css 的 transform 会先把 url() 换成资产占位符并发射字体文件，普通插件的 transform 看到的已经是占位后的 CSS（连文件名都没有），剥了也白发；剥掉后零星 `font-weight:500` 按 CSS 字体匹配规则自动落到 400 渲染，不需要改任何使用处。② `manualChunks` 把 react / dexie / animal-island-ui 拆成 `vendor-*` 三块——升级部署时 vendor 内容不变，HTTP 缓存与 PWA revision 都不重下；index JS 568→276KB。③ xlsx 本来就是 `import('xlsx')` 动态引入（420KB 只在导入/导出时加载），别改回静态。**明细页筛选收起**从 `.trades-filters[hidden]` 瞬切改成 grid-rows 连续收放（`.trades-collapse` / `.trades-collapse-inner`，同挂单页 V9.44 模式），内容 opacity/visibility 淡出 + `pointer-events:none`，e2e `[6.1]` 断言改查容器高度与 visibility。数据就绪首屏与切页沿用 `.app-main > *` 的 page-in，`prefers-reduced-motion` 照旧全退 |
| 统计进行度 V9.61 | 统计页新增三卡（`domain/gridStats.ts` 纯函数 + 单测）：①**网格进行度**（`[data-testid="grid-progress"]`）——完成轮次（批次 `remainingQty===0 && qty>0`，**回补虚拟批次也算一轮**）、进行中批次、每轮均盈（完成批次的自身盈利/完成数）、平均持仓天数（买入日→最后一笔卖出日）、待卖/待回补/敞口、最热价位；②**高成交点位**（`hot-levels`）——按（股票,买入价）聚合批次，完成次数降序→盈利降序→价位升序，条形图宽度按最大完成数归一，点行跳明细带 `stock+price+showDone`；③**近 12 个月盈利**（`profit-trend`）——复用 `ledger.monthly` 尾部 12 项，条高按绝对值、红盈绿亏。**盈利口径注意：进行度/点位用的是「批次自身卖出盈利」（`sell.lotId` 归属，不含裸卖与挂钩暂记负盈利），与 `totals.profitCents` 总账口径不同，界面上已注明别对数**。统计页数据只认启用股票（按 enabledIds 过滤 lots/sells）。e2e 钉值：fixture 最热 = 三一重工 19.53 · 完成 1 轮 |
| 拆分缺省价与子档标示 V9.62 | **拆一档理想情况只需点确认**（用户要求：必要已知信息全走 placeholder）：两个拆分面板的价格都有缺省推导——卖出目标：E 列价 →（没填）**买入价 + 该股间隔**（V9.49 同口径）；买入拆分：卖单已派生的回补价（P 列 > 卖价−间隔）→（连推导条件都不满足才要求手填）；推导值同时是 placeholder 和留空默认值（V9.48 口径）。股数缺省仍是「还能拆的量」（V9.51）。**子档绑定标示**：明细抽屉「买入拆分」每档标「第 N/M 档」；挂单页建议行来源明细里拆分来源标「第 N 档」（从 splitKey `rb:sell:行#N` 解析）；挂钩面板每行占位从「0」改成「≤可挂量」（留空仍 = 不挂，防误挂满）。**拆单逻辑审计结论（2026-10-27）**：可靠性靠三层防线——面板层夹到还能拆的量（V9.51）、ledger 层 `buildBuySplits` 再夹（rawCap = 卖出量 − 本行买入，链覆盖不算超额，V9.51.1）并标 `buyTargetOverflow`、删除子档后已成交份额按价格回落到其它档/整单不丢；改单只动显示不动来源（P8）；回滚导入/恢复备份的关联清理见 V9.56——口径无需改动 |
| 锚点 P 档自动归链 V9.63 | **修「高买低卖后低位盈利不与亏损相加」**：原来价位档只能由「链之后的同价裸卖」创建——用户亏损建链后如果**直接记成交买回**（或明细新增 / 下一轮买入）、中间没有再出现同价裸卖，P 档就永远不存在，之后买在这个价位的批次和它们的多次卖出**全部不归链**（链卡亏损固定、低位盈利不推进）。现在 `collectPriceSlots` 把锚点卖单的回补价（P 列）直接立为**无根槽**：日期边界 = 锚点最后一笔卖出日（fail-closed），用户结束的链不收，同价有根槽已存在时跳过（合并防重）。配套口径：①无根槽分支的 `qty` = 归进来的买入股数（有根槽仍是根的欠量）——亏损分摊按它走；②无根槽的**回补节省** = 锚点清算价 − 档价 × 买入股数（只展示不进进度，有根槽不补——根的空头收益就是节省，补了双算）；③`plannedQty` 的「有槽」判据改为**有根槽**——只有无根 P 档时沿用「锚点股数 − 已归属买入」且把 P 档批次计入已归属（否则「已 5 块买回 500」还提示计划再买 500）；空日期裸卖那种「槽没形成」的欠量不在此列（它自己的待买单仍在，V9.56）。链卡无根槽分支显示「P 档 5.00 买回 · 买 N 股（手持 x）· 卖了 y 次」+「锚点 P 档 · 卖出盈利逐笔累加」。单测 `chain.spec` +2（exec 买回后多价多次卖出累加 125000 / 明细新增归链 + 结束链不归） |
| Excel 模板与导出 V9.64 | **模板下载 + 明细按原表头导出，导入↔导出闭环**（用户要求：其他人下载模板填数导入；明细按 Excel 表头一一对应导出）。①`io/parseWorkbook.ts` 新增 `TEMPLATE_HEADERS`（股票/日期/买入价/买入份额/目标售价/实现份数/实现盈利/卖出日期/提前卖的买价——即解析别名表的第一别名，**模板/导出/导入三处同源，改列名只改这里**）、`buildTemplateWorkbook()`（【交易记录】表头 + 【填写说明】表——导入只读第一个表）、`exportRecordsWorkbook(rows)`（按表头拼好的行 → xlsx 字节）。②管理页导入区有「下载 Excel 模板」（`[data-action="download-template"]`，xlsx 二进制走 `ui/csv.ts` 的 `downloadBytes`）。③明细页「导出 Excel」（`[data-action="export-excel"]`）按当前筛选导出【交易记录】格式：日期写 YYYY-MM-DD 文本（解析器两种都认）、价格写数字、lot 派生值优先（份额/目标价），盈利列 = rawProfitCents ?? 卖出盈利；导出的文件**改完可直接再导入**（行身份 股票+买入日期+买入价+份额 匹配，同身份更新卖出侧）。闭环有单测：模板可解析 0 行缺列为空、导出→解析字段一一对应（`excelTemplate.spec`）。注意：xlsx 二进制下载别走 `downloadText`（会加 BOM）；e2e 里起 dev 服务前必须确认 5199 没有上一轮的僵尸 vite（HMR 中间态会出假告警） |
| 交互减负 V9.65 | **确认类弹窗按 Enter 直接触发主操作**（`ui/enterSave.ts` 的 `enterSubmit`，只认 INPUT 的回车，按钮/下拉面板不受影响）：记买入/记卖出成交、改单、记回补成交、沙盒表单、新增一笔——六个弹窗的容器都挂了 `onKeyDown`，保存函数自带的在途保护（`savingExec` 等）防连按。**统计页日历的年月记进 localStorage**（`ezgrid.statsCal`）——切页回来不再重置到本月（**V9.72 已移除**：每次打开都定位东八区今天所在的月份）。**e2e 健壮性修复**：之前用 heredoc 打补丁时 Bash 工具会吃掉一层反斜杠，四条断言的正则被写成 `/\\s+/g`（匹配字面反斜杠，静默失效、断言变弱）——已全部修回 `/\s+/g`；**教训：给 smoke.mjs 打带反斜杠的补丁一律走 Write 写临时脚本**，别用 heredoc。新增断言：导入区模板下载按钮、明细页导出 Excel 按钮、弹窗 Enter 保存并关闭。未实施的简化建议（低优先）：挂单页行内拆分入口、带筛选深链跳明细时滚回顶部、大台账时 buildLedger 增量化 |
| 行内拆分与深链回顶 V9.66 | **挂单页行内拆分，免跳明细抽屉**（上轮简化清单第 1 项落地）：`components/SplitModal.tsx`——`kind='buy'` + sellRow 拆先卖后买的买回（buyTargets），`kind='sell'` + lotId 拆批次待卖（extraTargets）；缺省价/股数与抽屉 V9.62 同口径（派生回补价 > 卖价−间隔 / E 列价 > 买入价+间隔，股数=还能拆的量），档列表带「第 N/M 档」+删除。入口：**单一订单来源**的【应该买入】行与**未合并且有剩余**的【应该卖出】行的「拆分」按钮（`[data-action="split-open"]`；撞价合并/多批次行不显示——来源不唯一去明细拆）。挂单页的 `useScrollHold` 合并布尔已把 `splitTarget` 算进去（V9.55 规矩：新弹层必接）。**跨页深链跳明细自动回顶**（第 2 项）：`App.tsx` 的 `goTrades` 在跨 tab 时先 `scrollTo(0)`——落到顶部筛选区自动展开；明细页内部筛选点击不走 `goTrades`，不会把人顶上去。e2e：行内拆分全流程（打开→缺省价 7.71→拆→删→关）+ 深链回顶断言。**坑：给 smoke.mjs 打补丁不要用 heredoc**（Bash 工具吃反斜杠，会写出 `
` 真换行和 `/\\s+/g` 这类坏正则），一律 Write 临时脚本；新弹层的确认按钮记得加 `data-action`（footer 在 testid 容器外面，testid 选择器够不到） |
| 守恒式 R7 | `Σ待卖 − 待补敞口 − 空头回补基础股 = 净持仓`；`净持仓 = Σ买入(含回补批次) − Σ卖出`。空头回补基础股 = 空头单成交里 (qty−rewardQty) 部分 + 同价真实买入覆盖，**两部分都既抵了敞口又以批次进了待卖**，扣回防双算；已永久了结的挂钩股不扣（批次份额已不在待卖） |
| 导入幂等 | v9.20 决策 C：`domain/importPlan.ts` 按行身份（股票+买入日期+买入价+有效份额，D 列派生值折算）匹配——同 key 跳过、身份命中则**更新卖出侧字段**（importKey/nanoId 不变）、身份对不上才新增。审计走 import-update 来源。改这个逻辑先跑 `importPlan.spec.ts` |
| 账户 | **V9.32 已删除**（只按一个账户做）：没有 accounts 表/账户筛选/顶部选择器，`records` 就是全部数据；`accounts` 表在 Dexie v7 里整表丢弃，老备份带 `accounts` 段直接忽略（schemaVersion 7） |
| 合并同价买单 V9.45 | **只做关联，不改数据**：明细抽屉里几笔**同股票、同买入价、还没卖完**的批次可以勾选合并（`merges` 表 `merge:<锚行号>`，Dexie v8）；`records` 各自的数量/买入日期一分不动。挂单页「待卖」（今日挂单 + 常驻待卖 + 复制清单 + CSV）按 `domain/merge.ts` 的 `mergeTargetRows` 合并显示：**数量/金额/预期盈利相加，日期取组内最早买入日**，`data-merge-group` 标合并行、点击跳最早那笔。组合并条件是**还有 ≥2 笔在卖**（有剩余、未删除、买入价仍一致）——卖到只剩一笔自动散开，但关联保留（回补/恢复后又能合上）；目标价不同的（手动拆过）不跨价合并。计划价：优先读 `plan:<merge:<组>@<价>>`（合并行自己的计划），没有就尝试把成员原有的同价计划数量相加；不同价则不给计划（一张单装不下两个价）。沙盒模拟行永不合并。合并只影响挂单提醒——价格树/概览汇总照旧按原始 targets 算。e2e `[8.1.3]` 用柳工 9.61 的 16/22 行合并成 10.68 × 800、校验最早 2026-03-20 与解除恢复 |
| 下一轮应买 V9.47 | **卖完的老批次也要提醒买**（网格一轮一轮做）：`domain/buyBoard.ts` 的 `buildNextRoundBuyRows` 给每个**卖完的真实批次**（`lot:<行>` 且 `remainingQty === 0`）按**买入价 C 列**排一档应买，数量 = 建仓量（超卖夹到批次量）。用户拍板的三条：价用 C 列（不是「卖出价 − 间隔」）、纳入卖完的批次 + **已回补完**的单（`remainingQty === 0 && execQty > 0`，行上标「回补过一轮」）、同价合并**复用 V9.45 的 merges 组**（组内 ≥2 笔都是卖完候选才合，数量相加、日期取最早、`anchorRow` 跳最早那笔；只剩一笔自动散开，关联不动）。**还没回补完的行直接跳过**——那张 P 列待买单已经在提醒、价位还不一样，并列会把同一笔钱提示两遍。回补虚拟批次（`lot:exec:*`）与沙盒行不参与。**纯展示、不碰账**：不进 `ledger.orders` / 待买剩余金额 / 组池奖励 / 守恒式 / records，所以 baseline 与单测数都不受影响；`key` 是 `buy:<行>` / `buy:merge:<组 id>`（只活在内存，不落库、不是 ID 前缀约定的一部分）。界面（`OrdersPage`）：今日挂单的「可挂买」把区间内档位并进来（组标签注「含已完成批次 N 条」，越界计数 `outCount` 也算它），待买卡下方常驻 `[data-testid="next-round-buy"]` 小节列全部档（行 `[data-buy-level=<锚行>]`、`data-merge-group`、蓝「下一轮」标签、**不给「记成交」**——它不是一张待买单）；复制清单加「【今日可挂买 · 已完成批次下一轮】」，CSV 加类型「应买（下一轮）」。**顺带修**：点这些行跳明细会落到「已完成」行，而明细默认 `hideDone` 把它藏掉 → 深链落空；`TradesPage` 现在对 `idFilter` 命中的那一行豁免 hideDone（与软删豁免同一思路）。e2e `[8]` 钉了小节存在、档数 ≥5、并入可挂买、R60-63 不重复提示、无「记成交」、深链恰好命中 1 行。**V9.58 起该小节并入挂单页「锦上添花」组、档位可直接记成交，见「挂单页三组 V9.58」** |
| 计划价 P8 | plans 只影响展示/导出，永不参与计算 |
| 软删除 | `deletedAt` 非空的行不参与一切派生；导入幂等按 importKey，同 key 不覆盖 |
| 基准 | `defaults.ts` BASELINE 只对「26年网格记录」fixture 成立，金额 ±1 元容差（E 列三位小数取整）；改任何派生逻辑跑 `io/baseline.spec.ts` 是红线 |
| 价格树 | **逻辑层** `TreeTrunk.tsx`（数据聚合 aggregate → groupLevels、视野/交互/命中/hover 预览/e2e 桥/风格注册切换）+ **样式层** `treeStyleAtlas.ts`（图鉴素雅风：细锥双线干+淡水彩、统一弧线枝、干上泡牌价签、单行衬线注记）、`treeStyleSketch.ts`（手绘抖动风，V9.18~21 存档：木色粗干+树皮排线+树轮+装饰叶+云+沸腾）与 `treeStyleAxis.ts`（数轴风，**V9.25 起默认**：弃树意象，Apple 简约；V9.25.3 丰满化——冷白微渐变底+整步淡网格骨架、发丝轴两端渐隐、渐变枝+光环软投影端点、轴对侧价位 chip、hover 整行色带（TreeFrame.hover 由逻辑层传入）。V9.23：滚轮/捏合缩放**锚定指针**（`zoomToSpan`；桥 `zoomBy` 保持正中缩放旧语义）；图例按钮循环切三风格（数轴→图鉴→手绘），偏好存 localStorage `ezgrid.treeStyle`（不落台账库）。V9.25：**点击传价格区间**（TreePick lo~hi 分）——单档跳 `price=`、聚合组跳 `priceLo/priceHi`（明细页四个价格字段 OR 落区间即命中，与精确 price 同口径）；hover 预览 V9.26.2 已按用户要求移除（点击跳转保留，热区=拾取圆+注记文字）。聚合档数展示：数轴风=**枝上垂直刻线**（一道=一档，封顶 8 道，V9.26.2 取代「·N档」文字）、图鉴风=枝上小点、手绘风=叶。合并粒度由风格 `cardRowPx`（图鉴/数轴 27、手绘 34）按缩放推算——放大时聚合枝自动分散回原档位数；注记 买/卖 价×份额、已成交「已盈利±¥xx」=该价位 soldProfitCents 合计；e2e 桥 `canvas.__tree`：levels/span/center/panX/panXBy/setView/pickAt/zoomBy/projectPrice/**style**（projectPrice 返回所在合并组的 repCents——点击跳的是组内代表档）。命中检测 = 拾取圆（圆心距离最近者胜）+ 枝梢注记文字热区（`bin.note`，数轴风），等距才按 待卖→待买→已成交。**V9.31 数轴改「格子进度条」**（用户拍板）：待买/待卖不再画枝线，改成**一格 = 一档**的小方格进度条（`CELL`5px / `CELL_GAP`1.5 / `CELL_MAX`8），聚合几档就长几格、由内向外逐格变淡；注记（买/卖 价×份额）一律排在格子**外侧**，且**先量注记宽度再定格子数**（`room`），塞不下的档数紧跟格子标「+N」（`BranchBin.over`）——绝不允许文字压格子；轴对侧价位 chip 已删，刻度数字改成**骑在轴上**（10px 淡灰 + 纸色挖穿），两侧留 `AXIS_HALF`16px 通道。已成交保持灰短枝+圆点不变，注记追加「卖出 N 次」（`BranchBin.times` = 组内 soldCount 之和）。概览树加**年份限制**：年份来自 `ledger.sells` 的卖出日期，Select 放图例条，**只筛已成交**（待买/待卖是当前挂单，不随年份消失），空值默认「全部」。e2e 桥新增 `bins()`（count/over/times）与 `year()` |
| 理想可卖到 | **V9.29 用户拍板：由金额改股价** = 该股待卖里的**最高目标价**（`StockSummary.targetMaxPriceCents`，派生自 `targets`，无待卖为 null；口径只在 `ledger.ts` summarizeByStock，`baseline.spec.ts` 钉了柳工 ¥11.48）。含义 = 股价涨到这里待卖全部出清。数轴风画**琥珀点线**横贯 + 左下 chip（`TreeFrame.idealCents`，与昨收紫虚线并列的两条参考线），图鉴/手绘风没有价格刻度 → 退回画布左上角只读角标。只做展示，不参与任何计算 |
| 手动新增 / 编辑（V9.35） | 日期解析**收 `-` `/` `.` 与全角斜杠、月日可一位数**（`edit.ts: isoToSerial`），输出永远补零成 YYYY-MM-DD；新增一笔打开时**日期默认今天**、股票默认当前筛选。
先卖后买的行抽屉页脚多一个**「补买入」**：一键把买入价=回补价（P 列）、买入份额=卖出量、买入日期=今天填好再进编辑；**普通「编辑」绝不预填买入侧**——只想改卖出侧的人不该因为保存把买入写进台账（当初做成自动预填，e2e 里改一行目标价就把整行变成批次、连带盈利/敞口全变）。新增卖出的「回补价」placeholder 直接显示推导值（卖出价 − 该股间隔），「目标售价」显示买入价 + 间隔；日期字段旁有「今天」快捷键 |

| UI 基础控件 V9.38 | **下拉**用 `ui/Select.tsx`（不用组件库的 Select：库面板横向浮在触发框右侧，390 宽下两侧都出屏）。面板在触发框正下方就地展开，下方不够向上翻转，左右按 `getBoundingClientRect` 夹进视口，`max-height` 取可用空间并自己滚；触发器保留 `role="combobox"`、选项 `role="option"`（e2e 靠这个选股票/年份）。**日期**用 `ui/DateField.tsx`：手输框（认 `- / .` 与全角斜杠）+ 日历按钮唤起原生 `input[type=date]`（`showPicker()`，失败退回 focus），选完按 ISO 回填；日历按钮 `preventDefault` 防止 `<label>` 激活抢焦点。明细抽屉编辑与新增一笔的日期格都用它 |
| 沙盒模式 V9.39 | **只预览、不写库**：挂单页右上「沙盒」开关（`[data-sandbox-toggle]`）；打开后 `sandboxLedger = buildLedger(真实 records + 模拟 records, 真实 hedges + 模拟 hedges)`，自动派生的待买/待卖也一起进预览。模拟条目在 `domain/sandbox.ts` 的 `SandboxState.items`（**内存态**，刷新/恢复备份/清库即清空），预览行号从 `SANDBOX_ROW_BASE = 300000` 起；`kind:'sell'` = 模拟待买（先卖后买：成交价 + P），`kind:'buy'` = 模拟待卖（假设买入：买入价 + 目标价，目标价空按间隔推）。「＋ 模拟待买 / ＋ 模拟待卖」弹窗默认昨收价、昨收 ± 该股间隔、100 股、今天；模拟行紫色虚线（`.line.sandbox-row` / `.sandbox-mark`）、不可跳明细。**模拟挂钩**复用 `HedgeBinder mode="sandbox"`（标题「沙盒挂钩预演」），可挂真实未卖批次或模拟批次，结果立即反映到挂单页四项指标与概览横幅（`[data-testid="sandbox-banner"]`：已实现盈利 / 理想可卖到 / 理想剩余可赚的真实 → 预览差值）；价格树用 `<TreeTrunk ledger={viewLedger}>` 重画、`__tree.ideal()` 跟着变。**记为成交**：`commitSandboxItem` 把该条转成真实手动记录（100000 段）写明细；挂着模拟批次时先一起转正（通知里 `committed > 1`），再用真实行号写 `hedge:<newRow>` + 审计「沙盒挂钩转正」，写完必须 `setHedges` 同步内存。模拟条目不进备份、不写 audit；清空模拟/退出沙盒只动内存。e2e 覆盖「未挂 +250 → 挂钩 10.89 批次 −1,945 / 最高卖价 11.48→11.38 → 记为成交 100001 → 刷新清空」 |
| 编辑抽屉滚动 / 输入法 V9.40 | **抽屉打开会丢滚动位置**：animal-island-ui `Drawer` 打开时给 body 写 `overflow:hidden`，而页面是普通文档流（`.app` 只有 `min-height:100%`）——文档高度塌成一屏，窗口 `scrollY` 被浏览器清零，关掉后也回不去。`TradesPage` 在 `open()` 里先记 `window.scrollY`，抽屉**真正关闭**（`current === null`，不是 `openRow`——行被筛掉时抽屉也会关）后一帧 `scrollTo` 补回来。**输入法避让**：`ui/viewport.ts` 的 `useKeyboardInset(open)` 监听 `visualViewport`，把键盘高度写进 `--kb-inset`、可见高写进 `--kb-vh`、面板高写进 `--ed-h`；Drawer 的 `height` prop 传 `var(--ed-h, 84vh)`（内联样式支持 CSS 变量），`styles.css` 的 `.trades-edit-drawer` 用 `bottom: var(--kb-inset)` + `max-height: calc(var(--kb-vh) - 8px)`，键盘弹出时面板整体抬到键盘上沿、高度收进可见区；`.animal-body` 的 `scroll-padding-bottom` 保证聚焦最下面几行时输入框不被页脚挡住。e2e `[7.2]` 用 `Object.defineProperty(visualViewport, 'height')` 模拟键盘并断言面板几何与滚动复原。**V9.55 起滚动复原抽成 `ui/scrollHold.ts` 的 `useScrollHold`，所有弹层统一走它，见下面「编辑弹层保滚动 V9.55」** |
| PWA 更新 V9.40 | `vite.config.ts` 的 `registerType` 从 `autoUpdate` 改成 `prompt`：**新版本只提示、绝不自动 reload**（旧 autoUpdate 在部署后强制刷新页面，编辑到一半会丢弹窗和滚动位置）。`main.tsx` 的 `onNeedRefresh` 只弹「手动刷新页面后生效」，每小时 `reg.update()` 照旧检查。用户手动刷新后新 SW 才接管。**别改回 autoUpdate**——用户明确要求「数据更新后只有在手动刷新时才更新页面数据」 |
| 布局 V9.41 | **删全局「网格交易」header**（`App.tsx` 不再渲染 `.app-header`，`--header-h` 只剩 `env(safe-area-inset-top)`；`.app-main` 自己让出状态栏安全区）。**概览首屏重排**：股票 tab 置顶（原「选股 · 当前股票汇总」标题行删除）；树上方只留高频四项（已实现盈利 / 理想可卖到 / 理想剩余可赚 / 今年共卖），树用 `height: calc(100dvh − --nav-h − 20px − safe-top)` 铺到导航上沿（390×844 画布实测 568px）；可卖/待补/净持仓/已实现 + 回本链下移到树下方，全局三格/标签等低频内容继续往下，必须滚动才看得到。**统计 · 成交日历**当日明细行首加红框「卖出」chip（`.side-chip.sell`），成本文案改「买入成本」（日历只按卖出日归集） |
| 挂单吸顶 V9.42 / V9.44 | 下滑超过 96px 把挂单页吸顶块（标题 + 沙盒面板 + 选股/昨收/涨跌停设置）收成**一行摘要**（`[data-testid="orders-compact"]`：股票 · 昨收 · 涨停 · 跌停 · 沙盒标记），回顶 24px 内恢复完整布局。阈值带回差 + rAF 节流；摘要只读，切股/改价要回顶（点摘要平滑回顶）。**V9.44 修「顶部抽搐闪烁」**：根因是收放直接 `display:none` 改文档高度，浏览器滚动锚定把 `scrollY` 补偿回阈值内 → 收→放→收 连环触发。现在 ①`html, body { overflow-anchor: none }` 关掉锚定；②摘要常驻 DOM、设置块不再 `hidden`，用 `.orders-compact-slot` / `.orders-setup-collapse` 的 `grid-template-rows: 0fr↔1fr`（`--dur-3`）连续收放，摘要淡入 + 上移 4px，`visibility` 过渡隐藏不可点；③滚动监听走 rAF，收放期间不会被打断。e2e `[8.1.2]` 钉了收起高度 44px、摘要可见性/内容、仍吸顶、回顶复原与昨收保留，并新增抖动检查（0→300→0 小步滚动时 `is-compact` 翻转 ≤3 次、`landed === 300`） |
| 管理页入口 V9.44 | 管理页从「一排 tab」改成**按钮入口**：`ManagePage` 先渲染 4 个 `.manage-item`（`[data-manage-entry]` = stocks / import / checks / backup，带图标 + 名称 + 一句说明），点进去才渲染对应分区，顶部 `.manage-bar` 有「‹ 管理」返回按钮（`[data-testid="manage-back"]`）。不再用 `Tabs`；离开管理 tab 再回来会回到入口列表（组件卸载，不记忆上次分区）。e2e 里进分区要先点入口、换分区要先点返回——`nav('manage')` 在同 tab 时不会重挂载，别指望它重置 |
| 明细吸顶 V9.42 | **删除明细页搜索框**（原「搜股票名 / 行号」）：连带 `TradesPage` 的 keyword 过滤、搜索条件 chip、URL `q` 参数一起删（`TradesQuery` 不再有 `q`）。下滑超过 96px 把股票 tab / 状态筛选 / 条件 chips 整块用 `.trades-filters[hidden]` 收掉，只留「明细 x / y 行」标题（吸顶高 42px）；回到 24px 内恢复。排序 / 导出 / 新增仍在那张卡里，随页面自然滚走，回顶一起回来。e2e `[6.1]` 钉了搜索框不存在、收起与恢复、排序离开视野、标题仍吸顶。**V9.60 起收起改成 grid-rows 连续收放（同挂单页 V9.44），断言改查 `.trades-collapse` 容器高度与 visibility，见「加载性能与收放动画 V9.60」** |
| 动效 V9.37 | 统一缓动 `--ease-soft / --ease-back` + 三档时长（`--dur-1/2/3`）；只动 transform / opacity / 色彩，不动 layout（唯一例外是删除那一行用 max-height 收高度）。**切页带方向**：`.app-main[data-dir=forward\|back]` → `page-in-forward / page-in-back`，方向由 App.tsx 比较 tab 序号得出。**明细行三态**用 `data-anim` 属性驱动（样式在 styles.css）：`new` = 新增落位 + 微光（承接「弹窗收成一条明细」）、`leaving` = 删除向右滑出并收高度（**先播 300ms 动画再真删**，别直接消失）、`done` = 刚完成洗一层青。通用 hook：`ui/motion.ts` 的 `useFlashOnAppear(keys)`（首帧不闪、依赖用 key 签名避免每帧重跑）。底部导航短横线常驻 + scaleX 过渡、图标弹跳；挂单页回补成交的那行同样会闪。`prefers-reduced-motion: reduce` 时全部退化为瞬切。 |

## 记账与挂单完整性 V9.49（覆盖上文旧描述）

- 导入时 `sourceRow` 是永久内部 ID；新买单碰到旧行号时分配未占用 ID，原 Excel 行号存 `excelRow`（老记录回退 `sourceRow`）。已有后续成交的行不允许被导入改写；已回补订单不允许导入减少卖出量至已回补量以下或清空回补价。
- 挂单支持「记卖出」：新行 `soldLotId` 指向原真实/回补批次，只扣来源库存，不重复创建买入。后续买回继续产生虚拟批次，多轮自动继承回本链。父成交已有后续卖出时，修改关键买侧字段、删除、撤销回补、回滚外部依赖所在批次均拒绝；先撤销后续成交。恢复关联卖出检查来源剩余量。
- 已卖份额出现净亏损即建链，包含部分卖出、尚未回补的挂钩亏损，无须等清仓/回补。后续盈利仍只计已完成买卖；回补节省不计进度。同一回补跨多个锚点时按实际归属股数分配，每份库存/盈利只能进一条链，多次卖出按 FIFO 消耗归属份额。`plannedQty` 取当前欠回补量与初始未回补份额的较大值，不把多轮累计买入误当初始回补。结束后的新回补不自动归入已结束的链。
- 明细按行汇总全部关联卖出，不再被最后一笔覆盖；抽屉列出来源与关联成交。回本链锚点、成员和相关裸卖不被「隐藏已完成」挡住。
- 待卖缺目标价按买入价+间隔推导；裸卖缺 P 且未明确标已回补时按卖价−间隔推导待买。缺真实成交价仍报缺失，不能捏造成交价。
- 待卖按股票+有效挂单价自动合并（不同买入成本也合并）；待买将待回补和下一轮建议按同价汇总，保留来源可追溯。计划价、计划量、区间过滤、复制/CSV、金额统计使用同一口径；拆分/计划限量后的来源贡献量同时截断。
- 下一轮建议成交落一笔真实买入，`nextRoundOfRow` 标明来源，部分成交只消耗相应份额；软删后额度恢复，恢复时防止重复占用。回补/合并成交在事务内重新读账校验额度，失败整笔回滚。
- **第三项策略待用户重新定义，保持现状**：原单已回补、回补批次尚未卖出时，原单是否继续出现「下一轮」仍沿用旧候选规则。本次不改裸卖基于 P 列的既有盈利口径。
- 备份 `schemaVersion: 11`（V9.50 起），新增可选行字段（`nextRoundOfRow`）与 `buyTargets` 表的结构校验，兼容旧备份。Dexie 已升到 v10（只加 `buyTargets` 表，无迁移）。回归覆盖 `regressions.spec.ts` 与 `e2e/accounting.mjs`。

## 弹窗默认值 V9.48

- 有明确数值/日期默认值的输入留空（含纯空格）时，保存使用框内默认值；手填非空值优先，非法值和显式 0 仍走原校验，不能悄悄回退。
- 新增一笔：`domain/formDefaults.ts` 的 `manualFormDefaults` 同时提供 placeholder 与提交默认值，`resolveManualForm` 仅用于新增。买入默认 8.01 元、卖出默认 8.58 元、700 股、日期今天；目标/回补价按实际采用的价格和该股间隔派生，回补价优先关联买入价。可选买入信息全部空白时**不生成买入批次**，开始填写任一项后，其余项默认 8.30 元 / 本次卖出数量 / 今天。
- **V9.51 少填**：买单数量默认跟着**实际采用的买入价**走（`deriveBuyQty`，6000 / 价 手数化；8.01 → 700、5.00 → 1200），改价后数量与目标价同时变，留空点确认即可；卖单数量仍默认 700。拆分面板的股数默认是**还能拆的量**（批次剩余 / 未回补欠量 − 已拆出去的档），填超过直接夹到剩余量并在提示里说明，不再靠事后截断标异常。
- 普通编辑里的「元、股数、YYYY-MM-DD」仅为格式提示，清空字段继续表示清空；不得给普通编辑补买入默认值。
- 拆分目标默认当前批次目标价/剩余量；挂单计划默认建议价/待买剩余量或待卖量；回补成交默认回补价/剩余量/未成交奖励量（明确填 0 表示不买奖励股）。
- 沙盒默认昨收价（未确认昨收时 8.10）/100 股/今天，目标或回补价空白按当前实际采用价格与间隔推导。新增股票间隔空白默认 0.57 元；股票名称与股票选择仍须明确指定。
- 日期编辑占位统一用格式文字，新增与沙盒才显示今天；不要再把固定历史日期作为默认值提示。9 条 `formDefaults.spec.ts` 和 e2e 留空提交后的 IndexedDB 只读核验覆盖此行为。

## ID 前缀约定

`stock:` `lot:<row>` `sell:<row>` `target:<lot|extraId>` `rb:sell:<row>` `exec:<orderId>:<ts>`
`et:<lotId>:<ts>` `plan:<refId>` `batch:<ts>` `hedge:<sellRow>`（V9.26）
`merge:<锚行号>`（V9.45 同价买单合并组；`merge:<组 id>@<目标价分>` 是合并行的计划 ref）
`chainlink:<锚行号>`（V9.46 回本链归属，只存 memberRows + closedAt；派生链 id 是 `chain:<锚行号>`，不落库）
`buytarget:<卖单行>:<ts>`（卖单拆买，只存价位+股数；派生展示档是 `rb:sell:<行>#<buyTarget ID>`，默认档 `rb:sell:<行>`，不落库）
`sandbox:<seq>:<ts>`（V9.39 仅预览；预览行号 = 300000 + seq，绝不落库）。备份
schemaVersion 11（V9.50 加 buyTargets；V9.49 加行级成交来源；V9.46 加 chainLinks；V9.45 加 merges；V9.32 去掉 accounts）。`validateBackup` 现在逐表校验 records / stocks / 回补成交 / 计划 / 拆分目标 / **拆分买入** / **挂钩** / **合并组** / **回本链归属**（V9.32 起；之前只查前两张，`hedges: [{}]` 能过校验、恢复后 `for..of h.items` 直接白屏）。Dexie schema 改动必须递增 `db.ts` 里的 version()（老库
自动升级，不写迁移）。

## 已知取舍 / 已知坑（设计如此，别当 bug 修）

- 回补批次是虚拟批次：明细页没有对应行、不能行内编辑；要改买入日期/价格只能撤销成交重记。
  虚拟批次 sourceRow 从 200000 起，手动行从 100000 起——两者都逼近时先扩段位。
- 导入身份匹配会把「同股+同买入日期+同买入价+同份额」的多笔按次序配对；Excel 里买侧信息
  改了任何一项才会新增并存行（这是有意的：买侧变了就是另一批买入）。
- 超卖（soldQty > 批次量）会标 `oversell` 异常（v9.20 起），守恒式也会红灯。
- 日期列只接受 ≥20000 的序列号（1954 年后）与合法日期文本；价格误入日期列按缺失处理。
- 概览底部「数据只存在本机浏览器」：长期不打开 IndexedDB 可能被浏览器清理，靠每周导出备份兜底。
- **沙盒是纯内存态**（V9.39）：切 tab 不丢，但刷新页面 / 恢复备份 / 清空数据库都会清掉；模拟条目
  不进备份、不写 auditLogs、不进明细，只有每行「记为成交」才真正写库。这是用户要的「不生效，仅供预览」。
- **回本链不会自己长**（V9.46）：只有**人工归进这条链**（或从链上「＋ 新增一笔」）的交易才算进度，
  同股票的其它低位买卖照旧独立统计——链显示「还差 ¥x」不代表没赚钱，代表这些钱没被归属过来。
  回补价差（savingCents）永远只是展示数字，不参与任何结算。
- **animal-island-ui 的 `Tag` 不透传 `data-*`**（只透传 className/style/onClick/size 等声明过的 prop）：
  给 Tag 加 `data-xxx` 在 DOM 上找不到。e2e 对沙盒挂钩标签用 `.hedge-entry`；普通 div 行上的
  `[data-sandbox-row]` 不受影响。
- **Dexie 事务只能碰声明过的表（V9.54 踩过）**：`recordRebuy` / `recordLotSales` / `recordBuySuggestion`
  的事务体里都调 `currentLedger()`（重建整本账做额度校验），而 `currentLedger()` 会读 records / stocks /
  rebuyExecutions / hedges / extraTargets / chainLinks / **buyTargets**——V9.50 加表时漏同步，
  点「记成交 / 记卖出」直接抛 `NotFoundError: The specified object store was not found`。
  现在三处统一用 `useApp.tsx` 的 `LEDGER_TX_TABLES()`，**再加派生输入表时只改这一处**；
  恢复备份的整库事务同样要列全。
- **导入不要用组件库的 `Upload`（V9.52）**：它内部是隐藏 input + 程序 `click()` + 只写扩展名的
  `accept`，iOS / 微信 WebView 里点开选择器后文件会被全部过滤成灰的，表现就是「无法选择文件」。
  **V9.52.1 进一步**：`<label htmlFor>` + `display:none` 的 input 在部分手机 WebView 里点击仍无反应，
  最终形态是**透明 input 直接铺满整个触发区域**（`position:absolute; inset:0`，label 只作
  `position:relative` 容器、内容层 `pointer-events:none`）——手指点的就是原生 input 本身，不依赖
  label 转发、不依赖任何 JS `click()`。`accept` 同时写上 MIME 与 `application/octet-stream`，onChange
  里清空 value 以便重复选同一文件；桌面端拖拽（`onDrop` 冒泡到 label）保留。e2e 仍用
  `input[type="file"]` 塞 fixture（透明铺满不影响 `DOM.setFileInputFiles`）。
  **V9.59 独立模式（PWA）点击无响应**：浏览器标签页正常、添加到主屏幕后点文件选择没反应——
  ① 全透明（`opacity:0`）input 在独立模式的原生激活偶尔不吃 tap，透明度改 **0.01**（肉眼不可见
  但算「可见」）并加 `z-index:1`；② 程序化 `click()` 在独立模式里历史上不可靠，兜底顺序是
  `showPicker()`（Safari 16+ 正规 API，独立模式可用）→ `click()`，统一在 `ui/pickFile.ts` 的
  `openFilePicker`，**必须在 tap 的 click 手势里调用**；③ label 的 onClick 做「谁被点了」分诊——
  tap 正常落在 input 上时 target 就是它、原生路径已唤起，直接 return（防止双重唤起），命中测试
  被独立模式跳过时 target 是 label，preventDefault 后兜底唤起。**恢复备份的「从 JSON 恢复」
  原来就是 display:none + `fileRef.click()` 形态（独立模式必挂），已改成同一套 overlay + 兜底；
  accept 补了 `application/json,text/plain`——只写 `.json` 扩展名在部分 WebView 里文件是灰的。
  以后任何「点这里选文件」入口都照这套抄，别用组件库 Upload，别用 display:none。**

## 设计决定记录（2026-10-24 用户拍板，接手 agent 不要擅自推翻）

- **A 组池账户维度**：~~加~~ → **V9.32 撤销**：账户功能整体删除，键回到 `股票|成本分`，老键前缀自动剥掉。
- **B 回补建批次**：自动建。回补成交派生虚拟批次（目标价=成交价+间隔）回到待卖清单，
  取代旧 D5「不新增批次」。守恒式相应改为「Σ待卖 − 待补 − 空头回补基础股 = 净持仓」。
- **C 导入幂等**：提交时按行身份匹配更新卖出侧字段（importPlan.ts），不改 importKey 本身
  （nanoId/深链保持稳定）。
- **D 小缺陷批次**：已修——日历「今天」用本地时区、记成交文案区分敞口/批次、超卖标异常、
  日期列序列号阈值 20000。**V9.38 起删除「载入内置示例」**：`public/demo/26年网格记录.xlsx`
  是真实台账，不再随站点发布；e2e 改用 `tests/fixtures` 本地塞文件。
- **E 先卖后买挂钩**（2026-10-25 拍板，V9.26）：裸卖须**手动指定**挂到未卖的高位批次
  （可多笔、合计=卖出量）；挂着的批次按（卖价−买价）暂记负盈利并退出待卖，裸卖盈利暂缓；
  ~~记回补成交即自动复原~~ → **V9.36 改为「买回那截永久了结」**（批次不复活、亏损留在合计盈利里，
  撤销成交才回到挂住状态）；一直不买回才视为真实亏损。全部纯派生，不存解除状态。
- **F 回本链口径**（2026-10-26 拍板，V9.46）：链在**首次亏损卖出成交时**建立（一直不买回，亏损也留在账上）；
  进度**只累计已完成的买卖净盈利**，回补价差（卖 7 买 5 省下的钱）**只显示不计入**——两条一起算会出现
  「界面显示已回本、现金仍少 500」；买回没卖出的部分只算持仓。独立录入的交易**人工指定归属**、
  从链上发起的**自动继承**，**每份盈亏只归属一次**；全局「已实现盈利」每笔只算一次，链卡不再重复加一遍。
  界面固定四个数：原始亏损、后续净盈利、合计还差多少、当前实际持仓。
- **G 先卖后买看份额不看日期**（2026-10-26 拍板，V9.47.1）：卖出日期早于买入日期是**合法记法**，不是数据错误；
  只要本行买入份额盖得住卖出份额，就视为已回补 = 已完成（撤掉待买单、不再标待回补，随即成为 V9.47 的
  下一轮应买档）。别再拿 `sellBeforeBuy` 当异常报，也别为了日期顺序把这类行留在待买里。
- **H 回本链价位槽**（2026-10-26 拍板，V9.49）：C/D 这类「同价再卖」的先卖后买订单**自动挂回**那条
  高买低卖的链，按 P 列开价位槽；之后**所有**同股、同价的买入（回补成交 / 明细新增 / 导入，不分入口）
  自动归槽、累计盈亏，不用手动关联；回补完成即视为已完成、待买单自动关（用户原话「不手动关」）。
  多链共享同一价位时归给锚点卖出日期最近的那条；锚点批次自己永远不会被别的链收编。


## 完整台账 Excel（2026-10-27 用户确认）

- 新入口在管理备份：全量 XLSX 导出与预览后整库恢复；普通导入也识别该格式。明细筛选导出、旧模板/CSV 增量导入、JSON 备份保留。
- `domain/ledgerSnapshot.ts` 定义全量派生输入和只读核对视图，`io/ledgerWorkbook.ts` 负责版本化 Excel 编解码与严格校验。格式版本 1、计算口径版本 2，兼容旧口径 1 文件；文档见 `docs/完整台账Excel.md`。
- 固定 `sourceRow`/各表 id 是文件中的永久身份；物理行和界面序号不是外键。每表带原始顺序列，排序后仍按原顺序还原，避免同时间事件与派生虚拟批次变化。
- 人工关系与成员规范化分表；**空 hedges 父行保留**（禁用自动挂钩）。自动有效挂钩/回本链/价位槽仅导出到 `核对_` 表，恢复绝不能写入人工表。
- 核对表是可见快照，不在 Excel 内实现领域公式。恢复前重算并显示字段差异，可下载完整重算表；合法修改允许恢复。结构、重复身份、外键、类型/金额股数、循环批次引用等不合法则整包拒绝。
- 唯一写库仍是 `useApp.restoreBackup`，多表+计算设置同事务替换；恢复前 UI 自动下载当前 JSON 快照。`deriveSellPrice` 现在持久化到 meta，JSON schemaVersion 11 新增可选 settings；原审计 ID 保留。设置切换同时写审计。
- 沙盒、行情昨收/涨跌停会话、页面状态、字体偏好不进账务文件。无跨台账增量合并。
- 回归：`io/ledgerWorkbook.spec.ts` 覆盖真实 62 行 CSV、排序、人工与自动关系、快照差异和非法文件；`e2e/accounting.mjs` 经真实 IndexedDB 验证空库恢复、重复恢复、来源/历史/虚拟批次与完整链一致。

## 拆单与导出审计修复（2026-10-27，优先于历史版本说明）

- 新卖出保存 `RawRecord.soldTargetId`，按来源档扣 `extraTargets` 已成交量；旧子卖出按同批次同价匹配。多档来自同批次也可一起成交。撤销恢复档位，改单成交价不改变来源。
- 新回补保存 `RebuyExecution.buyTargetId`（默认档 `default:<orderId>`），分档 key 使用固定 target ID，不再使用位置序号。新成交按来源优先、旧成交按价格，余量顺序冲抵；`BuySplit.executedQty` 只计基础股，`baseRemainingQty` 单列基础欠量。只拆部分时余量保留默认价，奖励只加最后一档。
- 合并成交按订单累计已分配基础股/奖励股；单档成交也保存来源并校验档位额度。新增「基础成交不超基础回补量」检查；奖励预算改为历史价组的实际奖励支出 ≤ 累计盈利，不再把已买回奖励与剩余容量比较。
- `domain/tradeState.ts` 集中判定完成与已卖完：父批次经子卖出卖光可完成；子明细自己保留待回补状态；本行有待回补不完成，回本链豁免隐藏规则不变。事务重建账本使用与页面相同的 `deriveSellPrice` 设置。
- 普通解析支持旧明细 CSV 的「已卖 / 成交价」，缺列不更新已有卖出字段，显式空单元格仍可清空。新明细 Excel/CSV 为查看格式，带用途标记并拦截增量导入；明细页优先提供完整台账导出。完整 Excel 新增两类成交来源档列，旧文件按兼容逻辑重算并预览差异；旧成交无法推知的历史来源不猜。
