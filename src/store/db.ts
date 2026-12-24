import Dexie, { type Table } from 'dexie'
import type { BookingReceipt } from '../domain/booking'
import type { StoredDailySnapshot } from '../domain/dailySnapshot'
import type {
  AuditLog,
  ChainToBaseTConversion,
  ExtraBuyTarget,
  ExtraTarget,
  HedgeLink,
  LotMergeLink,
  RawRecord,
  RebuyExecution,
  RepairChainLink,
  StockConfig,
  TradePlan,
} from '../domain/types'

export interface MetaRow {
  key: string
  value: string
}

export interface ImportBatch {
  id: string
  fileName: string
  sheetName: string
  importedAt: number
  recordCount: number
  addedCount: number
  /** 按行身份匹配更新的本地行数（v9.20 决策 C） */
  updatedCount?: number
}

export class GridTradingDB extends Dexie {
  stocks!: Table<StockConfig, string>
  records!: Table<RawRecord, number>
  meta!: Table<MetaRow, string>
  batches!: Table<ImportBatch, string>
  auditLogs!: Table<AuditLog, number>
  rebuyExecutions!: Table<RebuyExecution, string>
  plans!: Table<TradePlan, string>
  extraTargets!: Table<ExtraTarget, string>
  buyTargets!: Table<ExtraBuyTarget, string>
  hedges!: Table<HedgeLink, string>
  merges!: Table<LotMergeLink, string>
  chainLinks!: Table<RepairChainLink, string>
  bookingReceipts!: Table<BookingReceipt, string>
  dailySnapshots!: Table<StoredDailySnapshot, string>
  chainConversions!: Table<ChainToBaseTConversion, string>

  constructor(name = 'grid-trading') {
    super(name)
    this.version(1).stores({
      stocks: 'id, name',
      records: 'sourceRow, importKey, stockName',
      meta: 'key',
      batches: 'id, importedAt',
    })
    // V2：加编辑审计表（P10）。老库自动升级，不需要手工迁移。
    this.version(2).stores({
      auditLogs: '++id, entity, entityId, at',
    })
    // V5：回补成交（S6/S8 的「记成交」）
    this.version(3).stores({
      rebuyExecutions: 'id, orderId, sellExecId, at',
    })
    // V6：计划价 + 批次拆多目标
    this.version(4).stores({
      plans: 'id, refId, kind',
      extraTargets: 'id, lotId',
    })
    // V7：账户维度
    this.version(5).stores({
      accounts: 'id, name',
    })
    // V9.26：先卖后买挂钩（裸卖 → 高位批次的分配，活跃与否纯派生）
    this.version(6).stores({
      hedges: 'id, sellRow',
    })
    // V9.32：删掉账户功能，只按一个账户做（accounts 表整表丢弃，老数据不用迁移）
    this.version(7).stores({
      accounts: null,
    })
    // V9.45：同价未卖完批次的合并关联（只影响挂单提醒的合并显示，不改 records）
    this.version(8).stores({
      merges: 'id, stockName',
    })
    // V9.46：回本链归属（锚点行 + 后续归属的真实买入行 + 用户结束时间），盈亏仍纯派生
    this.version(9).stores({
      chainLinks: 'id, anchorRow, stockName',
    })
    // V9.50：卖单拆多笔买入（先卖后买分批回补），只影响挂单提醒/记成交取价，账务仍走 orders
    this.version(10).stores({
      buyTargets: 'id, sellRow',
    })
    this.version(11).stores({ bookingReceipts: 'id, &externalRef, stockName, at' })
    // V9.108：每日快照（只存本地，不进 JSON/Excel 备份 schema），主键是上海日期
    this.version(12).stores({ dailySnapshots: 'date' })
    this.version(13).stores({ chainConversions: 'id, &chainId' })
    // v14 只增加本地快照增量格式。旧全量行保留原样，按日期懒读取。
    this.version(14).stores({ dailySnapshots: 'date' })
  }
}

// 已启用的副本独立保存，原 grid-trading 不改名、不升级、不借给其他账本。
export const REPLICA_KEY = 'ezgrid.activeReplica.v1'
export function selectedReplica(): string {
  try {
    const key = localStorage.getItem(REPLICA_KEY)
    return key && /^grid-trading:cloud:[a-f0-9-]{36}:[a-f0-9-]{36}$/.test(key) ? key : 'grid-trading'
  } catch { return 'grid-trading' }
}
export const db = new GridTradingDB(selectedReplica())
export const inCloudReplica = db.name !== 'grid-trading'
