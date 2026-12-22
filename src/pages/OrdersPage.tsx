import { useLayoutEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import { Check, CircleX, LoaderCircle, RefreshCw } from 'lucide-react'
import { allocatePlan, bookingContributions } from '../domain/booking'
import { BookingCheck, useBookingCheck } from '../components/BookingCheck'
import { Button, Card, Input, Modal, Tag, notificationOpen } from '../ui/kit'
import { Select } from '../ui/Select'
import { useApp } from '../store/useApp'
import { activeStocks } from '../domain/stocks'
import { recordNoLabel, type RecordNoIndex } from '../domain/recordNo'
import { isHedgeable } from '../domain/hedge'
import { limitRange } from '../domain/limit'
import { centsToYuan, toCents } from '../domain/money'
import { inputOrDefault } from '../domain/formDefaults'
import { mergeTargetRows, type TargetRow } from '../domain/merge'
import { buildBuySuggestions, compareBuyPrice, consumedNextRounds, splitBuySuggestions, type BuySuggestion } from '../domain/suggestions'
import { buildNextRoundBuyRows } from '../domain/buyBoard'
import { buildBuyWindow, selectBuyWindow } from '../domain/buyWindow'
import { GRID_MODE_LABEL } from '../domain/gridStrategy'
import { buildNanoIdIndex } from '../ui/nanoid'
import { buildTradeSourceIndex, tradeSourceLink, type TradeSourceLink } from '../ui/tradeLinks'
import { toCsv } from '../ui/csv'
import { saveTextWithNotice } from '../ui/saveFileNotice'
import { useFlashOnAppear } from '../ui/motion'
import { todayIso, money, price, qty, signedMoney, tone } from '../ui/format'
import { DateField } from '../ui/DateField'
import { StatusChip } from '../ui/StatusChip'
import { useScrollHeader } from '../ui/scrollHeader'
import { transitionView } from '../ui/transitions'
import { enterSubmit } from '../ui/enterSave'
import type { TradesQuery } from '../ui/nav'
import type { RebuyOrder } from '../domain/types'
import { HedgeSheet } from '../components/HedgeBinder'
import { RebuyExecModal, type RebuyExecEditing } from '../components/RebuyExecModal'
import { manualCloseSessionPatch } from '../domain/quoteSession'

/** 行内按钮不让冒泡到整行的「跳明细」点击上 */
function stopWith(fn: () => void) {
  return (e: { stopPropagation: () => void }) => {
    e.stopPropagation()
    fn()
  }
}

/** 已买回的批次只供来源核对，不列入待买建议。 */
interface ChainDoneBuy {
  key: string
  priceCents: number
  qty: number
  /** 真实行号；回补成交用来源卖单行，回补批次没有行号 */
  row: number | null
  /** 这一笔的类型文案：回补成交 / 回补批次 / 归链买入 */
  source: string
}

function SourceDetails({ link, goTrades, compact = false }: { link: TradeSourceLink; goTrades: (q: TradesQuery) => void; compact?: boolean }) {
  const label = link.query ? `查看 ${link.rows.length} 笔来源` : '来源记录不可用'
  return <Button
    type="text"
    size="small"
    data-action="view-sources"
    aria-label={compact && link.query ? `筛选 ${link.rows.length} 笔来源` : label}
    data-source-count={link.rows.length}
    data-source-rows={link.rows.join(',')}
    disabled={!link.query}
    onClick={stopWith(() => { if (link.query) goTrades(link.query) })}
  >
    {compact ? '筛选' : label}
  </Button>
}

function OrderHeading({ title, color, rows, amountLabel, amountTestId }: {
  title: string
  color: 'app-orange' | 'app-red' | 'app-blue'
  rows: readonly { qty: number; amountCents: number }[]
  amountLabel: string
  amountTestId: string
}) {
  const shares = rows.reduce((sum, row) => sum + row.qty, 0)
  const amountCents = rows.reduce((sum, row) => sum + row.amountCents, 0)
  return (
    <div className="order-heading">
      <div className="sec-head">
        <strong>{title}</strong>
        <Tag size="small" variant="soft" color={color}>{rows.length} 档</Tag>
        {shares > 0 && <span className="sec-sub num">{qty(shares)} 股</span>}
      </div>
      {shares > 0 && (
        <div className="order-head-total num" data-testid={amountTestId}>
          {amountLabel} {money(amountCents)}
        </div>
      )}
    </div>
  )
}

/** 批次显示名：真实批次用「第 N 笔」；虚拟回补批次单独标注（V9.43） */
function lotLabel(lotId: string, index: RecordNoIndex): string {
  if (lotId.startsWith('lot:exec:')) return '回补批次'
  return recordNoLabel(Number(lotId.replace('lot:', '')), index)
}

type PlanAmountRow = {
  priceCents: number
  qty: number
  amountCents: number
  originalQty?: number
  originalAmountCents?: number
}

/** 只展示改单前后同口径的量、均价和金额；缺原推荐时保持静默。 */
function planChangeText(row: PlanAmountRow, edited: boolean): string | null {
  if (!edited || row.originalQty === undefined || row.originalQty <= 0 || row.originalAmountCents === undefined) {
    return null
  }
  if (row.originalQty === row.qty && row.originalAmountCents === row.amountCents) return null
  const originalAverage = Math.round(row.originalAmountCents / row.originalQty)
  return `改单前 原均价 ${price(originalAverage)} × ${qty(row.originalQty)} 股 / ${money(row.originalAmountCents)} → 现 ${price(row.priceCents)} × ${qty(row.qty)} 股 / ${money(row.amountCents)}`
}

export function buyOrderProgressText(
  rowQty: number,
  order: Pick<RebuyOrder, 'baseQty' | 'rewardQty' | 'execQty' | 'doneRewardQty' | 'remainingQty'>,
): string {
  const planQty = order.baseQty + order.rewardQty
  const rewardProgress = order.rewardQty > 0
    ? `（基础 ${qty(Math.max(0, order.execQty - order.doneRewardQty))} / ${qty(order.baseQty)} 股，奖励 ${qty(order.doneRewardQty)} / ${qty(order.rewardQty)} 股）`
    : ''
  return `本次计划 ${qty(rowQty)} 股 · 本单累计已补 ${qty(order.execQty)} / 计划 ${qty(planQty)} 股${rewardProgress} · 尚欠 ${qty(order.remainingQty)} 股`
}

function OrderFacts({
  amountLabel,
  amountCents,
  amountTestId,
  progress,
  progressTestId,
  change,
  changeTestId,
}: {
  amountLabel: string
  amountCents: number
  amountTestId: string
  progress?: string | null
  progressTestId: string
  change?: string | null
  changeTestId: string
}) {
  return (
    <div className="order-facts tiny muted">
      <span className="num" data-testid={amountTestId}>{amountLabel} {money(amountCents)}</span>
      {progress && <span className="num" data-testid={progressTestId}>{progress}</span>}
      {change && <span className="num order-change" data-testid={changeTestId}>{change}</span>}
    </div>
  )
}

export interface OrdersViewPosition {
  y: number
  openDisclosures: string[]
}

export function OrdersPage({
  goTrades: navigateToTrades,
  restorePosition,
  onLeaveForTrades,
}: {
  goTrades: (q: TradesQuery) => void
  restorePosition?: OrdersViewPosition
  onLeaveForTrades?: (position: OrdersViewPosition) => void
}) {
  const pageRef = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    if (!restorePosition) return
    const open = new Set(restorePosition.openDisclosures)
    pageRef.current?.querySelectorAll<HTMLDetailsElement>('details[data-order-disclosure]').forEach(details => {
      details.open = open.has(details.dataset.orderDisclosure!)
    })
    window.scrollTo({ top: restorePosition.y, behavior: 'instant' })
  }, [restorePosition])

  const goTrades = (query: TradesQuery) => {
    const open = pageRef.current?.querySelectorAll<HTMLDetailsElement>('details[data-order-disclosure][open]') ?? []
    onLeaveForTrades?.({ y: window.scrollY, openDisclosures: Array.from(open, details => details.dataset.orderDisclosure!) })
    navigateToTrades(query)
  }
  const {
    ledger,
    recordNo,
    stocks,
    executions,
    records,
    ordersSession,
    patchOrdersSession,
    previousClose,
    recordRebuy,
    recordLotSales,
    recordBuySuggestion,
    removeRebuy,
    savePlans,
    merges,
    plans,
  } = useApp()
  /** 点「裸卖待挂钩」标签打开的绑定弹层（V9.30；null = 关着） */
  const [hedgeRow, setHedgeRow] = useState<number | null>(null)
  // 顺序与启停都跟随「管理 · 股票」
  const stockNames = useMemo(() => activeStocks(stocks).map((s) => s.name), [stocks])
  const { stockName } = ordersSession

  // 跳明细以 nanoId 定位（V9.4）：行级唯一 id，与明细页筛选同源
  const nano = useMemo(() => buildNanoIdIndex(records), [records])

  const effectiveStock = stockNames.includes(stockName) ? stockName : stockNames[0] ?? ''
  const stockIndex = stockNames.indexOf(effectiveStock)
  /**
   * V9.72：左右滑动页面切换股票（顺序 = 下拉选择框）。
   * 左滑 → 上一只，右滑 → 下一只；第一只不能左滑、最后一只不能右滑。
   * 只有横向位移明显大于纵向、且起点不在输入框/按钮/横向滚动区时才生效，避免误触。
   */
  const swipeRef = useRef<{ id: number; x: number; y: number; axis: '?' | 'x' | 'y' } | null>(null)
  function switchStockBy(delta: number) {
    const next = stockNames[stockIndex + delta]
    if (!next || next === effectiveStock) return
    transitionView(() => patchOrdersSession({ stockName: next }))
  }
  function onOrdersPointerDown(e: ReactPointerEvent<HTMLDivElement>) {
    if (e.pointerType === 'mouse' && e.button !== 0) return
    const target = e.target as HTMLElement
    if (target.closest('input, textarea, select, button, a, label, summary, canvas, [contenteditable="true"], [role="combobox"], [role="option"], [data-no-swipe], .app-select-panel, .filter-chips, .trade-swipe, .orders-compact')) return
    // 起点在横向可滚动容器里：交给原生横向滚动，不切股票
    for (let el: HTMLElement | null = target; el && el !== e.currentTarget; el = el.parentElement) {
      const style = getComputedStyle(el)
      if (/(auto|scroll)/.test(style.overflowX) && el.scrollWidth > el.clientWidth + 2) return
    }
    swipeRef.current = { id: e.pointerId, x: e.clientX, y: e.clientY, axis: '?' }
  }
  function onOrdersPointerMove(e: ReactPointerEvent<HTMLDivElement>) {
    const d = swipeRef.current
    if (!d || d.id !== e.pointerId) return
    const dx = e.clientX - d.x
    const dy = e.clientY - d.y
    if (d.axis === '?') {
      if (Math.abs(dx) < 10 && Math.abs(dy) < 10) return
      d.axis = Math.abs(dx) > Math.abs(dy) * 1.4 ? 'x' : 'y'
      if (d.axis === 'x') e.currentTarget.setPointerCapture?.(e.pointerId)
    }
    // 横向手势里纵向也跑太多 → 更像滚动/斜拖，放弃
    if (d.axis === 'x' && Math.abs(dy) > 40) swipeRef.current = null
  }
  function onOrdersPointerUp(e: ReactPointerEvent<HTMLDivElement>) {
    const d = swipeRef.current
    if (!d) return
    swipeRef.current = null
    if (d.id !== e.pointerId || d.axis !== 'x') return
    const dx = e.clientX - d.x
    const dy = e.clientY - d.y
    if (Math.abs(dy) > 40) return
    if (dx <= -64) switchStockBy(-1)
    else if (dx >= 64) switchStockBy(1)
  }
  const cfg = stocks.find((s) => s.name === effectiveStock)
  const lastClose = ordersSession.closes[effectiveStock] ?? ''
  const confirmedCents = ordersSession.confirmedCents[effectiveStock]
  const quoteState = previousClose.byStock[effectiveStock] ?? 'idle'
  const quoteLabel = { loading: '正在获取昨收', success: '已获取昨收，点击重新获取', error: '获取昨收失败，点击重试', idle: '自动获取昨收' }[quoteState]
  const QuoteIcon = { loading: LoaderCircle, success: Check, error: CircleX, idle: RefreshCw }[quoteState]
  const computedRange = limitRange(confirmedCents, cfg?.priceLimitType ?? 'unknown', cfg?.customLimitPct)
  const savedLimit = ordersSession.overrides[effectiveStock]
  const range = savedLimit
    ? { upCents: savedLimit.up, downCents: savedLimit.down, pct: computedRange?.pct ?? 0 }
    : computedRange
  const stickyRef = useScrollHeader('is-compact')

  const view = ledger
  const sourceIndex = useMemo(() => buildTradeSourceIndex(nano, view.lots, executions), [nano, view.lots, executions])
  const openSources = (link: TradeSourceLink) => { if (link.query) goTrades(link.query) }
  const orders = useMemo(() => view.orders.filter((o) => o.stockName === effectiveStock), [view.orders, effectiveStock])
  /** V9.37：刚记了回补成交的待买单闪一下——状态变了给个落点提示 */
  const justRebought = useFlashOnAppear(
    useMemo(() => orders.filter((o) => o.execQty > 0).map((o) => o.sourceRow), [orders]),
  )
  /** 台账逐笔列表按回补价从高到低，同价保持原顺序。 */
  const orderedRebuys = useMemo(
    () => [...orders].sort((a, b) => b.rebuyPriceCents - a.rebuyPriceCents),
    [orders],
  )
  const summary = view.byStock.find((s) => s.stockName === effectiveStock)
  /** 可挂钩 / 可改挂的裸卖：没买入批次、有卖出量、一次都没回补（与有没有待买订单无关，V9.32） */
  const nakedOpenRows = useMemo(() => {
    const execByRow = new Map<number, number>()
    // V9.57：挂钩只作用在「基础股」上；奖励股是额外买入，不算已买回欠量
    for (const o of orders) execByRow.set(o.sourceRow, Math.max(0, o.execQty - o.doneRewardQty))
    const set = new Set<number>()
    for (const r of records) {
      if (r.deletedAt || r.stockName !== effectiveStock) continue
      if (isHedgeable(r, execByRow.get(r.sourceRow) ?? 0)) set.add(r.sourceRow)
    }
    return set
  }, [orders, records, effectiveStock])

  const within = (p: number) => (range ? p >= range.downCents && p <= range.upCents : false)
  const zone = (p: number): '区间内' | '无区间' | '越界' => (range ? (within(p) ? '区间内' : '越界') : '无区间')

  /** V9.45：同价未卖完批次在提醒里合成一条（数量相加、日期取最早） */
  const targetRows = useMemo(
    () =>
      mergeTargetRows({
        targets: view.targets.filter((t) => t.stockName === effectiveStock),
        lots: view.lots,
        merges,
        plans,
      }),
    [view.targets, view.lots, effectiveStock, merges, plans],
  )

  // 与卖档/下一轮/逐笔台账使用同一个选股范围，再做建议合并与区间判断。
  const buySplits = useMemo(() => view.buySplits.filter(b => b.stockName === effectiveStock), [view.buySplits, effectiveStock])
  // 未确认昨收时列出全部卖档，确认后只推荐区间内的档位。
  const sellShown = !range ? targetRows : targetRows.filter((r) => within(r.priceCents))
  const sellOut = range ? targetRows.filter((r) => !within(r.priceCents)) : []
  /**
   * V9.47：卖完的老批次，股价回到买入价那一档也要提醒买一次（网格一轮一轮做）。
   * 基础份额不进orders；奖励使用组池尚未分配余额，实际成交后才进库存。
   */
  const nextRound = useMemo(
    () =>
      buildNextRoundBuyRows({
        lots: view.lots,
        orders: view.orders,
        sells: view.sells,
        merges,
        consumed: consumedNextRounds(records),
        groups: view.groups,
      }).filter((r) => r.stockName === effectiveStock).sort(compareBuyPrice),
    [view.lots, view.orders, view.sells, view.groups, merges, effectiveStock, records],
  )
  const buySuggestions = useMemo(() => buildBuySuggestions(buySplits, nextRound, plans, view.groups), [buySplits, nextRound, plans, view.groups])
  /**
   * V9.58 挂单页三组：**应该买入** = 先卖后买（或带敞口）的档——卖出拿回来的钱就欠着这些股；
   * **锦上添花** = 已完成批次的下一轮应买 + 先买后卖行里 P 列填了价的待回补（「P 列再买」），
   * 是拿这一轮的钱再投一轮。切分口径在 `domain/suggestions` 的 `splitBuySuggestions`。
   */
  const exposedOrderIds = useMemo(() => new Set(orders.filter((o) => o.exposure).map((o) => o.id)), [orders])
  const { mustBuy, bonus } = splitBuySuggestions(buySuggestions, exposedOrderIds)
  const buyWindow = buildBuyWindow({ lots: view.lots, stockName: effectiveStock, intervalCents: cfg?.intervalCents, range })
  const { today: mustToday, outside: mustOut, excluded: mustExcluded } = selectBuyWindow(mustBuy, buyWindow)
  const { today: bonusToday, outside: bonusOut, excluded: bonusExcluded } = selectBuyWindow(bonus, buyWindow)
  const excludedBuyPlans = [...mustExcluded, ...bonusExcluded].filter(r => r.edited)
  const buyGroup = (r: BuySuggestion) => mustBuy.includes(r) ? '应该买入' : '锦上添花'
  const excludedReason = buyWindow.referenceCents === null ? '' : `计划买价须低于最低持仓成本 ${price(buyWindow.referenceCents)} 元`
  const buyRangeText = buyWindow.todayRange
    ? `今日可选买价 ${price(buyWindow.todayRange.downCents)}～${price(buyWindow.todayRange.upCents)} 元`
    : range ? '今日涨跌停区间内没有符合条件的买价' : '获取或填写昨收后可查看今日范围'
  const buyFilterText = range
    ? mustExcluded.length + mustOut.length > 0
      ? `本组已筛除 ${mustExcluded.length + mustOut.length} 档（低于成本 ${mustExcluded.length} 档 · 区间外 ${mustOut.length} 档）`
      : `本组当前可选 ${mustToday.length} 档`
    : ''
  const singleBuyProgress = (r: BuySuggestion): string | null => {
    if (r.sources.length !== 1) return null
    const source = r.sources[0]
    if (source.kind !== 'order') return null
    const order = orders.find((candidate) => candidate.id === source.id)
    if (!order) return null
    return buyOrderProgressText(r.qty, order)
  }
  const sellProgress = (r: TargetRow): string | null => {
    const lots = [...new Set(r.lotIds)].flatMap((id) => {
      const lot = view.lots.find((candidate) => candidate.id === id)
      return lot ? [lot] : []
    })
    if (lots.length === 0) return null
    const totalQty = lots.reduce((sum, lot) => sum + lot.qty, 0)
    const soldQty = lots.reduce((sum, lot) => sum + lot.soldQty, 0)
    const remainingQty = lots.reduce((sum, lot) => sum + lot.remainingQty, 0)
    return `本次计划 ${qty(r.qty)} 股 · 批次累计已卖 ${qty(soldQty)} / ${qty(totalQty)} 股 · 剩余 ${qty(remainingQty)} 股`
  }
  /**
   * V9.80（用户口径）：应该买入里同时「统计」回本链已完成部分的买入价与数量——
   * ① 先卖后买待买单已经记过的回补成交；② 归进链里的真实买入 / 回补批次。
   * 只算还开着、且仍欠股或还有计划买回的链（人工结束 / 已无后续计划的不再堆历史），
   * 已包含在待买行里的剩余量不算「已完成」；回补批次与回补成交按 execution id 去重。
   */
  const chainDoneBuys = useMemo<ChainDoneBuy[]>(() => {
    const openSellRows = new Set<number>()
    for (const r of mustBuy) for (const s of r.sources) if (s.kind === 'order') openSellRows.add(s.row)
    const chains = view.repairChains.filter((c) =>
      c.stockName === effectiveStock && c.closedByUserAt === null &&
      (c.plannedQty > 0 || c.relatedSellRows.some((row) => openSellRows.has(row))),
    )
    const seen = new Set<string>()
    const out: ChainDoneBuy[] = []
    const push = (d: ChainDoneBuy) => {
      if (d.qty <= 0 || seen.has(d.key)) return
      seen.add(d.key)
      out.push(d)
    }
    for (const chain of chains) {
      for (const b of chain.branches) {
        if (b.kind === 'sell') continue
        push({
          key: b.key,
          priceCents: b.buyPriceCents,
          qty: b.qty,
          row: b.row,
          source: b.kind === 'rebuy' ? '回补批次' : '归链买入',
        })
      }
    }
    for (const e of executions) {
      const order = orders.find((o) => o.id === e.orderId)
      if (!order || order.stockName !== effectiveStock) continue
      const owner = view.repairChains.find((c) => c.relatedSellRows.includes(order.sourceRow))
      if (!owner || owner.closedByUserAt !== null) continue
      push({
        key: `exec:${e.id}`,
        priceCents: e.priceCents,
        qty: e.qty,
        row: order.sourceRow,
        source: '回补成交',
      })
    }
    return out.sort((a, b) => b.priceCents - a.priceCents || a.key.localeCompare(b.key))
  }, [view.repairChains, mustBuy, executions, orders, effectiveStock])
  /**
   * V9.99：已全部回补的底仓做T——在「锦上添花」区用底仓做T青色标记回顾该轮的买入(回补)腿和卖出(再卖)腿。
   * 只读展示：不改 sellShown / 账务，再卖目标仍留在「应该卖出」里可记卖出。
   */
  const baseTDonePriceGroups = useMemo(() => {
    type BuyLeg = { key: string; buyPriceCents: number; qty: number; profitCents: number; date: string }
    type PriceGroup = { key: string; sellPriceCents: number | null; sellQty: number; buyLegs: BuyLeg[] }
    const map = new Map<string, PriceGroup>()
    for (const o of orders) {
      if (o.stockName !== effectiveStock || o.strategyMode !== 'baseT') continue
      if (o.execQty <= 0 || o.remainingQty !== 0) continue
      const execs = executions.filter((e) => e.orderId === o.id).sort((a, b) => a.at - b.at)
      if (execs.length === 0) continue
      const lotIds = new Set(execs.map((e) => `lot:exec:${e.id}`))
      const sellTarget = view.targets.find((t) => lotIds.has(t.lotId) && t.qty > 0)
      const sellPriceCents = sellTarget ? sellTarget.priceCents : null
      const gk = sellPriceCents != null ? `p:${sellPriceCents}` : `o:${o.id}`
      let g = map.get(gk)
      if (!g) {
        g = { key: gk, sellPriceCents, sellQty: 0, buyLegs: [] }
        map.set(gk, g)
      }
      for (const e of execs) {
        g.buyLegs.push({
          key: `bt-buy:${e.id}`,
          buyPriceCents: e.priceCents,
          qty: e.qty,
          profitCents: sellPriceCents != null ? (sellPriceCents - e.priceCents) * e.qty : 0,
          date: new Date(e.at).toISOString().slice(0, 10),
        })
        g.sellQty += e.qty
      }
    }
    const groups = [...map.values()]
    for (const g of groups) {
      g.buyLegs.sort((a, b) => b.buyPriceCents - a.buyPriceCents || a.key.localeCompare(b.key))
    }
    groups.sort((a, b) => {
      if (a.sellPriceCents == null && b.sellPriceCents == null) return a.key.localeCompare(b.key)
      if (a.sellPriceCents == null) return 1
      if (b.sellPriceCents == null) return -1
      return b.sellPriceCents - a.sellPriceCents
    })
    return groups
  }, [orders, executions, view.targets, effectiveStock])
  /** V9.58：越界档无法成交，折叠行只报数量与价格界 */
  const outSummary = (rows: readonly { priceCents: number; qty: number }[]) => {
    const lo = Math.min(...rows.map((r) => r.priceCents))
    const hi = Math.max(...rows.map((r) => r.priceCents))
    return `${rows.length} 档 · ${qty(rows.reduce((a, r) => a + r.qty, 0))} 股（价 ${price(lo)}~${price(hi)}）`
  }
  /**
   * V9.93（§7 空态四因）：买入/锦上添花「没有可挂档位」时，区分
   * 未确认昨收 / 无欠股（或无再买）/ 不低于最低持仓成本 / 涨跌停区间外 / 混合，
   * 各自给一句原因 + 下一步。纯文案，不改任何筛选与账务口径。
   */
  const buyEmptyText = (kind: 'must' | 'bonus'): string => {
    const rows = kind === 'must' ? mustBuy : bonus
    const excluded = kind === 'must' ? mustExcluded : bonusExcluded
    const outside = kind === 'must' ? mustOut : bonusOut
    if (!range) return '获取或填写昨收后显示买入建议'
    if (rows.length === 0) return kind === 'must' ? '暂无待回补的欠股' : '暂无可再买的档位'
    if (!outside.length) return '待买价均不低于最低持仓成本'
    if (!excluded.length) return '待买价均在今日区间外'
    return `${excluded.length} 档不低于最低持仓成本，${outside.length} 档在区间外`
  }
  /** V9.93（§7）：保存失败文案统一附「结果不明→先核对、勿重复新增」，但对显式校验类错误不加。 */
  const saveFailDesc = (e: unknown): string => {
    const m = e instanceof Error ? e.message : String(e)
    const validation = /不合法|要填|最多记录|超出|已有后续|不能撤销|请先/.test(m)
    return validation ? m : `${m}；如不确定是否已保存，请先到明细核对，勿重复新增`
  }
  const [trade,setTrade]=useState<{side:'buy'|'sell';buy?:BuySuggestion;sell?:TargetRow}|null>(null)
  /** 回补成交（子单）行内编辑 / 删除弹窗 */
  const [execEdit,setExecEdit]=useState<RebuyExecEditing|null>(null)
  const [execEditDelete,setExecEditDelete]=useState(false)
  const [tradePrice,setTradePrice]=useState('')
  const [tradeQty,setTradeQty]=useState('')
  const [tradeDate,setTradeDate]=useState(todayIso())
  const [savingTrade,setSavingTrade]=useState(false)
  const tradeCheck = useBookingCheck('order-trade', { side: trade?.side ?? 'buy', stockName: trade?.buy?.stockName ?? effectiveStock, date: tradeDate, priceCents: toCents(inputOrDefault(tradePrice, trade ? centsToYuan((trade.buy ?? trade.sell!).priceCents) : '')), qty: Number(inputOrDefault(tradeQty, trade ? String((trade.buy ?? trade.sell!).qty) : '')) }, [trade, tradePrice, tradeQty, tradeDate])
  function openTrade(side:'buy'|'sell',row:BuySuggestion|TargetRow){
    tradeCheck.reset()
    setTrade(side==='buy'?{side,buy:row as BuySuggestion}:{side,sell:row as TargetRow})
    // V9.79：价量留空，placeholder 就是这条挂单的默认值——直接点保存即按建议成交。
    setTradePrice('');setTradeQty('');setTradeDate(todayIso())
  }
  async function saveTrade(){
    if(!trade||savingTrade)return
    const r=trade.buy??trade.sell!
    setSavingTrade(true)
    try{
      const p=toCents(inputOrDefault(tradePrice,centsToYuan(r.priceCents)))
      const q=Number(inputOrDefault(tradeQty,String(r.qty)))
      if(p===null)throw new Error('成交价不合法')
      if(q>r.qty)throw new Error(`本次最多记录 ${r.qty} 股`)
      const receipt = trade.buy ? await recordBuySuggestion(trade.buy.sources,q,p,tradeDate||todayIso(),tradeCheck.options())
        : await recordLotSales(trade.sell!.targets.map((t)=>({lotId:t.lotId,targetId:t.id,qty:t.qty})),q,p,tradeDate||todayIso(),tradeCheck.options())
      tradeCheck.completed()
      setTrade(null)
      notificationOpen({message:'成交已记录',description:`编号 ${receipt.id} · 本次 ${receipt.qty} 股，已按来源分配。可在明细 → 成交流水核对。`,type:'success'})
    }catch(e){notificationOpen({message:'记录失败',description:saveFailDesc(e),type:'error'})}
    finally{setSavingTrade(false)}
  }
  function editBuyPlan(r: BuySuggestion) {
    const plan = plans.find(p => p.kind === 'buy' && p.refId === r.key)
    // 撞价合并后使用整行现价现量，成员价量仍按原身份分配保存。
    const merged = (r.members?.length ?? 0) > 1
    openPlan({
      kind: 'buy', refId: r.key, title: `买入 · ${r.stockName}`, group: buyGroup(r),
      suggestPrice: r.priceCents, suggestQty: r.qty, members: r.members, planRefs: r.planRefs,
      excluded: excludedBuyPlans.includes(r),
      sources: r.sources.map(s => {
        const split = s.kind === 'order' && buySplits.find(b => b.orderId === s.id && b.key === s.splitKey)
        const next = s.kind === 'next' && nextRound.find(n => n.key === s.id)
        const origin = split ? split.originalPriceCents ?? split.priceCents : next ? next.priceCents : null
        const label = s.kind === 'next' ? '下一轮' : s.sellFirst ? '先卖后买' : '再买'
        return `${recordNoLabel(s.row, recordNo)} · ${label}${origin != null ? ` · 原价 ${price(origin)}` : ''} · ${qty(s.qty)} 股`
      }),
    }, merged ? null : plan?.priceCents, merged ? null : plan?.qty)
  }
  const buySuggestionLine = (r: BuySuggestion) => {
    const link = tradeSourceLink(r.stockName, r.sources.filter(source => source.qty > 0).map(source => source.row), sourceIndex)
    const baseTBuy = r.strategyMode === 'baseT' || r.sources.some((source) => 'strategyMode' in source && source.strategyMode === 'baseT')
    const chainOpen = r.sources.some((source) => openChainRows.rows.has(source.row))
    const nextOnly = r.sources.every(v => v.kind === 'next')
    return (
      <div
        key={r.key}
        className={`line order-row pending-buy${r.sellFirst ? ' sell-first-open' : ''}${baseTBuy ? ' base-t-buy' : ''}${chainOpen ? ' chain-open' : ''}${link.query ? ' clickable' : ''}`}
        data-testid="buy-suggestion"
        data-base-t-buy={baseTBuy ? '1' : undefined}
        data-chain-open={chainOpen ? '1' : undefined}
        data-mixed-strategy={r.mixedStrategy ? '1' : undefined}
        data-row={r.sources[0]?.row}
        data-price={r.priceCents}
        data-amount-cents={r.amountCents}
        data-reward-qty={r.rewardQty ?? 0}
        data-edited={r.edited ? '1' : undefined}
        data-sell-first={r.sellFirst ? '1' : undefined}
        data-buy-level={nextOnly ? r.sources[0]?.row : undefined}
        onClick={(e) => {
          if ((e.target as HTMLElement).closest('button, summary, details, a, input, label')) return
          openSources(link)
        }}
      >
        <div className="order-main">
          <strong className="left t1 num">买 {price(r.priceCents)} × {qty(r.qty)}</strong>
          <div className="tag-row">
            {r.edited && <Tag size="small" variant="soft" color="purple">已改单</Tag>}
            {r.strategyMode
              ? <Tag size="small" variant="soft">{GRID_MODE_LABEL[r.strategyMode]}</Tag>
              : r.sellFirst && <Tag size="small" variant="soft" color="app-teal" data-testid="suggestion-sell-first">先卖后买</Tag>}
            {!r.sellFirst && (nextOnly
              ? <Tag size="small" variant="soft" color="app-blue" data-testid="suggestion-next-round">下一轮</Tag>
              : <Tag size="small" variant="soft" color="app-blue" data-testid="suggestion-p-rebuy">再买</Tag>)}
            {(r.rewardQty ?? 0) > 0 && <span className="tiny" data-testid="suggestion-profit-reward">含奖励 {qty(r.rewardQty)} 股</span>}
          </div>
        </div>
        <OrderFacts
          amountLabel="预计所需"
          amountCents={r.amountCents}
          amountTestId="buy-expected-amount"
          progress={singleBuyProgress(r)}
          progressTestId="buy-progress"
          change={planChangeText(r, Boolean(r.edited))}
          changeTestId="buy-plan-change"
        />
        {r.legacyPlanConflict && <Tag size="small" color="app-orange">旧改单身份有歧义，请分别重设</Tag>}
        <div className="acts">
          <SourceDetails link={link} goTrades={goTrades} compact />
          {/* V9.53：改这一条推荐挂单（价格/数量），保存后行与记成交默认值都按改后的走，但不成交 */}
          <Button
            size="small"
            data-action="suggestion-plan"
            onClick={stopWith(() => editBuyPlan(r))}
          >
            改单
          </Button>
          <Button data-emphasis="true" size="small" data-action="suggestion-buy" onClick={() => {
            const source = r.sources[0]
            const order = source?.kind === 'order' ? orders.find(o => o.id === source.id) : null
            if (r.sources.length !== 1 || !order || source.kind !== 'order') return openTrade('buy', r)
            const split = buySplits.find(b => b.orderId === order.id && b.key === source.splitKey)
              ?? buySplits.find(b => b.orderId === order.id)
            openExec(order, { qty: r.qty, priceCents: r.priceCents, splitKey: split?.key })
          }}>记成交</Button>
        </div>
        <details className="order-details tiny muted" data-order-disclosure={`buy:${r.key}`}>
          <summary>{link.query ? link.rows.length : r.sources.length} 笔明细</summary>
          {r.sources.map((v) => {
            const single = tradeSourceLink(r.stockName, [v.row], sourceIndex)
            const split = v.kind === 'order' && v.splitKey?.includes('#')
              ? buySplits.filter(b => b.orderId === v.id && b.split).findIndex(b => b.key === v.splitKey) + 1 : 0
            return (
              <div key={`${v.kind}:${v.row}:${v.kind === 'order' ? v.splitKey : ''}:${v.qty}`}>
                <Button type="text" size="small" disabled={!single.query} onClick={stopWith(() => openSources(single))}>
                  {recordNoLabel(v.row, recordNo)}
                </Button>
                {v.kind === 'next' ? '下一轮' : v.sellFirst ? '先卖后买' : '待回补'}
                {r.mixedStrategy && v.kind === 'order' && v.strategyMode && ` · ${GRID_MODE_LABEL[v.strategyMode]}`}
                {split > 0 && ` 第 ${split} 档`} · {qty(v.qty)} 股
              </div>
            )
          })}
        </details>
      </div>
    )
  }

  /** 复制 / CSV 里的短标签 */
  const sellRowShort = (r: TargetRow) =>
    r.merged
      ? `合并 ${r.lotRows.length} 笔（${r.lotRows.map((row) => recordNoLabel(row, recordNo)).join(' + ')}）`
      : lotLabel(r.targets[0].lotId, recordNo)

  /**
   * V9.79：还没回本（已实现盈利没盖住高买低卖亏损）的回本链所牵连的明细行。
   * 挂单页用紫色左边框标记相关买卖档。
   * 已回本 / 人工结束的链不算：结束之后的新交易本来就不归链了。
   */
  const openChainRows = useMemo(() => {
    const s = new Set<number>()
    const lots = new Set<string>()
    for (const c of view.repairChains) {
      if (c.done || c.closedByUserAt !== null) continue
      s.add(c.anchorRow)
      for (const row of c.relatedSellRows) s.add(row)
      for (const b of c.branches) {
        if (b.row !== null) {
          s.add(b.row)
          // 归属的真实买入批次：待卖清单按 lotId 找来源，行号也要能对上
          if (b.kind === 'record') lots.add(`lot:${b.row}`)
        }
        // 回补批次是虚拟批次（lot:exec:*，sourceRow 从 200000 起），没有真实行号，
        // 只能靠 lotId 认出待卖清单里那一行。
        if (b.kind === 'rebuy' && b.key.startsWith('exec:')) lots.add(`lot:exec:${b.key.slice('exec:'.length)}`)
        if (b.rootSellRow !== null) s.add(b.rootSellRow)
        for (const row of b.memberRows) s.add(row)
      }
    }
    return { rows: s, lots }
  }, [view])

  /** V9.58：卖出行渲染（原「今日挂单·可挂卖」内联渲染抽出） */
  const sellLine = (r: TargetRow) => {
    const link = tradeSourceLink(r.targets[0].stockName, r.targets.filter(target => target.qty > 0).map(target => ({ sourceRow: r.anchorRow, lotId: target.lotId })), sourceIndex)
    const chainOpen = openChainRows.rows.has(r.anchorRow)
      || r.lotRows.some((row) => openChainRows.rows.has(row))
      || r.lotIds.some((id) => openChainRows.lots.has(id))
    return (
      <div
        key={`s-${r.key}`}
        className={`line order-row pending-sell ${link.query ? 'clickable' : ''}${chainOpen ? ' chain-open' : ''}`}
        data-row={r.anchorRow}
        data-amount-cents={r.amountCents}
        data-chain-open={chainOpen ? '1' : undefined}
        data-merge-group={r.merged ? r.key : undefined}
        onClick={(e) => {
          // V9.119：点「N 笔明细」的 summary 或展开后的内容只展开，不跳明细页筛选
          if ((e.target as HTMLElement).closest('button, summary, details, a, input, label')) return
          openSources(link)
        }}
      >
        <div className="order-main">
          <strong className="left t1 num">卖 {price(r.priceCents)} × {qty(r.qty)}</strong>
          {r.planPriceCents != null && <span className="tiny muted">已改单</span>}
          <strong className={`order-profit num ${tone(r.expectProfitCents)}`}>
            预期 {signedMoney(r.expectProfitCents)}
          </strong>
        </div>
        <OrderFacts
          amountLabel="预计卖出"
          amountCents={r.amountCents}
          amountTestId="sell-expected-amount"
          progress={sellProgress(r)}
          progressTestId="sell-progress"
          change={planChangeText(r, r.planPriceCents != null)}
          changeTestId="sell-plan-change"
        />
        <div className="acts">
          <SourceDetails link={link} goTrades={goTrades} compact />
          <Button
            size="small"
            data-action="sell-plan"
            onClick={stopWith(() =>
              openPlan({
                kind: 'sell', refId: r.key, title: `卖出 · ${r.targets[0].stockName}`, group: '应该卖出',
                suggestPrice: r.priceCents, suggestQty: r.qty, planRefs: r.planRefs,
                sources: r.targets.map(t => `${lotLabel(t.lotId, recordNo)} · 原目标 ${price(t.priceCents)} · ${qty(t.qty)} 股`),
              }, r.planPriceCents, r.planQty ?? (r.merged ? r.qty : null)),
            )}
          >
            改单
          </Button>
          <Button data-emphasis="true" size="small" data-action="sell-execution" onClick={stopWith(() => openTrade('sell', r))}>记卖出</Button>
        </div>
        <details className="order-details tiny muted" data-testid={r.merged ? 'sell-merge-members' : undefined} data-order-disclosure={`sell:${r.key}`}>
          <summary>{r.targets.length} 笔明细</summary>
          {r.targets.map(t => {
            const lot = view.lots.find(l => l.id === t.lotId)
            return (
              <div key={`${t.lotId}:${t.id}`}>
                {lotLabel(t.lotId, recordNo)}
                {lot && ` · 买入 ${price(lot.buyPriceCents)}`} · {qty(t.qty)} 股
                {t.strategyMode && ` · ${GRID_MODE_LABEL[t.strategyMode]}`}
              </div>
            )
          })}
        </details>
      </div>
    )
  }

  // 记成交
  type PlanDraft = {
    group: string
    sources: string[]
    excluded?: boolean
    kind: 'buy' | 'sell'
    refId: string
    title: string
    suggestPrice: number
    suggestQty: number
    /** V9.55：这条推荐是改单撞价合并出来的，改单/清除要按份写回（见 savePlan） */
    members?: { key: string; qty: number }[]
    /** V9.55：卖单行读过的计划身份（含改价后追下去的那串），清除时要一起删 */
    planRefs?: string[]
  }
  const [planRef, setPlanRef] = useState<PlanDraft | null>(null)
  const [planPrice, setPlanPrice] = useState('')
  const [planQty, setPlanQty] = useState('')

  // 记成交
  const [execOrder, setExecOrder] = useState<RebuyOrder | null>(null)
  const [execSplitKey, setExecSplitKey] = useState<string | undefined>()
  const [execQty, setExecQty] = useState('')
  const [execPrice, setExecPrice] = useState('')
  const [execReward, setExecReward] = useState('')
  const [execDefaults,setExecDefaults]=useState({qty:0,priceCents:0,reward:0})
  /** V9.55：保存回补成交在途保护（连点两下会记两笔） */
  const [savingExec, setSavingExec] = useState(false)
  const execCheck = useBookingCheck('order-rebuy', { side: 'buy', stockName: execOrder?.stockName ?? '', date: todayIso(), priceCents: toCents(inputOrDefault(execPrice, centsToYuan(execDefaults.priceCents))), qty: Number(inputOrDefault(execQty, String(execDefaults.qty))) }, [execOrder?.id, execSplitKey, execQty, execPrice, execReward])

  function openPlan(draft: PlanDraft, planPriceCents?: number | null, planQtyValue?: number | null) {
    setPlanRef(draft)
    // V9.79：没有已存计划就留空，placeholder 即建议价量，直接确认 = 按建议价量改单。
    setPlanPrice(planPriceCents != null && planPriceCents > 0 ? (planPriceCents / 100).toFixed(2) : '')
    setPlanQty(planQtyValue ? String(planQtyValue) : '')
  }

  async function savePlan() {
    if (!planRef) return
    try {
      const p = toCents(inputOrDefault(planPrice, centsToYuan(planRef.suggestPrice)))
      const q = Number(inputOrDefault(planQty, String(planRef.suggestQty)))
      if (p === null || p <= 0) throw new Error('计划价不合法')
      if (!Number.isInteger(q) || q <= 0) throw new Error('计划量要填正整数')
      const members = planRef.members && planRef.members.length > 1 ? planRef.members : null
      if (!members) {
        await savePlans(planRef.kind, [{ key: planRef.refId, priceCents: p, qty: q }], planRef.planRefs)
      } else {
        /**
         * V9.55：合并行要**按份写回**——每条原来的身份各挂一份计划价（同价），数量按各自份额
         * 分配、合计正好等于填的计划量。否则只有半边动：改完价合并行又会被拆回两行。
         * 每份至少 1 股（`setPlan` 不收 0），所以计划量比来源条数还小时按条数兜底。
         */
        await savePlans(planRef.kind, allocatePlan(members, q).map(m => ({ ...m, priceCents: p })), planRef.planRefs)
      }
      setPlanRef(null)
      notificationOpen({
        message: '已改单',
        description: members ? `合并的 ${members.length} 条来源一起改，合计 ${q} 股` : '只改这一条推荐的显示与记成交默认值，来源没动',
        type: 'success',
      })
    } catch (e) {
      notificationOpen({ message: '保存失败', description: e instanceof Error ? e.message : String(e), type: 'error' })
    }
  }

  function openExec(o: RebuyOrder, suggestion?: {qty:number;priceCents:number;splitKey?:string}) {
    execCheck.reset()
    setExecOrder(o)
    setExecSplitKey(suggestion?.splitKey)
    const split=suggestion?.splitKey?buySplits.find((b)=>b.key===suggestion.splitKey):undefined
    const baseLeft=split?.baseRemainingQty??Math.max(0,o.baseQty-o.execQty+o.doneRewardQty)
    const defaults={qty:suggestion?.qty??o.remainingQty,priceCents:suggestion?.priceCents??o.rebuyPriceCents,reward:suggestion?Math.max(0,suggestion.qty-baseLeft):Math.max(0,o.rewardQty-o.doneRewardQty)}
    setExecDefaults(defaults)
    // V9.79：留空，placeholder = 默认价量；直接点保存就是按建议回补。
    setExecQty('')
    setExecPrice('')
    setExecReward('')
  }

  async function saveExec() {
    if (!execOrder) return
    // V9.55 修：这个弹窗原来没有在途保护，连点两下「保存」会记两笔回补成交
    // （部分成交时第二次仍满足 remainingQty 校验）——敞口/持仓/回补批次一起多算。
    if (savingExec) return
    setSavingExec(true)
    try {
      const q = Number(inputOrDefault(execQty, String(execDefaults.qty)))
      const priceText = inputOrDefault(execPrice, centsToYuan(execDefaults.priceCents))
      const p = toCents(priceText)
      const r = Number(inputOrDefault(execReward, String(execDefaults.reward)))
      if (!Number.isInteger(q) || q <= 0) throw new Error('股数要填正整数')
      if (p === null || p <= 0) throw new Error('回补价不合法')
      if (!Number.isInteger(r) || r < 0) throw new Error('奖励股数不合法')
      const receipt = await recordRebuy(execOrder, q, p, r, undefined, execSplitKey, execCheck.options())
      execCheck.completed()
      setExecOrder(null)
      notificationOpen({
        message: '已记回补成交',
        description: `编号 ${receipt.id} · ${q} 股 @ ${priceText}，已生成库存；基础欠股剩 ${Math.max(0, execOrder.baseQty - execOrder.execQty + execOrder.doneRewardQty - q + r)} 股，可在明细查看`,
        type: 'success',
      })
    } catch (e) {
      notificationOpen({ message: '记录失败', description: saveFailDesc(e), type: 'error' })
    } finally {
      setSavingExec(false)
    }
  }

  async function undoExec(orderId: string) {
    const list = executions.filter((e) => e.orderId === orderId).sort((a, b) => b.at - a.at)
    const last = list[0]
    if (!last) return
    if (!window.confirm(`撤销最后一笔回补成交（${last.qty} 股 @ ${(last.priceCents / 100).toFixed(2)}）？`)) return
    try {
      await removeRebuy(last.id)
      notificationOpen({ message: '已撤销', type: 'info' })
    }catch(e){notificationOpen({message:'无法撤销',description:e instanceof Error?e.message:String(e),type:'error'})}
  }

  function confirmClose() {
    if (confirmedCents != null || !lastClose.trim()) return
    const cents = toCents(lastClose)
    if (cents === null || cents <= 0) {
      notificationOpen({ message: '请填写有效的昨收价', description: '比如 8.10', type: 'warning' })
      return
    }
    if (!cfg || cfg.priceLimitType === 'unknown') {
      notificationOpen({
        message: '这只票没设涨跌幅',
        description: '请在「我的 → 股票设置」中设置涨跌幅',
        type: 'warning',
      })
      return
    }
    patchOrdersSession(session => manualCloseSessionPatch(session, effectiveStock, lastClose, cents))
  }

  function copyList() {
    const lines: string[] = [`${effectiveStock} 挂单清单`]
    if (range && confirmedCents != null) {
      lines.push(
        `昨收 ${(confirmedCents / 100).toFixed(2)} · 区间 ${(range.downCents / 100).toFixed(2)}~${(range.upCents / 100).toFixed(2)}`,
      )
    }
    /** 复制清单顺序跟随页面（应该卖出 → 应该买入 → 锦上添花），卖档全部列出；区间外只报买入数量 */
    if (buyWindow.referenceCents !== null) lines.push(`上次最低未完成买单 ${price(buyWindow.referenceCents)} · 买入仅推荐低于此价的档位`)
    const musts = mustToday
    const bonuses = bonusToday
    const sells = sellShown
    if (sells.length) {
      lines.push('【应该卖出】')
      for (const r of sells) {
        lines.push(`  ${sellRowShort(r)}  ${price(r.planPriceCents ?? r.priceCents)} × ${r.planQty ?? r.qty} 股`)
      }
    }
    if (musts.length) {
      lines.push('【应该买入】')
      for (const r of musts) lines.push(`  ${price(r.priceCents)} × ${r.qty} 股（${r.sources.length} 笔来源${r.sellFirst ? ' · 先卖后买' : ''}）`)
    }
    if (bonuses.length) {
      lines.push('【锦上添花】')
      for (const r of bonuses) lines.push(`  ${price(r.priceCents)} × ${r.qty} 股（${r.sources.length} 笔来源）`)
    }
    if (range) {
      const outBuys = [...mustOut, ...bonusOut]
      const parts: string[] = []
      if (sellOut.length) parts.push(`卖 ${sellOut.length} 档`)
      if (outBuys.length) parts.push(`买 ${outBuys.length} 档`)
      if (parts.length) lines.push(`【区间外 · 今日无法成交】${parts.join(' / ')}`)
    } else {
      lines.push('（未确认涨跌停区间，暂不推荐卖单与买单）')
    }
    void navigator.clipboard?.writeText(lines.filter(Boolean).join('\n'))
    notificationOpen({ message: '清单已复制', type: 'success' })
  }

  function exportCsv() {
    const rows: (string | number)[][] = [['类型', '序号', '价格', '股数', '金额', '区间']]
    // 导出顺序跟随页面（应该卖出 → 应该买入 → 锦上添花；区间外卖档单列）
    for (const r of sellShown) {
      const p = r.planPriceCents ?? r.priceCents
      const q = r.planQty ?? r.qty
      rows.push([
        '应该卖出',
        sellRowShort(r),
        price(p),
        q,
        ((p * q) / 100).toFixed(2),
        zone(p),
      ])
    }
    for (const r of sellOut) {
      const p = r.planPriceCents ?? r.priceCents
      const q = r.planQty ?? r.qty
      rows.push(['应该卖出（区间外）', sellRowShort(r), price(p), q, ((p * q) / 100).toFixed(2), zone(p)])
    }
    for (const r of mustToday) rows.push(['应该买入', r.sources.map((v)=>recordNoLabel(v.row,recordNo)).join(' + '),price(r.priceCents),r.qty,(r.amountCents/100).toFixed(2),zone(r.priceCents)])
    for (const r of bonusToday) rows.push(['锦上添花', r.sources.map((v)=>recordNoLabel(v.row,recordNo)).join(' + '),price(r.priceCents),r.qty,(r.amountCents/100).toFixed(2),zone(r.priceCents)])
    void saveTextWithNotice(`${effectiveStock}-挂单清单.csv`, toCsv(rows), 'text/csv;charset=utf-8')
  }

  if (stockNames.length === 0) {
    return (
      <Card>
        <div className="empty-box">
          <strong>没有启用的股票</strong>
          去「我的 → 股票与资金 → 股票设置」打开启用开关，或先导入数据。
        </div>
      </Card>
    )
  }

  if (ledger.targets.length === 0 && ledger.orders.length === 0 && nextRound.length === 0) {
    return (
      <Card>
        <div className="empty-box">
          <strong>没有可挂的单</strong>
          先到「我的」导入交易记录。
        </div>
      </Card>
    )
  }

  return (
    <div
      id="orders-page"
      ref={pageRef}
      className="stack orders-swipe-area"
      onPointerDown={onOrdersPointerDown}
      onPointerMove={onOrdersPointerMove}
      onPointerUp={onOrdersPointerUp}
      onPointerCancel={() => { swipeRef.current = null }}
    >
      <div ref={stickyRef} className="page-sticky scroll-header orders-sticky" data-sticky="orders">
      <div data-scroll-summary className="orders-compact-slot" aria-hidden="true">
        <div className="orders-compact-inner">
          {/* V9.78：收起后点摘要条直接展开换股下拉（原来是回顶），股票名右侧的 ▾ 提示可点 */}
          <Select
            options={stockNames.map((s) => ({ key: s, label: s }))}
            value={effectiveStock}
            onChange={(v) => transitionView(() => patchOrdersSession({ stockName: v }))}
            aria-label="收起状态下换股票"
            className="orders-compact-select"
            triggerClassName="orders-compact"
            triggerTestId="orders-compact"
            triggerContent={(
              <>
                <span className="oc-stock">{effectiveStock || '未选股'}</span>
                <span className="oc-piece">昨收 <b>{confirmedCents != null ? price(confirmedCents) : lastClose.trim() || '—'}</b></span>
                {range ? (
                  <>
                    <span className="oc-piece oc-up">涨停 <b>{price(range.upCents)}</b></span>
                    <span className="oc-piece oc-down">跌停 <b>{price(range.downCents)}</b></span>
                  </>
                ) : (
                  <span className="oc-piece oc-muted">涨跌停未确认</span>
                )}
                <span className="oc-expand" aria-hidden="true">▾</span>
              </>
            )}
          />
        </div>
      </div>
      <div data-scroll-expanded className="orders-setup-collapse">
        <div className="orders-setup-collapse-inner">
      <div className="orders-setup">
      <div className="page-title">
        <h2>挂单</h2>
        <div className="row" style={{ gap: 6 }}>
          <Button size="small" onClick={copyList}>复制</Button>
          <Button size="small" onClick={exportCsv}>CSV</Button>
        </div>
      </div>

      <Card>
        <div className="stack tight">
          <Select
            options={stockNames.map((s) => ({ key: s, label: s }))}
            value={effectiveStock}
            onChange={(v) => transitionView(() => patchOrdersSession({ stockName: v }))}
            aria-label="选择股票"
          />
          <div className="orders-quote num">
            <label>昨收
              <input
                aria-label="昨收价"
                inputMode="decimal"
                enterKeyHint="done"
                placeholder="—"
                value={lastClose}
                onChange={(e) => {
                  const text = e.target.value
                  previousClose.cancel(effectiveStock)
                  patchOrdersSession(session => manualCloseSessionPatch(session, effectiveStock, text))
                }}
                onBlur={confirmClose}
                onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) e.currentTarget.blur() }}
              />
            </label>
            {range && <>
              <span data-tag="limit-up">涨停 <b className="up">{price(range.upCents)}</b></span>
              <span data-tag="limit-down">跌停 <b className="down">{price(range.downCents)}</b></span>
            </>}
            <button
              type="button"
              className="quote-refresh"
              data-action="auto-close"
              data-state={quoteState}
              aria-label={quoteLabel}
              title={quoteLabel}
              aria-busy={quoteState === 'loading'}
              disabled={quoteState === 'loading' || !effectiveStock}
              onClick={() => previousClose.refresh(effectiveStock)}
            >
              <QuoteIcon aria-hidden />
            </button>
          </div>
          {savedLimit && (
            <div className="row tiny muted">
              沿用此前保存的涨跌停区间
              <Button size="small" type="text" onClick={() => patchOrdersSession(session => {
                const overrides = { ...session.overrides }
                delete overrides[effectiveStock]
                return { overrides }
              })}>恢复自动计算</Button>
            </div>
          )}
        </div>
      </Card>
      </div>
      </div>
      </div>
      </div>

      <Card data-testid="should-sell-card">
        <OrderHeading title="应该卖出" color="app-orange" rows={sellShown} amountLabel="预计卖出总额" amountTestId="sell-total" />
        {sellShown.length === 0 ? (
          <div className="empty-box">
            今日没有可挂的卖单
          </div>
        ) : (
          <div className="data-block">{sellShown.map(sellLine)}</div>
        )}
        {sellOut.length > 0 && (
          // V9.95（用户口径）：越界（今日涨跌停区间外）的卖档不予显示——保留 DOM 供派生核对，界面上隐藏
          <details className="divider-top" data-testid="sell-out" data-order-disclosure="sell-out" style={{ display: 'none' }}>
            <summary className="tiny muted">区间外 · {outSummary(sellOut)}</summary>
            <div className="data-block">{sellOut.map(sellLine)}</div>
          </details>
        )}
      </Card>

      {/* 3. 应该买入：保留原欠股账务，推荐只展示最低持仓成本以下的日内档位。 */}
      <Card data-testid="must-buy-card">
        <OrderHeading title="应该买入" color="app-red" rows={mustToday} amountLabel="预计所需资金" amountTestId="must-buy-total" />
        <div className="order-guidance tiny muted" data-testid="buy-guidance">
          <span>{buyRangeText}</span>
          {buyWindow.referenceCents !== null && <span>最低持仓成本 {price(buyWindow.referenceCents)} 元</span>}
          {buyFilterText && <span>{buyFilterText}</span>}
        </div>
        {mustToday.length === 0 ? (
          <div className="empty-box">{buyEmptyText('must')}</div>
        ) : (
          <div className="data-block">{mustToday.map(buySuggestionLine)}</div>
        )}
        {/* 保留已回补的价量供派生核对，避免与今日可操作的档位混排。 */}
        {chainDoneBuys.length > 0 && (
          <div hidden>
            {chainDoneBuys.map(d => (
              <div key={d.key} className="line chain-done-buy" data-testid="chain-done-buy" data-price={d.priceCents} data-row={d.row ?? undefined} data-done-source={d.source}>
                买 {price(d.priceCents)} × {qty(d.qty)}
              </div>
            ))}
          </div>
        )}
        {mustOut.length > 0 && (
          <details className="divider-top" data-testid="must-out" data-order-disclosure="must-out">
            <summary className="tiny muted">区间外 · {outSummary(mustOut)}</summary>
            <div className="data-block">{mustOut.map(buySuggestionLine)}</div>
          </details>
        )}
        {summary && summary.exposureQty > 0 && (
          <p className="tiny muted" style={{ margin: '6px 0 0' }}>
            待卖全部成交后，需回补敞口 <b className="up">{qty(summary.exposureQty)} 股</b>
          </p>
        )}
      </Card>

      {/* 4. 锦上添花：已完成批次的下一轮 + P 列再买——拿这一轮的钱再投一轮（V9.58；用户口径：移到最下面） */}
      <Card data-testid="bonus-card">
        <OrderHeading title="锦上添花" color="app-blue" rows={bonusToday} amountLabel="预计所需总额" amountTestId="bonus-total" />
        {bonusToday.length === 0 ? (
          <div className="empty-box">{buyEmptyText('bonus')}</div>
        ) : (
          <div className="data-block">{bonusToday.map(buySuggestionLine)}</div>
        )}
        {bonusOut.length > 0 && (
          <details className="divider-top" data-testid="bonus-out" data-order-disclosure="bonus-out">
            <summary className="tiny muted">区间外 · {outSummary(bonusOut)}</summary>
            <div className="data-block">{bonusOut.map(buySuggestionLine)}</div>
          </details>
        )}
        {baseTDonePriceGroups.length > 0 && (
          <details className="divider-top base-t-done-section" data-testid="base-t-done-section" data-order-disclosure="base-t-done-section">
            <summary className="tiny muted">已完成底仓做T · {baseTDonePriceGroups.length} 轮</summary>
            <div className="data-block">
              {baseTDonePriceGroups.map((g) => {
                const oneToOne = g.buyLegs.length === 1 && g.sellPriceCents != null
                return (
                  <div key={g.key} className="base-t-done-group" data-testid="base-t-done-group">
                    {oneToOne ? (
                      <div className="line wrap-row base-t-done" data-kind="baseT">
                        <div className="left">
                          <div className="t1 num">
                            {price(g.sellPriceCents as number)}卖出{qty(g.sellQty)} · {price(g.buyLegs[0].buyPriceCents)}买入
                            {qty(g.buyLegs[0].qty)}
                          </div>
                        </div>
                        <div className="right num">{signedMoney(g.buyLegs[0].profitCents)}</div>
                      </div>
                    ) : (
                      <>
                        {g.sellPriceCents != null && (
                          <div className="line base-t-done base-t-done-head" data-kind="baseT">
                            <div className="left">
                              <div className="t1 num">
                                {price(g.sellPriceCents)}卖出{qty(g.sellQty)}
                              </div>
                            </div>
                          </div>
                        )}
                        {g.buyLegs.map((b) => (
                          <div key={b.key} className="line wrap-row base-t-done base-t-done-buy" data-kind="baseT">
                            <div className="left">
                              <div className="t1 num">
                                - {price(b.buyPriceCents)}买入{qty(b.qty)}
                              </div>
                              <div className="t2">{b.date}</div>
                            </div>
                            <div className="right num">{signedMoney(b.profitCents)}</div>
                          </div>
                        ))}
                      </>
                    )}
                  </div>
                )
              })}
            </div>
          </details>
        )}
      </Card>

      {excludedBuyPlans.length > 0 && (
        <Card>
          <details data-testid="excluded-buy-plans" data-order-disclosure="excluded-buy-plans">
            <summary className="tiny"><strong>买入 · {excludedBuyPlans.length} 条改单未纳入推荐</strong> · 调整计划</summary>
            <p className="tiny muted">{excludedReason}。{buyRangeText}。</p>
            {excludedBuyPlans.map(r => (
              <div key={r.key} className="line">
                <div className="left">
                  <strong className="t1 num">买入 {r.stockName} {price(r.priceCents)} × {qty(r.qty)} 股</strong>
                  <div className="t2">{buyGroup(r)} · {r.sources.length} 笔来源</div>
                </div>
                <Button size="small" data-action="excluded-buy-plan" onClick={() => editBuyPlan(r)}>调整买单</Button>
              </div>
            ))}
          </details>
        </Card>
      )}

      {/* 5. 台账：逐笔回补的状态、撤销与挂钩入口——审计工具，默认收起（V9.58） */}
      <Card>
        <details data-testid="rebuy-ledger" data-order-disclosure="rebuy-ledger">
          <summary className="tiny muted">台账 · 逐笔回补 {orders.length} 条</summary>
          {orders.length === 0 ? (
            <div className="empty-box">
              该股没有待买单
            </div>
          ) : (
            <div className="data-block">
              {orderedRebuys.map((o) => {
                const z = zone(o.rebuyPriceCents)
                const link = view.effectiveHedges.find((h) => h.sellRow === o.sourceRow && h.items.length > 0)
                const source = tradeSourceLink(o.stockName, [o.sourceRow], sourceIndex)
                // V9.75：逐笔台账里的底仓做T未完成买单同样加粗，方便和挂单区对上。
                const baseTBuy = o.strategyMode === 'baseT' && o.remainingQty > 0
                // 逐笔列出这笔回补单已经记录的回补成交（先卖后买部分回补后可逐笔改/删）
                const relatedExecs = executions.filter((e) => e.orderId === o.id).sort((a, b) => a.at - b.at)
                return (
                  <div
                    key={o.id}
                    className={`line${baseTBuy ? ' base-t-buy' : ''}${source.query ? ' clickable' : ''}`}
                    data-row={o.sourceRow}
                    data-base-t-buy={baseTBuy ? '1' : undefined}
                    data-anim={justRebought.has(o.sourceRow) ? 'done' : undefined}
                    onClick={() => openSources(source)}
                  >
                    <div className="left">
                      <div className="t1 num">
                        {price(o.rebuyPriceCents)}
                        <span className="muted" style={{ fontWeight: 400, fontSize: 12 }}>
                          {' '}× {qty(o.remainingQty)} 股
                        </span>
                        <span style={{ marginLeft: 6 }}>
                          <StatusChip
                            text={o.remainingQty === 0 ? '已回补' : '待回补'}
                            done={o.remainingQty === 0}
                            kind={o.sellFirst ? 'sellFirst' : undefined}
                          />
                        </span>
                      </div>
                      <div className="t2">
                        {`${recordNoLabel(o.sourceRow, recordNo)} · 计划 ${o.baseQty}`}
                        {o.rewardQty > 0 && ` + 奖励 ${o.rewardQty}`}
                        {o.execQty > 0 && ` · 已回补 ${o.execQty}`}
                        {/* V9.33：这笔卖已挂到高位买单上，那这张买入单其实可以撤（买了也会自动解挂） */}
                        {link && ' · 已挂高位，这张买单可撤'}
                        {` · 组池 ${money(o.grossProfitCents)} / ${o.hands} 手`}
                      </div>
                      <div className="tag-row" style={{ marginTop: 4 }}>
                        <SourceDetails link={source} goTrades={goTrades} />
                        {/* V9.54：先卖后买的待买单独标出来（明细页/明细卡同一个标签），敞口照旧提醒 */}
                        {o.sellFirst ? (
                          <Tag size="small" variant="soft" color="app-teal" data-testid="rebuys-sell-first">先卖后买</Tag>
                        ) : (
                          <Tag size="small" variant="soft" color={o.exposure ? 'app-red' : 'app-teal'}>
                            {o.exposure ? '空头敞口' : '回补再买入'}
                          </Tag>
                        )}
                        {o.sellFirst && o.exposure && (
                          <Tag size="small" variant="soft" color="app-red">空头敞口</Tag>
                        )}
                        <Tag
                          size="small"
                          variant="soft"
                          color={z === '区间内' ? 'app-green' : z === '无区间' ? 'default' : 'app-red'}
                        >
                          {z}
                        </Tag>
                        {o.remainingQty > 0 && <Button data-emphasis="true" size="small" data-action="rebuy-execution" onClick={stopWith(()=>openExec(o))}>记成交</Button>}
                        {o.execQty > 0 && (
                          <Button size="small" type="text" onClick={stopWith(() => void undoExec(o.id))}>撤销最后一笔</Button>
                        )}
                        {/* V9.30 裸卖待挂钩：还没回补的裸卖，点一下就能挂到未完成买单上 */}
                        {nakedOpenRows.has(o.sourceRow) && (
                          <Tag
                            size="small"
                            variant="soft"
                            color={link ? 'app-teal' : 'app-yellow'}
                            onClick={stopWith(() => setHedgeRow(o.sourceRow))}
                            className="hedge-entry"
                          >
                            {link ? '已挂钩 · 改挂' : '裸卖待挂钩'}
                          </Tag>
                        )}
                      </div>
                      {relatedExecs.length > 0 && (
                        <div className="rebuy-exec-list" data-testid="rebuy-exec-list" style={{ marginTop: 4 }} onClick={(e) => e.stopPropagation()}>
                          {relatedExecs.map((e) => (
                            <div key={e.id} className="rebuy-exec-row" data-exec-id={e.id}>
                              <span className="num">
                                回补 {price(e.priceCents)} × {qty(e.qty)}
                                {e.rewardQty > 0 ? ` + 奖励 ${qty(e.rewardQty)}` : ''}
                              </span>
                              <span className="tiny muted">{new Date(e.at).toLocaleDateString('sv-SE')}</span>
                              <Button
                                size="small"
                                type="text"
                                data-action="rebuy-exec-edit"
                                onClick={stopWith(() => { setExecEditDelete(false); setExecEdit({ id: e.id, sourceRow: o.sourceRow, stockName: o.stockName, qty: e.qty, priceCents: e.priceCents, at: e.at }) })}
                              >
                                编辑
                              </Button>
                              <Button
                                size="small"
                                type="text"
                                danger
                                data-action="rebuy-exec-remove"
                                onClick={stopWith(() => { setExecEditDelete(true); setExecEdit({ id: e.id, sourceRow: o.sourceRow, stockName: o.stockName, qty: e.qty, priceCents: e.priceCents, at: e.at }) })}
                              >
                                删除
                              </Button>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                )
              })}
            </div>
          )}
        </details>
      </Card>

      <Modal className="booking-modal" open={trade!==null} title={trade?.side==='sell'?'记卖出成交':'记买入成交'} typewriter={false} onClose={()=>!savingTrade&&setTrade(null)}
        footer={<div className="row"><Button type="primary" data-emphasis="true" disabled={savingTrade} onClick={()=>void saveTrade()}>{savingTrade ? '保存中…' : '保存成交'}</Button><Button disabled={savingTrade} onClick={()=>setTrade(null)}>取消</Button></div>}>
        <div onKeyDown={enterSubmit(() => void saveTrade())}>
        <p className="tiny muted" style={{ marginTop: 0 }}>股票：{trade?.buy?.stockName ?? effectiveStock}</p>
        <div className="form-grid">
          <label><span>实际成交价</span><Input value={tradePrice} onChange={(e)=>setTradePrice(e.target.value)} placeholder={trade ? centsToYuan((trade.buy ?? trade.sell!).priceCents) : ''} data-field="tradePrice" /></label>
          <label><span>实际成交量</span><Input value={tradeQty} onChange={(e)=>setTradeQty(e.target.value)} placeholder={trade ? String((trade.buy ?? trade.sell!).qty) : ''} data-field="tradeQty" /></label>
          <label><span>成交日期</span><DateField value={tradeDate} onChange={setTradeDate} /></label>
        </div>
        <p className="tiny muted">
          {trade && (
            <>
              这条挂单 {qty(trade.buy ? trade.buy.qty : trade.sell!.qty)} 股：成交量填小一点就是部分成交，剩下的继续挂着。
            </>
          )}
          同价来源按列表顺序分配，部分成交仅扣减本次成交的数量。
        </p>
        <BookingCheck check={tradeCheck} />
        {trade && <div className="hint-block" data-testid="booking-contributions"><strong>本次来源分配</strong>
          {trade.buy ? bookingContributions(trade.buy.sources, Number(tradeQty)).map((s, i) => <div className="tiny" key={i}>{recordNoLabel(s.row, recordNo)} · {s.kind === 'next' ? '可选下一轮' : trade.buy!.sellFirst ? '基础回补及所含奖励' : '可选再买'}：{qty(s.qty)} 股</div>)
            : bookingContributions(trade.sell!.targets, Number(tradeQty)).map(t => <div className="tiny" key={t.id}>{lotLabel(t.lotId, recordNo)}：卖出 {qty(t.qty)} 股</div>)}
        </div>}
        </div>
      </Modal>

      <Modal
        open={planRef !== null}
        title={planRef ? `调整${planRef.title}` : '调整挂单'}
        typewriter={false}
        onClose={() => setPlanRef(null)}
        footer={
          <div className="row nowrap" style={{ gap: 8 }}>
            <Button type="primary" data-emphasis="true" style={{ flex: 1 }} onClick={() => void savePlan()}>保存</Button>
            <Button onClick={() => setPlanRef(null)}>取消</Button>
          </div>
        }
      >
        {planRef && (
          <div className="stack tight" onKeyDown={enterSubmit(() => void savePlan())}>
            <div className="hint-block" data-testid="plan-context" style={{ margin: 0 }}>
              <strong>{planRef.group} · {planRef.kind === 'buy' ? '买入' : '卖出'} {price(planRef.suggestPrice)} × {qty(planRef.suggestQty)} 股</strong>
              {planRef.excluded && <div>未纳入推荐，{excludedReason}。{buyRangeText}。</div>}
              {planRef.sources.map((source, index) => <div className="tiny" key={index}>{source}</div>)}
              {planRef.members && planRef.members.length > 1 && <div>合并改单将按各来源份额分配数量。</div>}
            </div>
            <div className="form-grid">
              <label>
                <span>计划价</span>
                <Input value={planPrice} placeholder={centsToYuan(planRef.suggestPrice)} onChange={(e) => setPlanPrice(e.target.value)} data-field="planPrice" />
              </label>
              <label>
                <span>计划量（股）</span>
                <Input value={planQty} placeholder={String(planRef.suggestQty)} onChange={(e) => setPlanQty(e.target.value)} data-field="planQty" />
              </label>
            </div>
            <p className="tiny muted" style={{ margin: 0 }}>留空沿用框内价量。保存只更新挂单计划，不登记成交。</p>
            <Button
              size="small"
              onClick={() => {
                if (!planRef) return
                /**
                 * V9.55：合并行要把每一条成员的计划一起清掉（否则只有半边回到建议价）；
                 * 卖单行则要把「改价追下去的那串计划」一起清掉——行 key 是当前价派生的，
                 * 只删当前 key 根本删不到东西（按钮点了没反应）。
                 */
                const refs = new Set<string>([planRef.refId])
                if (planRef.members && planRef.members.length > 1) for (const m of planRef.members) refs.add(m.key)
                for (const ref of planRef.planRefs ?? []) refs.add(ref)
                void savePlans(planRef.kind, [], [...refs]).then(() => {
                  setPlanRef(null)
                  notificationOpen({ message: '已恢复建议价量', type: 'info' })
                }).catch((error: unknown) => notificationOpen({ message: '清除失败', description: String(error), type: 'error' }))
              }}
            >
              清除改单（恢复建议）
            </Button>
          </div>
        )}
      </Modal>

      <Modal
        open={execOrder !== null}
        className="booking-modal"
        title="记回补成交"
        typewriter={false}
        onClose={() => setExecOrder(null)}
        footer={
          <div className="row nowrap" style={{ gap: 8 }}>
            <Button type="primary" data-emphasis="true" style={{ flex: 1 }} disabled={savingExec} onClick={() => void saveExec()}>{savingExec ? '保存中…' : '保存'}</Button>
            <Button disabled={savingExec} onClick={() => setExecOrder(null)}>取消</Button>
          </div>
        }
      >
        {execOrder && (
          <div className="stack tight" onKeyDown={enterSubmit(() => void saveExec())}>
            <p className="hint-block" style={{ margin: 0 }}>
              {execOrder.stockName} · {recordNoLabel(execOrder.sourceRow, recordNo)} · 计划 {execOrder.baseQty}
              {execOrder.rewardQty > 0 && ` + 奖励 ${execOrder.rewardQty}`} 股，还能回补 {execOrder.remainingQty} 股。
            </p>
            <div className="form-grid">
              <label>
                <span>本次回补股数</span>
                <Input value={execQty} placeholder={String(execDefaults.qty)} onChange={(e) => setExecQty(e.target.value)} data-field="execQty" />
              </label>
              <label>
                <span>成交价</span>
                <Input value={execPrice} placeholder={centsToYuan(execDefaults.priceCents)} onChange={(e) => setExecPrice(e.target.value)} data-field="execPrice" />
              </label>
              <label>
                <span>其中奖励股数（100 股 / 手）</span>
                <Input value={execReward} placeholder={String(execDefaults.reward)} onChange={(e) => setExecReward(e.target.value)} data-field="execReward" />
              </label>
            </div>
            <p className="tiny muted" style={{ margin: 0 }}>
              留空采用框内默认值；奖励股数填 0 表示本次不买奖励股。
              本次基础股抵减待回补数量，新库存按「成交价 + 该股间隔」生成可卖批次。
              已分配的高位份额按实际回补量永久了结，原始亏损和回本链保留；回补节省不计盈利。
            </p>
            <p className="hint-block">基础欠股 {Math.max(0, execOrder.baseQty - execOrder.execQty + execOrder.doneRewardQty)} → {Math.max(0, execOrder.baseQty - execOrder.execQty + execOrder.doneRewardQty - Number(inputOrDefault(execQty, String(execDefaults.qty))) + Number(inputOrDefault(execReward, String(execDefaults.reward))))} 股；本次新增库存 {inputOrDefault(execQty, String(execDefaults.qty))} 股（已含奖励） · 本次金额 {money(Number(inputOrDefault(execQty, String(execDefaults.qty))) * (toCents(inputOrDefault(execPrice, centsToYuan(execDefaults.priceCents))) ?? 0))}（参考）。</p>
            <BookingCheck check={execCheck} />
          </div>
        )}
      </Modal>

      {/* 回补成交逐笔：行内编辑 / 删除（先卖后买部分回补后可改价改量或删掉重挂） */}
      {execEdit && <RebuyExecModal editing={execEdit} startDelete={execEditDelete} onClose={() => { setExecEdit(null); setExecEditDelete(false) }} />}

      {/* V9.30 裸卖待挂钩弹层（与明细页同一个面板） */}
      <HedgeSheet sellRow={hedgeRow} onClose={() => setHedgeRow(null)} />
    </div>
  )
}
