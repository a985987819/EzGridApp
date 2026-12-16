import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { Button, Card, Drawer, Input, Modal, Switch, Tag, notificationOpen } from '../ui/kit'
import { Select } from '../ui/Select'
import { KindChip } from '../ui/StatusChip'
import { useApp } from '../store/useApp'
import { serialToIso, stockIdOf } from '../domain/defaults'
import { groupKeyOf } from '../domain/ledger'
import { LevelProfit } from '../components/LevelProfit'
import { EDITABLE, editedFromCreation, fieldText, isoToSerial, type EditableKey } from '../domain/edit'
import { activeStocks } from '../domain/stocks'
import { sellsByRecord } from '../domain/suggestions'
import { isSoldOut } from '../domain/tradeState'
import { isHedgeable } from '../domain/hedge'
import type { ManualInput } from '../domain/manual'
import { inputOrDefault, manualFormDefaults, resolveManualForm } from '../domain/formDefaults'
import type { BuySplit, ChainToBaseTConversion, RawRecord, RepairChain, SellExecution } from '../domain/types'
import { conversionSourceRows, isRestoredBaseTTarget } from '../domain/chainToBaseT'
import { buildSellLevelProfit, dominantSellPriceCents } from '../domain/sellLevelProfit'
import { buildTradeDataGroups } from '../domain/tradeDataGroups'
import { isoDate, money, price, qty, signedMoney, todayIso, tone } from '../ui/format'
import { replaceRoute, navigate, type TradesQuery } from '../ui/nav'
import { buildNanoIdIndex } from '../ui/nanoid'
import { normalizeRecordIds } from '../ui/recordIds'
import { centsToYuan, toCents } from '../domain/money'
import { toCsv } from '../ui/csv'
import { saveBytesWithNotice, saveTextWithNotice } from '../ui/saveFileNotice'
import { exportRecordsWorkbook } from '../io/parseWorkbook'
import { exportLedgerWorkbook } from '../io/ledgerWorkbook'
import { useFlashOnAppear } from '../ui/motion'
import { useKeyboardInset } from '../ui/viewport'
import { scrollToPageTop, useScrollHeader } from '../ui/scrollHeader'
import { transitionView } from '../ui/transitions'
import { enterSubmit } from '../ui/enterSave'
import { DateField } from '../ui/DateField'
import { TradeItem, buyDateOf, isDone, sellDateOf, type TradeRow } from '../components/TradeItem'
import { HedgeBinder, HedgeSheet } from '../components/HedgeBinder'
import { LotMergeBinder } from '../components/LotMergeBinder'
import { RepairChainCard } from '../components/RepairChainCard'
import { ChainBinder } from '../components/ChainBinder'
import { ChainConversionDetail } from '../components/ChainConversionDetail'
import { ManageActivity } from './manage/ManageActivity'
import { BookingCheck, useBookingCheck } from '../components/BookingCheck'
import { TradeFilterTools } from '../components/TradeFilterTools'
import { SplitExecModal } from '../components/SplitExecModal'
import { BaseTChildModal, type BaseTChildEditing, type BaseTChildSeed } from '../components/BaseTChildModal'
import { RebuyExecModal, type RebuyExecEditing } from '../components/RebuyExecModal'
import { isSimpleT, simpleTProfitCents } from '../domain/simpleT'
import { baseTRowSummary, type GridMode } from '../domain/gridStrategy'
import { resolveTradeKind, sellCountsByLot, sellOrdinalsByRow, type TradeKind } from '../domain/tradeKind'

/**
 * V9.98（用户口径）：先卖后买「买入数量 = 卖出数量」即视为已完成——不必等回补状态推到 repaid。
 * 只认先卖后买（卖出日≤买入日 / 本行已有买入份额 / 空头裸卖回补）的行：
 * 买回量 = 本行买入批次覆盖(ownLotCoverQty) + 回补成交(actualRebuyQty) + 本行买入量(buyQtyRaw)。
 */
function sellFirstFullyBought(r: TradeRow): boolean {
  const s = r.sell
  const sold = s?.qty ?? r.rec.soldQty ?? 0
  if (sold <= 0) return false
  const sellFirst = Boolean(s?.sellBeforeBuy || (s?.ownLotCoverQty ?? 0) > 0)
  if (!sellFirst) return false
  const bought = Math.max(s?.actualRebuyQty ?? 0, (s?.ownLotCoverQty ?? 0) + (r.rec.buyQtyRaw ?? 0))
  return bought > 0 && bought >= sold
}

/** 状态筛选可多选（V9 可叠加）：命中的行要满足每一个勾选的状态 */
const STATUS_KEYS = ['holding', 'soldout', 'sellFirst', 'pending', 'exposure', 'buyDateMissing', 'sellDateMissing', 'needsPrice'] as const
type StatusKey = (typeof STATUS_KEYS)[number]

const STATUS_LABEL: Record<StatusKey, string> = {
  holding: '有剩余',
  soldout: '已卖完',
  sellFirst: '先卖后买',
  pending: '待回补',
  exposure: '空头敞口',
  buyDateMissing: '缺买入日期',
  sellDateMissing: '缺卖出日期',
  needsPrice: '缺价格',
}

function isStatusKey(v: string): v is StatusKey {
  return (STATUS_KEYS as readonly string[]).includes(v)
}

type SortBy =
  | 'rowDesc'
  | 'rowAsc'
  | 'buyDateDesc'
  | 'buyDateAsc'
  | 'sellDateDesc'
  | 'sellDateAsc'
  | 'profitDesc'
  | 'profitAsc'

/** 行集合 = record + 派生 lot / sell（V9.25 起行卡片本体在 components/TradeItem） */
type Row = TradeRow

const SORT_KEYS: readonly string[] = ['rowDesc', 'rowAsc', 'buyDateDesc', 'buyDateAsc', 'sellDateDesc', 'sellDateAsc', 'profitDesc', 'profitAsc']

/**
 * 排序平铺（V9.4）：4 个维度像表头一样直接可见。
 * 点击循环：默认（录入顺序 新→旧）→ 该维度主方向 → 反序 → 回默认。
 */
const SORT_CHIPS: { key: string; label: string; desc: SortBy; asc: SortBy }[] = [
  { key: 'row', label: '录入顺序', desc: 'rowDesc', asc: 'rowAsc' },
  { key: 'buyDate', label: '买入日期', desc: 'buyDateDesc', asc: 'buyDateAsc' },
  { key: 'sellDate', label: '卖出日期', desc: 'sellDateDesc', asc: 'sellDateAsc' },
  { key: 'profit', label: '盈利', desc: 'profitDesc', asc: 'profitAsc' },
]

/** 日期区间筛选用：卖出日期优先，其次买入日期 */
function tradeDate(r: Row): string | null {
  return sellDateOf(r) ?? buyDateOf(r)
}

/** 升序比较：空值永远排最后 */
function cmpDate(a: string | null, b: string | null, dir: 1 | -1): number {
  if (a === b) return 0
  if (a === null) return 1
  if (b === null) return -1
  return a < b ? -dir : dir
}

/** 单个状态的判定；多选时取交集 */
function statusMatch(r: Row, key: StatusKey, sellFirstRows?: ReadonlySet<number>): boolean {
  switch (key) {
    case 'holding':
      return (r.lot?.remainingQty ?? 0) > 0
    case 'soldout':
      return isSoldOut(r)
    case 'sellFirst':
      // V9.79：先卖后买一栏把底仓做T 与回本链（锚点 / 归属 / 价位槽）一起收进来
      return r.sell?.sellBeforeBuy === true || (r.sell?.ownLotCoverQty ?? 0) > 0
        || sellFirstRows?.has(r.rec.sourceRow) === true
    case 'pending':
      return r.sell?.rebuyStatus === 'pending'
    // 空头敞口：待回补且无买入批次（与概览「卖满后 X 股敞口」同口径，ledger 的 order.exposure）
    case 'exposure':
      return r.sell?.rebuyStatus === 'pending' && r.rec.buyPriceCents === null
    case 'buyDateMissing':
      return buyDateOf(r) === null
    case 'sellDateMissing':
      return r.sell !== null && sellDateOf(r) === null
    case 'needsPrice':
      return (r.sell !== null && r.sell.priceCents === null) || r.lot?.needsPrice === true
  }
}

/** 已完成行的判定与隐藏口径在 components/TradeItem（明细行与价格树 hover 共用） */

/** 日期区间的 chip 文案：恰好整月就写成「月份 2026-02」（统计页月度/日历跳转都是整月或单日） */
function dateChipLabel(from: string, to: string): string {
  const m = from.match(/^(\d{4}-\d{2})-01$/)
  if (m && to.startsWith(`${m[1]}-`)) {
    const lastDay = new Date(Number(to.slice(0, 4)), Number(to.slice(5, 7)), 0).getDate()
    if (Number(to.slice(8, 10)) === lastDay) return `月份 ${m[1]}`
  }
  return `日期 ${from || '…'} → ${to || '…'}`
}

const BLANK_DRAFT = Object.fromEntries(EDITABLE.map((f) => [f.key, ''])) as Record<EditableKey, string>

const BLANK_FORM: ManualInput = {
  kind: 'buy',
  stockName: '',
  date: '',
  price: '',
  qty: '',
  targetPrice: '',
  rebuyPrice: '',
  repaid: false,
  buyPrice: '',
  buyQty: '',
  buyDate: '',
}

/** 新增一笔的空白表单（V9.35）：日期默认今天，股票默认当前筛选/第一只，少填两个格子 */
function blankForm(stockName: string): ManualInput {
  return { ...BLANK_FORM, stockName, date: todayIso() }
}

/** 先卖后买：没有买入批次的卖出行（这类行补买入侧时有一堆可复用的数据） */
function isNakedSell(rec: RawRecord): boolean {
  return !rec.soldLotId && rec.buyPriceCents === null && (rec.soldQty ?? 0) > 0
}

/**
 * V9.50 用户拍板：成交数量是既成事实——已落库的买入/卖出份额只读，只放开对手价
 * （买单改预期卖出价、卖单改预期买入价）。「补买入」的空买入侧仍可填，那是新增不是修改。
 */
function lockedField(key: EditableKey, row: TradeRow): boolean {
  if (key === 'buyQty') return row.lot !== null || row.rec.buyQtyRaw !== null
  if (key === 'soldQty') return (row.rec.soldQty ?? 0) > 0
  return false
}

export function TradesPage({ urlQuery }: { urlQuery: TradesQuery }) {
  const {
    ledger,
    records,
    executions,
    recordNo,
    stocks,
    editRecord,
    softDelete,
    restore,
    addManualRecord,
    historyOf,
    addExtraTarget,
    removeExtraTarget,
    addBuyTarget,
    removeBuyTarget,
    setSellGridMode,
    convertChainToBaseT,
    exportBackup,
  } = useApp()
  const [stockFilter, setStockFilter] = useState(urlQuery.stock ?? 'all')
  const [statuses, setStatuses] = useState<StatusKey[]>(() => (urlQuery.status ?? []).filter(isStatusKey))
  const [priceFilter, setPriceFilter] = useState<number | null>(
    typeof urlQuery.price === 'number' ? urlQuery.price : null,
  )
  // 价格区间（V9.25）：价格树聚合枝点击跳转——lo..hi 含两端；单档仍走 price 精确匹配
  const [priceLo, setPriceLo] = useState<number | null>(
    typeof urlQuery.priceLo === 'number' ? urlQuery.priceLo : null,
  )
  const [priceHi, setPriceHi] = useState<number | null>(
    typeof urlQuery.priceHi === 'number' ? urlQuery.priceHi : null,
  )
  const [fromDate, setFromDate] = useState(urlQuery.from ?? '')
  const [toDate, setToDate] = useState(urlQuery.to ?? '')
  const [idFilter, setIdFilter] = useState<string | null>(urlQuery.id ?? null)
  const selectedIds = useMemo(() => normalizeRecordIds(idFilter), [idFilter])
  const selectedIdSet = useMemo(() => new Set(selectedIds), [selectedIds])
  const [sortBy, setSortBy] = useState<SortBy>(() =>
    SORT_KEYS.includes(urlQuery.sort ?? '') ? (urlQuery.sort as SortBy) : 'rowDesc',
  )
  const [showDeleted, setShowDeleted] = useState(urlQuery.del === true)
  // V9.107：默认不隐藏「已完成」行（只降透明度）；点「隐藏已完成」可收起，URL 带 hideDone=1 记住
  const [hideDone, setHideDone] = useState(urlQuery.hideDone === true)
  /** V9.88 批次二：按类型快速分组（纯展示入口，不改其它筛选语义；仅会话内，不入 URL） */
  const [kindFilter, setKindFilter] = useState<'all' | TradeKind>('all')
  const stickyRef = useScrollHeader('is-condensed')
  const [openRow, setOpenRow] = useState<number | null>(null)
  // V9.40/V9.55：弹层打开时库会把 body 锁成 overflow:hidden，文档高度塌回一屏、scrollY 被清零；
  // 打开前记下位置、全关掉后补回去——否则编辑完一笔要从头往下划才能找回这一行。
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState<Record<EditableKey, string>>(BLANK_DRAFT)
  const [adding, setAdding] = useState(false)
  const [savingAdd, setSavingAdd] = useState(false)
  const [form, setForm] = useState<ManualInput>(BLANK_FORM)
  /** V9.46：从回本链点的「＋ 新增一笔」——新行落库后自动归入这条链 */
  const [pendingChainAnchor, setPendingChainAnchor] = useState<number | null>(null)

  const [tpPrice, setTpPrice] = useState('')
  const [tpQty, setTpQty] = useState('')
  /** V9.50 卖单拆买的输入（先卖后买 → 多笔买入） */
  const [bpPrice, setBpPrice] = useState('')
  const [bpQty, setBpQty] = useState('')
  /** 买入拆分档「记成交」：关掉只关成交弹窗，详情抽屉继续开着，方便逐档记完 */
  const [execSplit, setExecSplit] = useState<BuySplit | null>(null)
  /** m00139：底仓做T点「拆分」直接生成子单（预填价量+仅选日期） */
  const [baseTChildSeed, setBaseTChildSeed] = useState<BaseTChildSeed | null>(null)
  const [conversionPreview, setConversionPreview] = useState<Omit<ChainToBaseTConversion, 'at'> | null>(null)
  const [converting, setConverting] = useState(false)
  const [conversionError, setConversionError] = useState('')
  const [activityOpen, setActivityOpen] = useState(false)
  /** V9.79：改一笔已有子单（价/量/日期都能改，日期允许晚于卖出日） */
  const [baseTChildEdit, setBaseTChildEdit] = useState<BaseTChildEditing | null>(null)
  /** 先卖后买回补成交：行内编辑/删除这一笔 */
  const [execEdit, setExecEdit] = useState<RebuyExecEditing | null>(null)
  const [execEditDelete, setExecEditDelete] = useState(false)
  /** V9.69：先卖后买模式切换在途（防止连点写两次标记档） */
  const [modeBusy, setModeBusy] = useState(false)

  /**
   * V9.51 用户拍板：拆分默认量 = **还能拆的量**（剩余 − 已经拆出去的档），
   * 输入超过就直接夹到剩余量，绝不允许拆出超额。留空点确认即可完成一笔拆分。
   */
  const splitLeftOf = (lotId: string | null): number => {
    if (!lotId) return 0
    const lot = ledger.lots.find((l) => l.id === lotId)
    if (!lot) return 0
    const used = ledger.targets.filter((t) => t.lotId === lotId && !t.autoGenerated).reduce((a, t) => a + t.qty, 0)
    return Math.max(0, lot.remainingQty - used)
  }
  const buySplitLeftOf = (sellRow: number): number => {
    // 上限与账务一致：用待买单的 baseQty（已扣本行买入与回本链同价回补覆盖的量）
    const o = ledger.orders.find((x) => x.sourceRow === sellRow)
    if (!o) return 0
    const b = ledger.buySplits.find((b) => b.orderId === o.id && b.targetId === null)
    return b?.baseRemainingQty ?? 0
  }
  /** 还没回补的基础股（不含组池奖励，和拆分上限同一口径） */
  const rebuyLeftOf = (sellRow: number): number => {
    const o = ledger.orders.find((x) => x.sourceRow === sellRow)
    if (!o) return 0
    return Math.max(0, o.baseQty - o.execQty)
  }
  /** V9.62：该股的网格间隔（拆分价缺省推导用） */
  const intervalOf = (stock: string): number =>
    stockList.find((s) => s.name === stock)?.intervalCents ?? 0

  // 外部跳转 / 浏览器前进后退：hash 变了就把筛选整体换过去（跨数据跳转的落点）
  const urlKey = JSON.stringify(urlQuery)
  useEffect(() => {
    const q = JSON.parse(urlKey) as TradesQuery
    setStockFilter(q.stock ?? 'all')
    setStatuses((q.status ?? []).filter(isStatusKey))
    setPriceFilter(typeof q.price === 'number' ? q.price : null)
    setPriceLo(typeof q.priceLo === 'number' ? q.priceLo : null)
    setPriceHi(typeof q.priceHi === 'number' ? q.priceHi : null)
    setFromDate(q.from ?? '')
    setToDate(q.to ?? '')
    setIdFilter(typeof q.id === 'string' && q.id ? q.id : null)
    setSortBy(SORT_KEYS.includes(q.sort ?? '') ? (q.sort as SortBy) : 'rowDesc')
    setShowDeleted(q.del === true)
    setHideDone(q.hideDone === true)
  }, [urlKey])

  // 反向同步：筛选变化写回 hash（replaceState，不产生历史条目）
  useEffect(() => {
    replaceRoute('trades', {
      stock: stockFilter === 'all' ? undefined : stockFilter,
      status: statuses.length > 0 ? statuses : undefined,
      price: priceFilter ?? undefined,
      priceLo: priceLo ?? undefined,
      priceHi: priceHi ?? undefined,
      from: fromDate || undefined,
      to: toDate || undefined,
      id: idFilter ?? undefined,
      sort: sortBy === 'rowDesc' ? undefined : sortBy,
      del: showDeleted || undefined,
      hideDone: hideDone || undefined,
    })
    }, [stockFilter, statuses, priceFilter, priceLo, priceHi, fromDate, toDate, idFilter, sortBy, showDeleted, hideDone])

  // nanoId 索引：展示 / 筛选 / 跳转的唯一行级 id（V9.4）
  const nano = useMemo(() => buildNanoIdIndex(records), [records])

  // 股票顺序 / 启停都来自「管理 · 股票」
  const stockList = useMemo(() => activeStocks(stocks), [stocks])
  const stockNames = useMemo(() => stockList.map((s) => s.name), [stockList])
  // V9.35 新增表单的「按间隔自动算出来」提示：成交价改了 placeholder 就跟着变，省得自己减
  const formInterval = stockList.find((s) => s.name === form.stockName)?.intervalCents ?? 0
  const formDefaults = manualFormDefaults(form, todayIso(), formInterval)
  const resolvedForm = resolveManualForm(form, todayIso(), formInterval)
  const addCheck = useBookingCheck('manual', { side: form.kind, stockName: form.stockName, date: resolvedForm.date ?? null, priceCents: toCents(resolvedForm.price), qty: Number(resolvedForm.qty) }, [resolvedForm, pendingChainAnchor])
  const autoTarget = formDefaults.targetPrice
  const autoRebuy = formDefaults.rebuyPrice
  const enabledSet = useMemo(() => new Set(stockNames), [stockNames])
  const hiddenStockCount = useMemo(
    () => new Set(records.map((r) => r.stockName).filter((n) => !enabledSet.has(n))).size,
    [records, enabledSet],
  )

  const rows = useMemo<Row[]>(() => {
    const lotMap = new Map(ledger.lots.map((l) => [l.sourceRow, l]))
    const sellMap = sellsByRecord(ledger)
    return records.map((rec) => ({
      rec,
      lot: lotMap.get(rec.sourceRow) ?? null,
      sell: sellMap.get(rec.sourceRow) ?? null,
    }))
  }, [records, ledger])
  const profitByGroup = useMemo(() => new Map(ledger.groups.map(group => [group.groupKey, group])), [ledger.groups])
  const convertedRows = useMemo(() => {
    const sources = new Map<number, ChainToBaseTConversion[]>()
    const sales = new Map<number, { qty: number; profitCents: number }>()
    for (const conversion of ledger.chainConversions) {
      for (const row of conversionSourceRows(conversion)) sources.set(row, [...(sources.get(row) ?? []), conversion])
      for (const pair of conversion.pairs) {
        const row = conversion.sellSlices[pair.sellIdx].sourceRow
        const summary = sales.get(row) ?? { qty: 0, profitCents: 0 }
        summary.qty += pair.qty
        summary.profitCents += pair.profitCents
        sales.set(row, summary)
      }
    }
    return { sources, sales }
  }, [ledger.chainConversions])
  const restoredTargetPrices = useMemo(() => {
    const prices = new Map<string, number[]>()
    for (const target of ledger.targets) if (isRestoredBaseTTarget(target.id)) prices.set(target.lotId, [])
    for (const target of ledger.targets) {
      const list = prices.get(target.lotId)
      if (list && !list.includes(target.priceCents)) list.push(target.priceCents)
    }
    return prices
  }, [ledger.targets])
  /**
   * V9.104（用户口径）：抽屉的「当前价位累计盈利」改按**卖出价**归组，并逐笔列出。
   * `group` 仍是买入成本价价位的奖励额度池（决定还能再买几股），`detail` 才是
   * 同股同卖出价的实际价差累计——两者口径不同，各算各的，不互相替代。
   * 底仓做T / 单纯做T / 挂钩暂记有自己的口径与展示块，这里不重复计入（避免同一笔价差被看两遍）。
   */
  const notPlainSpread = (sell: SellExecution) =>
    sell.strategyMode === 'baseT' || sell.simpleT === true || sell.hedgedHold === true || sell.hedgeClosed === true
  const levelProfitOf = (row: Row) => {
    const priceCents = row.lot?.buyPriceCents ?? row.rec.buyPriceCents ?? row.sell?.costCents ?? row.sell?.rebuyPriceCents
    if (priceCents === null || priceCents === undefined || !Number.isSafeInteger(priceCents) || priceCents <= 0) return undefined
    const stockId = row.lot?.stockId ?? row.sell?.stockId ?? stocks.find(stock => stock.name === row.rec.stockName)?.id ?? stockIdOf(row.rec.stockName)
    const sellPriceCents = dominantSellPriceCents(ledger.sells, row.rec.sourceRow)
    return {
      priceCents,
      group: profitByGroup.get(groupKeyOf(stockId, priceCents)),
      detail: sellPriceCents === null ? null : buildSellLevelProfit(ledger.sells, stockId, sellPriceCents, { skip: notPlainSpread }),
    }
  }

  // 过滤 + 顺带统计「没有日期、被日期区间条件排除」的行数（空态时提示用）
  const { filtered, noDateHidden, doneHidden } = useMemo(() => {
    let hidden = 0
    /** V9.88：被「隐藏已完成」排除的行数（空态与按钮提示用，纯展示） */
    let doneHidden = 0
    /**
     * V9.46 回本链的锚点（亏着清仓的那笔）与归属成员：它们都还「欠着账」，
     * 不是真的完成——默认 hideDone 也留着，否则用户找不到那笔 10 元买入去哪了。
     * V9.49：价位槽里每一笔同价买入（根卖单 + 槽内真实批次）同样保留——点开能看到整条链的账。
     */
    const chainRows = new Set<number>()
    for (const c of ledger.repairChains) {
      chainRows.add(c.anchorRow)
      for (const row of c.relatedSellRows) chainRows.add(row)
      for (const b of c.branches) for (const row of b.memberRows) chainRows.add(row)
    }
    /**
     * V9.79「先卖后买」筛选：底仓做T 的卖出行 + 回本链的全部行（锚点 / 关联裸卖 / 价位槽成员）。
     * 这些行不一定带 `sellBeforeBuy`（链的归属批次是普通买入），所以按链成员再补一次。
     */
    const sellFirstRows = new Set<number>(chainRows)
    for (const row of convertedRows.sales.keys()) sellFirstRows.add(row)
    for (const s of ledger.sells) if (s.strategyMode === 'baseT') sellFirstRows.add(s.sourceRow)
    const list = rows.filter((r) => {
      // nanoId 深链要能命中已软删的行，showDeleted 的门对目标行放行
      const rId = nano.rowToId.get(r.rec.sourceRow)
      const idMatch = rId !== undefined && selectedIdSet.has(rId)
      const deepLink = idMatch
      if (!showDeleted && r.rec.deletedAt && !deepLink) return false
      if (stockFilter === 'all') {
        // 停用的股票不出现在明细里
        if (!enabledSet.has(r.rec.stockName) && !deepLink) return false
      } else if (r.rec.stockName !== stockFilter) return false
      const restoredPrices = r.lot ? restoredTargetPrices.get(r.lot.id) ?? [] : []
      if (priceFilter !== null) {
        const prices = [r.rec.targetPriceCents, r.rec.buyPriceCents, r.sell?.priceCents ?? null, r.rec.earlyBuyPriceCents, ...restoredPrices]
        if (!prices.includes(priceFilter)) return false
      }
      // 价格区间（聚合枝跳转）：四个价格字段任一落进 [lo, hi] 即命中（与精确 price 同口径的 OR）
      if (priceLo !== null || priceHi !== null) {
        const prices = [r.rec.targetPriceCents, r.rec.buyPriceCents, r.sell?.priceCents ?? null, r.rec.earlyBuyPriceCents, ...restoredPrices]
        const hit = prices.some(
          (p) => p !== null && (priceLo === null || p >= priceLo) && (priceHi === null || p <= priceHi),
        )
        if (!hit) return false
      }
      if (idFilter !== null && !idMatch) return false
      /** 深链指到的那一行要一定看得见：软删（上面已放行）和「已完成」都不能把它藏掉 */
      // 状态多选取交集：勾了几个状态，行必须全都满足
      if (statuses.length > 0 && !statuses.every((k) => statusMatch(r, k, sellFirstRows))) return false
      // V9.88 批次二：按类型快速分组（纯展示，复用 resolveTradeKind，不改任何完成/筛选口径）
      if (kindFilter !== 'all') {
        const rKind = resolveTradeKind({
          isBaseT: r.sell?.strategyMode === 'baseT' || (kindFilter === 'baseT' && convertedRows.sales.has(r.rec.sourceRow)),
          isSimpleT: isSimpleT(r.rec.sourceRow, ledger),
          isChain: chainRows.has(r.rec.sourceRow),
          sellFirst: Boolean(r.sell?.sellBeforeBuy) || (r.sell?.ownLotCoverQty ?? 0) > 0 || sellFirstRows.has(r.rec.sourceRow),
          holding: (r.lot?.remainingQty ?? 0) > 0,
        })
        if (rKind !== kindFilter) return false
      }
      // V9.107：默认不隐藏已完成（只降透明度）；点「隐藏已完成」才过滤，勾「已卖完」时自动放开避免空列表
      // V9.36：回本链锚点不算完成（还欠着一笔要补），继续显示
      // m00139：底仓做T全部回补的行带 ✅，即使开了「隐藏已完成」也要留着，否则用户看不到完成标记
      const baseTDone = r.sell?.strategyMode === 'baseT' && (r.sell.qty ?? 0) > 0
        && (() => { const s = baseTRowSummary(r.sell!); return s.remainingQty === 0 && s.boughtQty === r.sell!.qty })()
      if (hideDone && !deepLink && !statuses.includes('soldout') && (isDone(r) || sellFirstFullyBought(r)) && !chainRows.has(r.rec.sourceRow) && !baseTDone && !convertedRows.sales.has(r.rec.sourceRow)) { doneHidden += 1; return false }
      // 日期区间：卖出日期优先，其次买入日期；没日期的行在有区间条件时直接排除
      if (fromDate || toDate) {
        const d = tradeDate(r)
        if (d === null) {
          hidden += 1
          return false
        }
        if (fromDate && d < fromDate) return false
        if (toDate && d > toDate) return false
      }
      return true
    })
    return { filtered: list, noDateHidden: hidden, doneHidden }
  }, [rows, stockFilter, priceFilter, priceLo, priceHi, statuses, showDeleted, enabledSet, fromDate, toDate, idFilter, selectedIdSet, nano, hideDone, kindFilter, ledger, convertedRows, restoredTargetPrices])

  /** 已生效的条件 chips：每颗都能单独点掉 */
  const activeChips = useMemo(() => {
    const chips: { key: string; label: string; clear: () => void }[] = []
    if (stockFilter !== 'all')
      chips.push({ key: 'stock', label: `股票 ${stockFilter}`, clear: () => setStockFilter('all') })
    for (const k of statuses)
      chips.push({ key: `st-${k}`, label: STATUS_LABEL[k], clear: () => setStatuses((s) => s.filter((x) => x !== k)) })
    if (priceFilter !== null)
      chips.push({ key: 'price', label: `价格 ${(priceFilter / 100).toFixed(2)}`, clear: () => setPriceFilter(null) })
    if (priceLo !== null || priceHi !== null)
      chips.push({
        key: 'priceRange',
        label: `价格 ${priceLo === null ? '不限' : price(priceLo)}~${priceHi === null ? '不限' : price(priceHi)}`,
        clear: () => {
          setPriceLo(null)
          setPriceHi(null)
        },
      })
    if (fromDate || toDate)
      chips.push({
        key: 'date',
        label: dateChipLabel(fromDate, toDate),
        clear: () => {
          setFromDate('')
          setToDate('')
        },
      })
    if (idFilter !== null) {
      const rec = nano.byId.get(selectedIds[0])
      const n = rec ? recordNo.of(rec.sourceRow) : null
      chips.push({
        key: 'id',
        label: selectedIds.length > 1 ? `来源 ${selectedIds.length} 笔` : n !== null ? `第 ${n} 笔` : '未找到的来源',
        clear: () => setIdFilter(null),
      })
    }
    return chips
  }, [stockFilter, statuses, priceFilter, priceLo, priceHi, fromDate, toDate, idFilter, selectedIds, nano, recordNo])

  /** 一键复位：股票 / 状态 / 日期 / 价格（含区间）/ nanoId 全清（排序与已删除开关不动），已完成恢复默认显示 */
  function resetFilters() {
    setStockFilter('all')
    setStatuses([])
    setPriceFilter(null)
    setPriceLo(null)
    setPriceHi(null)
    setFromDate('')
    setToDate('')
    setIdFilter(null)
    setHideDone(false)
  }

  /** 排序后的可见列表（S3：录入顺序 / 买入日期 / 卖出日期 / 盈利，各升降一档） */
  const visible = useMemo(() => {
    const arr = [...filtered]
    const profitOf = (r: Row) => r.sell?.profitCents ?? 0
    const noOf = (r: Row) => recordNo.of(r.rec.sourceRow) ?? 0
    switch (sortBy) {
      case 'rowAsc':
        return arr.sort((a, b) => noOf(a) - noOf(b))
      case 'buyDateDesc':
        return arr.sort((a, b) => cmpDate(buyDateOf(a), buyDateOf(b), -1))
      case 'buyDateAsc':
        return arr.sort((a, b) => cmpDate(buyDateOf(a), buyDateOf(b), 1))
      case 'sellDateDesc':
        return arr.sort((a, b) => cmpDate(sellDateOf(a), sellDateOf(b), -1))
      case 'sellDateAsc':
        return arr.sort((a, b) => cmpDate(sellDateOf(a), sellDateOf(b), 1))
      case 'profitDesc':
        return arr.sort((a, b) => profitOf(b) - profitOf(a))
      case 'profitAsc':
        return arr.sort((a, b) => profitOf(a) - profitOf(b))
      default:
        return arr.sort((a, b) => noOf(b) - noOf(a))
    }
  }, [filtered, sortBy, recordNo])

  /**
   * V9.71：「改过」只在当前内容与新建时不同才显示——
   * 新建行不再写 editedAt；旧库里的 editedAt 还要有真实编辑审计且改不回原值才算。
   */
  const editedRows = useMemo(() => {
    const set = new Set<number>()
    for (const r of visible) if (editedFromCreation(r.rec, historyOf(r.rec.sourceRow))) set.add(r.rec.sourceRow)
    return set
  }, [visible, historyOf])

  const current = visible.find((r) => r.rec.sourceRow === openRow) ?? null
  const editCheck = useBookingCheck('backfill', { side: 'buy', stockName: current?.rec.stockName ?? '', date: serialToIso(isoToSerial(draft.buyDate)), priceCents: toCents(draft.buyPrice), qty: Number(draft.buyQty) }, [openRow, draft])
  const drawerOpen = current !== null
  const currentConversions = current ? convertedRows.sources.get(current.rec.sourceRow) : undefined
  /** V9.68：这一行是否已按多笔真实买入买回全部卖出份额——只做展示口径，不改总账 */
  const currentPureT = current !== null && current.sell !== null && !currentConversions && isSimpleT(current.rec.sourceRow, ledger)
  const currentPureTProfit = current !== null && current.sell !== null && currentPureT ? simpleTProfitCents(current.sell) : null
  /** V9.69：先卖后买的显式模式；默认回本链，只有显式标了底仓做T才切到右侧 */
  const currentSellMode: GridMode =
    current?.sell?.strategyMode === 'baseT' ? 'baseT' : 'repair'
  const currentBaseT = current !== null && current.sell !== null && currentSellMode === 'baseT'
  const currentBaseTSummary = current?.sell && currentBaseT ? baseTRowSummary(current.sell) : null
  /** m00139：底仓做T全部回补（卖出行份额买回完毕）→ 显示 ✅ 且不可再编辑 */
  const baseTDoneOf = (r: TradeRow): boolean => {
    if (r.sell?.strategyMode !== 'baseT' || (r.sell.qty ?? 0) <= 0) return false
    const s = baseTRowSummary(r.sell)
    return s.remainingQty === 0 && s.boughtQty === r.sell.qty
  }
  const currentBaseTDone = current !== null && baseTDoneOf(current)
  /** V9.105（用户口径）：抽屉「成交数据」按成交组逐行——每组 买入价×买入数量｜卖出价×卖出数量｜累计盈利｜买入日期-卖出日期 */
  const currentProfitCents = current === null ? null
    : currentPureT ? currentPureTProfit
      : currentBaseT ? currentBaseTSummary?.profitCents ?? null
        : current.sell?.profitCents ?? null
  const tradeDataGroups = current === null ? [] : buildTradeDataGroups({
    sourceRow: current.rec.sourceRow,
    buyPriceCents: current.rec.buyPriceCents,
    buyQty: current.lot?.qty ?? current.rec.buyQtyRaw,
    buyDate: current.lot?.buyDate ?? serialToIso(current.rec.buyDateSerial),
    profitCents: currentProfitCents,
    sells: ledger.sells,
    profitOf: (sell) => currentPureT ? simpleTProfitCents(sell)
      : currentBaseT ? currentBaseTSummary?.profitCents ?? null
        : sell.profitCents,
  })
  /** 可切换模式：先卖后买、不是来源批次的子卖出、未删除、未自动判定为单纯做T（已完整买回） */
  const canSwitchMode = current !== null && !current.rec.deletedAt && !current.rec.soldLotId
    && current.sell?.sellBeforeBuy === true && !currentPureT && !currentConversions

  async function confirmChainConversion() {
    if (!conversionPreview || converting) return
    setConverting(true)
    setConversionError('')
    try {
      await convertChainToBaseT(conversionPreview)
      setConversionPreview(null)
      notificationOpen({ message: '已转为底仓做T', type: 'success' })
    } catch (error) {
      setConversionError(error instanceof Error ? error.message : String(error))
    } finally {
      setConverting(false)
    }
  }

  async function switchSellMode(mode: GridMode) {
    if (current === null || modeBusy || currentSellMode === mode) return
    setModeBusy(true)
    try {
      await setSellGridMode(current.rec.sourceRow, mode)
      notificationOpen({
        message: mode === 'baseT' ? '已切到底仓做T' : '已切到回本链',
        description: mode === 'baseT'
          ? '不关联高位买入；买回多少就按实际买回价计多少做T价差，后续买回继续累加'
          : '按最高成本的未卖批次自动关联，后续价差累计到回本链',
        type: 'success',
      })
    } catch (e) {
      notificationOpen({ message: '模式未保存', description: e instanceof Error ? e.message : String(e), type: 'error' })
    } finally {
      setModeBusy(false)
    }
  }

  /**
   * V9.62 拆分价缺省推导：**能推出来的价都当 placeholder + 留空默认值**，理想情况拆一档只需要点确认。
   * - 卖出目标：批次填了 E 列用 E 列；没填按 V9.49 口径「买入价 + 该股间隔」兜底。
   * - 买入拆分：优先卖单已派生的回补价（P 列 > 卖价−间隔）；连推导条件都不满足才要求手填。
   */
  const tpFallback =
    current?.lot == null
      ? null
      : (current.lot.targetPriceCents ??
        (current.lot.buyPriceCents > 0 && intervalOf(current.lot.stockName) > 0
          ? current.lot.buyPriceCents + intervalOf(current.lot.stockName)
          : null))
  const bpFallback = (() => {
    if (current?.sell == null) return null
    if (current.sell.rebuyPriceCents != null) return current.sell.rebuyPriceCents
    const step = intervalOf(current.rec.stockName)
    const p = current.sell.priceCents
    return p != null && step > 0 && p - step > 0 ? p - step : null
  })()

  // V9.40 输入法避让：抽屉打开期间把键盘高度写进 CSS 变量（面板挂 body 上，不会自己缩）
  useKeyboardInset(drawerOpen)

  // ---------- V9.37 动效状态：新增落位 / 删除滑出 / 刚完成洗色 ----------
  /** 刚新增的那一行：弹入 + 微光，1.8s 后自动摘掉（「弹窗收成一行」的观感由它承担） */
  const [flashRow, setFlashRow] = useState<number | null>(null)
  /** 正在滑出删除的行：留在列表里播完 300ms 动画再真删 */
  const [leaving, setLeaving] = useState<Set<number>>(() => new Set())
  /** 刚变成「已完成」的行：整行洗一层青，提示状态变了 */
  const justDone = useFlashOnAppear(
    useMemo(() => visible.filter(isDone).map((r) => r.rec.sourceRow), [visible]),
  )

  // ---------- V9.26 先卖后买挂钩（V9.30 起入口独立：行上「裸卖待挂钩」标签 → 弹层） ----------
  const hedgeOf = useMemo(() => new Map(ledger.effectiveHedges.filter((h) => h.items.length > 0).map((h) => [h.sellRow, h])), [ledger.effectiveHedges])
  /** 有挂钩异常（失效 / 超挂 / 挂不满）的卖出行（V9.33）：行上标红，点开面板能看到原因 */
  const hedgeIssues = useMemo(
    () => new Set(ledger.anomalies.filter((a) => a.kind.startsWith('hedge')).map((a) => a.sourceRow)),
    [ledger.anomalies],
  )
  /** 显式底仓做T的先卖单行：不展示回本链/挂钩关联（只有回本链需要关联高位买单） */
  const baseTRowSet = useMemo(
    () => new Set(ledger.sells.filter((s) => s.strategyMode === 'baseT').map((s) => s.sourceRow)),
    [ledger.sells],
  )
  /** 还没回补过的裸卖单（可挂/可改挂）：按行本身判定，不看有没有待买订单（V9.32） */
  const hedgeableRows = useMemo(() => {
    const execByRow = new Map<number, number>()
    // V9.57：挂钩只作用在「基础股」上；奖励股是额外买入，不算已买回欠量
    for (const o of ledger.orders) execByRow.set(o.sourceRow, Math.max(0, o.execQty - o.doneRewardQty))
    const set = new Set<number>()
    for (const r of records) {
      if (baseTRowSet.has(r.sourceRow)) continue
      if (isHedgeable(r, execByRow.get(r.sourceRow) ?? 0)) set.add(r.sourceRow)
    }
    return set
  }, [ledger.orders, records, baseTRowSet])
  /** 点标签打开的「裸卖待挂钩」弹层（null = 关着） */
  const [hedgeRow, setHedgeRow] = useState<number | null>(null)
  // V9.55：抽屉 / 新增弹窗 / 挂钩弹层 / 底仓做T子单弹窗统一保滚动位置（嵌套要传合并布尔）

  /** V9.46 回本链：高位批次行号 → 那条链（用于行上标签 + 抽屉里的进度卡） */
  const repairByAnchor = useMemo(
    () => new Map(ledger.repairChains.map((c) => [c.anchorRow, c])),
    [ledger.repairChains],
  )
  /** 归属成员行 → 它归进去的那条链（V9.49：价位槽里每一笔同价买入都算，点开就能看整条链） */
  const repairByMember = useMemo(() => {
    const m = new Map<number, RepairChain[]>()
    for (const c of ledger.repairChains) {
      for (const b of c.branches) {
        for (const r of b.memberRows) {
          const list = m.get(r) ?? []
          if (!list.some((x) => x.id === c.id)) list.push(c)
          m.set(r, list)
        }
      }
    }
    return m
  }, [ledger.repairChains])
  /** V9.49 价位槽的行（同价再卖 / 同价买回）：行上单独标「回本链 · 同价回补」 */
  const branchRows = useMemo(() => {
    const s = new Set<number>()
    for (const c of ledger.repairChains) {
      for (const b of c.branches) if (b.kind === 'sell') for (const r of b.memberRows) s.add(r)
    }
    return s
  }, [ledger.repairChains])
  /** V9.85：每个批次真实卖出过几次（排除挂钩合成卖出），用于「第 N 次卖出」 */
  const sellCounts = useMemo(() => sellCountsByLot(ledger.sells), [ledger.sells])
  /** V9.85：每条真实卖出在同批次内是第几次卖出 */
  const sellOrdinals = useMemo(() => sellOrdinalsByRow(ledger.sells), [ledger.sells])
  /** V9.85：回本链价位槽行 → 该槽卖过几次（cycles），给「已卖 N 次」用 */
  const branchCycles = useMemo(() => {
    const m = new Map<number, number>()
    for (const c of ledger.repairChains) {
      for (const b of c.branches) if (b.kind === 'sell') for (const r of b.memberRows) m.set(r, b.cycles)
    }
    return m
  }, [ledger.repairChains])
  /** 回本链的另一个入口：这笔裸卖（先卖后买）自己身上也能看到它牵连的那条链 */
  const repairBySell = useMemo(() => {
    const m = new Map<number, RepairChain[]>()
    for (const c of ledger.repairChains) {
      for (const sellRow of c.relatedSellRows) {
        const arr = m.get(sellRow) ?? []
        if (!arr.some((x) => x.id === c.id)) arr.push(c)
        m.set(sellRow, arr)
      }
    }
    return m
  }, [ledger.repairChains])

  function open(r: Row) {
    const next = { ...BLANK_DRAFT }
    for (const f of EDITABLE) next[f.key] = fieldText(r.rec, f.key)
    setDraft(next)
    setEditing(false)
    setOpenRow(r.rec.sourceRow)
  }

  /**
   * 进入编辑（V9.35）：backfill=true 是「补买入」——先卖后买的行点它，买入价=回补价、
   * 份额=卖出量、日期=今天，一次填好。普通「编辑」不动这三格：
   * 只想改卖出侧的人不该因为保存而把买入写进台账（这是账，不能靠"记得清空"）。
   */
  function startEdit(backfill = false) {
    editCheck.reset()
    if (backfill && current) {
      const rec = current.rec
      const next = { ...draft }
      if (rec.earlyBuyPriceCents !== null) next.buyPrice = centsToYuan(rec.earlyBuyPriceCents)
      if ((rec.soldQty ?? 0) > 0) next.buyQty = String(rec.soldQty)
      if (!next.buyDate) next.buyDate = todayIso()
      setDraft(next)
    }
    setEditing(true)
  }

  async function save() {
    if (openRow === null) return
    try {
      const n = await editRecord(openRow, draft, editCheck.options())
      editCheck.completed()
      setEditing(false)
      notificationOpen({
        message: n === 0 ? '没有改动' : '已保存',
        description: n === 0 ? undefined : `${n} 个字段进入变更历史`,
        type: n === 0 ? 'info' : 'success',
      })
    } catch (e) {
      notificationOpen({ message: '保存失败', description: e instanceof Error ? e.message : String(e), type: 'error' })
    }
  }

  async function onDelete(row: number) {
    const n = recordNo.of(row)
    if (!window.confirm(`把${n !== null ? `第 ${n} 笔` : `第 ${row} 行`}标记为删除？软删除，可恢复。`)) return
    setOpenRow(null)
    // V9.37：先让这一行滑出、高度收掉，再真删——否则列表会「啪」地跳一下
    setLeaving((s) => new Set(s).add(row))
    await new Promise((r) => window.setTimeout(r, 280))
    try {await softDelete(row)} catch(e){
      setLeaving((s)=>{const n=new Set(s);n.delete(row);return n})
      notificationOpen({message:'无法删除',description:e instanceof Error?e.message:String(e),type:'error'})
      return
    }
    setLeaving((s) => {
      const n = new Set(s)
      n.delete(row)
      return n
    })
    notificationOpen({
      message: `${recordNoLabelOf(row)}已删除`,
      description: '勾「显示已删除」可以恢复',
      type: 'info',
    })
  }

  async function onRestore(row: number) {
    try {
      await restore(row)
      notificationOpen({ message: `${recordNoLabelOf(row)}已恢复`, type: 'success' })
    }catch(e){notificationOpen({message:'无法恢复',description:e instanceof Error?e.message:String(e),type:'error'})}
  }

  function recordNoLabelOf(row: number): string {
    const n = recordNo.of(row)
    return n !== null ? `第 ${n} 笔` : `第 ${row} 行`
  }

  /** 链上「＋ 新增一笔归入本链」：按锚点股票打开新增表单，记住锚点等落库后自动归属 */
  function startAddIntoChain(anchorRow: number) {
    addCheck.reset()
    const rec = records.find((r) => r.sourceRow === anchorRow)
    setPendingChainAnchor(anchorRow)
    setForm(blankForm(rec?.stockName ?? (stockFilter === 'all' ? stockNames[0] ?? '' : stockFilter)))
    setOpenRow(null)
    setAdding(true)
  }

  async function onAdd() {
    if (savingAdd) return
    setSavingAdd(true)
    try {
      const options = { ...addCheck.options(), ...(pendingChainAnchor !== null ? { anchorRow: pendingChainAnchor } : {}) }
      const row = await addManualRecord(resolvedForm, options)
      addCheck.completed()
      setAdding(false)
      const anchor = pendingChainAnchor
      setPendingChainAnchor(null)
      setForm(blankForm(form.stockName))
      // 新增、归属与回执已在 store 的同一事务完成。
      // V9.37：新行弹入 + 微光，承接「弹窗收成一条明细」的观感
      setFlashRow(row)
      window.setTimeout(() => setFlashRow((cur) => (cur === row ? null : cur)), 1800)
      if (anchor !== null) {
        notificationOpen({
          message: `已新增并归入 ${recordNoLabelOf(anchor)} 的回本链`,
          description: '它的已实现盈亏之后会自动累加到那条链',
          type: 'success',
        })
        return
      }
      notificationOpen({
        message: `已新增第 ${recordNo.total + 1} 笔`,
        description: `成交编号 ${options.commandId} · 可在明细 → 成交流水核对`,
        type: 'success',
      })
    } catch (e) {
      notificationOpen({ message: '新增失败', description: e instanceof Error ? e.message : String(e), type: 'error' })
    } finally { setSavingAdd(false) }
  }

  function exportCsv() {
    const head = ['序号', 'Excel行号', '股票', '买入日期', '买入价', '买入份额', '已卖', '剩余', '目标售价', '回补价', '卖出日期', '成交价', '实现盈利', '标记', '导出用途（仅供查看，不可导入）']
    const body = visible.map((r) => [
      recordNo.of(r.rec.sourceRow) ?? '',
      r.rec.origin === 'excel' ? r.rec.excelRow ?? r.rec.sourceRow : '',
      r.rec.stockName,
      r.lot ? isoDate(r.lot.buyDate) : serialToIso(r.rec.buyDateSerial) ?? '',
      r.rec.buyPriceCents === null ? '' : (r.rec.buyPriceCents / 100).toFixed(2),
      r.lot?.qty ?? r.rec.buyQtyRaw ?? '',
      r.rec.soldQty ?? '',
      r.lot?.remainingQty ?? '',
      r.lot?.targetPriceCents == null ? '' : (r.lot.targetPriceCents / 100).toFixed(2),
      r.rec.earlyBuyPriceCents === null ? '' : (r.rec.earlyBuyPriceCents / 100).toFixed(2),
      r.sell?.soldAt ?? '',
      r.sell?.priceCents == null ? '' : (r.sell.priceCents / 100).toFixed(2),
      r.sell?.profitCents == null ? '' : (r.sell.profitCents / 100).toFixed(2),
      [r.sell?.rebuyStatus === 'pending' ? '待回补' : '', r.sell?.sellBeforeBuy ? '先卖后买' : '', r.rec.deletedAt ? '已删除' : '']
        .filter(Boolean)
        .join(' '),
      '查看用；恢复请用完整台账',
    ])
    void saveTextWithNotice('交易明细.csv', toCsv([head, ...body]), 'text/csv;charset=utf-8', { description: `${visible.length} 行 · 仅供查看` })
  }

  /** 当前筛选仅供查看；账务恢复必须使用包含全部关联的完整台账。 */
  async function exportExcel() {
    const body = visible.map((r) => [
      r.rec.stockName,
      r.lot ? isoDate(r.lot.buyDate) : serialToIso(r.rec.buyDateSerial) ?? '',
      r.rec.buyPriceCents === null ? null : r.rec.buyPriceCents / 100,
      r.lot?.qty ?? r.rec.buyQtyRaw ?? null,
      (r.lot?.targetPriceCents ?? r.rec.targetPriceCents) == null
        ? null
        : (r.lot?.targetPriceCents ?? r.rec.targetPriceCents)! / 100,
      r.rec.soldQty ?? null,
      (r.rec.rawProfitCents ?? r.sell?.profitCents) == null
        ? null
        : (r.rec.rawProfitCents ?? r.sell!.profitCents!) / 100,
      r.sell?.soldAt ?? serialToIso(r.rec.sellDateSerial) ?? '',
      r.rec.earlyBuyPriceCents === null ? null : r.rec.earlyBuyPriceCents / 100,
    ])
    const data = await exportRecordsWorkbook(body, true)
    await saveBytesWithNotice(`交易明细-${todayIso()}.xlsx`, data, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', { description: `${visible.length} 行 · 不包含关联；恢复请用完整台账 Excel` })
  }

  async function exportFullExcel() {
    try {
      const data = await exportLedgerWorkbook(JSON.parse(await exportBackup()))
      await saveBytesWithNotice(`网格完整台账-${todayIso()}.xlsx`, data, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', { description: '全部数据与关联，可在导入页预览后恢复' })
    } catch (e) {
      notificationOpen({ message: '导出失败', description: e instanceof Error ? e.message : String(e), type: 'error' })
    }
  }

  // V9.92 批次五（§4.3）：成交流水——只读投影真实成交（普通买入/普通卖出/回补成交）。
  // 虚拟批次、成本分配、回本链分支不计为新的真实成交；核对状态仅前端展示、不进账务派生。
  const flowFacts = useMemo(() => {
    type Fact = {
      key: string
      kind: string
      kindLabel: string
      color: 'app-blue' | 'app-red' | 'app-orange'
      fact: string
      date: string
      identity: string
      status: string
      sourceRow: number | null
    }
    const facts: Fact[] = []
    for (const s of ledger.sells) {
      if (s.hedgedFromSellRow !== undefined && s.hedgedFromSellRow !== null) continue
      if (s.id.startsWith('sell:hedged') || s.id.startsWith('sell:closed')) continue
      const rec = records.find((r) => r.sourceRow === s.sourceRow)
      const status = s.priceCents === null || s.dateMissing || !s.soldAt ? '待补信息' : rec?.deletedAt ? '已撤销' : '已记账待核对'
      facts.push({
        key: `sell:${s.id}`,
        kind: 'sell',
        kindLabel: '卖出',
        color: 'app-red',
        fact: `${price(s.priceCents)} × ${qty(s.qty)} 股`,
        date: s.soldAt ?? '',
        identity: `第 ${recordNo.of(s.sourceRow)} 笔`,
        status,
        sourceRow: s.sourceRow,
      })
    }
    for (const r of records) {
      const bq = r.buyQtyRaw ?? 0
      if ((r.buyPriceCents ?? null) === null || bq <= 0) continue
      const bdate = r.buyDateSerial != null ? serialToIso(r.buyDateSerial) : ''
      const status = r.deletedAt ? '已撤销' : bdate ? '已记账待核对' : '待补信息'
      facts.push({
        key: `buy:${r.sourceRow}`,
        kind: 'buy',
        kindLabel: '买入',
        color: 'app-blue',
        fact: `${price(r.buyPriceCents)} × ${qty(bq)} 股`,
        date: bdate ?? '',
        identity: `第 ${recordNo.of(r.sourceRow)} 笔`,
        status,
        sourceRow: r.sourceRow,
      })
    }
    for (const e of executions) {
      const m = /^sell:(\d+)/.exec(e.sellExecId ?? '')
      const row = m ? Number(m[1]) : null
      facts.push({
        key: `exec:${e.id}`,
        kind: 'rebuy',
        kindLabel: '回补',
        color: 'app-orange',
        fact: `${price(e.priceCents)} × ${qty(e.qty)} 股`,
        date: new Date(e.at).toISOString().slice(0, 10),
        identity: '回补成交',
        status: '已记账待核对',
        sourceRow: row,
      })
    }
    facts.sort((a, b) => (b.date || '').localeCompare(a.date || ''))
    return facts
  }, [ledger.sells, records, executions, recordNo])

  // 点「查看」只做导航：清掉所有会隐藏该行的筛选后打开详情抽屉（不改任何数据）。
  function openCashFlowRow(sourceRow: number) {
    setStockFilter('all')
    setStatuses([])
    setKindFilter('all')
    setShowDeleted(true)
    setHideDone(false)
    setPriceFilter(null)
    setPriceLo(null)
    setPriceHi(null)
    setFromDate('')
    setToDate('')
    setIdFilter(null)
    const r = rows.find((x) => x.rec.sourceRow === sourceRow)
    if (r) open(r)
    requestAnimationFrame(() => window.scrollTo({ top: 0, behavior: 'smooth' }))
  }

  return (
    <div className="stack">
      <div ref={stickyRef} className="page-sticky scroll-header trades-sticky" data-sticky="trades">
        <div data-scroll-summary className="trades-summary" aria-hidden="true">
          <button type="button" className="trades-compact" data-testid="trades-compact" onClick={scrollToPageTop} aria-label="回到顶部展开明细筛选">
            <strong>明细</strong>
            <span>{filtered.length} / {rows.length} 笔</span>
            <span className="muted" aria-hidden="true">↑</span>
          </button>
        </div>
        <div data-scroll-expanded>
        <div className="page-title">
          <h2>明细</h2>
          <p>{filtered.length} / {rows.length} 笔</p>
        </div>

        {/* 完整筛选保留自然高度，随滚动离开视口；摘要只做淡入淡出。 */}
        <div className="trades-collapse">
          <div className="trades-collapse-inner">
            <div className="trades-filters">
        <div className="stock-tabs" style={{ marginBottom: 8 }}>
          <Tag
            size="medium"
            variant={stockFilter === 'all' ? 'solid' : 'soft'}
            color={stockFilter === 'all' ? 'app-teal' : 'default'}
            onClick={() => transitionView(() => setStockFilter('all'))}
          >
            全部
          </Tag>
          {stockNames.map((n) => (
            <Tag
              key={n}
              size="medium"
              variant={stockFilter === n ? 'solid' : 'soft'}
              color={stockFilter === n ? 'app-teal' : 'default'}
              onClick={() => transitionView(() => setStockFilter(n))}
            >
              {n}
            </Tag>
          ))}
        </div>

        {/* V9.88 批次二：按类型快速分组（纯展示入口，复用 resolveTradeKind 的类型口径，不改筛选语义） */}
        <div className="filter-chips kind-chips scroll" role="group" aria-label="按类型筛选" data-testid="kind-filter">
          <button
            type="button"
            className={`filter-chip toggle${kindFilter === 'all' ? ' on' : ''}`}
            aria-pressed={kindFilter === 'all'}
            onClick={() => setKindFilter('all')}
          >
            全部类型
          </button>
          {([
            ['normal', '常规'],
            ['sellFirst', '先卖后买'],
            ['chain', '回本链'],
            ['baseT', '底仓做T'],
            ['simpleT', '单纯做T'],
          ] as const).map(([k, label]) => (
            <button
              key={k}
              type="button"
              className={`filter-chip toggle${kindFilter === k ? ' on' : ''}`}
              aria-pressed={kindFilter === k}
              data-kind={k}
              onClick={() => setKindFilter(k)}
            >
              {label}
            </button>
          ))}
        </div>

        {/* 状态可多选（V9 可叠加）：命中的行要满足每个勾选的状态；单行横滑省吸顶高度 */}
        <div className="filter-chips status-chips scroll" role="group" aria-label="按状态筛选">
          {STATUS_KEYS.map((k) => (
            <button
              key={k}
              type="button"
              className={`filter-chip toggle${statuses.includes(k) ? ' on' : ''}`}
              aria-pressed={statuses.includes(k)}
              onClick={() => transitionView(() => {
                // 「已卖完」和「隐藏已完成」天然互斥：勾已卖完时自动放开隐藏，避免空列表
                if (k === 'soldout' && !statuses.includes(k)) setHideDone(false)
                setStatuses((s) => (s.includes(k) ? s.filter((x) => x !== k) : [...s, k]))
              })}
            >
              {STATUS_LABEL[k]}
            </button>
          ))}
          {/* V9.107：默认显示全部（已完成只降透明度），点一下收起已完成（URL 记住 hideDone=1） */}
          <button
            type="button"
            className={`filter-chip toggle${hideDone ? ' on' : ''}`}
            aria-pressed={hideDone}
            data-action="hide-done"
            onClick={() => transitionView(() => setHideDone((v) => !v))}
          >
            {hideDone && doneHidden > 0 ? `隐藏已完成 · ${doneHidden}` : '隐藏已完成'}
          </button>
        </div>

        <TradeFilterTools
          range={{ priceLo: priceLo ?? priceFilter, priceHi: priceHi ?? priceFilter, from: fromDate, to: toDate }}
          onApplyRange={value => transitionView(() => { setPriceFilter(null); setPriceLo(value.priceLo); setPriceHi(value.priceHi); setFromDate(value.from); setToDate(value.to) })}
          onClearRange={() => transitionView(() => { setPriceFilter(null); setPriceLo(null); setPriceHi(null); setFromDate(''); setToDate('') })} />

        {selectedIds.length > 0 && <div className="trade-source-selection" data-testid="trade-source-selection">
          <div className="row"><strong className="tiny">限定 {selectedIds.length} 笔来源</strong><div className="spacer" />
            <Button size="small" type="text" data-action="clear-source-selection" onClick={() => transitionView(() => setIdFilter(null))}>取消来源限定</Button></div>
          <p className="tiny muted">点 × 移除单笔；股票、状态、价格和日期仍可继续叠加筛选。</p>
          <div className="filter-chips trade-source-chips">{selectedIds.map(id => {
            const rec = nano.byId.get(id)
            return <button type="button" key={id} className="filter-chip" data-remove-source={id}
              onClick={() => transitionView(() => setIdFilter(selectedIds.filter(value => value !== id).join(',') || null))}
              aria-label={`移除${rec ? `第 ${recordNo.of(rec.sourceRow)} 笔` : `未找到的来源 ${id}`}`}>
              {rec ? `第 ${recordNo.of(rec.sourceRow)} 笔` : `未找到 ${id.slice(0, 16)}${id.length > 16 ? '…' : ''}`}<span className="x" aria-hidden>×</span>
            </button>
          })}</div>
        </div>}

        {/* 已生效条件 chips + 一键复位（每颗 chip 可单独点掉） */}
        {activeChips.length > 0 && (
          <div className="filter-chips" data-testid="active-chips">
            {activeChips.map((c) => (
              <button key={c.key} type="button" className="filter-chip" onClick={() => transitionView(c.clear)}>
                {c.label}
                <span className="x" aria-hidden>
                  ×
                </span>
              </button>
            ))}
            <button type="button" className="filter-chip reset" onClick={() => transitionView(resetFilters)} data-action="reset-filters">
              清空筛选
            </button>
          </div>
        )}
            </div>
          </div>
        </div>
        </div>
      </div>

      <Card>
        <div className="row">
          <label className="row" style={{ gap: 6, fontSize: 12 }}>
            <Switch size="small" checked={showDeleted} onChange={setShowDeleted} aria-label="显示已删除" />
            显示已删除
          </label>
          <div className="spacer" />
          <Button size="small" type="primary" data-action="export-full-ledger" onClick={() => void exportFullExcel()}>完整台账 Excel（可恢复）</Button>
          <Button size="small" data-action="export-excel" onClick={() => void exportExcel()}>
            明细 Excel（查看）
          </Button>
          <Button size="small" onClick={exportCsv}>明细 CSV（查看）</Button>
        </div>
        {/* 排序平铺（V9.4）：像表头一样直接可见；同项单击反序，再点回默认「录入顺序 新→旧」 */}
        <div className="filter-chips sort-chips" role="group" aria-label="排序">
          {SORT_CHIPS.map((c) => {
            const active = sortBy === c.desc || sortBy === c.asc
            return (
              <button
                key={c.key}
                type="button"
                className={`filter-chip toggle${active ? ' on' : ''}`}
                aria-pressed={active}
                onClick={() => transitionView(() => {
                  if (sortBy === c.desc) setSortBy(c.asc)
                  else if (sortBy === c.asc) setSortBy('rowDesc')
                  else setSortBy(c.desc)
                })}
              >
                {c.label}
                {active && <span aria-hidden>{sortBy === c.asc ? '↑' : '↓'}</span>}
              </button>
            )
          })}
        </div>
        <Button
          block
          type="primary" data-emphasis="true"
          style={{ marginTop: 8 }}
          onClick={() => {
            setForm(blankForm(stockFilter === 'all' ? stockNames[0] ?? '' : stockFilter))
            setAdding(true)
          }}
        >
          新增一笔
        </Button>
      </Card>

      <details className="kind-legend" data-testid="kind-legend">
        <summary>颜色图例 · 一行怎么看</summary>
        <div className="kind-legend-row">
          <KindChip kind="normal" label="常规" />
          <KindChip kind="sellFirst" label="先卖后买" />
          <KindChip kind="chain" label="回本链" />
          <KindChip kind="baseT" label="底仓做T" />
          <KindChip kind="simpleT" label="单纯做T" />
        </div>
        <p className="tiny muted">
          左侧色条=类型；「第 N 次卖出」=该批到当前价位将第 N 次卖出；整行变淡=已完成。
        </p>
      </details>

      {visible.length === 0 ? (
        <Card>
          <div className="empty-box">
            没有匹配的行
            {(selectedIds.length > 0) && <span className="tiny" style={{ display: 'block', marginTop: 4 }}>可移除来源限定或清空筛选，检查是否与其它条件冲突。</span>}
            {noDateHidden > 0 && (
              <span className="tiny" style={{ display: 'block', marginTop: 4 }}>
                另有 {noDateHidden} 行没有任何日期，被日期区间条件排除
              </span>
            )}
            {doneHidden > 0 && (
              <span className="tiny" style={{ display: 'block', marginTop: 4 }}>
                另有 {doneHidden} 行已完成被「隐藏已完成」隐藏，点上方按钮可显示
              </span>
            )}
            {kindFilter !== 'all' && (
              <span className="tiny" style={{ display: 'block', marginTop: 4 }}>
                当前正按「类型」筛选，可点「全部类型」恢复全部
              </span>
            )}
          </div>
        </Card>
      ) : (
        visible.map((r) => {
          const conversionSale = convertedRows.sales.get(r.rec.sourceRow)
          const locked = convertedRows.sources.has(r.rec.sourceRow)
          const convertedDone = conversionSale !== undefined && conversionSale.qty === r.sell?.qty
          // V9.68：先卖后买已按真实成交买回全部份额 → 单纯做T，不再挂回本链/挂钩标签
          const pureT = r.sell !== null && !locked && isSimpleT(r.rec.sourceRow, ledger)
          // V9.69：显式底仓做T——不挂回本链/高位关联，只显示做T价差或剩余待买
          const isBaseT = r.sell?.strategyMode === 'baseT'
          const baseTSummary = isBaseT && r.sell ? baseTRowSummary(r.sell) : null
          // V9.30 挂钩状态标签（可点）：先卖后买 → 「裸卖待挂钩」/「已挂钩 · 改挂」，
          // 点一下直接弹绑定面板（不用先开抽屉）；被挂的高位批次 → 「挂钩暂记 · 原目标 x」
          // V9.33：这条挂钩有异常（失效 / 超挂 / 挂不满）→ 标签变红，点进去看红条
          let hedgeTag: ReactNode = null
          if (!locked && !pureT && !isBaseT && hedgeableRows.has(r.rec.sourceRow)) {
            const linked = hedgeOf.has(r.rec.sourceRow)
            const broken = hedgeIssues.has(r.rec.sourceRow)
            hedgeTag = (
              <span
                data-hedge={r.rec.sourceRow}
                style={{ display: 'inline-flex', cursor: 'pointer' }}
                onClick={(e) => {
                  e.stopPropagation() // 别顺手把抽屉也打开
                  setHedgeRow(r.rec.sourceRow)
                }}
              >
                <Tag size="small" variant="soft" color={broken ? 'app-red' : linked ? 'app-teal' : 'app-yellow'}>
                  {broken ? '挂钩异常 · 改挂' : linked ? '已挂钩 · 改挂' : '裸卖待挂钩'}
                </Tag>
              </span>
            )
          } else if (r.sell && r.sell.hedgedFromSellRow !== undefined) {
            // V9.46：回补过的截 = 高位批次「亏着清仓」，成了回本链的锚点（一直不回本就一直欠着）
            const chain = repairByAnchor.get(r.rec.sourceRow)
            hedgeTag = r.sell.hedgeClosed ? (
              <Tag size="small" variant="soft" color={chain?.done ? 'app-green' : 'app-red'}>
                {chain?.done
                  ? '回本链 · 已不亏钱'
                  : chain
                    ? `回本链 · 还差 ${money(chain.gapCents)}`
                    : '高位已了结'}
              </Tag>
            ) : (
              <Tag size="small" variant="soft" color="app-orange">
                挂钩暂记{r.lot ? ` · 原目标 ${price(r.lot.targetPriceCents)}` : ''}
              </Tag>
            )
          }
          // V9.46：这笔买入被归进某条回本链 → 行上标出来，点进抽屉能「移出回本链」
          const anchorChain = repairByAnchor.get(r.rec.sourceRow)
          const memberChain = repairByMember.get(r.rec.sourceRow)
          const isBranch = branchRows.has(r.rec.sourceRow)
          // V9.85：分支类型 / 完成状态 / 第几次卖出（互斥，配色与徽标交给 TradeItem 渲染）
          const holdingRow = (r.lot?.remainingQty ?? 0) > 0
          const chainObj = anchorChain ?? (memberChain && memberChain[0]) ?? null
          const sellFirstFlag = r.sell?.sellBeforeBuy === true || (r.sell?.ownLotCoverQty ?? 0) > 0
          const kind = resolveTradeKind({ isBaseT: isBaseT || Boolean(conversionSale && (kindFilter === 'baseT' || !chainObj)), isSimpleT: pureT, isChain: !!chainObj, sellFirst: sellFirstFlag, holding: holdingRow })
          const done = convertedDone || sellFirstFullyBought(r)
            ? true
            : isBaseT
            ? baseTDoneOf(r)
            : pureT
              ? true
              : chainObj
                ? chainObj.done
                : sellFirstFlag
                  ? r.sell?.rebuyStatus !== 'pending'
                  : !holdingRow
          let ordinalText: string | undefined
          if (isBranch && branchCycles.has(r.rec.sourceRow)) {
            ordinalText = `下次第 ${(branchCycles.get(r.rec.sourceRow) ?? 0) + 1} 次卖出`
          } else if (r.lot) {
            const c = sellCounts.get(r.lot.id) ?? 0
            if (holdingRow) ordinalText = `第 ${c + 1} 次卖出`
            else {
              const o = sellOrdinals.get(r.rec.sourceRow)
              if (o && o.total > 1) ordinalText = `第 ${o.n} 次卖出`
            }
          } else {
            const o = sellOrdinals.get(r.rec.sourceRow)
            if (o && o.total > 1) ordinalText = `第 ${o.n} 次卖出`
          }
          // V9.97：类型文字徽标已移出（改由左侧纯色条 + 图例表达）；仅保留回本链的「还差/已不亏钱」这类决策信息标签
          const chainTag: ReactNode = hedgeTag
            ? null
            : anchorChain
              ? (
                <Tag size="small" variant="soft" color={anchorChain.done ? 'app-green' : 'app-red'}>
                  {anchorChain.unlinkedQty ? '回本链 · 待关联高位买单' : anchorChain.done ? '回本链 · 已不亏钱' : `回本链 · 还差 ${money(anchorChain.gapCents)}`}
                </Tag>
              )
              : memberChain
                ? (
                  <Tag size="small" variant="soft" color="app-teal">
                    {isBranch ? '回本链 · 同价回补' : '归入回本链'}
                  </Tag>
                )
                : null
          const anim = leaving.has(r.rec.sourceRow)
            ? 'leaving'
            : flashRow === r.rec.sourceRow
              ? 'new'
              : justDone.has(r.rec.sourceRow)
                ? 'done'
                : undefined
          return (
            <TradeItem
              key={r.rec.sourceRow}
              row={r}
              no={recordNo.of(r.rec.sourceRow)}
              onClick={() => open(r)}
              // 自动归链后仍保留改挂入口；其它成员显示回本链标签。
              extraTag={conversionSale ? <Tag size="small" variant="soft" color="app-teal">由回本链转入</Tag> : hedgeTag ?? chainTag}
              anim={anim}
              chain={pureT || isBaseT ? undefined : anchorChain ? 'anchor' : memberChain ? (isBranch ? 'branch' : 'member') : undefined}
              profitCents={conversionSale?.profitCents ?? (isBaseT ? baseTSummary?.profitCents ?? null : undefined)}
              edited={editedRows.has(r.rec.sourceRow)}
              baseTDone={convertedDone || baseTDoneOf(r)}
              kind={kind}
              done={done}
              ordinalText={ordinalText}
              restoredTargetPrices={r.lot ? restoredTargetPrices.get(r.lot.id) : undefined}
              // V9.106：所有条目左滑都露出「编辑」（与删除并排）；全部回补的底仓做T没有删除
              // （V9.79 起没有删除入口），只露编辑去改子单（见 TradeItem 的 onSwipeEdit）。
              onSwipeEdit={locked ? undefined : () => open(r)}
              onSwipeDelete={locked || baseTDoneOf(r) ? undefined : () => {
                // 行上左滑直接删/恢复：不必先打开详情抽屉。已删除行露出的是「恢复」。
                if (r.rec.deletedAt) void onRestore(r.rec.sourceRow)
                else void onDelete(r.rec.sourceRow)
              }}
            />
          )
        })
      )}

      <p className="tiny muted" style={{ textAlign: 'center' }}>
        共 {visible.length} 笔 · 合计盈利 {money(visible.reduce((a, r) => a + (r.sell?.profitCents ?? 0), 0))}
        {hiddenStockCount > 0 && stockFilter === 'all' && ` · 已隐藏 ${hiddenStockCount} 只停用股票`}
      </p>

      {/* V9.92 批次五：成交流水（只读投影；虚拟/合成不计为新的真实成交） */}
      <details className="cashflow-view" data-testid="cashflow-view">
        <summary>
          成交流水（只读 · {flowFacts.length} 条真实成交）
        </summary>
        <Button size="small" data-action="open-booking-activity" onClick={() => setActivityOpen(true)}>核对或撤销整笔成交</Button>
        <p className="tiny muted" style={{ margin: '6px 0' }}>
          只读投影：普通买入 / 普通卖出 / 回补成交。虚拟批次、成本分配、回本链分支不计为新的真实成交；核对状态仅前端展示，不影响账务与防重。
        </p>
        {flowFacts.length === 0 ? (
          <p className="tiny muted" data-testid="cashflow-empty">暂无真实成交记录</p>
        ) : (
          <div className="cashflow-list">
            {flowFacts.map((f) => (
              <div className="cashflow-row" key={f.key} data-flow-kind={f.kind}>
                <Tag size="small" variant="soft" color={f.color}>{f.kindLabel}</Tag>
                <span className="num">{f.fact}</span>
                <span className="tiny muted">{f.date || '缺日期'}</span>
                <span className="tiny muted">{f.identity}</span>
                <span className="tiny" data-flow-status={f.status}>{f.status}</span>
                {f.sourceRow != null && (
                  <Button size="small" type="text" data-action="cashflow-open" onClick={() => openCashFlowRow(f.sourceRow!)}>
                    查看
                  </Button>
                )}
              </div>
            ))}
          </div>
        )}
      </details>

      {activityOpen && <Modal open title="成交流水与核对" onClose={() => setActivityOpen(false)}
        typewriter={false} footer={<Button onClick={() => setActivityOpen(false)}>关闭</Button>}>
        <ManageActivity goTrades={query => { setActivityOpen(false); navigate('trades', query) }} />
      </Modal>}

      <Drawer
        open={current !== null}
        placement="bottom"
        height="var(--ed-h, 84vh)"
        // V9.34：抽屉和主内容列同宽（见 styles.css .trades-edit-drawer），不再占满整屏
        className="trades-edit-drawer"
        title={
          current
            ? `${current.rec.stockName} · ${recordNoLabelOf(current.rec.sourceRow)}`
            : ''
        }
        onClose={() => setOpenRow(null)}
        footer={
          current ? (
            <div className="row nowrap" style={{ gap: 8 }}>
              {currentConversions ? (
                <span className="tiny muted" data-testid="chain-conversion-locked">底仓做T转换来源 · 历史成交已锁定</span>
              ) : editing ? (
                <>
                  <Button type="primary" data-emphasis="true" style={{ flex: 1 }} onClick={() => void save()}>保存</Button>
                  <Button onClick={() => setEditing(false)}>取消</Button>
                </>
              ) : currentBaseTDone ? (
                // m00139 原本整行锁定；V9.79 用户要求「手误填错也得能改」——
                // 卖出侧仍是既成事实（不开放明细编辑），但子单可以在列表里逐笔改。
                <span className="tiny muted" data-testid="base-t-done-hint">
                  ✅ 已全部回补 · 子单可在上方「做T回补子单」里点「修改」
                </span>
              ) : (
                <>
                  <Button type="primary" style={{ flex: 1 }} onClick={() => startEdit()}>编辑</Button>
                  {/* V9.35：先卖后买的行，一键把买入侧按回补价填好再进编辑 */}
                  {isNakedSell(current.rec) && !current.rec.deletedAt && (
                    <Button onClick={() => startEdit(true)}>补买入</Button>
                  )}
                  {current.rec.deletedAt ? (
                    <Button onClick={() => void onRestore(current.rec.sourceRow)}>恢复</Button>
                  ) : (
                    <Button danger onClick={() => void onDelete(current.rec.sourceRow)}>删除</Button>
                  )}
                </>
              )}
            </div>
          ) : null
        }
      >
        {current && (
          <div className="stack">
            {editing && !currentConversions ? (
              <>
              {current.rec.buyPriceCents === null && draft.buyPrice && <BookingCheck check={editCheck} />}
              <div className="form-grid">
                {EDITABLE.map((f) => {
                  // V9.50 用户拍板：成交数量是既成事实——买入/卖出份额只能看不能改，只放开对手价
                  const locked = lockedField(f.key, current)
                  return (
                    <label key={f.key}>
                      <span>
                        {f.label}
                        {locked && (
                          <b className="tiny muted" style={{ fontWeight: 400 }}>
                            {' '}
                            · 成交数量不可改
                          </b>
                        )}
                        {/* V9.35：日期给个「今天」快捷键，省得手打；输入框也认 2026/10/25 */}
                        {f.kind === 'date' && !locked && (
                          <button
                            type="button"
                            className="date-today"
                            onClick={() => setDraft({ ...draft, [f.key]: todayIso() })}
                          >
                            今天
                          </button>
                        )}
                      </span>
                      {f.kind === 'date' ? (
                        <DateField
                          value={draft[f.key]}
                          placeholder="YYYY-MM-DD 或 YYYY/MM/DD"
                          onChange={(v) => setDraft({ ...draft, [f.key]: v })}
                          data-field={f.key}
                        />
                      ) : (
                        <Input
                          value={draft[f.key]}
                          placeholder={f.kind === 'qty' ? '股数' : '元'}
                          onChange={(e) => setDraft({ ...draft, [f.key]: e.target.value })}
                          data-field={f.key}
                          data-locked={locked ? '1' : undefined}
                          disabled={locked}
                        />
                      )}
                    </label>
                  )
                })}
                <p className="tiny muted" style={{ margin: 0 }}>
                  成交价由 E 列（目标售价）决定；成本优先取买入价，无批次时取 P 列。
                </p>
                {isNakedSell(current.rec) && (
                  <p className="tiny muted" style={{ margin: 0 }}>
                    先卖后买：点「补买入」会按「回补价 / 卖出量 / 今天」把买入三格填好，
                    你只需改成实际成交价；只想改卖出侧就别填这三格。
                  </p>
                )}
              </div>
              <LotMergeBinder key={`merge-edit-${current.rec.sourceRow}`} row={current.rec.sourceRow} />
              </>
            ) : (
              <>
                {currentConversions?.map(conversion => (
                  <div className="hint-block" key={conversion.id} data-testid="chain-converted">
                    <strong>底仓做T · 已完成</strong>
                    <ChainConversionDetail conversion={conversion} rowLabel={recordNoLabelOf} />
                  </div>
                ))}
                {currentPureT && (
                  <div className="hint-block" data-testid="simple-t-profit">
                    <strong>单纯做T · {signedMoney(currentPureTProfit)}</strong>
                    <p className="tiny muted" style={{ margin: '4px 0 0' }}>
                      卖出份额已由多笔真实买入全部买回，这一笔按每笔实际买入价分别算价差；
                      不再计入回本链、挂钩或奖励池。
                    </p>
                  </div>
                )}
                {canSwitchMode && current.sell && (
                  <div className="sell-mode-row" data-testid="sell-mode-row">
                    <span className="sell-mode-caption">先卖后买</span>
                    <div
                      id={`sell-mode-switch-${current.rec.sourceRow}`}
                      className="sell-mode-switch"
                      data-mode={currentSellMode}
                      data-testid="sell-mode-switch"
                      role="group"
                      aria-label="先卖后买模式"
                    >
                      <span className="sell-mode-thumb" aria-hidden="true" />
                      <button
                        id={`sell-mode-repair-${current.rec.sourceRow}`}
                        type="button"
                        className="sell-mode-option"
                        aria-pressed={currentSellMode === 'repair'}
                        disabled={modeBusy || currentSellMode === 'baseT'}
                        data-locked={currentSellMode === 'baseT' ? '1' : undefined}
                        title={currentSellMode === 'baseT' ? '底仓做T只能从回本链单向切入，不能再退回回本链' : undefined}
                        onClick={() => void switchSellMode('repair')}
                      >
                        回本链
                      </button>
                      <button
                        id={`sell-mode-baset-${current.rec.sourceRow}`}
                        type="button"
                        className="sell-mode-option"
                        aria-pressed={currentSellMode === 'baseT'}
                        disabled={modeBusy}
                        onClick={() => void switchSellMode('baseT')}
                      >
                        底仓做T
                      </button>
                    </div>
                  </div>
                )}
                {canSwitchMode && currentSellMode === 'baseT' && (
                  <p className="tiny muted" style={{ margin: '0 0 8px' }} data-testid="sell-mode-oneway">
                    底仓做T只能从回本链单向切入，不能再退回回本链；已买回的份额与成交记录都不受影响。
                  </p>
                )}
                {currentBaseT && currentBaseTSummary && (
                  <div className="hint-block" data-testid="base-t-summary">
                    <strong>
                      {currentBaseTSummary.profitCents != null
                        ? `底仓做T · 做T盈利 ${signedMoney(currentBaseTSummary.profitCents)}`
                        : currentBaseTSummary.remainingQty > 0
                          ? `底仓做T · 待买回 ${qty(currentBaseTSummary.remainingQty)} 股`
                          : '底仓做T · 已全部买回'}
                      {currentBaseTSummary.profitCents != null && currentBaseTSummary.remainingQty > 0
                        && ` · 待买回 ${qty(currentBaseTSummary.remainingQty)} 股`}
                    </strong>
                    <p className="tiny muted" style={{ margin: '4px 0 0' }}>
                      不关联高位买入，也不计入回本链；<strong>买回多少就按卖出价差计多少做T盈利</strong>，
                      后续买回继续累加，全部买回即为整笔做T所得，买回后按原卖出价恢复目标。
                      {currentBaseTSummary.remainingQty > 0
                        ? `剩余 ${qty(currentBaseTSummary.remainingQty)} 股已放入待买清单（挂单页加粗边框），可到挂单页改单或在这里编辑回补价 P。`
                        : `已全部买回 ${qty(currentBaseTSummary.boughtQty)} 股。`}
                    </p>
                  </div>
                )}
                {!currentPureT && levelProfitOf(current) && !current.rec.deletedAt && <LevelProfit {...levelProfitOf(current)!} />}
                {!currentPureT && current.sell?.hedgedHold === true && (
                  <p className="tiny muted" style={{ margin: '0 0 4px' }}>
                    已挂钩 · {current.sell.rebuyStatus === 'pending' ? '待回补' : '已回补'}——买回后由高位批次按卖出价了结，亏损进「回本链」，
                    靠低位继续做T的价差冲平；一直不买回则挂钩暂记就是真实亏损。
                  </p>
                )}
                {current.sell?.hedgedFromSellRow !== undefined && (
                  <p className="tiny muted" style={{ margin: '0 0 4px' }}>
                    {current.sell.hedgeClosed
                      ? `已了结：本批次有 ${qty(current.sell.qty)} 股按${recordNoLabelOf(current.sell.hedgedFromSellRow)}裸卖的卖出价兑现了，份额不再回到待卖——亏损挂在「回本链」上等低位回血。`
                      : `挂钩暂记：这是${recordNoLabelOf(current.sell.hedgedFromSellRow)}裸卖暂挂到本批次的份额；买回后这批份额按卖出价永久了结，不再复活。`}
                  </p>
                )}

                <div className="tag-row">
                  {current.sell?.rebuyStatus === 'pending' && <Tag size="small" variant="soft" color="app-orange">待回补</Tag>}
                  {current.rec.rebuyPriceSource === 'lot' && (
                    <Tag size="small" variant="soft" color="purple">回补价 = 关联买入价</Tag>
                  )}
                  {current.rec.rebuyPriceSource === 'sellMinusInterval' && (
                    <Tag size="small" variant="soft" color="purple">回补价 = 卖出价 − 间隔</Tag>
                  )}
                  {current.rec.rebuyPriceSource === 'repaid' && (
                    <Tag size="small" variant="soft">已回补</Tag>
                  )}
                  {current.sell?.sellBeforeBuy && <Tag size="small" variant="soft" color="app-teal">先卖后买</Tag>}
                  {current.sell?.dateMissing && <Tag size="small" variant="soft" color="app-yellow">缺日期</Tag>}
                  {current.sell && current.sell.priceCents === null && <Tag size="small" variant="soft" color="app-red">缺价格</Tag>}
                  {current.rec.deletedAt && <Tag size="small" variant="soft" color="app-red">已删除</Tag>}
                </div>

                {current.lot && current.lot.remainingQty > 0 && (
                  <div className="divider-top">
                    <div className="sec-head sm">
                      <strong>卖出目标</strong>
                      <div className="spacer" />
                      <span className="sec-sub">
                        批次剩余 {qty(current.lot.remainingQty)} 股
                      </span>
                    </div>
                    <div className="data-block">
                    {ledger.targets
                      .filter((t) => t.lotId === current.lot!.id)
                      .map((t) => (
                        <div key={t.id} className="line">
                          <div className="left">
                            <div className="t1 num">
                              {price(t.priceCents)} × {qty(t.qty)}
                            </div>
                            <div className="t2">
                              {isRestoredBaseTTarget(t.id) ? '底仓做T恢复档' : t.autoGenerated ? '自动（E 列）' : '手动拆分'}
                              {` · 预期 ${signedMoney(t.expectProfitCents)}`}
                            </div>
                          </div>
                          {!t.autoGenerated && !isRestoredBaseTTarget(t.id) && (
                            <Button
                              size="small"
                              danger
                              onClick={() => void removeExtraTarget(t.id.replace('target:', ''))}
                            >
                              删除
                            </Button>
                          )}
                        </div>
                      ))}
                    </div>
                    {ledger.targets.filter((t) => t.lotId === current.lot!.id).length === 0 && (
                      <p className="tiny muted" style={{ margin: '0 0 6px' }}>
                        还没有目标（缺目标售价）
                      </p>
                    )}
                    <div className="row nowrap" style={{ gap: 6, marginTop: 6 }}>
                      <Input
                        className="grow"
                        value={tpPrice}
                        onChange={(e) => setTpPrice(e.target.value)}
                        // V9.62：批次没填目标价时，按 V9.49 口径用「买入价 + 该股间隔」兜底——留空也能拆
                        placeholder={
                          tpFallback === null ? '拆分目标价' : centsToYuan(tpFallback)
                        }
                        aria-label="拆分目标价"
                      />
                      <Input
                        className="grow"
                        value={tpQty}
                        onChange={(e) => setTpQty(e.target.value)}
                        placeholder={String(splitLeftOf(current.lot.id))}
                        aria-label="拆分股数"
                      />
                      <Button
                        size="small"
                        onClick={() => {
                          if (!current.lot) return
                          const p = toCents(inputOrDefault(tpPrice, tpFallback === null ? '' : centsToYuan(tpFallback)))
                          const left = splitLeftOf(current.lot.id)
                          const raw = Number(inputOrDefault(tpQty, String(left)))
                          if (p === null || p <= 0 || !Number.isInteger(raw) || raw <= 0) {
                            notificationOpen({ message: '拆分价和股数都要填', type: 'warning' })
                            return
                          }
                          if (left <= 0) {
                            notificationOpen({ message: '这批已经没有可拆的份额了', type: 'warning' })
                            return
                          }
                          // V9.51：超过剩余量直接夹住，绝不拆出超额（不再靠事后截断报异常）
                          const qn = Math.min(raw, left)
                          void addExtraTarget(current.lot.id, p, qn).then(() => {
                            setTpPrice('')
                            setTpQty('')
                            notificationOpen({
                              message: '已拆分目标',
                              description:
                                raw > left ? `超过还能拆的 ${left} 股，已按剩余量拆分` : '自动目标按剩余量缩减',
                              type: 'success',
                            })
                          })
                        }}
                      >
                        拆分
                      </Button>
                    </div>
                    <p className="tiny muted" style={{ margin: '6px 0 0' }}>
                      留空采用框内默认值（股数默认「还能拆的量」）。分批止盈：手动目标先占份额，剩下的仍挂在 E 列价上；超过还能拆的量会自动按剩余量拆分。
                    </p>
                  </div>
                )}

                {/* V9.50 卖单拆买：先卖后买拆成多笔买入，挂单页与概览只显示拆出来的档
                    m00139：底仓做T 走「点拆分→直接生成子单」单步流程，不挂待买档。 */}
                {isNakedSell(current.rec) && (current.sell?.qty ?? 0) > 0 && !currentBaseT && (
                  <div className="divider-top" data-testid="buy-split-section">
                    <div className="sec-head sm">
                      <strong>买入拆分</strong>
                      <div className="spacer" />
                      <span className="sec-sub">
                        还没回补 {qty(rebuyLeftOf(current.rec.sourceRow))} 股
                      </span>
                    </div>
                    <div className="data-block">
                      {(() => {
                        const mine = ledger.buySplits.filter((b) => b.sourceRow === current.rec.sourceRow && b.split)
                        return mine.map((b, i) => (
                          <div key={b.key} className="line" data-buy-split={b.key}>
                            <div className="left">
                              <div className="t1 num">
                                第 {i + 1}/{mine.length} 档 · {price(b.priceCents)} × {qty(b.plannedQty)}
                              </div>
                              <div className="t2">
                                手动拆分
                                {b.executedQty > 0 ? ` · 已回补 ${qty(b.executedQty)} · 还剩 ${qty(b.qty)}` : ''}
                              </div>
                            </div>
                            {b.targetId && (
                              <Button size="small" danger onClick={() => void removeBuyTarget(b.targetId!)}>
                                删除
                              </Button>
                            )}
                            {b.qty > 0 && (
                              <Button size="small" data-action="split-exec" onClick={() => setExecSplit(b)}>
                                记成交
                              </Button>
                            )}
                          </div>
                        ))
                      })()}
                    </div>
                    <div className="row nowrap" style={{ gap: 6, marginTop: 6 }}>
                      <Input
                        className="grow"
                        value={bpPrice}
                        onChange={(e) => setBpPrice(e.target.value)}
                        // V9.62：回补价派生不出来时按「卖价 − 该股间隔」兜底，能推就当留空默认值
                        placeholder={bpFallback === null ? '拆分买入价' : centsToYuan(bpFallback)}
                        aria-label="拆分买入价"
                      />
                      <Input
                        className="grow"
                        value={bpQty}
                        onChange={(e) => setBpQty(e.target.value)}
                        placeholder={String(buySplitLeftOf(current.rec.sourceRow))}
                        aria-label="拆分买入股数"
                      />
                      <Button
                        size="small"
                        onClick={() => {
                          const p = toCents(inputOrDefault(bpPrice, bpFallback === null ? '' : centsToYuan(bpFallback)))
                          const left = buySplitLeftOf(current.rec.sourceRow)
                          const raw = Number(inputOrDefault(bpQty, String(left)))
                          if (p === null || p <= 0 || !Number.isInteger(raw) || raw <= 0) {
                            notificationOpen({ message: '拆分价和股数都要填', type: 'warning' })
                            return
                          }
                          if (left <= 0) {
                            notificationOpen({ message: '这笔已经没有可拆的回补份额了', type: 'warning' })
                            return
                          }
                          // V9.51：超过还没回补的股数直接夹住
                          const qn = Math.min(raw, left)
                          void addBuyTarget(current.rec.sourceRow, p, qn).then(() => {
                            setBpPrice('')
                            setBpQty('')
                            notificationOpen({
                              message: '已拆分买入',
                              description:
                                raw > left ? `超过还能拆的 ${left} 股，已按剩余量拆分` : '挂单页按拆出来的档显示',
                              type: 'success',
                            })
                          })
                        }}
                      >
                        拆分
                      </Button>
                    </div>
                    <p className="tiny muted" style={{ margin: '6px 0 0' }}>
                      留空采用框内默认值（股数默认「还能拆的量」）。合计不能超过还没回补的股数，超过会自动按剩余量拆分；拆分后挂单页和概览只显示拆出来的买单。
                    </p>
                  </div>
                )}

                {/* m00139：底仓做T 买入拆分 → 点拆分直接生成子单弹窗（预填价量+仅选日期） */}
                {currentBaseT && current.sell && (current.sell.qty ?? 0) > 0 && (
                  <div className="divider-top" data-testid="base-t-children-section">
                    <div className="sec-head sm">
                      <strong>做T回补子单</strong>
                      <div className="spacer" />
                      <span className="sec-sub">
                        已回补 {qty(currentBaseTSummary?.boughtQty ?? 0)} / {qty(current.sell.qty)} 股 · {currentBaseTSummary?.fillCount ?? 0} 笔
                      </span>
                    </div>
                    {/* 子单列表：只挂在父记录详情里，不进明细列表，默认已完成 */}
                    <div className="data-block">
                      {(() => {
                        const children = executions
                          .filter((e) => e.sellExecId === `sell:${current.rec.sourceRow}`)
                          .sort((a, b) => a.at - b.at)
                        if (children.length === 0) {
                          return <p className="tiny muted" style={{ margin: 0 }}>还没有回补子单。填入价量、选好日期点「拆分」即生成一笔。</p>
                        }
                        return children.map((e, i) => {
                          const d = new Date(e.at)
                          const date = Number.isFinite(e.at)
                            ? `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
                            : '—'
                          const profit = (current.sell!.priceCents ?? 0) - e.priceCents
                          return (
                            <div key={e.id} className="line" data-base-t-child={e.id}>
                              <div className="left">
                                <div className="t1 num">
                                  第 {i + 1} 笔 · {price(e.priceCents)} × {qty(e.qty)}
                                </div>
                                <div className="t2">
                                  {date} · 已回补 · 做T价差 {money(profit * e.qty)}
                                </div>
                              </div>
                              {/* V9.79：子单填错了要能改（尤其日期），不必撤销重记 */}
                              <div className="acts">
                                <Tag size="small" variant="soft" color="app-teal">已完成</Tag>
                                <Button
                                  size="small"
                                  data-action="base-t-child-edit"
                                  data-child-id={e.id}
                                  onClick={() => setBaseTChildEdit({
                                    id: e.id,
                                    sourceRow: current.rec.sourceRow,
                                    stockName: current.rec.stockName,
                                    qty: e.qty,
                                    priceCents: e.priceCents,
                                    dateIso: date,
                                  })}
                                >
                                  修改
                                </Button>
                              </div>
                            </div>
                          )
                        })
                      })()}
                    </div>
                    {!currentBaseTDone && (
                      <>
                        <div className="row nowrap" style={{ gap: 6, marginTop: 6 }}>
                          <Input
                            className="grow"
                            value={bpPrice}
                            onChange={(e) => setBpPrice(e.target.value)}
                            placeholder={bpFallback === null ? '回补价（元）' : centsToYuan(bpFallback)}
                            aria-label="回补价"
                            data-field="base-t-child-price-input"
                          />
                          <Input
                            className="grow"
                            value={bpQty}
                            onChange={(e) => setBpQty(e.target.value)}
                            placeholder={String(rebuyLeftOf(current.rec.sourceRow))}
                            aria-label="回补股数"
                            data-field="base-t-child-qty-input"
                          />
                          <Button
                            size="small"
                            data-action="base-t-split"
                            onClick={() => {
                              const left = rebuyLeftOf(current.rec.sourceRow)
                              if (left <= 0) {
                                notificationOpen({ message: '这笔已经全部回补了', type: 'warning' })
                                return
                              }
                              setBaseTChildSeed({
                                sourceRow: current.rec.sourceRow,
                                stockName: current.rec.stockName,
                                priceText: bpPrice.trim(),
                                qtyText: bpQty.trim(),
                                pricePlaceholder: bpFallback === null ? '' : centsToYuan(bpFallback),
                                qtyPlaceholder: String(left),
                              })
                            }}
                          >
                            拆分
                          </Button>
                        </div>
                        <p className="tiny muted" style={{ margin: '6px 0 0' }}>
                          填了回补价和股数就自动带入弹窗；没填则弹窗留空由你填。只需再选日期，确认即生成子单，默认已完成，只在这条记录里看到。
                        </p>
                      </>
                    )}
                  </div>
                )}

                {/* V9.45：同股同买入价、还没卖完的批次可以合并——只影响挂单提醒的显示 */}
                <LotMergeBinder key={`merge-${current.rec.sourceRow}`} row={current.rec.sourceRow} />

                {/* V9.26 先卖后买挂钩：裸卖未回补时人工指定未完成买单（V9.30 面板抽成 HedgeBinder）
                    V9.69：底仓做T不需要关联高位买单，只有回本链显示这个入口 */}
                {!currentConversions && !currentPureT && !currentBaseT && isHedgeable(current.rec, 0) && (
                  <div className="divider-top" data-testid="hedge-section">
                    <div className="sec-head sm">
                      <strong>裸卖待挂钩</strong>
                      <div className="spacer" />
                      <span className="sec-sub">卖出 {qty(current.rec.soldQty ?? 0)} 股</span>
                    </div>
                    <HedgeBinder sellRow={current.rec.sourceRow} />
                  </div>
                )}

                {/* V9.46 回本链：亏损清仓当场成链，进度只累计归属交易的已实现净盈利
                    V9.69：底仓做T不挂回本链，不显示链卡 */}
                {!currentPureT && !currentBaseT && (repairByAnchor.has(current.rec.sourceRow) ||
                  repairBySell.has(current.rec.sourceRow) ||
                  repairByMember.has(current.rec.sourceRow)) && (
                  <div className="divider-top" data-testid="chain-section">
                    {[
                      repairByAnchor.get(current.rec.sourceRow),
                      ...(repairBySell.get(current.rec.sourceRow) ?? []),
                      ...(repairByMember.get(current.rec.sourceRow) ?? []),
                    ]
                      .filter((c): c is RepairChain => Boolean(c))
                      .filter((c, i, arr) => arr.findIndex((x) => x.id === c.id) === i)
                      .map((c) => {
                        const preview = ledger.chainConversionPreviews.get(c.id)
                        return (
                          <div key={c.id} className="stack tight">
                            <RepairChainCard chain={c} ledger={ledger} rowLabel={recordNoLabelOf} />
                            {preview && ('conversion' in preview ? (
                              <Button data-action="chain-conversion-preview" onClick={() => { setConversionError(''); setConversionPreview(preview.conversion) }}>转为底仓做T</Button>
                            ) : <p className="tiny muted" data-testid="chain-conversion-unavailable">转为底仓做T · {preview.reason}</p>)}
                          </div>
                        )
                      })}
                    {!currentConversions && <ChainBinder
                      key={`chain-binder-${current.rec.sourceRow}`}
                      row={current.rec.sourceRow}
                      onAddToChain={startAddIntoChain}
                    />}
                  </div>
                )}

                <div className="divider-top" data-testid="related-executions">
                  <strong>关联成交</strong>
                  {ledger.sells.filter((v)=>v.lotId===current.lot?.id || v.sourceRow===current.rec.sourceRow).map((v)=><div key={v.id} className="line tiny"><span>{v.soldAt??'未填日期'} · 卖 {price(v.priceCents)} × {qty(v.qty)}{v.hedgedFromSellRow!==undefined?' · 挂钩分配':''}</span><span>{signedMoney(v.profitCents)}</span></div>)}
                  {executions.filter((e)=>e.sellExecId===`sell:${current.rec.sourceRow}`).map((e)=><div key={e.id} className="line tiny" data-exec-id={e.id}><span>回补 {price(e.priceCents)} × {qty(e.qty)}</span><span>{new Date(e.at).toLocaleDateString()}</span>{!currentConversions && <><Button size="small" type="text" data-action="rebuy-exec-edit" onClick={()=>{setExecEditDelete(false);setExecEdit({ id: e.id, sourceRow: current.rec.sourceRow, stockName: e.stockName, qty: e.qty, priceCents: e.priceCents, at: e.at })}}>编辑</Button><Button size="small" type="text" danger data-action="rebuy-exec-remove" onClick={()=>{setExecEditDelete(true);setExecEdit({ id: e.id, sourceRow: current.rec.sourceRow, stockName: e.stockName, qty: e.qty, priceCents: e.priceCents, at: e.at })}}>删除</Button></>}</div>)}
                  {current.rec.soldLotId && <p className="tiny muted">来源批次：{current.rec.soldLotId.startsWith('lot:exec:')?'回补批次':recordNoLabelOf(Number(current.rec.soldLotId.replace('lot:','')))}</p>}
                </div>
                <div className="divider-top">
                  <div className="sec-head sm">
                    <strong>变更历史</strong>
                    <div className="spacer" />
                    <span className="tiny muted">{historyOf(current.rec.sourceRow).length} 条</span>
                  </div>
                  {historyOf(current.rec.sourceRow).length === 0 ? (
                    <p className="tiny muted" style={{ margin: 0 }}>还没改过</p>
                  ) : (
                    <ul className="hist-list">
                      {historyOf(current.rec.sourceRow).map((a, i) => (
                        <li key={a.id ?? i}>
                          <span className="when mono">
                            {new Date(a.at).toLocaleString('zh-CN', {
                              hour12: false,
                              month: '2-digit',
                              day: '2-digit',
                              hour: '2-digit',
                              minute: '2-digit',
                            })}
                          </span>
                          <span className="field">{a.field}</span>
                          <span>{a.oldValue} → {a.newValue}</span>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>

                {/* V9.105（用户口径）：成交数据改一行一组——买入价×买入数量｜卖出价格×卖出数量｜累计盈利｜买入日期-卖出日期 */}
                <div className="divider-top detail-trade-data">
                  <div className="sec-head sm">
                    <strong>成交数据</strong>
                  </div>
                  <div className="trade-data-groups" data-testid="trade-data-groups">
                    {tradeDataGroups.map((g) => (
                      <div className="trade-data-group" data-testid="trade-data-group" data-key={g.key} key={g.key}>
                        <span className="tdg-main">
                          <span className="tdg-seg tdg-buy">{price(g.buyPriceCents)}×{qty(g.buyQty)}</span>
                          <span className="tdg-bar">｜</span>
                          <span className="tdg-seg tdg-sell">{g.sellPriceCents === null ? '—' : `${price(g.sellPriceCents)}×${qty(g.sellQty)}`}</span>
                          <span className="tdg-bar">｜</span>
                          <span className={`tdg-seg tdg-profit num ${tone(g.profitCents)}`}>累计盈利 {signedMoney(g.profitCents)}</span>
                        </span>
                        <span className="tdg-dates">
                          <span className="tdg-bar">｜</span>
                          <span className="tdg-seg tdg-date">{g.buyDate ?? '—'}-{g.sellDate ?? '—'}</span>
                        </span>
                      </div>
                    ))}
                  </div>
                  <p className="tiny muted detail-trade-extra">
                    目标售价 {price(current.lot?.targetPriceCents ?? current.rec.targetPriceCents)} · 回补价 P {price(current.rec.earlyBuyPriceCents)} · 已卖 / 剩余 {qty(current.rec.soldQty)} / {current.lot ? qty(current.lot.remainingQty) : '—'}
                  </p>
                </div>
              </>
            )}
          </div>
        )}
      </Drawer>

      {/* V9.30 裸卖待挂钩弹层：行上标签点开，直接选未完成买单 → 绑定 */}
      <HedgeSheet sellRow={hedgeRow} onClose={() => setHedgeRow(null)} />

      {conversionPreview && (
        <Modal open title="确认转为底仓做T" typewriter={false} onClose={() => { if (!converting) setConversionPreview(null) }}
          footer={<div className="row" style={{ gap: 8 }}>
            <Button type="primary" disabled={converting} data-action="chain-conversion-confirm" onClick={() => void confirmChainConversion()}>确认转换</Button>
            <Button disabled={converting} onClick={() => setConversionPreview(null)}>取消</Button>
          </div>}>
          <div className="stack tight">
            <ChainConversionDetail conversion={conversionPreview} rowLabel={recordNoLabelOf} />
            <p className="tiny muted">确认后整条链归为底仓做T，按上面的目标恢复待卖。历史账务照原成交保留，来源会锁定。此操作不可逆。</p>
            {conversionError && <p role="alert" className="tiny">{conversionError}</p>}
          </div>
        </Modal>
      )}

      <Modal
        open={adding}
        className="booking-modal"
        title="新增一笔"
        typewriter={false}
        onClose={() => !savingAdd && setAdding(false)}
        footer={
          <div className="row nowrap" style={{ gap: 8 }}>
            <Button type="primary" data-emphasis="true" style={{ flex: 1 }} disabled={savingAdd} onClick={() => void onAdd()}>保存</Button>
            <Button disabled={savingAdd} onClick={() => setAdding(false)}>取消</Button>
          </div>
        }
      >
        <div className="stack tight" onKeyDown={enterSubmit(() => void onAdd())}>
          {/* 上方只留一行回执摘要：取消编号/行号填写，把位置让给真正要填的字段 */}
          <BookingCheck check={addCheck} compact />
          {/* 红买蓝卖：低饱和边框 + 选中态明显背景，一眼看出当前方向 */}
          <div className="type-toggle" role="group" aria-label="成交方向">
            <Button
              className={`kind-buy${form.kind === 'buy' ? ' on' : ''}`}
              aria-pressed={form.kind === 'buy'}
              onClick={() => setForm({ ...form, kind: 'buy' })}
            >
              买入
            </Button>
            <Button
              className={`kind-sell${form.kind === 'sell' ? ' on' : ''}`}
              aria-pressed={form.kind === 'sell'}
              onClick={() => setForm({ ...form, kind: 'sell' })}
            >
              卖出
            </Button>
          </div>

          <div className="form-grid">
            <div className="field-block">
              <span>股票</span>
              <Select
                options={[{ key: '', label: '选择…' }, ...stockNames.map((n) => ({ key: n, label: n }))]}
                value={form.stockName}
                onChange={(v) => setForm({ ...form, stockName: v })}
                placeholder="选择股票"
                aria-label="股票"
              />
            </div>
            <label>
              <span>{form.kind === 'buy' ? '买入日期' : '卖出日期'}</span>
              <DateField
                value={form.date}
                placeholder={formDefaults.date}
                onChange={(v) => setForm({ ...form, date: v })}
                data-field="date"
              />
            </label>
            <label>
              <span>{form.kind === 'buy' ? '买入价' : '成交价'}</span>
              <Input
                value={form.price}
                placeholder={formDefaults.price}
                onChange={(e) => setForm({ ...form, price: e.target.value })}
                data-field="price"
              />
            </label>
            <label>
              <span>{form.kind === 'buy' ? '买入份额' : '卖出数量'}</span>
              <Input
                value={form.qty}
                placeholder={formDefaults.qty}
                onChange={(e) => setForm({ ...form, qty: e.target.value })}
                data-field="qty"
              />
            </label>

            {form.kind === 'buy' ? (
              <label>
                <span>目标售价（可空，空则按「买入价 + 间隔」派生）</span>
                <Input
                  value={form.targetPrice ?? ''}
                  placeholder={autoTarget || '留空＝买入价 + 该股间隔'}
                  onChange={(e) => setForm({ ...form, targetPrice: e.target.value })}
                  data-field="targetPrice"
                />
              </label>
            ) : (
              <>
                <label>
                  <span>回补价 P（可空，按 R3 自动推导）</span>
                  <Input
                    value={form.rebuyPrice ?? ''}
                    placeholder={autoRebuy ? `留空＝${autoRebuy}` : '留空则按优先级推导'}
                    onChange={(e) => setForm({ ...form, rebuyPrice: e.target.value })}
                    data-field="rebuyPrice"
                  />
                </label>
                <label className="row" style={{ gap: 8, fontSize: 12 }}>
                  <Switch
                    size="small"
                    checked={form.repaid === true}
                    onChange={(v) => setForm({ ...form, repaid: v })}
                    aria-label="这笔已回补"
                  />
                  这笔已回补（不生成待买）
                </label>
                <p className="tiny muted" style={{ margin: 0 }}>
                  新增卖出默认都生成待买。回补价留空时按「关联买入价 → 卖出价 − 该股间隔」推导，
                  都推不出会让你手填。卖的是已有批次就勾上「已回补」。
                </p>
                <div className="row nowrap">
                  <label style={{ flex: 1 }}>
                    <span>买入价（选填）</span>
                    <Input
                      value={form.buyPrice ?? ''}
                      placeholder={formDefaults.buyPrice}
                      onChange={(e) => {
                        const v = e.target.value
                        // V9.35：开始填买入价（=这笔回补）时，份额默认=卖出数量、日期默认=今天
                        setForm((f) => ({
                          ...f,
                          buyPrice: v,
                          buyQty: f.buyQty || (v.trim() ? inputOrDefault(f.qty, formDefaults.qty) : ''),
                          buyDate: f.buyDate || (v.trim() ? todayIso() : ''),
                        }))
                      }}
                      data-field="buyPrice"
                    />
                  </label>
                  <label style={{ flex: 1 }}>
                    <span>买入份额（选填）</span>
                    <Input
                      value={form.buyQty ?? ''}
                      placeholder={formDefaults.buyQty}
                      onChange={(e) => setForm({ ...form, buyQty: e.target.value })}
                      data-field="buyQty"
                    />
                  </label>
                </div>
                <label>
                  <span>买入日期（选填）</span>
                  <DateField
                    value={form.buyDate ?? ''}
                    placeholder={formDefaults.buyDate}
                    onChange={(v) => setForm({ ...form, buyDate: v })}
                    data-field="buyDate"
                  />
                </label>
              </>
            )}
            <p className="tiny muted" style={{ margin: 0 }}>
              留空采用框内默认值；选填买入信息全部留空时不新增买入，开始填写后其余项采用默认值。
              股票已按当前标签页预选，可下拉更改。
            </p>
          </div>
        </div>
      </Modal>

      {/* V9.68：买入拆分的「记成交」——档位身份交给 split.key，成功后只关本弹窗，方便逐档记完 */}
      {execSplit && <SplitExecModal split={execSplit} onClose={() => setExecSplit(null)} />}
      {/* m00139：底仓做T 点拆分直接生成回补子单（预填价量+仅选日期） */}
      {baseTChildSeed && <BaseTChildModal seed={baseTChildSeed} onClose={() => { setBaseTChildSeed(null); setBpPrice(''); setBpQty('') }} />}
      {/* V9.79：改一笔已有子单（价/量/日期），父记录与卖出日不受影响 */}
      {baseTChildEdit && (
        <BaseTChildModal
          seed={{ sourceRow: baseTChildEdit.sourceRow, stockName: baseTChildEdit.stockName, priceText: '', qtyText: '', pricePlaceholder: '', qtyPlaceholder: '' }}
          editing={baseTChildEdit}
          onClose={() => setBaseTChildEdit(null)}
        />
      )}
      {/* 先卖后买回补成交：改价改量或删掉重挂 */}
      {execEdit && <RebuyExecModal editing={execEdit} startDelete={execEditDelete} onClose={() => { setExecEdit(null); setExecEditDelete(false) }} />}
    </div>
  )
}
