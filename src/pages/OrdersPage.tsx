import { useLayoutEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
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
import { todayIso, money, price, qty, signedMoney } from '../ui/format'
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

/** 当前推荐对应的原价原量，仅作改单前后的对照。 */
function OriginalRecommendation({ shares, amountCents }: { shares: number; amountCents: number }) {
  return <div className="tiny muted num" data-testid="order-original" data-original-qty={shares} data-original-amount={amountCents}>
    原推荐 {qty(shares)} 股 · {money(amountCents)}
  </div>
}

/** 行内按钮不让冒泡到整行的「跳明细」点击上 */
function stopWith(fn: () => void) {
  return (e: { stopPropagation: () => void }) => {
    e.stopPropagation()
    fn()
  }
}

/**
 * V9.80（用户口径）：回本链「已完成的部分」——已经真实买回的批次（回补成交 / 归链买入），
 * 在应该买入里与未回补的待买行并列展示，买入价与数量都照实显示。
 */
interface ChainDoneBuy {
  key: string
  stockName: string
  priceCents: number
  qty: number
  /** 真实行号；回补成交用来源卖单行，回补批次没有行号 */
  row: number | null
  date: string | null
  /** 这一笔的类型文案：回补成交 / 回补批次 / 归链买入 */
  source: string
}

function SourceDetails({ link, goTrades }: { link: TradeSourceLink; goTrades: (q: TradesQuery) => void }) {
  return <Button
    type="text"
    size="small"
    data-action="view-sources"
    data-source-count={link.rows.length}
    data-source-rows={link.rows.join(',')}
    disabled={!link.query}
    onClick={stopWith(() => { if (link.query) goTrades(link.query) })}
  >
    {link.query ? `查看 ${link.rows.length} 笔来源` : '来源记录不可用'}
  </Button>
}

/** 从按股票记录的表里摘掉一只（返回新表，不改原表） */
function dropStock<T>(rec: Record<string, T>, stock: string): Record<string, T> {
  const next: Record<string, T> = {}
  for (const k of Object.keys(rec)) if (k !== stock) next[k] = rec[k]
  return next
}

/** 批次显示名：真实批次用「第 N 笔」；虚拟回补批次单独标注（V9.43） */
function lotLabel(lotId: string, index: RecordNoIndex): string {
  if (lotId.startsWith('lot:exec:')) return '回补批次'
  return recordNoLabel(Number(lotId.replace('lot:', '')), index)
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
    transitionView(() => {
      patchOrdersSession({ stockName: next })
      setEditingLimit(false)
    })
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
  // 昨收按股票记在会话里（V9.10）：切股再切回来，输入和确认结果都还在
  const lastClose = ordersSession.closes[effectiveStock] ?? ''
  const confirmedCents = ordersSession.confirmedCents[effectiveStock]
  const confirmed = confirmedCents != null ? { stock: effectiveStock, closeCents: confirmedCents } : null
  const ov = ordersSession.overrides[effectiveStock]
  const limitOverride = ov ? { stock: effectiveStock, up: ov.up, down: ov.down } : null

  const autoClose = {
    ...(previousClose.byStock[effectiveStock] ?? { loading: false, hint: '' }),
    cancel: () => previousClose.cancel(effectiveStock),
    refresh: () => previousClose.refresh(effectiveStock),
  }

  const computedRange =
    confirmedCents != null
      ? limitRange(confirmedCents, cfg?.priceLimitType ?? 'unknown', cfg?.customLimitPct ?? null)
      : null

  // §10：涨跌停允许手工覆盖，只影响挂单页的区间判断，不改股票配置
  const [editingLimit, setEditingLimit] = useState(false)
  const [upText, setUpText] = useState('')
  const [downText, setDownText] = useState('')

  const stickyRef = useScrollHeader('is-compact')

  const range =
    limitOverride && limitOverride.stock === effectiveStock
      ? { upCents: limitOverride.up, downCents: limitOverride.down, pct: computedRange?.pct ?? 0 }
      : computedRange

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
  /**
   * V9.94（用户口径，修复卖单范围混乱）：**只列出「今日涨跌停区间内可以实现」的卖单**——
   * 未完成买单里、卖出价落在今日涨跌停区间内的档位才是今天能挂的卖单推荐；区间外的档位
   * 折进「区间外」小节（默认收起）。未确认区间时不出卖单推荐（提示先确认昨收）。
   * 买入侧见 selectBuyWindow（低于最低持仓成本 + 区间内）。
   */
  // 未确认区间时无法判定「今日可实现」，仍按原样列出全部卖档（行上标「无区间」）；
  // 确认区间后只列区间内档位，区间外折进「区间外」小节。
  const sellShown = !range ? targetRows : targetRows.filter((r) => within(r.priceCents))
  const sellOut = range ? targetRows.filter((r) => !within(r.priceCents)) : []
  const sellAmount = sellShown.reduce((a, r) => a + r.amountCents, 0)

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
  const mustAmount = mustToday.reduce((a, r) => a + r.amountCents, 0)
  const bonusAmount = bonusToday.reduce((a, r) => a + r.amountCents, 0)
  // V9.90（§4.1.2）三组卡头自检「合计股数」用（纯展示，不参与账务）
  const sellQty = sellShown.reduce((a, r) => a + r.qty, 0)
  const mustQty = mustToday.reduce((a, r) => a + r.qty, 0)
  const bonusQty = bonusToday.reduce((a, r) => a + r.qty, 0)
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
          stockName: chain.stockName,
          priceCents: b.buyPriceCents,
          qty: b.qty,
          row: b.row,
          date: b.buyDate,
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
        stockName: e.stockName,
        priceCents: e.priceCents,
        qty: e.qty,
        row: order.sourceRow,
        date: new Date(e.at).toLocaleDateString('sv-SE'),
        source: '回补成交',
      })
    }
    return out.sort((a, b) => b.priceCents - a.priceCents || a.key.localeCompare(b.key))
  }, [view.repairChains, mustBuy, executions, orders, effectiveStock])
  /** 应该买入的实际渲染顺序：待买（右侧橙框）与已完成（右侧浅灰框）按价格降序并列 */
  const mustRender = useMemo(() => {
    const pending = mustToday.map((r) => ({ key: r.key, priceCents: r.priceCents, pending: r as BuySuggestion, done: null as ChainDoneBuy | null }))
    const done = chainDoneBuys.map((d) => ({ key: `done:${d.key}`, priceCents: d.priceCents, pending: null as BuySuggestion | null, done: d }))
    return [...pending, ...done].sort((a, b) =>
      compareBuyPrice(a, b) || (a.pending && !b.pending ? -1 : !a.pending && b.pending ? 1 : a.key.localeCompare(b.key)),
    )
  }, [mustToday, chainDoneBuys])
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
    const label = kind === 'must' ? '欠股待买档位' : '再买档位'
    const rows = kind === 'must' ? mustBuy : bonus
    const excluded = kind === 'must' ? mustExcluded : bonusExcluded
    const outside = kind === 'must' ? mustOut : bonusOut
    if (!range) return '先确认昨收与涨跌幅，再筛选推荐买入（也可点上方「自动获取昨收」）。'
    if (rows.length === 0) {
      return kind === 'must'
        ? '当前没有欠股待买——先卖后买的回补都已买回，或暂时没有先卖后买。'
        : '当前没有可再买的档位——没有已完成批次可下一轮，或没有填好回补价（P 列）的待回补。'
    }
    const ref = buyWindow.referenceCents
    const refText = ref !== null ? ` ${price(ref)}` : ''
    const nextTip = kind === 'must'
      ? '可等价格回落到最低持仓成本下方再看。'
      : '可等价格回到买入价档位，或在明细填好回补价（P 列）后再来。'
    if (excluded.length > 0 && outside.length === 0) {
      return `有 ${rows.length} 个${label}，但都不低于最低持仓成本${refText}，按规则不追高；${nextTip}`
    }
    if (outside.length > 0 && excluded.length === 0) {
      return `有 ${rows.length} 个${label}，但都在今日涨跌停区间之外（挂不进、无法成交）；等区间覆盖或明日再试。`
    }
    return `有 ${rows.length} 个${label}，但都不满足今日可挂（${excluded.length} 个高于最低持仓成本${refText}、${outside.length} 个超出涨跌停区间）。`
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
      notificationOpen({message:'成交已记录',description:`编号 ${receipt.id} · 本次 ${receipt.qty} 股，已按来源分配；可在管理 → 成交流水核对，或明细查看`,type:'success'})
    }catch(e){notificationOpen({message:'记录失败',description:saveFailDesc(e),type:'error'})}
    finally{setSavingTrade(false)}
  }
  function editBuyPlan(r: BuySuggestion) {
    const plan = plans.find(p => p.kind === 'buy' && p.refId === r.key)
    // 撞价合并后使用整行现价现量，成员价量仍按原身份分配保存。
    const merged = (r.members?.length ?? 0) > 1
    openPlan('buy', r.key, `买 ${r.stockName}`, r.priceCents, r.qty, merged ? null : plan?.priceCents, merged ? null : plan?.qty, r.members, r.planRefs)
  }
  const buySuggestionLine=(r:BuySuggestion)=>{
    const link = tradeSourceLink(r.stockName, r.sources.filter(source => source.qty > 0).map(source => source.row), sourceIndex)
    // V9.75：底仓做T还没买回的买单在挂单页整圈加粗，和普通待买的左侧蓝条区分。
    const baseTBuy = r.strategyMode === 'baseT' || r.sources.some((source) => 'strategyMode' in source && source.strategyMode === 'baseT')
    // V9.79：这笔买单在给一条还没回本的回本链补窟窿 → 橙色阴影提醒
    const chainOpen = r.sources.some((source) => openChainRows.rows.has(source.row))
    return (
      <div key={r.key} className={`line wrap-row pending-buy${r.sellFirst ? ' sell-first-open' : ''}${baseTBuy ? ' base-t-buy' : ''}${chainOpen ? ' chain-open' : ''}${link.query ? ' clickable' : ''}`} data-testid="buy-suggestion" data-base-t-buy={baseTBuy ? '1' : undefined} data-chain-open={chainOpen ? '1' : undefined} data-mixed-strategy={r.mixedStrategy ? '1' : undefined} data-row={r.sources[0]?.row} data-price={r.priceCents} data-reward-qty={r.rewardQty ?? 0} data-edited={r.edited ? '1' : undefined} data-sell-first={r.sellFirst ? '1' : undefined}
      // V9.58：锦上添花里全部来源都是「下一轮」的档保留深链身份（点行跳已完成那笔，不被 hideDone 挡）
      data-buy-level={r.sources.every((v) => v.kind === 'next') ? r.sources[0]?.row : undefined}
      onClick={(e) => {
        // 行上按钮（改单/记成交/来源明细跳转）各自有归宿，别整行跳走
        if ((e.target as HTMLElement).closest('button, summary, details, a, input, label')) return
        openSources(link)
      }}>
      <div className="left"><div className="t1 num">买 {price(r.priceCents)} × {qty(r.qty)}</div>
        <OriginalRecommendation shares={r.originalQty ?? r.qty} amountCents={r.originalAmountCents ?? r.amountCents} />
        {/* V9.58：三组之后行上仍要能看出这笔的身份——先卖后买 / 下一轮 / P 列再买（每组必有其一） */}
        <div className="tag-row" style={{ marginTop: 4 }}>
            {(r.rewardQty ?? 0) > 0 && <span data-testid="suggestion-profit-reward"><Tag size="small" variant="soft" color="app-green">含盈利奖励 {qty(r.rewardQty!)} 股</Tag></span>}
            {r.strategyMode && <Tag size="small" variant="soft">{GRID_MODE_LABEL[r.strategyMode]}</Tag>}
            {r.sellFirst && <Tag size="small" variant="soft" color="app-teal" data-testid="suggestion-sell-first">先卖后买</Tag>}
            {!r.sellFirst && r.sources.every((v) => v.kind === 'next') && (
              <Tag size="small" variant="soft" color="app-blue" data-testid="suggestion-next-round">下一轮</Tag>
            )}
            {!r.sellFirst && r.sources.some((v) => v.kind === 'order') && (
              <Tag size="small" variant="soft" color="app-blue" data-testid="suggestion-p-rebuy">P 列再买</Tag>
            )}
            {r.edited && (
              <>
                <Tag size="small" variant="soft" color="purple">已改单</Tag>
                <span className="tiny muted">只改这一条推荐，来源没动</span>
              </>
            )}
        </div>
        {/* V9.54：推荐挂单默认展开来源——点开才知道这档是从哪几笔欠出来的 */}
        <details data-order-disclosure={`buy:${r.key}`}><summary className="tiny muted">{link.query ? link.rows.length : r.sources.length} 笔来源{link.query && r.sources.length > link.rows.length ? ` · ${r.sources.length} 个档位` : ''} · 查看明细</summary>
          {/* V9.55 修：同一张卖单拆出的两档共用 sourceRow，撞价合并后会并进同一条建议 →
              key 只用「类型+行号」会重复；带上拆分段身份/股数才唯一 */}
          {r.sources.map((v)=>{
            const single = tradeSourceLink(r.stockName, [v.row], sourceIndex)
            return <div key={`${v.kind}:${v.row}:${v.kind==='order'?(v.splitKey??''):''}:${v.qty}`} className="tiny"><Button type="text" size="small" disabled={!single.query} onClick={stopWith(()=>openSources(single))}>{recordNoLabel(v.row,recordNo)}</Button> · {v.kind==='next'?'下一轮':(v.sellFirst?'先卖后买':'待回补')}{r.mixedStrategy && v.kind==='order' && v.strategyMode ? ` · ${GRID_MODE_LABEL[v.strategyMode]}` : ''}{v.kind==='order' && v.splitKey?.includes('#') ? ` 第 ${buySplits.filter(b=>b.orderId===v.id&&b.split).findIndex(b=>b.key===v.splitKey)+1} 档` : ''} {qty(v.qty)} 股</div>
          })}
        </details>
      </div>
      <div className="right num">{money(r.amountCents)}</div>
      {r.legacyPlanConflict && <Tag size="small" color="app-orange">旧改单身份有歧义，请分别重设</Tag>}
      <div className="acts">
        <SourceDetails link={link} goTrades={goTrades} />
        {/* V9.53：改这一条推荐挂单（价格/数量），保存后行与记成交默认值都按改后的走，但不成交 */}
        <Button
          size="small"
          data-action="suggestion-plan"
          onClick={stopWith(() => editBuyPlan(r))}
        >
          改单
        </Button>
        <Button data-emphasis="true" size="small" data-action="suggestion-buy" onClick={()=>{
          const source=r.sources[0]
          const order=source?.kind==='order'?orders.find((o)=>o.id===source.id):null
          if(r.sources.length!==1||!order)return openTrade('buy',r)
          const split=buySplits.find((b)=>b.orderId===order.id&&(source.kind!=='order'||b.key===source.splitKey))??buySplits.find((b)=>b.orderId===order.id)
          openExec(order,{qty:r.qty,priceCents:r.priceCents,splitKey:split?.key})
        }}>记成交</Button>
      </div>
    </div>
  )}
  /**
   * V9.80：回本链已完成部分的买入行——只读（不提供改单/记成交），
   * 右侧 2px #f4f5f6 边框与未回补待买行（右侧 #c45905）区分。
   */
  const chainDoneLine = (d: ChainDoneBuy) => {
    const link = d.row !== null ? tradeSourceLink(d.stockName, [d.row], sourceIndex) : null
    return (
      <div
        key={d.key}
        className={`line wrap-row chain-done-buy${link?.query ? ' clickable' : ''}`}
        data-testid="chain-done-buy"
        data-price={d.priceCents}
        data-row={d.row ?? undefined}
        data-done-source={d.source}
        onClick={link?.query ? () => openSources(link) : undefined}
      >
        <div className="left">
          <div className="t1 num">买 {price(d.priceCents)} × {qty(d.qty)}</div>
          <div className="t2">
            {d.row !== null ? `${recordNoLabel(d.row, recordNo)} · ` : ''}{d.source}
            {d.date ? ` · ${d.date}` : ''} · 回本链已完成
          </div>
          <div className="tag-row" style={{ marginTop: 4 }}>
            <Tag size="small" variant="soft" color="app-teal">已买回</Tag>
          </div>
        </div>
        <div className="right num" style={{ fontWeight: 600 }}>{money(d.priceCents * d.qty)}</div>
      </div>
    )
  }
  /** 待卖行的身份文案：合并行报「合并 N 笔 + 最早买入日期」，单笔行还是「第 N 笔 · 买入价」 */
  const sellRowLabel = (r: TargetRow) =>
    r.merged
      ? `合并 ${r.lotRows.length} 笔${r.buyPriceCents !== null ? ` · 买入 ${price(r.buyPriceCents)}` : ''}${r.earliestBuyDate ? ` · 最早 ${r.earliestBuyDate}` : ''}`
      : `${lotLabel(r.targets[0].lotId, recordNo)} · 买入 ${price(r.buyPriceCents)}`
  /** 复制 / CSV 里的短标签 */
  const sellRowShort = (r: TargetRow) =>
    r.merged
      ? `合并 ${r.lotRows.length} 笔（${r.lotRows.map((row) => recordNoLabel(row, recordNo)).join(' + ')}）`
      : lotLabel(r.targets[0].lotId, recordNo)

  /**
   * V9.79：还没回本（已实现盈利没盖住高买低卖亏损）的回本链所牵连的明细行。
   * 挂单页上这些行对应的买单和卖单加 #ff7043 阴影——提醒「这笔钱还在补窟窿」。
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
    // V9.79：待卖批次属于一条还没回本的回本链（锚点或归进来的成员）→ 橙色阴影
    const chainOpen = openChainRows.rows.has(r.anchorRow)
      || r.lotRows.some((row) => openChainRows.rows.has(row))
      || r.lotIds.some((id) => openChainRows.lots.has(id))
    return (
      <div
        key={`s-${r.key}`}
        className={`line wrap-row pending-sell ${link.query ? 'clickable' : ''}${chainOpen ? ' chain-open' : ''}`}
        data-row={r.anchorRow}
        data-chain-open={chainOpen ? '1' : undefined}
        data-merge-group={r.merged ? r.key : undefined}
        onClick={(e) => {
          // V9.119：点「N 笔明细」的 summary 或展开后的内容只展开，不跳明细页筛选
          if ((e.target as HTMLElement).closest('button, summary, details, a, input, label')) return
          openSources(link)
        }}
      >
        <div className="left">
          <div className="t1 num">
            {r.merged && <span className="merge-mark">合并 · </span>}
            卖 {price(r.priceCents)} × {qty(r.qty)}
          </div>
          <OriginalRecommendation shares={r.originalQty ?? r.qty} amountCents={r.originalAmountCents ?? r.amountCents} />
          <div className="t2">
            {r.merged
              ? `${sellRowLabel(r)} · 预期 ${signedMoney(r.expectProfitCents)}`
              : `${lotLabel(r.targets[0].lotId, recordNo)} · 预期 ${signedMoney(r.expectProfitCents)}`}
          </div>
          {/* V9.80 同价合并的卖出挂单逐条列数量；V9.90（§4.1.3）成员明细收进 <details> 默认收起，减少首屏行数 */}
          {r.merged && (
            <details className="tiny muted merge-members" data-testid="sell-merge-members" data-order-disclosure={`sell:${r.key}`} style={{ marginTop: 2 }}>
              <summary>{r.targets.length} 笔明细</summary>
              {r.targets.map((t) => {
                const lot = view.lots.find((l) => l.id === t.lotId)
                return (
                  <div key={`${t.lotId}:${t.id}`}>
                    {lotLabel(t.lotId, recordNo)}
                    {lot ? ` · 买入 ${price(lot.buyPriceCents)}` : ''} · {qty(t.qty)} 股
                  </div>
                )
              })}
            </details>
          )}
          {/* V9.96：策略等不同意义的标签单独占一行，不再挤在说明行尾「排满才换行」。
              V9.98：默认挂单页只列区间内档位，区间标签冗余，不再显示「区间内/越界」文字 */}
          {r.targets[0]?.strategyMode && (
            <div className="tag-row" style={{ marginTop: 4 }}>
              <Tag size="small" variant="soft">{GRID_MODE_LABEL[r.targets[0].strategyMode]}</Tag>
            </div>
          )}
          {r.planPriceCents != null && (
            <div className="tag-row" style={{ marginTop: 4 }}>
              <Tag size="small" variant="soft" color="purple">
                计划 {price(r.planPriceCents)} × {qty(r.planQty ?? r.qty)}
              </Tag>
            </div>
          )}
        </div>
        <div className="right num" style={{ fontWeight: 600 }}>
          {money(r.amountCents)}
        </div>
        <div className="acts">
          <><SourceDetails link={link} goTrades={goTrades} /><Button data-emphasis="true" size="small" data-action="sell-execution" onClick={stopWith(()=>openTrade('sell',r))}>记卖出</Button><Button
            size="small"
            data-action="sell-plan"
            onClick={stopWith(() =>
              openPlan(
                'sell',
                r.key,
                `卖 ${r.targets[0].stockName}`,
                r.priceCents,
                r.qty,
                r.planPriceCents,
                r.planQty ?? (r.merged ? r.qty : null),
                undefined,
                r.planRefs,
              ),
            )}
          >
            改单
          </Button>
          </>
        </div>
      </div>
    )
  }

  const rebuyTotal = buySplits.reduce((a, b) => a + b.priceCents * b.qty, 0)
  const rewardTotal = orders.reduce((a, o) => a + o.rebuyPriceCents * Math.max(0, o.rewardQty - o.doneRewardQty), 0)
  // V9.94：卖单「合计」改用 sellShown（仅区间内档位），见卡片内 sellAmount；
  // 原 targetTotal（含区间外）不再用于合计，避免把今日无法成交的档位算进去。
  const availableProfit = view.groups
    .filter((g) => g.stockId === (summary?.stockId ?? ''))
    .reduce((a, g) => a + g.availableCents, 0)

  // 记成交
  const [planRef, setPlanRef] = useState<{
    kind: 'buy' | 'sell'
    refId: string
    title: string
    suggestPrice: number
    suggestQty: number
    /** V9.55：这条推荐是改单撞价合并出来的，改单/清除要按份写回（见 savePlan） */
    members?: { key: string; qty: number }[]
    /** V9.55：卖单行读过的计划身份（含改价后追下去的那串），清除时要一起删 */
    planRefs?: string[]
  } | null>(null)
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

  function openPlan(
    kind: 'buy' | 'sell',
    refId: string,
    title: string,
    suggestPrice: number,
    suggestQty: number,
    planPriceCents?: number | null,
    planQtyValue?: number | null,
    members?: { key: string; qty: number }[],
    planRefs?: string[],
  ) {
    setPlanRef({ kind, refId, title, suggestPrice, suggestQty, members, planRefs })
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
    const cents = toCents(lastClose)
    if (cents === null || cents <= 0) {
      notificationOpen({ message: '先填昨收价', description: '比如 8.10', type: 'warning' })
      return
    }
    if (!cfg || cfg.priceLimitType === 'unknown') {
      notificationOpen({
        message: '这只票没设涨跌幅',
        description: '去「管理 · 股票」设好再来算区间',
        type: 'warning',
      })
      return
    }
    // 昨收按股票记在会话（V9.10）：切股 / 切页 / 刷新都保留，关标签页才清
    autoClose.cancel()
    patchOrdersSession(session => manualCloseSessionPatch(session, effectiveStock, lastClose, cents))
    setEditingLimit(false)
  }

  function copyList() {
    const lines: string[] = [`${effectiveStock} 挂单清单`]
    if (range && confirmed && confirmed.stock === effectiveStock) {
      lines.push(
        `昨收 ${(confirmed.closeCents / 100).toFixed(2)} · 区间 ${(range.downCents / 100).toFixed(2)}~${(range.upCents / 100).toFixed(2)}`,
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
          去「管理 · 股票」打开启用开关，或先导入数据。
        </div>
      </Card>
    )
  }

  if (ledger.targets.length === 0 && ledger.orders.length === 0 && nextRound.length === 0) {
    return (
      <Card>
        <div className="empty-box">
          <strong>没有可挂的单</strong>
          先去「管理 · 导入」把交易记录写进本地。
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
            onChange={(v) => {
              transitionView(() => {
                patchOrdersSession({ stockName: v })
                setEditingLimit(false)
              })
            }}
            aria-label="收起状态下换股票"
            className="orders-compact-select"
            triggerClassName="orders-compact"
            triggerTestId="orders-compact"
            triggerContent={(
              <>
                <span className="oc-stock">{effectiveStock || '未选股'}</span>
                <span className="oc-piece">昨收 <b>{confirmed ? price(confirmed.closeCents) : lastClose.trim() || '—'}</b></span>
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

      {/* 1. 选股 + 昨收 + 确认 */}
      <Card>
        <div className="stack tight">
          <Select
            options={stockNames.map((s) => ({ key: s, label: s }))}
            value={effectiveStock}
            onChange={(v) => {
              // 数据都按股票记，切股只动 stockName；回来时昨收 / 确认 / 手工区间都还在
              transitionView(() => {
                patchOrdersSession({ stockName: v })
                setEditingLimit(false)
              })
            }}
            aria-label="选择股票"
          />
          <p className="tiny muted" style={{ margin: 0 }}>左滑上一只 · 右滑下一只（第一只和最后一只到头即停）</p>
          <div className="row nowrap">
            <Input
              className="grow"
              value={lastClose}
              onChange={(e) => {
                const text = e.target.value
                autoClose.cancel()
                patchOrdersSession(session => manualCloseSessionPatch(session, effectiveStock, text))
                setEditingLimit(false)
              }}
              placeholder="昨收价，如 8.10"
              allowClear
              onClear={() => {
                autoClose.cancel()
                patchOrdersSession(session => manualCloseSessionPatch(session, effectiveStock, ''))
                setEditingLimit(false)
              }}
              aria-label="昨收价"
            />
            <Button type="primary" data-emphasis="true" data-action="confirm-close" onClick={confirmClose}>确认</Button>
          </div>
          <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
            <Button
              size="small"
              type="text"
              data-action="auto-close"
              disabled={autoClose.loading}
              onClick={() => void autoClose.refresh()}
            >
              {autoClose.loading ? '获取中…' : '自动获取昨收'}
            </Button>
            {autoClose.hint && (
              <span className="tiny muted" data-testid="auto-close-hint">{autoClose.hint}</span>
            )}
          </div>

          {/* V9.13：涨跌幅档位是配置细节、确认引导是自明的——都不再占界面；有区间才显示这一行 */}
          {range && (
            <div className="row divider-top" style={{ gap: 6 }}>
              <span data-tag="limit-up">
                <Tag size="medium" variant="soft" color="app-red">涨停价 {price(range.upCents)}</Tag>
              </span>
              <span data-tag="limit-down">
                <Tag size="medium" variant="soft" color="app-green">跌停价 {price(range.downCents)}</Tag>
              </span>
              {limitOverride && limitOverride.stock === effectiveStock ? (
                <>
                  <Tag size="small" variant="soft" color="purple" data-tag="limit-manual">手工区间</Tag>
                  <Button
                    size="small"
                    type="text"
                    onClick={() => {
                      patchOrdersSession({ overrides: dropStock(ordersSession.overrides, effectiveStock) })
                      setEditingLimit(false)
                      notificationOpen({ message: '已回到按涨跌幅算的区间', type: 'info' })
                    }}
                  >
                    恢复
                  </Button>
                </>
              ) : (
                <Button
                  size="small"
                  type="text"
                  onClick={() => {
                    setUpText(price(range.upCents))
                    setDownText(price(range.downCents))
                    setEditingLimit(true)
                  }}
                >
                  手工调整
                </Button>
              )}
            </div>
          )}

          {editingLimit && range && (
            <div className="stack tight divider-top">
              <div className="row nowrap" style={{ gap: 6 }}>
                <Input
                  className="grow"
                  value={downText}
                  onChange={(e) => setDownText(e.target.value)}
                  placeholder="跌停价"
                  aria-label="手工跌停价"
                />
                <span className="tiny muted">~</span>
                <Input
                  className="grow"
                  value={upText}
                  onChange={(e) => setUpText(e.target.value)}
                  placeholder="涨停价"
                  aria-label="手工涨停价"
                />
              </div>
              <div className="row nowrap" style={{ gap: 6 }}>
                <Button
                  size="small"
                  type="primary" data-emphasis="true"
                  style={{ flex: 1 }}
                  onClick={() => {
                    const up = toCents(upText)
                    const down = toCents(downText)
                    if (up === null || down === null || up <= 0 || down <= 0) {
                      notificationOpen({ message: '两个价都要填正数', type: 'warning' })
                      return
                    }
                    if (down >= up) {
                      notificationOpen({ message: '跌停价要低于涨停价', type: 'warning' })
                      return
                    }
                    patchOrdersSession({
                      overrides: { ...ordersSession.overrides, [effectiveStock]: { up, down } },
                    })
                    setEditingLimit(false)
                    notificationOpen({ message: '已按手工区间挂单', description: '只影响本页判断，不改股票配置', type: 'success' })
                  }}
                >
                  应用
                </Button>
                <Button size="small" onClick={() => setEditingLimit(false)}>取消</Button>
              </div>
            </div>
          )}
        </div>
      </Card>
      </div>
      </div>
      </div>
      </div>

      {/* V9.90（§4.1.1）：今日流程条——纯展示，不改状态机；V9.97 默认收起，减少顶部高度 */}
      <details className="orders-flowbar" data-testid="orders-flowbar" data-order-disclosure="flow">
        <summary>今日流程 · 确认昨收 → 看三组 → 记成交 → 收台账</summary>
        <ol className="flow-steps">
          <li className={`flow-step${range ? ' done' : ' active'}`} data-step="1" data-done={range ? '1' : undefined}>
            <span className="flow-no">①</span> 确认昨收价
          </li>
          <li
            className={`flow-step${!range ? '' : (sellShown.length + mustToday.length + bonusToday.length) > 0 ? ' done' : ' active'}`}
            data-step="2"
            data-done={range && (sellShown.length + mustToday.length + bonusToday.length) > 0 ? '1' : undefined}
          >
            <span className="flow-no">②</span> 看三组（卖出 / 买入 / 锦上添花）
          </li>
          <li className={`flow-step${orders.length > 0 ? ' done' : ''}`} data-step="3" data-done={orders.length > 0 ? '1' : undefined}>
            <span className="flow-no">③</span> 记成交
          </li>
          <li className="flow-step" data-step="4">
            <span className="flow-no">④</span> 收进台账
          </li>
        </ol>
        {!range && (
          <p className="tiny muted" style={{ margin: '4px 0 0' }}>
            先确认当前股票的昨收价（或点上方「自动获取昨收」），下面的买卖推荐才会按今日涨跌停区间分拣。
          </p>
        )}
      </details>

      <Card className="buy-reference" data-testid="buy-reference">
        <div className="buy-reference-heading">
          <span>上次最低未完成买单</span>
          <strong className="num" data-testid="buy-reference-price">{buyWindow.referenceCents !== null ? price(buyWindow.referenceCents) : '暂无'}</strong>
        </div>
        <p className="tiny muted">取当前仍有持仓的最低买入成本，含回补批次；卖光的批次不作参考。</p>
        <div className="buy-reference-values">
          <div><span className="k">下一档参考{cfg?.intervalCents ? `（间隔 ${price(cfg.intervalCents)}）` : ''}</span><b className="num" data-testid="next-buy-reference">{buyWindow.nextGridCents !== null ? price(buyWindow.nextGridCents) : '—'}</b></div>
          <div><span className="k">今日推荐买入范围</span><b className="num" data-testid="buy-window-range">{buyWindow.todayRange ? `${price(buyWindow.todayRange.downCents)} ~ ${price(buyWindow.todayRange.upCents)}` : range ? '无符合范围' : '先确认昨收与涨跌幅'}</b></div>
        </div>
        <p className="tiny muted" style={{ marginBottom: 0 }}>
          {buyWindow.referenceCents !== null ? `只推荐严格低于 ${price(buyWindow.referenceCents)} 且在今日涨跌幅区间内的现有档位；下一档仅供参考，不自动生成订单。` : '暂无未完成持仓，不猜测上一档价格；仅按已确认的今日涨跌幅区间筛选。'}
          {(mustExcluded.length + bonusExcluded.length) > 0 && ' 较高或同价档位未纳入推荐，原欠股与回补记录仍在下方台账中保留。'}
        </p>
        {excludedBuyPlans.length > 0 && (
          <details className="divider-top" data-testid="excluded-buy-plans" data-order-disclosure="excluded-buy-plans">
            <summary className="tiny muted">{excludedBuyPlans.length} 条改单未纳入推荐 · 调整计划</summary>
            <p className="tiny muted">可调低或清除原改单；这里只管理计划，不提供成交入口。</p>
            <div className="row">
              {excludedBuyPlans.map(r => <Button key={r.key} type="text" size="small" data-action="excluded-buy-plan" onClick={() => editBuyPlan(r)}>
                调整 {[...new Set(r.sources.map(s => recordNoLabel(s.row, recordNo)))].join(' + ')} 的改单
              </Button>)}
            </div>
          </details>
        )}
      </Card>

      {/* 2. 应该卖出：未完成买单的所有可卖份额（V9.58/ V9.80 区间外也逐行列出并标区间）；用户口径：卖在上、买在下 */}
      <Card data-testid="should-sell-card">
        <div className="sec-head">
          <strong>应该卖出</strong>
          <Tag size="small" variant="soft" color="app-orange">{sellShown.length} 档</Tag>
          <div className="spacer" />
          <span className="sec-sub">
            {effectiveStock}
            {sellQty > 0 && ` · ${qty(sellQty)} 股`}
            {sellAmount > 0 && ` · ${money(sellAmount)}`}
          </span>
        </div>
        {sellShown.length === 0 ? (
          <div className="empty-box">
            今日没有可挂的卖单
          </div>
        ) : (
          <div className="data-block">{sellShown.map(sellLine)}</div>
        )}
        {sellShown.length > 0 && (
          <div className="data-block">
            <div className="line">
              <div className="left t1">合计</div>
              <div className="right num" style={{ fontWeight: 600 }}>
                {money(sellAmount)}
                <div className="tiny up num">{signedMoney(sellShown.reduce((a, r) => a + r.expectProfitCents, 0))}</div>
              </div>
            </div>
          </div>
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
        <div className="sec-head">
          <strong>应该买入</strong>
          <Tag size="small" variant="soft" color="app-red">
            {mustToday.length} 档
          </Tag>
          <div className="spacer" />
          <span className="sec-sub">
            {effectiveStock}
            {mustQty > 0 && ` · ${qty(mustQty)} 股`}
            {mustAmount > 0 && ` · ${money(mustAmount)}`}
          </span>
        </div>
        {mustRender.length === 0 ? (
          <div className="empty-box">{buyEmptyText('must')}</div>
        ) : (
          /* V9.95（用户口径）：应该买入里「已买回（回本链已完成）」的行不予显示——保留 DOM 供派生核对，界面上隐藏 */
          <div className="data-block">
            {mustRender.map((item) =>
              item.pending
                ? buySuggestionLine(item.pending)
                : <div key={item.key} style={{ display: 'none' }}>{chainDoneLine(item.done!)}</div>,
            )}
          </div>
        )}
        {mustOut.length > 0 && (
          <details className="divider-top" data-testid="must-out" data-order-disclosure="must-out">
            <summary className="tiny muted">区间外 · {outSummary(mustOut)}</summary>
            <div className="data-block">{mustOut.map(buySuggestionLine)}</div>
          </details>
        )}
        {availableProfit > 0 && (
          <p className="tiny muted" style={{ margin: '8px 0 0' }}>
            组池可分配 {money(availableProfit)}，记成交时可以带奖励股。
          </p>
        )}
        {summary && summary.exposureQty > 0 && (
          <p className="tiny muted" style={{ margin: '6px 0 0' }}>
            <b>敞口提示：</b>可卖 {qty(summary.targetQty)} 股、净持仓 {qty(summary.netQty)} 股；待卖全部执行完还有{' '}
            <b style={{ color: 'var(--up)' }}>{qty(summary.exposureQty)} 股</b> 要靠这里的买单回补——不是持仓，是在加空。
          </p>
        )}
      </Card>

      {/* 3. 锦上添花：已完成批次的下一轮 + P 列再买——拿这一轮的钱再投一轮（V9.58；用户口径：移到最下面） */}
      <Card data-testid="bonus-card">
        <div className="sec-head">
          <strong>锦上添花</strong>
          <Tag size="small" variant="soft" color="app-blue">
            {bonusToday.length} 档
          </Tag>
          <div className="spacer" />
          <span className="sec-sub">
            {effectiveStock}
            {bonusQty > 0 && ` · ${qty(bonusQty)} 股`}
            {bonusAmount > 0 && ` · ${money(bonusAmount)}`}
          </span>
        </div>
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
          <details className="divider-top base-t-done-section" data-testid="base-t-done-section" data-order-disclosure="base-t-done-section" open>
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
        <p className="tiny muted" style={{ margin: '8px 0 0' }}>
          已完成批次回到买入价那一档再买一轮；P列再买也归这里。下一轮与回补共用价位盈利奖励，已用金额不会重复授予。
        </p>
      </Card>

      {/* 5. 台账：逐笔回补的状态、撤销与挂钩入口——审计工具，默认收起（V9.58） */}
      <Card>
        <details data-testid="rebuy-ledger" data-order-disclosure="rebuy-ledger">
          <summary className="tiny muted">台账 · 逐笔回补 {orders.length} 条（状态 / 撤销 / 挂钩）</summary>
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
                    <div className="right num" style={{ fontWeight: 600 }}>
                      {money(o.rebuyPriceCents * o.remainingQty)}
                    </div>
                  </div>
                )
              })}
            </div>
          )}
          <p className="tiny muted" style={{ margin: '10px 0 0' }}>
            待买剩余 {money(rebuyTotal)}（其中奖励 {money(rewardTotal)}） · 待补敞口{' '}
            {qty(summary?.exposureQty ?? 0)} 股
          </p>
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
        title="改这一笔挂单"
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
            <p className="hint-block" style={{ margin: 0 }}>
              {planRef.title} · 建议 {price(planRef.suggestPrice)}。改单只硬改这一条推荐：
              <b>计划价只用于显示和导出</b>，不回写明细、不改待买/待卖来源，也不动真实盈亏与守恒式；
              今日挂单按计划价校验区间。改完点「记成交 / 记卖出」会默认用改后的价和量，
              数量还能再往下改——那就是部分成交。
              {planRef.members && planRef.members.length > 1 && (
                <>
                  这一条是<b>改单撞价合并</b>出来的 {planRef.members.length} 条：改价/改量会
                  <b>一起作用到每一条来源</b>（数量按各自份额分，合计等于填的量），来源不动。
                </>
              )}
            </p>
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
            <p className="tiny muted" style={{ margin: 0 }}>留空采用框内默认值。</p>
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
