import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import { notificationOpen } from '../ui/kit'
import type { UiSkin } from '../ui/kit/types'
import Dexie, { liveQuery } from 'dexie'
import { readLedgerInputs, readLedgerSnapshot, readStoredAppState } from './readSnapshot'
import { changeRebuyTarget, checkRebuyDate, currentRebuyTarget } from '../domain/rebuyTargets'
import { availableSellSplit, editSellTarget } from '../domain/sellTargets'
import { bookingPayload, similarFacts, tradeFacts, type BookingOptions, type BookingReceipt } from '../domain/booking'
import { db, type ImportBatch } from './db'
import { requireSyncReview, writeSnapshot } from './writeSnapshot'
import { activeDependents, validateExecutionInput } from '../domain/dependencies'
import { buildNextRoundBuyRows } from '../domain/buyBoard'
import { consumedNextRounds, type BuySource } from '../domain/suggestions'
import { allocateRewardPurchase, rewardBudget } from '../domain/rewardPurchase'
import { isoToSerial } from '../domain/edit'
import { centsToYuan, type TradeAmount } from '../domain/money'
import { deriveSecid, marketCloseWindow } from '../domain/prevClose'
import { sanitizeAutoCloseSession, type AutoCloseMeta, type QuoteSession } from '../domain/quoteSession'
import { useAutoPreviousClose, type PreviousCloseCoordinator } from '../ui/useAutoPreviousClose'
import { describeDailySnapshotChange, type DailySnapshotInfo } from '../domain/dailySnapshot'
import { listDailySnapshots, readDailySnapshot, syncDailySnapshot } from './dailySnapshot'
import { serialToIso } from '../domain/defaults'
import { buildLedger, stripAccountPrefix } from '../domain/ledger'
import { baseTMarker, buildLadder, GRID_MODE_LABEL, isOwnBaseTMarker, isTMode, manualSellMode, sellFirstMode, sellModeHedge, strategySales, type SellFirstMode, type LadderInput } from '../domain/gridStrategy'
import { buildRecordNoIndex, recordNoLabel, type RecordNoIndex } from '../domain/recordNo'
import { cleanupRowLinks, updatedHedgeMarkers } from '../domain/unlink'
import { DEFAULT_STOCKS } from '../domain/defaults'
import { applyEdits, type EditableKey } from '../domain/edit'
import { preserveReassignedHedges } from '../domain/sellFirst'
import { applyOrder, normalizeStocks } from '../domain/stocks'
import { buildManualRecord, MANUAL_ROW_BASE, type ManualInput } from '../domain/manual'
import { importDiffFields, IMPORT_FIELD_LABEL, importFieldValue, planImport, type ImportChoices } from '../domain/importPlan'
import { prepareBackup } from '../domain/backup'
import { formatImportIssue, validateImportRecords } from '../domain/importValidation'
import { validateFinancialTotals } from '../domain/financialSafety'
import { isConversionSource, isRestoredBaseTTarget, validateRestoredBaseTSales } from '../domain/chainToBaseT'
import type {
  AuditLog,
  ChainToBaseTConversion,
  ExtraTarget,
  SellTarget,
  BuySplit,
  ExtraBuyTarget,
  HedgeLink,
  Ledger,
  LotMergeLink,
  RawRecord,
  RebuyExecution,
  RebuyOrder,
  RepairChainLink,
  StockConfig,
  TradePlan,
} from '../domain/types'
import type { ParseResult } from '../io/parseWorkbook'

export interface ImportOutcome {
  added: number
  duplicated: number
  /** 按行身份匹配到的本地行更新数（v9.20 决策 C） */
  updated: number
  batch: ImportBatch
}

/**
 * 挂单页的昨收状态（V9.10 起；V9.28 改持久）：全部按股票记——昨收输入、已确认
 * 昨收、手工涨跌停、当前选中的股票。V9.28 用户拍板：昨收不再随会话消失，改存
 * localStorage 跨会话保留（输入框自带 onClear 可一键清掉重填）；仍不落台账库/备份
 * ——昨收是行情信息，不该进数据备份。
 */
export interface OrdersSession {
  stockName: string
  /** 每只股票的昨收价输入框内容（未确认也留着） */
  closes: Record<string, string>
  /** 每只股票已确认的昨收（分）：区间与今日挂单的依据 */
  confirmedCents: Record<string, number>
  /** 每只股票的涨跌停手工覆盖区间（只影响挂单页判断） */
  overrides: Record<string, { up: number; down: number }>
  /**
   * 自动获取填进来的昨收对应的交易日（V9.82）。有值 = 该昨收来自「前一交易日收盘」自动填入，
   * 换交易日（日期变化）时可直接滚动更新并自动确认；没有该键 = 用户手工填的，自动获取不覆盖。
   */
  closeDates: Record<string, string>
  /** 自动来源的解析版本及上海请求日；旧版来源和跨日价格不可继续自动确认。 */
  autoCloseMeta?: Record<string, AutoCloseMeta>
  /** 新人工输入仅保护本次上海交易阶段；旧未标记输入在行情成功后可自动接管。 */
  manualCloseWindows?: QuoteSession['manualCloseWindows']
}

const ORDERS_SESSION_KEY = db.name + ':orders-session'
const EMPTY_ORDERS_SESSION: OrdersSession = { stockName: '', closes: {}, confirmedCents: {}, overrides: {}, closeDates: {} }

/**
 * 记成交 / 记卖出 / 撤销 / 回滚这类事务的表清单。
 * 事务体里会调 `currentLedger()` 把整个账本重建一遍（用于额度校验），Dexie 规定
 * **事务只能访问声明过的表**，少写一张就抛 `NotFoundError: objectStore was not found`
 * （V9.53 修：加了 buyTargets 表却没同步这三个事务）。以后再加派生输入表，这里必须同步。
 */
const LEDGER_TX_TABLES = () => [
  db.records,
  db.stocks,
  db.rebuyExecutions,
  db.hedges,
  db.extraTargets,
  db.chainLinks,
  db.chainConversions,
  db.buyTargets,
  db.auditLogs,
  db.bookingReceipts,
  db.plans,
  db.merges,
  db.batches,
  db.meta,
]

async function assertConversionSourcesEditable(rows: readonly number[], executions: readonly string[] = []) {
  if (isConversionSource(await db.chainConversions.toArray(), rows, executions)) throw new Error('这笔成交是已转换底仓做T的来源，历史成交已锁定')
}

/** 记录成交时的来源和买齐状态。修改数量时先把本笔原基础股还回该档。 */
function rebuyExecutionSource(split: BuySplit | undefined, baseQty: number, previousBaseQty = 0): Pick<RebuyExecution, 'buyTargetId' | 'stepTargetFilled'> {
  if (!split) return {}
  const buyTargetId = split.targetId ?? 'default:' + split.orderId
  if (split.strategyMode !== 'stepT') return { buyTargetId }
  return { buyTargetId, stepTargetFilled: baseQty > 0 && baseQty === split.baseRemainingQty + previousBaseQty }
}

/** `sell:12` → 12；合成卖出（sell:hedged:* / sell:closed:*）与沙盒行认不出 → null */
function sellRowOfExecId(id: string): number | null {
  const m = /^sell:(\d+)$/.exec(id)
  return m ? Number(m[1]) : null
}

/** 从 localStorage 恢复（V9.28 起跨会话保留；结构坏掉就当空会话） */
function loadOrdersSession(): OrdersSession {
  try {
    const raw = localStorage.getItem(ORDERS_SESSION_KEY)
    if (!raw) return EMPTY_ORDERS_SESSION
    const p = JSON.parse(raw) as Partial<OrdersSession>
    return sanitizeAutoCloseSession({
      stockName: typeof p.stockName === 'string' ? p.stockName : '',
      closes: p.closes && typeof p.closes === 'object' ? p.closes : {},
      confirmedCents: p.confirmedCents && typeof p.confirmedCents === 'object' ? p.confirmedCents : {},
      overrides: p.overrides && typeof p.overrides === 'object' ? p.overrides : {},
      closeDates: p.closeDates && typeof p.closeDates === 'object' ? p.closeDates : {},
      autoCloseMeta: p.autoCloseMeta && typeof p.autoCloseMeta === 'object' ? p.autoCloseMeta : {},
      manualCloseWindows: p.manualCloseWindows && typeof p.manualCloseWindows === 'object' ? p.manualCloseWindows : {},
    }, marketCloseWindow(new Date()))
  } catch {
    return EMPTY_ORDERS_SESSION
  }
}

interface AppContextValue {
  ready: boolean
  stocks: StockConfig[]
  records: RawRecord[]
  audits: AuditLog[]
  executions: RebuyExecution[]
  plans: TradePlan[]
  extraTargets: ExtraTarget[]
  /** 卖单拆多笔买入（V9.50）：只影响挂单展示与记成交取价，账务仍走 orders */
  buyTargets: ExtraBuyTarget[]
  /** 先卖后买挂钩（V9.26）：裸卖 → 高位批次的人工分配 */
  hedges: HedgeLink[]
  /** 合并同价买单（V9.45）：只影响挂单页的合并显示，records 不改 */
  merges: LotMergeLink[]
  /** 回本链归属（V9.46）：锚点行 + 后续归属的真实买出行；盈亏仍纯派生 */
  chainLinks: RepairChainLink[]
  bookingReceipts: BookingReceipt[]
  reviewBooking: (id: string, reviewed: boolean) => Promise<void>
  voidBooking: (id: string) => Promise<void>
  ledger: Ledger
  /** 界面行身份（V9.43）：按录入顺序派生的「第 N 笔」，Excel 行号退成追溯信息 */
  recordNo: RecordNoIndex
  deriveSellPrice: boolean
  setDeriveSellPrice: (v: boolean) => void
  preview: ParseResult | null
  setPreview: (p: ParseResult | null) => void
  batches: ImportBatch[]
  commitImport: (p: ParseResult, fileName: string, choices?: ImportChoices) => Promise<ImportOutcome>
  rollbackBatch: (batchId: string) => Promise<number>
  editRecord: (sourceRow: number, draft: Partial<Record<EditableKey, string>>, options?: BookingOptions) => Promise<number>
  softDelete: (sourceRow: number) => Promise<void>
  restore: (sourceRow: number) => Promise<void>
  addManualRecord: (input: ManualInput, options?: BookingOptions) => Promise<number>
  reorderStocks: (orderedIds: string[]) => Promise<void>
  setStockEnabled: (id: string, enabled: boolean) => Promise<void>
  recordLotSales: (sources: {lotId:string;targetId?:string;qty:number;expectedPriceCents?:number}[], qty:number, priceCents:number, date:string, options?: BookingOptions) => Promise<BookingReceipt>
  recordBuySuggestion: (sources: BuySource[], qty:number, priceCents:number, date:string, options?: BookingOptions) => Promise<BookingReceipt>
  recordRebuy: (order: RebuyOrder, qty: number, priceCents: number, rewardQty: number, note?: string, target?: string | BuySplit, options?: BookingOptions, date?: string, expandTarget?: boolean) => Promise<BookingReceipt>
  /** V9.79：改一笔已记录的回补成交（底仓做T子单填错时用），日期允许晚于卖出日 */
  editRebuy: (id: string, patch: { qty: number; priceCents: number; dateIso: string }) => Promise<void>
  removeRebuy: (id: string) => Promise<void>
  setPlan: (kind: 'buy' | 'sell', refId: string, priceCents: number, qty: number) => Promise<void>
  clearPlan: (refId: string) => Promise<void>
  savePlans: (kind: 'buy' | 'sell', entries: { key: string; priceCents: number; qty: number }[], clearRefs?: string[]) => Promise<void>
  /** 保存/替换一条裸卖的挂钩分配（合计应等于卖单股数，buildLedger 里还会再校验） */
  setHedgeLink: (sellRow: number, items: { row: number; qty: number }[]) => Promise<void>
  clearHedgeLink: (sellRow: number) => Promise<void>
  /** 保存一条同价买单合并（≥2 笔同股同买入价的真实行；自动从旧组里摘出来） */
  setLotMerge: (rows: number[]) => Promise<void>
  clearLotMerge: (row: number) => Promise<void>
  /** 回本链归属（V9.46）：把若干真实买出行挂到锚点链上（自动从别的链摘出来；空 = 解除） */
  setChainMembers: (anchorRow: number, memberRows: number[]) => Promise<void>
  /** 把某一行请出所属链（锚点本身 → 整条归属关系作废） */
  removeFromChain: (row: number) => Promise<void>
  /** 人为结束这条链（保留全部历史；之后再开新的独立交易） */
  closeRepairChain: (anchorRow: number) => Promise<void>
  reopenRepairChain: (anchorRow: number) => Promise<void>
  addExtraTarget: (lotId: string, priceCents: number, qty: number, selected?: SellTarget) => Promise<void>
  saveGridLadder: (input: LadderInput, commandId: string) => Promise<void>
  setSellGridMode: (row: number, mode: SellFirstMode) => Promise<void>
  convertChainToBaseT: (preview: Omit<ChainToBaseTConversion, 'at'>) => Promise<void>
  removeExtraTarget: (id: string) => Promise<void>
  /** V9.50 卖单拆买：给一笔先卖后买拆出一档买入（超欠量由 ledger 截断） */
  addBuyTarget: (sellRow: number, priceCents: number, qty: number) => Promise<void>
  saveRebuyTarget: (selected: BuySplit, goal: TradeAmount | null, editTarget?: boolean) => Promise<string | null>
  removeBuyTarget: (id: string) => Promise<void>
  historyOf: (sourceRow: number) => AuditLog[]
  updateStock: (s: StockConfig) => Promise<void>
  addStock: (s: StockConfig) => Promise<void>
  removeStock: (id: string) => Promise<void>
  resetAll: () => Promise<void>
  exportBackup: () => Promise<string>
  markBackupDelivered: () => Promise<void>
  restoreBackup: (json: string) => Promise<void>
  basename: string
  lastBackupAt: number | null
  systemFont: boolean
  setSystemFont: (v: boolean) => Promise<void>
  uiSkin: UiSkin
  setUiSkin: (skin: UiSkin) => Promise<void>
  /** V9.108：每日快照（本地，不进备份文件） */
  dailySnapshots: DailySnapshotInfo[]
  readDailySnapshot: typeof readDailySnapshot
  dailySnapshotError: string
  reloadDailySnapshots: () => Promise<void>
  ordersSession: OrdersSession
  patchOrdersSession: (p: Partial<OrdersSession> | ((session: OrdersSession) => Partial<OrdersSession>)) => void
  previousClose: PreviousCloseCoordinator
}

const AppContext = createContext<AppContextValue | null>(null)

const SYSTEM_FONT_STACK =
  'system-ui, -apple-system, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Noto Sans SC", sans-serif'

/** 系统字体开关：把库的字体变量换掉，浏览器就不再下载那三份中文字体 */
export function applySystemFont(on: boolean): void {
  const root = document.documentElement
  if (on) root.style.setProperty('--animal-font-family', SYSTEM_FONT_STACK)
  else root.style.removeProperty('--animal-font-family')
}

function audit(
  entityId: string,
  field: string,
  oldValue: string,
  newValue: string,
  source: string,
  entity: AuditLog['entity'] = 'record',
): AuditLog {
  return { entity, entityId, field, oldValue, newValue, at: Date.now(), source }
}

export function AppProvider({ children }: { children: ReactNode }) {
  const [ready, setReady] = useState(false)
  const [stocks, setStocks] = useState<StockConfig[]>(DEFAULT_STOCKS)
  const [records, setRecords] = useState<RawRecord[]>([])
  const [audits, setAudits] = useState<AuditLog[]>([])
  const [executions, setExecutions] = useState<RebuyExecution[]>([])
  const [plans, setPlans] = useState<TradePlan[]>([])
  const [extraTargets, setExtraTargets] = useState<ExtraTarget[]>([])
  const [buyTargets, setBuyTargets] = useState<ExtraBuyTarget[]>([])
  const [hedges, setHedges] = useState<HedgeLink[]>([])
  const [merges, setMerges] = useState<LotMergeLink[]>([])
  const [chainLinks, setChainLinks] = useState<RepairChainLink[]>([])
  const [chainConversions, setChainConversions] = useState<ChainToBaseTConversion[]>([])
  const [bookingReceipts, setBookingReceipts] = useState<BookingReceipt[]>([])
  const [batches, setBatches] = useState<ImportBatch[]>([])
  const [deriveSellPrice, setDeriveSellPriceState] = useState(false)
  const setDeriveSellPrice = useCallback((v: boolean) => {
    setDeriveSellPriceState(v)
    void db.transaction('rw', [db.meta, db.auditLogs], async () => {
      const previous = (await db.meta.get('deriveSellPrice'))?.value === 'true'
      await db.meta.put({ key: 'deriveSellPrice', value: String(v) })
      if (previous !== v) await db.auditLogs.add(audit('deriveSellPrice', '成交价推定', String(previous), String(v), 'settings', 'order'))
    }).then(async () => setAudits(await db.auditLogs.toArray())).catch((err: unknown) => {
      setDeriveSellPriceState(deriveSellPrice)
      notificationOpen({ message: '计算设置保存失败', description: err instanceof Error ? err.message : String(err), type: 'error' })
    })
  }, [deriveSellPrice])
  const [preview, setPreview] = useState<ParseResult | null>(null)
  const [basename, setBasename] = useState('—')
  const lastSourceBatch = useRef<string | undefined>(undefined)
  const [lastBackupAt, setLastBackupAt] = useState<number | null>(null)
  const [systemFont, setSystemFontState] = useState(false)
  const [uiSkin, setUiSkinState] = useState<UiSkin>('animal')
  const [dailySnapshots, setDailySnapshots] = useState<DailySnapshotInfo[]>([])
  const [dailySnapshotError, setDailySnapshotError] = useState('')
  const [ordersSession, setOrdersSession] = useState<OrdersSession>(loadOrdersSession)
  const quoteSecids = useMemo(() => Object.fromEntries(stocks.flatMap(stock => {
    const secid = deriveSecid(stock.code)
    return secid ? [[stock.name, secid]] : []
  })), [stocks])
  const patchOrdersSession = useCallback(
    (p: Partial<OrdersSession> | ((session: OrdersSession) => Partial<OrdersSession>)) => setOrdersSession((s) => {
      const patch = typeof p === 'function' ? p(s) : p
      return Object.keys(patch).length ? sanitizeAutoCloseSession({ ...s, ...patch }, marketCloseWindow(new Date()), quoteSecids) : s
    }),
    [quoteSecids],
  )
  const previousClose = useAutoPreviousClose(ready, stocks, ordersSession, patchOrdersSession)
  const reloadDailySnapshots = useCallback(async () => {
    setDailySnapshots(await listDailySnapshots())
  }, [])
  // V9.108：每日快照——每天第一次进入（与自动获取昨收同期）对照上一份快照。
  // 条数没变且内容相同就不动；有新增 / 修改 / 删除时只更新「当天」这一份并声明变动。
  useEffect(() => {
    if (!ready) return
    let alive = true
    const run = () => {
      void syncDailySnapshot().then(async (result) => {
        if (!alive) return
        const list = await listDailySnapshots()
        if (!alive) return
        setDailySnapshots(list)
        setDailySnapshotError('')
        if (result.kind === 'baseline' || result.kind === 'created' || result.kind === 'updated') {
          notificationOpen({
            message: result.kind === 'baseline' ? '已保存今日快照' : '每日快照已更新',
            description: result.kind === 'baseline'
              ? `${result.snapshot?.date ?? ''} · ${result.snapshot?.recordCount ?? 0} 条记录`
              : describeDailySnapshotChange(result.change),
            type: 'info',
          })
        }
      }).catch((error: unknown) => {
        if (!alive) return
        setDailySnapshotError(error instanceof Error ? error.message : '无法保存快照，请检查设备空间')
        void reloadDailySnapshots().catch(() => undefined)
      })
    }
    run()
    const onVisibility = () => { if (document.visibilityState === 'visible') run() }
    document.addEventListener('visibilitychange', onVisibility)
    return () => { alive = false; document.removeEventListener('visibilitychange', onVisibility) }
  }, [ready, records, stocks, audits, executions, plans, extraTargets, buyTargets, hedges, merges, chainLinks, chainConversions, bookingReceipts, batches, deriveSellPrice, reloadDailySnapshots])

  // 持久化到 localStorage（V9.28）：昨收跨会话保留，重开浏览器还在
  useEffect(() => {
    try {
      localStorage.setItem(ORDERS_SESSION_KEY, JSON.stringify(ordersSession))
    } catch {
      // 隐私模式 / 存满：静默降级为内存态
    }
  }, [ordersSession])

  const applyStoredState = useCallback((state: Awaited<ReturnType<typeof readStoredAppState>>) => {
    const snapshot = state.snapshot
    const sourceBatch = snapshot.batches[0]
    if (lastSourceBatch.current !== (sourceBatch?.id ?? '')) {
      lastSourceBatch.current = sourceBatch?.id ?? ''
      setBasename(sourceBatch?.fileName ?? '—')
    }
    // 元数据/审计刷新不应让未变化的账务数组失去引用而重复建账。
    const same = <T,>(previous: T, next: T): T => JSON.stringify(previous) === JSON.stringify(next) ? previous : next
    setStocks(previous => same(previous, normalizeStocks(snapshot.stocks)))
    setRecords(previous => same(previous, snapshot.records))
    setAudits(previous => same(previous, snapshot.auditLogs))
    setExecutions(previous => same(previous, snapshot.rebuyExecutions))
    setPlans(previous => same(previous, snapshot.plans))
    setExtraTargets(previous => same(previous, snapshot.extraTargets))
    setBuyTargets(previous => same(previous, snapshot.buyTargets))
    setHedges(previous => same(previous, snapshot.hedges))
    setMerges(previous => same(previous, snapshot.merges))
    setChainLinks(previous => same(previous, snapshot.chainLinks))
    setChainConversions(previous => same(previous, snapshot.chainConversions ?? []))
    setBookingReceipts(previous => same(previous, snapshot.bookingReceipts ?? []))
    setBatches(previous => same(previous, snapshot.batches))
    setDeriveSellPriceState(snapshot.settings.deriveSellPrice)
    setLastBackupAt(state.lastBackupAt)
    setSystemFontState(state.systemFont)
    applySystemFont(state.systemFont)
    setUiSkinState(state.uiSkin)
    setReady(true)
  }, [])

  const reloadRecords = useCallback(async () => {
    applyStoredState(await readStoredAppState())
  }, [applyStoredState])

  const reviewBooking = async (id: string, reviewed: boolean) => {
    await db.transaction('rw', LEDGER_TX_TABLES(), async () => {
      let receipt = await db.bookingReceipts.get(id)
      if (!receipt) {
        const fact = tradeFacts(await db.records.toArray(), await db.rebuyExecutions.toArray(), await db.bookingReceipts.toArray()).find(f => f.id === id)
        if (!fact || fact.voided || fact.priceCents === null) throw new Error('成交不存在、已撤销或实际价格尚未补全')
        receipt = { id, payload: 'historical-review', kind: fact.side, stockName: fact.stockName, qty: fact.qty, priceCents: fact.priceCents, date: fact.date, recordRows: fact.rows, executionIds: fact.executionIds, at: Date.now() }
      }
      const currentFact = tradeFacts(await db.records.toArray(), await db.rebuyExecutions.toArray(), [receipt]).find(f => f.id === id)
      if (!currentFact || currentFact.voided || currentFact.priceCents === null) throw new Error('这笔成交已撤销或实际价格不完整，不能标为已核对')
      receipt = { ...receipt, qty: currentFact.qty, priceCents: currentFact.priceCents, date: currentFact.date }
      await db.bookingReceipts.put({ ...receipt, reviewedAt: reviewed ? Date.now() : undefined })
      await db.auditLogs.add(audit(id, '成交核对', receipt.reviewedAt ? '已核对' : '待核对', reviewed ? '已核对' : '待核对', 'booking', 'order'))
    })
    await reloadRecords()
  }

  const saveBooking = useCallback(async (
    fact: Pick<BookingReceipt, 'kind' | 'stockName' | 'qty' | 'priceCents' | 'date'>,
    payload: unknown, options: BookingOptions | undefined, write: () => Promise<void | { recordRows: number[] }>,
  ): Promise<BookingReceipt> => {
    if (!Number.isSafeInteger(fact.qty) || fact.qty <= 0 || !Number.isSafeInteger(fact.priceCents) || fact.priceCents <= 0 || !Number.isSafeInteger(fact.qty * fact.priceCents)) throw new Error('成交价量及金额必须是大于0的安全整数')
    const nested = Boolean(Dexie.currentTransaction)
    const id = options?.commandId ?? crypto.randomUUID()
    const signature = bookingPayload({ payload, externalRef: options?.externalRef?.trim() || undefined })
    const receipt = await db.transaction('rw', LEDGER_TX_TABLES(), async () => {
      const receipts = await db.bookingReceipts.toArray()
      const beforeRecords = await db.records.toArray(), beforeExecs = await db.rebuyExecutions.toArray()
      const previous = receipts.find(r => r.id === id)
      if (previous) {
        if (previous.payload !== signature) throw new Error('该保存编号已用于不同内容，请重新打开表单')
        if (previous.voidedAt || tradeFacts(beforeRecords, beforeExecs, [previous]).find(f => f.id === previous.id)?.voided !== false) throw new Error(`成交 ${previous.id} 已撤销或来源不存在，请勿重复恢复`)
        return previous
      }
      if (!fact.stockName.trim()) throw new Error('成交来源已变化，无法确定股票，请重新打开表单')
      const externalRef = options?.externalRef?.trim() || undefined
      const external = externalRef ? receipts.find(r => r.externalRef === externalRef) : undefined
      if (external) {
        const actual = tradeFacts(beforeRecords, beforeExecs, [external]).find(f => f.id === external.id)
        if (!actual || actual.voided) throw new Error(`该凭据的成交 ${external.id} 已撤销，请在成交流水核对`)
        if (actual.qty !== external.qty || actual.priceCents !== external.priceCents || actual.date !== external.date) throw new Error(`该凭据的成交 ${external.id} 已更正，请核对原成交`)
        if (external.kind !== fact.kind || external.stockName !== fact.stockName || external.date !== fact.date || external.qty !== fact.qty || external.priceCents !== fact.priceCents) throw new Error(`凭据已记为 ${external.id}，方向、股票、日期或价量不一致，请核对原成交`)
        return external
      }
      if (fact.kind !== 'import' && !options?.allowSimilar) {
        const candidates = similarFacts(tradeFacts(beforeRecords, beforeExecs, receipts), fact.kind, fact.stockName, fact.date, fact.priceCents, fact.qty)
        if (candidates.length) throw new Error(`发现同股同日同价同量成交：${candidates.map(c => c.id).join('、')}。请查看已有成交，或确认这是另一笔后再保存`)
      }
      const allocation = await write()
      const afterRecords = await db.records.toArray(), afterExecs = await db.rebuyExecutions.toArray()
      const financialProblem = validateFinancialTotals(afterRecords, afterExecs)
      if (financialProblem) throw new Error(financialProblem)
      const rows = new Set(beforeRecords.map(r => r.sourceRow)), execIds = new Set(beforeExecs.map(e => e.id))
      const recordRows = allocation?.recordRows ?? afterRecords.filter(r => !rows.has(r.sourceRow)).map(r => r.sourceRow)
      const executionIds = afterExecs.filter(e => !execIds.has(e.id)).map(e => e.id)
      const next: BookingReceipt = { id, payload: signature, ...fact, at: Date.now(), recordRows, executionIds, ...(externalRef ? { externalRef } : {}) }
      await db.bookingReceipts.add(next)
      return next
    })
    try { if (!nested) await reloadRecords() } catch {
      notificationOpen({ message: '成交已保存', description: `编号 ${receipt.id}，页面刷新失败，请勿重复新增；刷新后可查成交流水`, type: 'info' })
    }
    return receipt
  }, [reloadRecords])

  useEffect(() => {
    let alive = true
    let subscription: { unsubscribe(): void } | undefined
    void (async () => {
      await db.open()
      await db.transaction('rw', db.stocks, async () => {
        const stored = await db.stocks.toArray()
        if (stored.length === 0) await db.stocks.bulkPut(DEFAULT_STOCKS)
        else if (stored.some(stock => typeof stock.order !== 'number' || typeof stock.enabled !== 'boolean')) {
          await db.stocks.bulkPut(normalizeStocks(stored))
        }
      })
      if (!alive) return
      subscription = liveQuery(readStoredAppState).subscribe({
        next(state) {
          if (!alive) return
          applyStoredState(state)
        },
        error(error: unknown) {
          notificationOpen({ message: '本地数据读取失败', description: error instanceof Error ? error.message : String(error), type: 'error' })
        },
      })
    })().catch((error: unknown) => {
      if (alive) notificationOpen({ message: '本地库初始化失败', description: error instanceof Error ? error.message : String(error), type: 'error' })
    })
    return () => { alive = false; subscription?.unsubscribe() }
  }, [applyStoredState])

  const ledger = useMemo(
    () =>
      buildLedger(records, stocks, { deriveSellPrice, executions, plans, extraTargets, buyTargets, hedges, chainLinks, chainConversions }),
    [records, stocks, deriveSellPrice, executions, plans, extraTargets, buyTargets, hedges, chainLinks, chainConversions],
  )

  const recordNo = useMemo(() => buildRecordNoIndex(records), [records])

  const commitImport = useCallback(
    async (p: ParseResult, fileName: string, choices: ImportChoices = {}): Promise<ImportOutcome> => {
      const validationIssues = [...(p.validationIssues ?? []), ...validateImportRecords(p.records)]
      if (validationIssues.length) throw new Error(`导入校验失败：${formatImportIssue(validationIssues[0])}；请修正文件后重新导入，整批未写入`)
      const outcome = await db.transaction('rw', LEDGER_TX_TABLES(), async () => {
      const existing = await db.records.toArray()
      // v9.20 决策 C：同 key 跳过之外，再按行身份（股票+买入日期+买入价+份额）
      // 匹配更新卖出侧字段——Excel 改了已卖行重导，更新而不是并存新旧行
      const plan = planImport(existing, p.records, p.absentFields ?? p.missingColumns, choices, tradeFacts(existing, await db.rebuyExecutions.toArray(), await db.bookingReceipts.toArray()))
      if (plan.conflicts.length) throw new Error(`还有 ${plan.conflicts.length} 行匹配不明确，请先在预览中选择来源`)
      const execs=await db.rebuyExecutions.toArray()
      if (plan.updates.length) await assertConversionSourcesEditable(plan.updates.map(update => update.from.sourceRow))
      for(const u of plan.updates){
        if(activeDependents(u.from.sourceRow,existing,execs).length>0)throw new Error('导入将更改已有后续成交的记录，请先撤销后续成交再同步')
        const done=execs.filter((e)=>e.sellExecId===`sell:${u.from.sourceRow}`)
        if(done.length>0 && ((u.to.soldQty??0)<done.reduce((a,e)=>a+e.qty-e.rewardQty,0) || u.to.earlyBuyPriceCents===null))throw new Error('导入将减少已回补订单的卖出量或清空回补价，请先核对成交')
      }
      const importedAt = Math.max(Date.now(), ...((await db.batches.toArray()).map(b => b.importedAt + 1)))
      const batchId = `batch:${importedAt}`
      const fresh = plan.fresh.map((r) => ({
        ...r,
        origin: 'excel' as const,
        batchId,
      }))
      const batch: ImportBatch = {
        id: batchId,
        fileName,
        sheetName: p.sheetName,
        importedAt,
        recordCount: p.records.length,
        addedCount: fresh.length,
        updatedCount: plan.updates.length,
      }
      const nextRecords = new Map(existing.map(record => [record.sourceRow, record]))
      for (const record of fresh) nextRecords.set(record.sourceRow, record)
      for (const update of plan.updates) nextRecords.set(update.to.sourceRow, update.to)
      const restoredSaleIssue = validateRestoredBaseTSales(await db.chainConversions.toArray(), [...nextRecords.values()])
      if (restoredSaleIssue) throw new Error(restoredSaleIssue)
      const financialProblem = validateFinancialTotals([...nextRecords.values()], execs)
      if (financialProblem) throw new Error(financialProblem)
      await db.transaction('rw', [db.records, db.batches, db.auditLogs, db.extraTargets], async () => {
        if (plan.updates.length) {
          const markers = updatedHedgeMarkers(await db.extraTargets.toArray(), plan.updates)
          if (markers.length) await db.extraTargets.bulkPut(markers)
        }
        if (fresh.length) await db.records.bulkAdd(fresh)
        for (const u of plan.updates) {
          const to = { ...u.to, editedAt: Date.now() }
          await db.records.put(to)
          await db.auditLogs.bulkAdd(
            importDiffFields(u.from, u.to).map((k) =>
              audit(
                `record:${to.sourceRow}`,
                IMPORT_FIELD_LABEL[k],
                importFieldValue(u.from, k),
                importFieldValue(to, k),
                'import-update',
              ),
            ),
          )
        }
        await db.batches.put(batch)
        if (fresh.length) {
          await db.auditLogs.bulkAdd(
            fresh.map((r) => audit(`record:${r.sourceRow}`, '导入', '', `第 ${r.sourceRow} 行`, 'import')),
          )
        }
      })
      return { added: fresh.length, duplicated: plan.unchanged, updated: plan.updates.length, batch }
      })
      await reloadRecords()
      setBatches(await db.batches.orderBy('importedAt').reverse().toArray())
      setBasename(fileName)
      return outcome
    },
    [reloadRecords],
  )

  const rollbackBatch = useCallback(
    async (batchId: string) => {
      const count = await db.transaction('rw', LEDGER_TX_TABLES(), async () => {
      const all=await db.records.toArray()
      const rows = all.filter((r) => r.batchId === batchId)
      const rowSet = new Set(rows.map((r) => r.sourceRow))
      await assertConversionSourcesEditable([...rowSet])
      if (all.some(r => !rowSet.has(r.sourceRow) && r.nextRoundOfRow !== undefined && rowSet.has(r.nextRoundOfRow))) throw new Error('这批导入已有下一轮买入依赖，请先核对后续交易；不能回滚来源')
      const execs=await db.rebuyExecutions.toArray()
      if(rows.some((r)=>activeDependents(r.sourceRow,all,execs).some((child)=>!rows.some((v)=>v.sourceRow===child.sourceRow))))throw new Error('这批导入已有后续卖出，请先撤销后续成交')
      /**
       * V9.56：这批上已经记过回补成交 / 卖出的，先撤销——回滚会把成交变成指向不存在行的孤儿，
       * 界面看不出问题，但备份里全是野引用。
       */
      const batchExecs = execs.filter((e) => rowSet.has(sellRowOfExecId(e.sellExecId) ?? -1))
      if (batchExecs.length) throw new Error(`这批里还有 ${batchExecs.length} 笔回补成交，先在挂单页撤销再回滚`)
      let cleaned: ReturnType<typeof cleanupRowLinks> | null = null
      await db.transaction(
        'rw',
        [db.records, db.batches, db.auditLogs, db.hedges, db.buyTargets, db.extraTargets, db.merges, db.chainLinks, db.plans, db.bookingReceipts],
        async () => {
          /**
           * V9.56：行号会被下一次导入复用（importPlan 见空就用 Excel 行号），所以指向这些行的
           * 挂钩 / 拆分档 / 合并组 / 归属 / 计划价必须一起清掉，否则旧关联静默套到另一笔交易上。
           */
          cleaned = cleanupRowLinks(rowSet, {
            hedges: await db.hedges.toArray(),
            buyTargets: await db.buyTargets.toArray(),
            extraTargets: await db.extraTargets.toArray(),
            merges: await db.merges.toArray(),
            chainLinks: await db.chainLinks.toArray(),
            plans: await db.plans.toArray(),
          })
          if (cleaned.changed.hedges) {
            await db.hedges.clear()
            if (cleaned.hedges.length) await db.hedges.bulkPut(cleaned.hedges)
          }
          if (cleaned.changed.buyTargets) {
            await db.buyTargets.clear()
            if (cleaned.buyTargets.length) await db.buyTargets.bulkPut(cleaned.buyTargets)
          }
          if (cleaned.changed.extraTargets) {
            await db.extraTargets.clear()
            if (cleaned.extraTargets.length) await db.extraTargets.bulkPut(cleaned.extraTargets)
          }
          if (cleaned.changed.merges) {
            await db.merges.clear()
            if (cleaned.merges.length) await db.merges.bulkPut(cleaned.merges)
          }
          if (cleaned.changed.chainLinks) {
            await db.chainLinks.clear()
            if (cleaned.chainLinks.length) await db.chainLinks.bulkPut(cleaned.chainLinks)
          }
          if (cleaned.changed.plans) {
            await db.plans.clear()
            if (cleaned.plans.length) await db.plans.bulkPut(cleaned.plans)
          }
          for (const receipt of await db.bookingReceipts.toArray()) if (receipt.recordRows.some(row => rowSet.has(row))) await db.bookingReceipts.put({ ...receipt, recordRows: receipt.recordRows.filter(row => !rowSet.has(row)), voidedAt: Date.now() })
          await db.records.bulkDelete(rows.map((r) => r.sourceRow))
          await db.batches.delete(batchId)
          if (rows.length) {
            await db.auditLogs.bulkAdd(
              rows.map((r) => audit(`record:${r.sourceRow}`, '回滚导入', `第 ${r.sourceRow} 行`, '已移除', 'rollback')),
            )
          }
          if (cleaned.changed.hedges + cleaned.changed.buyTargets + cleaned.changed.extraTargets + cleaned.changed.merges + cleaned.changed.chainLinks + cleaned.changed.plans > 0) {
            const parts = [
              cleaned.changed.hedges ? `挂钩 ${cleaned.changed.hedges}` : '',
              cleaned.changed.buyTargets ? `拆分买入 ${cleaned.changed.buyTargets}` : '',
              cleaned.changed.extraTargets ? `拆分卖出 ${cleaned.changed.extraTargets}` : '',
              cleaned.changed.merges ? `同价合并 ${cleaned.changed.merges}` : '',
              cleaned.changed.chainLinks ? `回本链归属 ${cleaned.changed.chainLinks}` : '',
              cleaned.changed.plans ? `计划价 ${cleaned.changed.plans}` : '',
            ].filter(Boolean)
            await db.auditLogs.add(
              audit(`batch:${batchId}`, '回滚导入', '关联', `一并清理：${parts.join(' · ')}${cleaned.hedgeQty ? `（挂钩 ${cleaned.hedgeQty} 股）` : ''}`, 'rollback'),
            )
          }
        },
      )
      return rows.length
      })
      await reloadRecords()
      const left = await db.batches.orderBy('importedAt').reverse().toArray()
      setBatches(left)
      setBasename(left[0]?.fileName ?? '—')
      return count
    },
    [reloadRecords],
  )

  const currentLedger = useCallback(async () => {
    const input = await readLedgerInputs()
    return { records: input.records, ledger: buildLedger(input.records, input.stocks, input.options) }
  }, [])

  const editRecord = useCallback(
    async (sourceRow: number, draft: Partial<Record<EditableKey, string>>, options?: BookingOptions) => {
      const count = await db.transaction('rw', LEDGER_TX_TABLES(), async () => {
      const current = await db.records.get(sourceRow)
      if (!current) throw new Error(`找不到第 ${sourceRow} 行`)
      await assertConversionSourcesEditable([sourceRow])
      const strategyTargets = await db.extraTargets.toArray()
      if (strategySales(await db.records.toArray(), strategyTargets, await db.rebuyExecutions.toArray()).has(sourceRow)
        || strategyTargets.some(t=>t.strategy&&t.lotId===`lot:${sourceRow}`)) throw new Error('该记录参与拆档策略，原始字段保持只读；请先处理策略及后续成交')
      const { record, changes, errors } = applyEdits(current, draft)
      if (current.soldLotId && changes.some((c)=>['buyPrice','buyQty','buyDate'].includes(c.field))) throw new Error('关联卖出的买入成本来自原批次，请在原批次更正')
      if (current.buyPriceCents===null && record.buyPriceCents!==null &&
        ((await db.rebuyExecutions.where('sellExecId').equals(`sell:${sourceRow}`).count())>0 || await db.hedges.get(`hedge:${sourceRow}`))) {
        throw new Error('此笔已有回补成交或高位挂钩，请用挂单页记回补成交；不能重复补买入改写原成本')
      }
      if (errors.length) throw new Error(errors.join('；'))
      const savedExecs=await db.rebuyExecutions.where('sellExecId').equals(`sell:${sourceRow}`).toArray()
      if(savedExecs.length>0 && ((record.soldQty??0)<savedExecs.reduce((a,e)=>a+e.qty-e.rewardQty,0) || record.earlyBuyPriceCents===null))throw new Error('已有回补成交，不能减少卖出量至已回补量以下或清除回补价；请先撤销回补')
      if(current.soldLotId && changes.some((c)=>c.field==='soldQty')){
        const state=await currentLedger()
        const lot=state.ledger.lots.find((l)=>l.id===current.soldLotId)
        if(!lot || (record.soldQty??0)>lot.remainingQty+(current.soldQty??0))throw new Error('卖出数量超过来源批次可用量')
        if (isRestoredBaseTTarget(current.soldTargetId)) {
          const problem = validateRestoredBaseTSales(state.ledger.chainConversions, state.records.map(row => row.sourceRow === sourceRow ? record : row))
          if (problem) throw new Error(problem)
        }
      }
      if(activeDependents(sourceRow,await db.records.toArray(),await db.rebuyExecutions.toArray()).length>0 && changes.some((c)=>['buyPrice','buyQty','buyDate','soldQty','earlyBuyPrice'].includes(c.field))) {
        throw new Error('这笔已有后续成交，请先撤销后续成交再更正数量或买入信息')
      }
      if (changes.length === 0) return 0
      const entityId = `record:${sourceRow}`
      const write = async () => {
        const markers = updatedHedgeMarkers(strategyTargets, [{ from: current, to: record }])
        if (markers.length) await db.extraTargets.bulkPut(markers)
        await db.records.put(record)
        const financialProblem = validateFinancialTotals(await db.records.toArray(), await db.rebuyExecutions.toArray())
        if (financialProblem) throw new Error(financialProblem)
        await db.auditLogs.bulkAdd(
          changes.map((c) => audit(entityId, c.label, c.oldValue, c.newValue, 'edit')),
        )
        return { recordRows: [sourceRow] }
      }
      if (current.buyPriceCents === null && record.buyPriceCents !== null && (record.buyQtyRaw ?? 0) > 0) {
        await saveBooking({ kind: 'buy', stockName: record.stockName, qty: record.buyQtyRaw!, priceCents: record.buyPriceCents, date: serialToIso(record.buyDateSerial) }, { sourceRow, draft }, options, write)
      } else {
        await write()
      }
      return changes.length
      })
      if (count) await reloadRecords()
      return count
    },
    [reloadRecords,currentLedger,saveBooking],
  )

  const softDelete = useCallback(
    async (sourceRow: number) => {
      await db.transaction('rw', LEDGER_TX_TABLES(), async () => {
      const current = await db.records.get(sourceRow)
      if (!current) return
      await assertConversionSourcesEditable([sourceRow])
      const targets = await db.extraTargets.toArray()
      if (targets.some(t => t.strategy && (t.lotId === `lot:${sourceRow}` || t.strategy.sellRow === sourceRow) && !isOwnBaseTMarker(t, sourceRow))) {
        throw new Error('该记录参与拆档或做T，请先处理策略及后续依赖')
      }
      if (targets.some(t => isOwnBaseTMarker(t, sourceRow)) && await db.rebuyExecutions.where('sellExecId').equals(`sell:${sourceRow}`).count()) {
        throw new Error('这笔做T已有回补，请先撤销回补成交')
      }
      const allRows = await db.records.toArray()
      if ((await db.bookingReceipts.toArray()).some(r => !r.voidedAt && r.recordRows.includes(sourceRow) && r.recordRows.length + r.executionIds.length > 1)) throw new Error('这行属于一次合并成交，请在明细 → 成交流水撤销整笔，不能只删除一份分配')
      if (allRows.some(r => r.nextRoundOfRow === sourceRow && !r.deletedAt)) throw new Error('这笔已有下一轮买入，请先核对并撤销后续成交')
      if(activeDependents(sourceRow,allRows,await db.rebuyExecutions.toArray()).length>0)throw new Error('这笔交易已有后续卖出，请先撤销后续成交')
      /**
       * V9.56：这一行正被裸卖挂钩占着股数时不许删。挂账是**会计输入**（批次暂记卖出、
       * 裸卖盈利暂缓、敞口归零），行一删 buildLedger 里 `lotByRow.get(it.row)` 找不到就直接
       * `continue`，挂账凭空消失、盈利从「暂缓」变回按 P 列结算——账面静默变，用户完全察觉不到。
       * 和「先撤销后续成交」一个道理：先把依赖解掉。
       */
      const hedgeHit = (await currentLedger()).ledger.effectiveHedges.find((h) => h.items.some((it) => it.row === sourceRow))
      if (hedgeHit) {
        const held = hedgeHit.items.filter((it) => it.row === sourceRow).reduce((a, it) => a + it.qty, 0)
        const label = recordNoLabel(hedgeHit.sellRow, buildRecordNoIndex(allRows))
        throw new Error(`这一行被「${label}」的裸卖挂钩占着 ${held} 股，先解除挂钩再删`)
      }
      await db.transaction('rw', db.records, db.auditLogs, async () => {
        await db.records.put({ ...current, deletedAt: Date.now() })
        await db.auditLogs.add(audit(`record:${sourceRow}`, '软删除', '有效', '已删除', 'delete'))
      })
      })
      await reloadRecords()
    },
    [reloadRecords, currentLedger],
  )

  const restore = useCallback(
    async (sourceRow: number) => {
      await db.transaction('rw', LEDGER_TX_TABLES(), async () => {
      const current = await db.records.get(sourceRow)
      if (!current) return
      if ((await db.bookingReceipts.toArray()).some(r => r.voidedAt && r.recordRows.includes(sourceRow))) throw new Error('这行所属整笔成交已撤销，不能单独恢复一份分配；请核对原凭据后重新登记')
      if(current.soldLotId){
        const state=await currentLedger()
        const lot=state.ledger.lots.find((l)=>l.id===current.soldLotId)
        if(!lot || lot.remainingQty<(current.soldQty??0))throw new Error('来源批次不存在或剩余不足，不能恢复这笔卖出')
        if (isRestoredBaseTTarget(current.soldTargetId)) {
          const problem = validateRestoredBaseTSales(state.ledger.chainConversions, state.records.map(row => row.sourceRow === sourceRow ? { ...row, deletedAt: null } : row))
          if (problem) throw new Error(problem)
        }
      }
      if(current.nextRoundOfRow!==undefined){
        const state=await currentLedger()
        const next=buildNextRoundBuyRows({...state.ledger,merges:[],consumed:consumedNextRounds(state.records),groups:state.ledger.groups})
        const suggestion=next.find((n)=>n.rows.includes(current.nextRoundOfRow!))
        const reward=current.profitRewardQty??0
        if((suggestion?.sourceQty?.[current.nextRoundOfRow]??0)<(current.buyQtyRaw??0)-reward)throw new Error('下一轮来源已被使用，不能重复恢复买入')
        if(reward>0){
          if(!current.profitRewardGroupKey || suggestion?.rewardGroupKey!==current.profitRewardGroupKey || (suggestion.sourceRewardQty?.[current.nextRoundOfRow]??0)<reward)throw new Error('奖励额度已变化，不能重复恢复这笔买入')
          rewardBudget(state.ledger.groups)(current.profitRewardGroupKey,reward,current.buyPriceCents??0)
        }
      }
      await db.transaction('rw', db.records, db.auditLogs, async () => {
        await db.records.put({ ...current, deletedAt: null })
        await db.auditLogs.add(audit(`record:${sourceRow}`, '软删除', '已删除', '有效', 'restore'))
      })
      })
      await reloadRecords()
    },
    [reloadRecords,currentLedger],
  )

  /** 真正写一条手动记录（不刷新内存态）：沙盒「记为成交」要连写多条再用一次 reload */
  const createManualRecord = useCallback(
    async (input: ManualInput, options?: BookingOptions) => {
      const cfg = stocks.find((s) => s.name === input.stockName.trim())
      const { record: draft, errors } = buildManualRecord(input, MANUAL_ROW_BASE, {
        intervalCents: cfg?.intervalCents ?? 0,
      })
      if (errors.length) throw new Error(errors.join('；'))
      const receipt = await saveBooking({ kind: input.kind, stockName: draft.stockName, qty: input.kind === 'buy' ? draft.buyQtyRaw! : draft.soldQty!,
        priceCents: input.kind === 'buy' ? draft.buyPriceCents! : draft.targetPriceCents!, date: serialToIso(input.kind === 'buy' ? draft.buyDateSerial : draft.sellDateSerial) },
        { input, anchorRow: options?.anchorRow }, options, async () => {
        const all = await db.records.toArray()
        const sourceRow = Math.max(MANUAL_ROW_BASE - 1, ...all.map(r => r.sourceRow)) + 1
        const currentConfig = await db.stocks.where('name').equals(draft.stockName).first()
        const { record, errors: currentErrors } = buildManualRecord(input, sourceRow, { intervalCents: currentConfig?.intervalCents ?? 0 })
        if (currentErrors.length) throw new Error(currentErrors.join('；'))
        const invalid = validateImportRecords([record])
        if (invalid.length) throw new Error(formatImportIssue(invalid[0]))
        await db.records.add(record)
        const mode = manualSellMode(record, input.sellFirstMode, options?.anchorRow)
        if (mode && isTMode(mode)) {
          await db.extraTargets.add(baseTMarker(mode, sourceRow, record.targetPriceCents, record.earlyBuyPriceCents, Date.now()))
        }
        if (options?.anchorRow !== undefined) {
          await assertConversionSourcesEditable([options.anchorRow])
          const anchor = all.find(r => r.sourceRow === options.anchorRow && !r.deletedAt)
          if (!anchor || anchor.stockName !== record.stockName) throw new Error('回本链锚点已变化，请重新选择')
          const id = `chainlink:${anchor.sourceRow}`
          const link = await db.chainLinks.get(id)
          if (link?.closedAt) throw new Error('这条链已结束，请重新打开后再归属')
          await db.chainLinks.put({ id, anchorRow: anchor.sourceRow, stockName: anchor.stockName, memberRows: [...(link?.memberRows ?? []), sourceRow], closedAt: null, at: Date.now() })
          await db.auditLogs.add(audit(id, '新增并归属', '', `record:${sourceRow}`, 'booking', 'chain'))
        }
        await db.auditLogs.add(
          audit(
            `record:${sourceRow}`,
            input.kind === 'buy' ? '新增买入' : '新增卖出',
            '',
            `${record.stockName} ${record.buyPriceCents ?? record.targetPriceCents ?? ''}`,
            'create',
          ),
        )
      })
      return receipt.recordRows[0]
    },
    [stocks, saveBooking],
  )

  const addManualRecord = useCallback(
    async (input: ManualInput, options?: BookingOptions) => {
      const sourceRow = await createManualRecord(input, options)
      return sourceRow
    },
    [createManualRecord],
  )

  const reorderStocks = useCallback(async (orderedIds: string[]) => {
    const current = await db.stocks.toArray()
    const next = applyOrder(normalizeStocks(current), orderedIds)
    await db.stocks.bulkPut(next)
    setStocks(next)
  }, [])

  const setStockEnabled = useCallback(async (id: string, enabled: boolean) => {
    const current = await db.stocks.get(id)
    if (!current) return
    await db.stocks.put({ ...current, enabled })
    setStocks(normalizeStocks(await db.stocks.toArray()))
  }, [])

  const historyOf = useCallback(
    (sourceRow: number) =>
      audits
        .filter(a => a.entityId === 'record:' + sourceRow || a.entityId === 'rb:sell:' + sourceRow || a.entityId === 'grid-mode:' + sourceRow)
        .sort((a, b) => b.at - a.at),
    [audits],
  )



  const recordLotSales = async (sources:{lotId:string;targetId?:string;qty:number;expectedPriceCents?:number}[], qty:number, priceCents:number, date:string, options?: BookingOptions) => {
    if(!Number.isInteger(qty)||qty<=0||!Number.isInteger(priceCents)||priceCents<=0||isoToSerial(date)===null)throw new Error('成交数量、价格或日期不合法')
    const sourceId = sources[0]?.lotId ?? ''
    const source = sourceId.startsWith('lot:exec:')
      ? await db.rebuyExecutions.get(sourceId.slice(9))
      : /^lot:\d+$/.test(sourceId) ? await db.records.get(Number(sourceId.slice(4))) : undefined
    const stockName = source?.stockName ?? ''
    return saveBooking({ kind: 'sell', stockName, qty, priceCents, date: serialToIso(isoToSerial(date)) },
      { sources, qty, priceCents, date }, options, async()=>{
      const {records:r,ledger:l}=await currentLedger()
      const seen=new Set<string>()
      const usedByLot=new Map<string,number>()
      const stockNames = new Set(sources.map(s => l.lots.find(lot => lot.id === s.lotId)?.stockName))
      if (stockNames.size !== 1 || stockNames.has(undefined) || !stockNames.has(stockName)) throw new Error('成交来源必须属于同一股票，来源已变化时请重新打开弹窗')
      let left=qty
      let row=Math.max(MANUAL_ROW_BASE-1,...r.map((v)=>v.sourceRow))+1
      for(const source of sources) {
        if(left<=0)break
        const key=source.targetId??source.lotId
        if(seen.has(key))throw new Error('重复的成交来源')
        seen.add(key)
        const lot=l.lots.find((v)=>v.id===source.lotId)
        const target=source.targetId?l.targets.find((t)=>t.id===source.targetId&&t.lotId===source.lotId):undefined
        if(!Number.isInteger(source.qty)||source.qty<=0||!lot || lot.remainingQty-(usedByLot.get(lot.id)??0)<source.qty || (source.targetId&&(!target||target.qty<source.qty)))throw new Error('批次剩余已变化，请关闭弹窗后重试')
        if (source.expectedPriceCents != null && (target?.priceCents !== source.expectedPriceCents || target.qty !== source.qty)) throw new Error('待卖目标已变化，请重新打开明细')
        const q=Math.min(left,source.qty)
        usedByLot.set(lot.id,(usedByLot.get(lot.id)??0)+q)
        const grid = source.targetId ? await db.extraTargets.get(source.targetId.replace(/^target:/, '')) : undefined
        const result=buildManualRecord({kind:'sell',stockName:lot.stockName,date,price:String(priceCents/100),qty:String(q),rebuyPrice:String((grid?.strategy?.rebuyPriceCents ?? lot.buyPriceCents)/100)},row++,{intervalCents:0})
        if(result.errors.length)throw new Error(result.errors.join('；'))
        await db.records.add({...result.record,soldLotId:lot.id,...(source.targetId?{soldTargetId:source.targetId}:{}),buyPriceCents:lot.buyPriceCents,buyDateSerial:lot.buyDate?isoToSerial(lot.buyDate):null})
        await db.auditLogs.add(audit(`record:${result.record.sourceRow}`,'卖出成交','',`${lot.id} · ${q} 股 @ ${priceCents/100}`,'sell'))
        left-=q
      }
      if(left>0)throw new Error('成交数量超过可卖量')
    })
  }

  const recordBuySuggestion = async (sources:BuySource[],qty:number,priceCents:number,date:string, options?: BookingOptions) => {
    const serial=isoToSerial(date)
    if(!Number.isSafeInteger(qty)||qty<=0||!Number.isSafeInteger(priceCents)||priceCents<=0||serial===null)throw new Error('成交数量、价格或日期不合法')
    /**
     * V9.55 修：日期框认 `2026/1/5`、`2026.1.5`，但 `new Date('2026/1/5T12:00:00')` 是 Invalid
     * Date → `at: NaN` 落库 → 回补批次 buyDate 变 `NaN-NaN-NaN`，而且导出的备份里 NaN 经
     * JSON 变 null，恢复时会被 `validateBackup` 判「缺 at」整包拒绝（自己导的备份自己恢复不了）。
     * 统一先用 serialToIso 补零再拼时间，并兜一道有限性检查。
     */
    const dayIso=serialToIso(serial)
    const atNoon=dayIso===null?NaN:new Date(`${dayIso}T12:00:00`).getTime()
    if(!Number.isFinite(atNoon))throw new Error('成交日期不合法')
    const stockName = (await db.records.get(sources[0]?.row ?? -1))?.stockName ?? ''
    return saveBooking({ kind: 'buy', stockName, qty, priceCents, date: dayIso }, { sources, qty, priceCents, date }, options, async()=>{
      const {records:r,ledger:l}=await currentLedger()
      const next=buildNextRoundBuyRows({...l,merges:[],consumed:consumedNextRounds(r),groups:l.groups})
      let row=Math.max(MANUAL_ROW_BASE-1,...r.map((v)=>v.sourceRow))+1
      const seen=new Set<string>()
      const timestamp=Date.now()
      const names = new Set(sources.map(s => r.find(row => row.sourceRow === s.row)?.stockName))
      if (names.size !== 1 || names.has(undefined)) throw new Error('成交来源必须属于同一股票')
      const prepared=sources.map(source=>{
        const key=source.kind==='order'&&source.splitKey?source.splitKey:source.kind+':'+source.row
        if(seen.has(key))throw new Error('重复的买入来源')
        seen.add(key)
        if(!Number.isSafeInteger(source.qty)||source.qty<=0)throw new Error('建议来源数量不合法')
        if(source.kind==='order'){
          const order=l.orders.find(value=>value.id===source.id)
          const split=source.splitKey?l.buySplits.find(value=>value.key===source.splitKey&&value.orderId===order?.id):undefined
          if(!order || order.sourceRow!==source.row || (source.splitKey&&!split))throw new Error('待买来源已变化，请刷新后重试')
          const cap=split?.qty??order.remainingQty
          const base=Math.min(Math.max(0,order.baseQty-order.execQty+order.doneRewardQty),split?.baseRemainingQty??Infinity)
          if(source.qty>cap)throw new Error('待买数量已变化，请关闭弹窗后重试')
          const baseQty=Math.min(source.qty,base),rewardQty=source.qty-baseQty
          if(rewardQty>Math.max(0,order.rewardQty-order.doneRewardQty))throw new Error('奖励额度已变化，请关闭弹窗后重试')
          return {source,qty:source.qty,baseQty,rewardQty}
        }
        const n=next.find(value=>value.rows.includes(source.row))
        const base=n?.sourceQty?.[source.row]??0,reward=n?.sourceRewardQty?.[source.row]??0
        if(!n || source.qty>base+reward)throw new Error('下一轮建议数量已变化，请关闭弹窗后重试')
        const baseQty=Math.min(source.qty,base)
        return {source,qty:source.qty,baseQty,rewardQty:source.qty-baseQty}
      })
      const spendReward=rewardBudget(l.groups)
      for(const allocation of allocateRewardPurchase(prepared,qty)){
        const source=allocation.source,q=allocation.buyQty,reward=allocation.buyRewardQty
        if(source.kind==='order') {
          const o=l.orders.find((v)=>v.id===source.id)
          if(!o || o.remainingQty<q)throw new Error('待买数量已变化，请关闭弹窗后重试')
          const split=source.splitKey?l.buySplits.find((b)=>b.key===source.splitKey&&b.orderId===o.id):undefined
          if(source.splitKey&&(!split||split.qty<q))throw new Error('拆分档剩余已变化，请关闭弹窗后重试')
          if(q-reward>Math.min(Math.max(0,o.baseQty-o.execQty+o.doneRewardQty),split?.baseRemainingQty??Infinity))throw new Error('基础回补额度已变化')
          if (source.strategyMode !== undefined && source.strategyMode !== o.strategyMode) throw new Error('买回模式已变化，请重新核对成交')
          checkRebuyDate(l, o, dayIso)
          validateExecutionInput(q,priceCents,reward,o.remainingQty,Math.max(0,o.rewardQty-o.doneRewardQty))
          spendReward(o.groupKey,reward,priceCents)
          const e:RebuyExecution={id:`exec:${o.id}:${timestamp}:${row++}`,orderId:o.id,sellExecId:o.sellExecId,stockId:o.stockId,stockName:o.stockName,qty:q,priceCents,rewardQty:reward,groupKeyAtExecution:o.groupKey,at:atNoon,...rebuyExecutionSource(split, q - reward)}
          await db.rebuyExecutions.add(e)
          await db.auditLogs.add(audit(o.id,'记回补成交','',`${q} 股 @ ${priceCents/100}`,'rebuy','order'))
          // 仅更新本事务的派生副本，后面的同订单来源必须使用剩余额度。
          o.execQty+=q
          o.doneRewardQty+=reward
          o.remainingQty-=q
        } else {
          const n=next.find((v)=>v.rows.includes(source.row))
          const cap=n?.sourceQty?.[source.row]??0
          if(!n||cap<q-reward || (n.sourceRewardQty?.[source.row]??0)<reward)throw new Error('下一轮建议数量已变化，请关闭弹窗后重试')
          if(reward>0){if(!n.rewardGroupKey)throw new Error('奖励价组缺失，请刷新后重试');spendReward(n.rewardGroupKey,reward,priceCents)}
          const result=buildManualRecord({kind:'buy',stockName:n.stockName,date,price:String(priceCents/100),qty:String(q)},row++)
          if(result.errors.length)throw new Error(result.errors.join('；'))
          await db.records.add({...result.record,nextRoundOfRow:source.row,...(reward>0?{profitRewardQty:reward,profitRewardGroupKey:n.rewardGroupKey}:{})})
          const owner=l.repairChains.find((c)=>c.anchorRow===source.row || c.branches.some((b)=>b.row===source.row))
          if(owner && owner.closedByUserAt===null){
            const id=`chainlink:${owner.anchorRow}`
            const prev=await db.chainLinks.get(id)
            await db.chainLinks.put({id,anchorRow:owner.anchorRow,stockName:owner.stockName,memberRows:[...new Set([...(prev?.memberRows??[]),result.record.sourceRow])],closedAt:null,at:timestamp})
          }
          await db.auditLogs.add(audit(`record:${result.record.sourceRow}`,'下一轮买入','',`record:${source.row} · ${q} 股 @ ${priceCents/100}`,'buy'))
        }
      }
    })
  }

  const saveRebuyTarget = useCallback(async (selected: BuySplit, goal: TradeAmount | null, editTarget = false) => {
    const source = records.find(r => r.sourceRow === selected.sourceRow)
    const targetId = await db.transaction('rw', LEDGER_TX_TABLES(), async () => {
      await assertConversionSourcesEditable([selected.sourceRow])
      const input = await readLedgerInputs()
      const fresh = input.records.find(r => r.sourceRow === selected.sourceRow && !r.deletedAt)
      if (!source || !fresh || fresh.importKey !== source.importKey) throw new Error('卖出来源已变化，请重新选择记录')
      const current = buildLedger(input.records, input.stocks, input.options)
      const change = changeRebuyTarget({
        selected, goal, editTarget, splits: current.buySplits, targets: input.options.buyTargets ?? [],
        plans: input.options.plans, at: Date.now(), uid: crypto.randomUUID(),
        defaultPrice: current.orders.find(o => o.id === selected.orderId)?.rebuyPriceCents,
      })
      if (change.put.length === 0 && !change.remove) return selected.targetId
      if (change.remove) await db.buyTargets.delete(change.remove)
      if (change.put.length) await db.buyTargets.bulkPut(change.put)
      await db.auditLogs.add(audit(selected.orderId, '目标买入价',
        `${centsToYuan(selected.priceCents)} × ${selected.baseRemainingQty}`,
        goal ? `${centsToYuan(goal.priceCents)} × ${goal.qty}` : '恢复默认目标', 'grid', 'order'))
      return goal ? change.put.at(-1)!.id : null
    })
    if (!Dexie.currentTransaction) await reloadRecords()
    return targetId
  }, [records, reloadRecords])

  const recordRebuy = useCallback(
    async (order: RebuyOrder, qty: number, priceCents: number, rewardQty: number, note?: string, target?: string | BuySplit, options?: BookingOptions, dateIso?: string, expandTarget = false) => {
      const splitKey = typeof target === 'string' ? target : target?.key
      const date = dateIso === undefined ? new Date().toLocaleDateString('sv-SE') : serialToIso(isoToSerial(dateIso))
      if (!date) throw new Error('回补日期不合法')
      const payload = { orderId: order.id, qty, priceCents, rewardQty, splitKey, ...(dateIso ? { date } : {}) }
      return saveBooking({ kind: 'buy', stockName: order.stockName, qty, priceCents, date }, payload, options, async()=>{
        // 编辑时扩大子单，与成交共用事务，任何校验失败都回滚计划。
        let expandedId: string | null = null
        if (expandTarget && typeof target === 'object' && target.targetId && qty - rewardQty > target.baseRemainingQty) {
          expandedId = await saveRebuyTarget(target, { priceCents, qty: qty - rewardQty }, true)
          if (!expandedId) throw new Error('未找到调整后的买回目标')
        }
        const {ledger:l}=await currentLedger()
        const fresh=l.orders.find((o)=>o.id===order.id)
        if(!fresh || fresh.strategyMode !== order.strategyMode) throw new Error('待买单已变化，请刷新后重试')
        checkRebuyDate(l, fresh, date)
        validateExecutionInput(qty,priceCents,rewardQty,fresh.remainingQty,Math.max(0,fresh.rewardQty-fresh.doneRewardQty))
        rewardBudget(l.groups)(fresh.groupKey,rewardQty,priceCents)
        const split = expandedId ? l.buySplits.find(b => b.targetId === expandedId)
          : typeof target === 'object' ? currentRebuyTarget(target, l.buySplits)
          : splitKey ? l.buySplits.find(b => b.orderId === fresh.id && b.key === splitKey) : undefined
        if (split && split.orderId !== fresh.id) throw new Error('所选档位与待买单不匹配')
        if(splitKey&&(!split||qty>split.qty||qty-rewardQty>split.baseRemainingQty||rewardQty>split.qty-split.baseRemainingQty))throw new Error('成交数量或奖励超过此档剩余额度，请核对后重试')
        if(qty-rewardQty>Math.max(0,fresh.baseQty-fresh.execQty+fresh.doneRewardQty))throw new Error('基础回补量不足，请核对奖励股数')
        // 指定回补日时（底仓做T子单）让 at 落在那天中午：虚拟批次的 buyDate 与统计来源都与所选日期一致。
        const execAt = dateIso ? new Date(`${date}T12:00:00`).getTime() : Date.now()
        if (!Number.isFinite(execAt)) throw new Error('回补日期不合法')
        const exec:RebuyExecution={id:`exec:${fresh.id}:${crypto.randomUUID()}`,orderId:fresh.id,sellExecId:fresh.sellExecId,stockId:fresh.stockId,stockName:fresh.stockName,qty,priceCents,rewardQty,groupKeyAtExecution:fresh.groupKey,at:execAt,note,...rebuyExecutionSource(split, qty - rewardQty)}
        await db.rebuyExecutions.add(exec)
        await db.auditLogs.add(audit(fresh.id,'记回补成交',`已回补 ${fresh.execQty}`,`已回补 ${fresh.execQty+qty}（${qty} 股 @ ${(priceCents/100).toFixed(2)}）`,'rebuy','order'))
      })
    },
    [saveBooking,currentLedger,saveRebuyTarget],
  )

  /**
   * V9.79：改一笔已落库的回补成交（底仓做T 子单填错价/量/日期时用）。
   * 只改这一条执行记录，不新增批次——虚拟批次 `lot:exec:<id>` 由派生层按新值重算。
   * 做T子单不允许买回日早于卖出日，普通历史交易保留原日期口径。
   * 但改了日期会影响回本链价位槽的归属（fail-closed，不猜先后），属于允许的后果。
   */
  const editRebuy = useCallback(
    async (id: string, patch: { qty: number; priceCents: number; dateIso: string }) => {
      const { qty: nextQty, priceCents: nextPrice, dateIso } = patch
      if (!Number.isSafeInteger(nextQty) || nextQty <= 0) throw new Error('回补股数必须是正整数')
      if (!Number.isSafeInteger(nextPrice) || nextPrice <= 0) throw new Error('回补价必须大于 0')
      const execAt = new Date(`${dateIso}T12:00:00`).getTime()
      if (!Number.isFinite(execAt)) throw new Error('回补日期不合法')
      await db.transaction('rw', LEDGER_TX_TABLES(), async () => {
        const exec = await db.rebuyExecutions.get(id)
        if (!exec) throw new Error('这笔回补成交不存在，请刷新后重试')
        if (nextQty < exec.rewardQty) throw new Error('回补总份数不能少于奖励股数')
        await assertConversionSourcesEditable([], [id])
        const lotId = `lot:exec:${id}`
        const records = await db.records.toArray()
        if (records.some((r) => r.soldLotId === lotId)) throw new Error('这笔回补已有后续卖出或软删除历史引用，请先撤销后续卖出再改')
        if ((await db.extraTargets.where('lotId').equals(lotId).toArray()).length > 0) throw new Error('这笔回补批次上还有手动拆档，请先删掉拆档再改价量')
        const receipts = await db.bookingReceipts.toArray()
        const receipt = receipts.find((r) => !r.voidedAt && r.executionIds.includes(id))
        if (receipt && (receipt.executionIds.length > 1 || receipt.recordRows.length > 0)) {
          throw new Error('这笔成交回执包含多个分配，请从明细 → 成交流水整笔核对后处理')
        }
        const { ledger: l } = await currentLedger()
        const order = l.orders.find((o) => o.id === exec.orderId)
        if (!order) throw new Error('来源待买单已变化，请刷新后重试')
        const others = (await db.rebuyExecutions.toArray()).filter((e) => e.orderId === exec.orderId && e.id !== id)
        const baseOthers = others.reduce((a, e) => a + e.qty - e.rewardQty, 0)
        const rewardOthers = others.reduce((a, e) => a + e.rewardQty, 0)
        if (nextQty - exec.rewardQty + baseOthers > order.baseQty) {
          throw new Error(`基础回补股数超过这笔待买的 ${order.baseQty} 股额度`)
        }
        if (exec.rewardQty + rewardOthers > order.rewardQty) throw new Error('奖励股数超过这笔待买可用的奖励额度')
        if (exec.rewardQty > 0) {
          const key = stripAccountPrefix(exec.groupKeyAtExecution)
          const group = l.groups.find((g) => g.groupKey === key)
          const ownSpend = exec.rewardQty * exec.priceCents
          const available = group ? group.grossProfitCents - (group.usedProfitCents - ownSpend) : 0
          if (!Number.isSafeInteger(available) || exec.rewardQty * nextPrice > available) {
            throw new Error('当前价位可用累计盈利不足以支付这笔奖励股，请调整成交价或奖励股数')
          }
        }
        checkRebuyDate(l, order, dateIso)
        const next: RebuyExecution = { ...exec, qty: nextQty, priceCents: nextPrice, at: execAt }
        if (nextQty !== exec.qty && exec.buyTargetId) {
          const active = l.buySplits.find(split => split.orderId === exec.orderId &&
            (split.targetId ?? 'default:' + split.orderId) === exec.buyTargetId)
          if (active && nextQty - exec.qty > active.baseRemainingQty) {
            throw new Error('修改后的股数超过本档剩余额度，请分档记成交')
          }
          delete next.stepTargetFilled
          Object.assign(next, rebuyExecutionSource(active, nextQty - exec.rewardQty, exec.qty - exec.rewardQty))
        }
        await db.rebuyExecutions.put(next)
        if (receipt) await db.bookingReceipts.put({ ...receipt, qty: nextQty, priceCents: nextPrice, date: dateIso, reviewedAt: undefined })
        const problem = validateFinancialTotals(await db.records.toArray(), await db.rebuyExecutions.toArray())
        if (problem) throw new Error(problem)
        const oldText = `${exec.qty} 股 @ ${(exec.priceCents / 100).toFixed(2)} · ${new Date(exec.at).toLocaleDateString('sv-SE')}`
        const newText = `${nextQty} 股 @ ${(nextPrice / 100).toFixed(2)} · ${dateIso}`
        await db.auditLogs.add(audit(exec.orderId, '修改回补成交', oldText, newText, 'rebuy', 'order'))
      })
      await reloadRecords()
    },
    [reloadRecords, currentLedger],
  )

  const removeRebuy = useCallback(
    async (id: string) => {
      await db.transaction('rw', LEDGER_TX_TABLES(), async () => {
        const exec = await db.rebuyExecutions.get(id)
        await assertConversionSourcesEditable([], [id])
        const children=(await db.records.toArray()).some((r)=>r.soldLotId===`lot:exec:${id}`)
        if(children)throw new Error('该回补批次已有卖出或软删除历史引用，不能撤销来源；请先核对后续卖出与历史')
        for (const t of await db.extraTargets.where('lotId').equals(`lot:exec:${id}`).toArray()) await db.extraTargets.delete(t.id)
        for (const p of await db.plans.toArray()) if (p.refId === `target:lot:exec:${id}`) await db.plans.delete(p.id)
        for (const receipt of await db.bookingReceipts.toArray()) if (receipt.executionIds.includes(id)) {
          if (receipt.executionIds.length > 1 || receipt.recordRows.length > 0) throw new Error('该成交回执包含多个分配，请从成交流水核对整笔后处理，不能只撤销其中一份')
          await db.bookingReceipts.put({ ...receipt, voidedAt: Date.now() })
        }
        await db.rebuyExecutions.delete(id)
        if (exec) {
          await db.auditLogs.add({
            entity: 'order',
            entityId: exec.orderId,
            field: '撤销回补成交',
            oldValue: `${exec.qty} 股 @ ${(exec.priceCents / 100).toFixed(2)}`,
            newValue: '已撤销',
            at: Date.now(),
            source: 'rebuy',
          })
        }
      })
      await reloadRecords()
    },
    [reloadRecords],
  )

  const setPlan = useCallback(
    async (kind: 'buy' | 'sell', refId: string, priceCents: number, qty: number) => {
      if (!Number.isInteger(priceCents) || priceCents <= 0) throw new Error('计划价不合法')
      if (!Number.isInteger(qty) || qty <= 0) throw new Error('计划量不合法')
      await db.plans.put({ id: `plan:${refId}`, kind, refId, priceCents, qty, at: Date.now() })
      setPlans(await db.plans.toArray())
    },
    [],
  )

  const clearPlan = useCallback(async (refId: string) => {
    await db.plans.delete(`plan:${refId}`)
    setPlans(await db.plans.toArray())
  }, [])

  const savePlans = async (kind: 'buy' | 'sell', entries: { key: string; priceCents: number; qty: number }[], clearRefs: string[] = []) => {
    if (entries.some(e => !Number.isSafeInteger(e.qty) || e.qty <= 0 || !Number.isSafeInteger(e.priceCents) || e.priceCents <= 0)) throw new Error('计划价量不合法')
    await db.transaction('rw', db.plans, db.auditLogs, async () => {
      for (const ref of clearRefs) {
        const previous = await db.plans.get(`plan:${ref}`)
        await db.plans.delete(`plan:${ref}`)
        if (previous) await db.auditLogs.add(audit(ref, '清除挂单计划', `${previous.priceCents}/${previous.qty}`, '', 'plan', 'order'))
      }
      for (const e of entries) {
        const previous = await db.plans.get(`plan:${e.key}`)
        await db.plans.put({ id: `plan:${e.key}`, kind, refId: e.key, priceCents: e.priceCents, qty: e.qty, at: Date.now() })
        await db.auditLogs.add(audit(e.key, '挂单计划', previous ? `${previous.priceCents}/${previous.qty}` : '', `${e.priceCents}/${e.qty}`, 'plan', 'order'))
      }
    })
    await reloadRecords()
  }

  const voidBooking = async (id: string) => {
    await db.transaction('rw', LEDGER_TX_TABLES(), async () => {
      const receipt = await db.bookingReceipts.get(id)
      if (!receipt || receipt.voidedAt) throw new Error('成交不存在或已撤销')
      await assertConversionSourcesEditable(receipt.recordRows, receipt.executionIds)
      const all = await db.records.toArray(), execs = await db.rebuyExecutions.toArray()
      const affected = all.filter(r => receipt.recordRows.includes(r.sourceRow))
      if (affected.some(r => !r.soldLotId && r.buyPriceCents !== null && (r.buyQtyRaw ?? 0) > 0 && (r.soldQty ?? 0) > 0)) throw new Error('这笔含历史同行买卖，请在原明细核对更正；不能只撤销一个方向并影响另一方向')
      for (const row of receipt.recordRows) {
        if (all.some(r => r.nextRoundOfRow === row && !r.deletedAt && !receipt.recordRows.includes(r.sourceRow))) throw new Error('这笔已有下一轮买入，请先核对并撤销后续成交')
        if (activeDependents(row, all, execs).some(r => !receipt.recordRows.includes(r.sourceRow)) || execs.some(e => e.sellExecId === `sell:${row}` && !receipt.executionIds.includes(e.id))) throw new Error('这笔已有后续卖出或回补，请先核对并撤销后续成交')
      }
      for (const execId of receipt.executionIds) {
        if (all.some(r => r.soldLotId === `lot:exec:${execId}`)) throw new Error('回补批次已有后续卖出或软删除历史引用，不能撤销来源')
      }
      const state = await currentLedger()
      if ((await db.extraTargets.toArray()).some(t=>t.strategy&&receipt.recordRows.some(row=>t.lotId===`lot:${row}` && !isOwnBaseTMarker(t,row)))) throw new Error('此买入来源仍有拆档策略，请先移除未成交策略并处理后续依赖')
      if (state.ledger.effectiveHedges.some(h => h.items.some(i => receipt.recordRows.includes(i.row)) && !receipt.recordRows.includes(h.sellRow))) throw new Error('本次库存仍被高位分配占用，请先核对关联卖出')
      for (const r of affected) await db.records.put({ ...r, deletedAt: Date.now() })
      for (const execId of receipt.executionIds) {
        await db.rebuyExecutions.delete(execId)
        for (const t of await db.extraTargets.where('lotId').equals(`lot:exec:${execId}`).toArray()) await db.extraTargets.delete(t.id)
        for (const plan of await db.plans.toArray()) if (plan.refId === `target:lot:exec:${execId}`) await db.plans.delete(plan.id)
      }
      await db.bookingReceipts.put({ ...receipt, voidedAt: Date.now(), reviewedAt: undefined })
      await db.auditLogs.add(audit(id, '撤销整笔成交', `${receipt.qty} 股；${receipt.recordRows.length + receipt.executionIds.length} 份分配`, '已撤销', 'booking', 'order'))
    })
    await reloadRecords()
  }

  const setSellGridMode = async (row: number, mode: SellFirstMode) => {
    await db.transaction('rw', LEDGER_TX_TABLES(), async () => {
      await assertConversionSourcesEditable([row])
      const input = await readLedgerInputs()
      const { records, stocks, options } = input
      const targets = options.extraTargets
      const rec = records.find(r=>r.sourceRow===row&&!r.deletedAt)
      if (!rec || rec.soldLotId) throw new Error('只支持先卖后买的行；来源批次的子卖出请在拆档时选择模式')
      const id=`grid-mode:${row}`
      const marker = targets.find(t => t.id === id)
      const prior = sellFirstMode(marker?.strategy) ?? 'repair'
      const l = buildLedger(records, stocks, options)
      const sell = l.sells.find(s => s.sourceRow === row && s.hedgedFromSellRow === undefined)
      if (!sell?.sellBeforeBuy || rec.rebuyPriceSource === 'repaid') throw new Error('只支持有买回计划的先卖后买记录')
      const hedge = sellModeHedge(l, sell, targets)
      const detach = mode === 'stepT' && hedge.linked
      if (mode === prior && !detach) return
      if (!isTMode(mode)) throw new Error('已选择做T，不能再切回回本链')
      if (marker?.strategy && isTMode(prior) && !detach) {
        // 独立做T之间切换保留原标记。仍绑定高位的旧单必须走下方解绑流程。
        const strategy = { ...marker.strategy }
        if (mode === 'stepT') strategy.variant = 'stepT'
        else delete strategy.variant
        await db.extraTargets.put({ ...marker, strategy })
      } else {
        const hedgeLot = mode === 'baseT' ? hedge.baseTLot : undefined
        if (mode === 'baseT' && hedge.linked && !hedgeLot) throw new Error('底仓做T需要完整关联一个批次。请重新打开明细选择「解绑转碎步T」。')
        const lotId = hedgeLot?.id ?? `lot:${row}`
        const order=l.orders.find(o=>o.sourceRow===row)
        const sellPrice=rec.targetPriceCents ?? sell?.priceCents ?? null
        if (sellPrice===null || !Number.isSafeInteger(sellPrice) || sellPrice<=0) throw new Error('缺少原卖出价，无法计算做T价差')
        const execs=await db.rebuyExecutions.where('sellExecId').equals(sell.id).toArray()
        const paired = (sell.ownLotCoverQty ?? 0) + execs.reduce((sum,e) => sum + e.qty - e.rewardQty, 0)
        if ((sell.actualRebuyQty ?? 0) > paired) throw new Error('这笔已有回本链的其他买入抵扣，不能单独切换。请保留回本链或先核对整链转换。')
        let rebuyPrice = order?.rebuyPriceCents ?? sell.rebuyPriceCents ?? null
        // 底仓兼容旧有的 P 列写入规则。碎步T沿用当前派生目标，只写模式标记。
        if (mode === 'baseT' && rec.earlyBuyPriceCents === null && paired < sell.qty) {
          const stock = stocks.find(item => item.name === rec.stockName)
          const interval = stock?.intervalCents ?? 0
          if (interval > 0 && sellPrice > interval) {
            rebuyPrice = sellPrice - interval
            await db.records.put({ ...rec, earlyBuyPriceCents: rebuyPrice, rebuyPriceSource: 'custom' })
            await db.auditLogs.add(audit(`record:${row}`, '回补价 P', '（空）', centsToYuan(rebuyPrice), 'grid'))
          }
        }
        if (rebuyPrice===null || !Number.isSafeInteger(rebuyPrice) || rebuyPrice<=0) throw new Error('缺少回补价，无法生成待买；请先填 P 列或设置该股间隔')
        const nextSellPrice=hedgeLot?.targetPriceCents ?? sellPrice
        // 模式档只做身份标记（qty 0）：买回后按原目标价恢复底仓，不写回本链。
        const nextMarker = baseTMarker(mode, row, sellPrice, rebuyPrice, Date.now(), lotId, nextSellPrice)
        if (detach && nextMarker.strategy) {
          const strategy = nextMarker.strategy
          const otherTargets = targets.filter(target => target.id !== id)
          const otherHedges = options.hedges.filter(link => link.sellRow !== row)
          const previous = marker?.strategy?.preservedHedges ?? []
          const preserved = preserveReassignedHedges(l.effectiveHedges, row, preservedHedges => {
            return buildLedger(records, stocks, { ...options, hedges: otherHedges,
              extraTargets: [...otherTargets, { ...nextMarker, strategy: { ...strategy, preservedHedges: [...previous, ...preservedHedges] } }],
            }).effectiveHedges
          })
          if (previous.length || preserved.length) strategy.preservedHedges = [...previous, ...preserved]
          if (isTMode(prior) && marker) await db.auditLogs.add(audit(id, '解除高位挂钩', marker.lotId, lotId, 'grid', 'order'))
        }
        await db.extraTargets.put(nextMarker)
        await db.hedges.where('sellRow').equals(row).delete()
        if (!hedgeLot) {
          for (const link of await db.chainLinks.toArray()) {
            if (link.anchorRow === row) {
              await db.chainLinks.delete(link.id)
              await db.auditLogs.add(audit(link.id, '移出回本链', `record:${row}`, '', 'chain', 'chain'))
            } else if (link.memberRows.includes(row)) {
              const rest = link.memberRows.filter((r) => r !== row)
              if (rest.length === 0 && link.closedAt === null) await db.chainLinks.delete(link.id)
              else await db.chainLinks.put({ ...link, memberRows: rest, at: Date.now() })
              await db.auditLogs.add(audit(link.id, '移出回本链', `record:${row}`, '', 'chain', 'chain'))
            }
          }
        }
      }
      if (mode !== prior) await db.auditLogs.add(audit(id,'先卖后买模式',GRID_MODE_LABEL[prior],GRID_MODE_LABEL[mode],'grid','order'))
    })
    await reloadRecords()
  }

  const saveGridLadder = async (input: LadderInput, commandId: string) => {
    await db.transaction('rw', LEDGER_TX_TABLES(), async () => {
      const prior = (await db.extraTargets.toArray()).filter(t => t.strategy?.groupId === commandId)
      if (prior.length) {
        if (prior[0].strategy?.inputSignature !== bookingPayload(input)) throw new Error('此保存编号已用于不同拆档，请重新打开')
        return
      }
      const { ledger: current } = await currentLedger()
      const targets = buildLadder(current, input, commandId, Date.now())
      if (input.targetIds) {
        if (new Set(input.targetIds).size !== input.targetIds.length) throw new Error('重复的待拆来源')
        for (const id of input.targetIds) {
          const currentTarget = current.targets.find(t => t.id === id)
          const original = await db.extraTargets.get(id.replace(/^target:/, ''))
          if (!currentTarget || !original?.strategy || !input.lotIds.includes(original.lotId)) throw new Error('原策略档已变化，请重新打开')
          await db.extraTargets.put({ ...original, qty: original.qty - currentTarget.qty })
        }
      }
      for (const t of targets) t.strategy!.inputSignature = bookingPayload(input)
      await db.extraTargets.bulkAdd(targets)
      await db.auditLogs.add(audit(`grid:${commandId}`, '连续拆档', '', `${targets.length}档 · ${input.mode} · ${targets.reduce((a,t)=>a+t.qty,0)}股`, 'grid', 'order'))
    })
    await reloadRecords()
  }

  const addExtraTarget = useCallback(
    async (lotId: string, priceCents: number, qty: number, selected?: SellTarget) => {
      if (!Number.isSafeInteger(priceCents) || priceCents <= 0) throw new Error('目标价不合法')
      if (!Number.isSafeInteger(qty) || qty <= 0 || !Number.isSafeInteger(qty * priceCents)) throw new Error('目标股数或金额不合法')
      await db.transaction('rw', LEDGER_TX_TABLES(), async () => {
        const { ledger } = await currentLedger()
        const lot = ledger.lots.find(l => l.id === lotId)
        if (!lot) throw new Error('可拆份额已变化，请重新选择份数')
        const free = availableSellSplit(lot, ledger.targets)
        if (selected) {
          const fresh = ledger.targets.find(t => t.id === selected.id && t.lotId === lotId)
          const original = await db.extraTargets.get(selected.id.replace(/^target:/, ''))
          if (!fresh || fresh.autoGenerated || !original || isRestoredBaseTTarget(selected.id) || fresh.priceCents !== selected.priceCents || fresh.qty !== selected.qty) {
            throw new Error('待卖目标已变化，请重新打开明细')
          }
          const changes = editSellTarget(original, fresh, { priceCents, qty }, free, 'et:' + lotId + ':' + crypto.randomUUID())
          await db.extraTargets.bulkPut(changes)
          const after = (await currentLedger()).ledger.targets
          const next = after.find(t => t.id === 'target:' + changes.at(-1)!.id)
          if (next?.qty !== qty || ledger.targets.some(t => t.lotId === lotId && !t.autoGenerated && t.id !== selected.id && after.find(a => a.id === t.id)?.qty !== t.qty)) {
            throw new Error('修改会影响历史成交或其他目标，请先核对拆单')
          }
          await db.auditLogs.add(audit('record:' + lot.sourceRow, '修改卖出目标', centsToYuan(fresh.priceCents) + ' × ' + fresh.qty, centsToYuan(priceCents) + ' × ' + qty, 'grid'))
          return
        }
        if (qty > free) throw new Error('可拆份额已变化，请重新选择份数')
        const at = Date.now()
        await db.extraTargets.add({ id: 'et:' + lotId + ':' + at, lotId, priceCents, qty, at })
        await db.auditLogs.add(audit('record:' + lot.sourceRow, '拆分卖出目标', '', centsToYuan(priceCents) + ' × ' + qty + ' 股', 'grid'))
      })
      await reloadRecords()
    },
    [currentLedger, reloadRecords],
  )

  const removeExtraTarget = useCallback(async (id: string) => {
    await db.transaction('rw', LEDGER_TX_TABLES(), async () => {
      if (isRestoredBaseTTarget(`target:${id}`)) throw new Error('这档待卖来自底仓做T转换，可改单和记成交')
      const target = await db.extraTargets.get(id)
      if (target?.strategy && (await db.records.toArray()).some(r => r.soldTargetId === `target:${id}`)) throw new Error('此策略档已有成交或撤销历史，保留来源不可删除；请只调整未占用份额')
      await db.extraTargets.delete(id)
      await db.auditLogs.add(audit(`target:${id}`, '删除拆档', id, '', 'grid', 'order'))
    })
    await reloadRecords()
  }, [reloadRecords])

  /** V9.50 卖单拆买：给一笔先卖后买拆出一档买入（总量超出欠量时由 ledger 截断并标异常） */
  const addBuyTarget = useCallback(async (sellRow: number, priceCents: number, qty: number) => {
    if (!Number.isInteger(priceCents) || priceCents <= 0) throw new Error('买入价不合法')
    if (!Number.isInteger(qty) || qty <= 0) throw new Error('买入股数不合法')
    await db.buyTargets.put({
      id: `buytarget:${sellRow}:${Date.now()}`,
      sellRow,
      priceCents,
      qty,
      at: Date.now(),
    })
    setBuyTargets(await db.buyTargets.toArray())
  }, [])

  const removeBuyTarget = useCallback(async (id: string) => {
    await db.buyTargets.delete(id)
    setBuyTargets(await db.buyTargets.toArray())
  }, [])

  const setHedgeLink = useCallback(
    async (sellRow: number, items: { row: number; qty: number }[]) => {
      for (const it of items) {
        if (!Number.isInteger(it.row) || !Number.isFinite(it.qty) || it.qty <= 0) {
          throw new Error('挂钩分配不合法（买入行号 / 股数）')
        }
      }
      await db.transaction('rw', [db.hedges, db.extraTargets, db.auditLogs, db.chainConversions], async () => {
        await assertConversionSourcesEditable([sellRow])
        if ((await db.extraTargets.toArray()).some(t=>t.strategy?.sellRow===sellRow)) throw new Error('此先卖单已启用做T，不能再改高位关联')
        // V9.33：旧值写上一次的分配（改挂也能回溯），新值写这次的分配
        const prev = await db.hedges.get(`hedge:${sellRow}`)
        const fmt = (list: { row: number; qty: number }[]) =>
          list.length ? list.map((i) => `第${i.row}行×${i.qty}`).join(' + ') : '不挂'
        await db.hedges.put({ id: `hedge:${sellRow}`, sellRow, items, at: Date.now() })
        await db.auditLogs.add(
          audit(`record:${sellRow}`, '挂钩分配', fmt(prev?.items ?? []), fmt(items), 'hedge'),
        )
      })
      setHedges(await db.hedges.toArray())
    },
    [],
  )

  const clearHedgeLink = useCallback(
    async (sellRow: number) => {
      await db.transaction('rw', LEDGER_TX_TABLES(), async () => {
        await assertConversionSourcesEditable([sellRow])
        if ((await db.extraTargets.toArray()).some(t=>t.strategy?.sellRow===sellRow)) throw new Error('此先卖单已启用做T，固定关联原高位批次，不能解除高位关联')
        const prev = (await currentLedger()).ledger.effectiveHedges.find((h) => h.sellRow === sellRow)
        // 空关联是明确的人工解除，避免重算时又自动挂回最高价批次。
        await db.hedges.put({ id: `hedge:${sellRow}`, sellRow, items: [], at: Date.now() })
        await db.auditLogs.add(
            audit(
              `record:${sellRow}`,
              '解除挂钩',
              (prev?.items ?? []).map((i) => `第${i.row}行×${i.qty}`).join(' + '),
              '',
              'hedge',
            ),
        )
      })
      setHedges(await db.hedges.toArray())
    },
    [currentLedger],
  )

  // V9.45：同价未卖完批次的合并关联。只写 merges 表，records 一分不动。
  const setLotMerge = useCallback(async (rows: number[]) => {
    const picked = [...new Set(rows.filter((r) => Number.isInteger(r) && r > 0))]
    await db.transaction('rw', [db.records, db.merges, db.auditLogs], async () => {
      const recs = (await db.records.bulkGet(picked)).filter(
        (r): r is RawRecord => Boolean(r && !r.deletedAt && r.buyPriceCents !== null),
      )
      const first = recs[0]
      if (!first) throw new Error('没有可合并的批次')
      const members = recs.filter(
        (r) => r.stockName === first.stockName && r.buyPriceCents === first.buyPriceCents,
      )
      if (members.length < 2) throw new Error('至少要两笔同股票、同买入价且未删除的批次')
      const memberRows = new Set(members.map((r) => r.sourceRow))
      // 一笔只能在一个组里：先把选中的行从旧组摘出来，剩下不足两笔的旧组顺手删掉
      for (const m of await db.merges.toArray()) {
        if (!m.rows.some((r) => memberRows.has(r))) continue
        const rest = m.rows.filter((r) => !memberRows.has(r))
        if (rest.length >= 2) await db.merges.put({ ...m, rows: rest })
        else await db.merges.delete(m.id)
      }
      const anchor = [...members].sort(
        (a, b) =>
          (a.buyDateSerial ?? Number.POSITIVE_INFINITY) - (b.buyDateSerial ?? Number.POSITIVE_INFINITY) ||
          a.sourceRow - b.sourceRow,
      )[0]
      const link: LotMergeLink = {
        id: `merge:${anchor.sourceRow}`,
        stockName: first.stockName,
        priceCents: first.buyPriceCents as number,
        rows: [...memberRows].sort((a, b) => a - b),
        at: Date.now(),
      }
      await db.merges.put(link)
      await db.auditLogs.add(
        audit(link.id, '合并同价买单', '', link.rows.map((r) => `record:${r}`).join(','), 'merge', 'merge'),
      )
    })
    setMerges(await db.merges.toArray())
  }, [])

  const clearLotMerge = useCallback(async (row: number) => {
    const hit = (await db.merges.toArray()).find((m) => m.rows.includes(row))
    if (!hit) return
    await db.transaction('rw', db.merges, db.auditLogs, async () => {
      await db.merges.delete(hit.id)
      await db.auditLogs.add(
        audit(hit.id, '解除合并', hit.rows.map((r) => `record:${r}`).join(','), '', 'merge', 'merge'),
      )
    })
    setMerges(await db.merges.toArray())
  }, [])

  // V9.46：回本链归属。只写 chainLinks 表，records 一分不动——盈亏仍每次重算、纯派生。
  const convertChainToBaseT = async (expected: Omit<ChainToBaseTConversion, 'at'>) => {
    await db.transaction('rw', LEDGER_TX_TABLES(), async () => {
      const input = await readLedgerInputs()
      const ledger = buildLedger(input.records, input.stocks, input.options)
      if (ledger.chainConversions.some(item => item.chainId === expected.chainId)) throw new Error('这条回本链已转为底仓做T')
      const preview = ledger.chainConversionPreviews.get(expected.chainId)
      if (!preview || 'reason' in preview) throw new Error(preview?.reason ?? '这条回本链已变化，请重新打开明细')
      if (JSON.stringify(preview.conversion) !== JSON.stringify(expected)) throw new Error('成交配对或恢复目标已变化，请重新核对预览')
      const conversion = { ...preview.conversion, at: Date.now() }
      const refreshed = buildLedger(input.records, input.stocks, { ...input.options, chainConversions: [...ledger.chainConversions, conversion] })
      const totals = ['buyQty', 'sellQty', 'buyAmountCents', 'sellAmountCents', 'profitCents', 'netQty'] as const
      if (totals.some(key => refreshed.totals[key] !== ledger.totals[key]) || refreshed.checks.some((check, index) => !check.ok && ledger.checks[index]?.ok)) {
        throw new Error('转换后的账务核对不一致，整条回本链保持原样')
      }
      await db.chainConversions.add(conversion)
      await db.auditLogs.add(audit(conversion.id, '回本链转底仓做T', conversion.chainId,
        `${conversion.pairs.length} 笔配对 · ${conversion.qty} 股 · 价差 ${conversion.profitCents} 分`, 'chain', 'chain'))
    })
    await reloadRecords()
  }

  const upsertChainLink = useCallback(
    async (anchorRow: number, memberRows: number[], closedAt: number | null) => {
      const anchor = await db.records.get(anchorRow)
      if (!anchor || anchor.deletedAt) throw new Error('锚点行不存在或已删除')
      const link: RepairChainLink = {
        id: `chainlink:${anchorRow}`,
        anchorRow,
        stockName: anchor.stockName,
        memberRows,
        closedAt,
        at: Date.now(),
      }
      await db.chainLinks.put(link)
      return link
    },
    [],
  )

  const setChainMembers = useCallback(
    async (anchorRow: number, memberRows: number[]) => {
      const picked = [...new Set(memberRows.filter((r) => Number.isInteger(r) && r > 0 && r !== anchorRow))].sort(
        (a, b) => a - b,
      )
      await db.transaction('rw', [db.records, db.chainLinks, db.auditLogs, db.chainConversions], async () => {
        await assertConversionSourcesEditable([anchorRow, ...picked])
        const prev = await db.chainLinks.get(`chainlink:${anchorRow}`)
        const all=await db.chainLinks.toArray()
        if(all.some((l)=>l.memberRows.includes(anchorRow)))throw new Error('链成员不能再作为另一条链的锚点')
        if(all.some((l)=>picked.includes(l.anchorRow) && l.memberRows.length>0))throw new Error('不能归入有后续交易的另一条链，请先解除其归属')
        // 一笔只归一条链：先把选中的行从别的链摘出来，空了且没结束的旧链顺手删掉
        for (const l of await db.chainLinks.toArray()) {
          if (l.anchorRow === anchorRow) continue
          if (!l.memberRows.some((r) => picked.includes(r))) continue
          const rest = l.memberRows.filter((r) => !picked.includes(r))
          if (rest.length > 0 || l.closedAt !== null) await db.chainLinks.put({ ...l, memberRows: rest })
          else await db.chainLinks.delete(l.id)
        }
        if (picked.length === 0 && (prev?.closedAt ?? null) === null) {
          await db.chainLinks.delete(`chainlink:${anchorRow}`)
        } else {
          await upsertChainLink(anchorRow, picked, prev?.closedAt ?? null)
        }
        const fmt = (rows: number[]) => (rows.length ? rows.map((r) => `record:${r}`).join(',') : '无')
        await db.auditLogs.add(
          audit(`chainlink:${anchorRow}`, '回本链归属', fmt(prev?.memberRows ?? []), fmt(picked), 'chain', 'chain'),
        )
      })
      setChainLinks(await db.chainLinks.toArray())
    },
    [upsertChainLink],
  )

  /** 把某一行请出所属链；请的是锚点 → 整条归属关系作废（成员各自回去 own 自己的账） */
  const removeFromChain = useCallback(
    async (row: number) => {
      const hit = (await db.chainLinks.toArray()).find((l) => l.anchorRow === row || l.memberRows.includes(row))
      if (!hit) return
      await db.transaction('rw', [db.chainLinks, db.auditLogs, db.chainConversions], async () => {
        await assertConversionSourcesEditable([row])
        if (hit.anchorRow === row) {
          await db.chainLinks.delete(hit.id)
        } else {
          const rest = hit.memberRows.filter((r) => r !== row)
          if (rest.length === 0 && hit.closedAt === null) await db.chainLinks.delete(hit.id)
          else await db.chainLinks.put({ ...hit, memberRows: rest, at: Date.now() })
        }
        await db.auditLogs.add(audit(hit.id, '移出回本链', `record:${row}`, '', 'chain', 'chain'))
      })
      setChainLinks(await db.chainLinks.toArray())
    },
    [],
  )

  const closeRepairChain = useCallback(
    async (anchorRow: number) => {
      await db.transaction('rw', [db.records, db.chainLinks, db.auditLogs, db.chainConversions], async () => {
        await assertConversionSourcesEditable([anchorRow])
        const prev = await db.chainLinks.get(`chainlink:${anchorRow}`)
        await upsertChainLink(anchorRow, prev?.memberRows ?? [], Date.now())
        await db.auditLogs.add(audit(`chainlink:${anchorRow}`, '结束回本链', '进行中', '已结束', 'chain', 'chain'))
      })
      setChainLinks(await db.chainLinks.toArray())
    },
    [upsertChainLink],
  )

  const reopenRepairChain = useCallback(
    async (anchorRow: number) => {
      await db.transaction('rw', [db.chainLinks, db.auditLogs, db.chainConversions], async () => {
        await assertConversionSourcesEditable([anchorRow])
        const prev = await db.chainLinks.get(`chainlink:${anchorRow}`)
        if (!prev) return
        if (prev.memberRows.length === 0) await db.chainLinks.delete(prev.id)
        else await db.chainLinks.put({ ...prev, closedAt: null, at: Date.now() })
        await db.auditLogs.add(audit(prev.id, '重开回本链', '已结束', '进行中', 'chain', 'chain'))
      })
      setChainLinks(await db.chainLinks.toArray())
    },
    [],
  )

  const setSystemFont = useCallback(async (v: boolean) => {
    await db.meta.put({ key: 'useSystemFont', value: v ? '1' : '0' })
    setSystemFontState(v)
    applySystemFont(v)
  }, [])

  const setUiSkin = useCallback(async (skin: UiSkin) => {
    await db.meta.put({ key: 'uiSkin', value: skin })
    setUiSkinState(skin)
  }, [])

  const updateStock = useCallback(async (s: StockConfig) => {
    await db.stocks.put(s)
    setStocks(normalizeStocks(await db.stocks.toArray()))
  }, [])

  const addStock = useCallback(async (s: StockConfig) => {
    const current = normalizeStocks(await db.stocks.toArray())
    await db.stocks.put({ ...s, order: current.length, enabled: s.enabled !== false })
    setStocks(normalizeStocks(await db.stocks.toArray()))
  }, [])

  const removeStock = useCallback(async (id: string) => {
    await db.stocks.delete(id)
    setStocks(normalizeStocks(await db.stocks.toArray()))
  }, [])

  const resetAll = useCallback(async () => {
    await db.transaction('rw', LEDGER_TX_TABLES(), () => Promise.all([
      requireSyncReview('本机已清空，请核对云端数据后再继续。'),
      db.records.clear(),
      db.batches.clear(),
      db.auditLogs.clear(),
      db.rebuyExecutions.clear(),
      db.plans.clear(),
      db.extraTargets.clear(),
      db.buyTargets.clear(),
      db.hedges.clear(),
      db.merges.clear(),
      db.chainLinks.clear(),
      db.chainConversions.clear(),
      db.bookingReceipts.clear(),
    ]))
    setRecords([])
    setBookingReceipts([])
    setBatches([])
    setAudits([])
    setExecutions([])
    setPlans([])
    setExtraTargets([])
    setHedges([])
    setMerges([])
    setChainLinks([])
    setChainConversions([])
    // V9.57：清库时把拆分买入也清掉（原来只清表、忘了清内存，行号复用时旧档会静默套上）
    setBuyTargets([])
    setBasename('—')
    setPreview(null)
  }, [])

  const exportBackup = useCallback(async () => JSON.stringify(await readLedgerSnapshot(), null, 2), [])

  const markBackupDelivered = useCallback(async () => {
    const stamp = Date.now()
    await db.meta.put({ key: 'lastBackupAt', value: String(stamp) })
    setLastBackupAt(stamp)
  }, [])

  const restoreBackup = useCallback(
    async (json: string) => {
      // V9.69：旧导出曾给 JSON 写 UTF-8 BOM，带 BOM 的文本 JSON.parse 会直接失败。
      const data = prepareBackup(JSON.parse(json.replace(/^\uFEFF/, '')))
      await db.transaction('rw', LEDGER_TX_TABLES(), async () => {
        await requireSyncReview('已从本地文件或快照恢复，请核对版本。')
        await writeSnapshot(db, data)
      })
      if (data.settings) setDeriveSellPriceState(data.settings.deriveSellPrice)
      setPreview(null)
      setStocks(await db.stocks.toArray())
      setBatches(await db.batches.toArray())
      await reloadRecords()
      setBasename('完整台账恢复')
    },
    [reloadRecords],
  )

  const value: AppContextValue = {
    ready,
    stocks,
    records,
    bookingReceipts,
    reviewBooking,
    voidBooking,
    savePlans,
    audits,
    executions,
    ledger,
    recordNo,
    deriveSellPrice,
    setDeriveSellPrice,
    preview,
    setPreview,
    batches,
    commitImport,
    rollbackBatch,
    editRecord,
    softDelete,
    restore,
    addManualRecord,
    reorderStocks,
    setStockEnabled,
    recordRebuy,
    recordLotSales,
    recordBuySuggestion,
    editRebuy,
    removeRebuy,
    setPlan,
    clearPlan,
    setHedgeLink,
    clearHedgeLink,
    setLotMerge,
    clearLotMerge,
    setChainMembers,
    removeFromChain,
    closeRepairChain,
    reopenRepairChain,
    addExtraTarget,
    saveGridLadder,
    setSellGridMode,
    convertChainToBaseT,
    removeExtraTarget,
    addBuyTarget,
    saveRebuyTarget,
    removeBuyTarget,
    plans,
    extraTargets,
    buyTargets,
    hedges,
    merges,
    chainLinks,
    historyOf,
    updateStock,
    addStock,
    removeStock,
    resetAll,
    exportBackup,
    markBackupDelivered,
    restoreBackup,
    basename,
    lastBackupAt,
    systemFont,
    uiSkin,
    dailySnapshots,
    readDailySnapshot,
    dailySnapshotError,
    reloadDailySnapshots,
    ordersSession,
    patchOrdersSession,
    previousClose,
    setSystemFont,
    setUiSkin,
  }

  return <AppContext.Provider value={value}>{children}</AppContext.Provider>
}

export function useApp(): AppContextValue {
  const ctx = useContext(AppContext)
  if (!ctx) throw new Error('useApp 必须在 AppProvider 内使用')
  return ctx
}
