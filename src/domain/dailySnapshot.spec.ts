import { describe, expect, it } from 'vitest'
import {
  DAILY_SNAPSHOT_LIMIT,
  dailySnapshotBytes,
  describeDailySnapshotChange,
  diffDailySnapshots,
  hasDailySnapshotChange,
  pruneDailySnapshots,
  sameDailySnapshotContent,
  type DailySnapshot,
} from './dailySnapshot'
import type { LedgerSnapshot } from './ledgerSnapshot'
import type { RawRecord } from './types'

const rec = (sourceRow: number, buyPriceCents = 500): RawRecord => ({
  sourceRow,
  stockName: 'T',
  buyDateSerial: 46000,
  buyPriceCents,
  buyQtyRaw: 1000,
  qtyNeedsDerive: false,
  targetPriceCents: 700,
  targetNeedsDerive: false,
  soldQty: 0,
  sellDateSerial: null,
  earlyBuyPriceCents: null,
  rawProfitCents: null,
  importKey: `k${sourceRow}`,
})

const snap = (records: RawRecord[], changes: Partial<LedgerSnapshot> = {}): LedgerSnapshot => ({
  schemaVersion: 14,
  exportedAt: '2026-12-15T00:00:00.000Z',
  settings: { deriveSellPrice: false },
  stocks: [],
  records,
  batches: [],
  auditLogs: [],
  rebuyExecutions: [],
  plans: [],
  extraTargets: [],
  buyTargets: [],
  hedges: [],
  merges: [],
  chainLinks: [],
  ...changes,
})

describe('dailySnapshot（V9.108：每日快照）', () => {
  it('忽略 exportedAt 比较内容：只有导出时间不同就算相同', () => {
    expect(sameDailySnapshotContent(snap([rec(2)]), { ...snap([rec(2)]), exportedAt: 'x' })).toBe(true)
    expect(sameDailySnapshotContent(snap([rec(2)]), snap([rec(2, 600)]))).toBe(false)
  })

  it('按 sourceRow 识别新增 / 修改 / 删除', () => {
    const change = diffDailySnapshots(snap([rec(2), rec(3), rec(4)]), snap([rec(2), rec(3, 600), rec(5)]))
    expect(change).toEqual({ added: 1, modified: 1, deleted: 1, other: false })
    expect(hasDailySnapshotChange(change)).toBe(true)
  })

  it('无变化时 hasDailySnapshotChange=false，describe 说无变化', () => {
    const change = diffDailySnapshots(snap([rec(2)]), snap([rec(2)]))
    expect(change).toEqual({ added: 0, modified: 0, deleted: 0, other: false })
    expect(hasDailySnapshotChange(change)).toBe(false)
    expect(describeDailySnapshotChange(change)).toBe('无变化')
    expect(describeDailySnapshotChange(null)).toBe('首份快照')
  })

  it('records 以外的部分变化用 other 声明；首份快照返回 null', () => {
    const change = diffDailySnapshots(snap([rec(2)]), snap([rec(2)], { stocks: [{ id: 'stock:T', name: 'T', intervalCents: 200, priceLimitType: 'main_10' }] }))
    expect(change).toEqual({ added: 0, modified: 0, deleted: 0, other: true })
    expect(hasDailySnapshotChange(change)).toBe(true)
    expect(diffDailySnapshots(null, snap([rec(2)]))).toBeNull()
  })

  it('describeDailySnapshotChange 列出数字', () => {
    expect(describeDailySnapshotChange({ added: 2, modified: 1, deleted: 0, other: false })).toBe('新增 2 条 · 修改 1 条')
    expect(describeDailySnapshotChange({ added: 0, modified: 0, deleted: 0, other: true })).toBe('其它数据有变动')
  })

  it('pruneDailySnapshots 只留最近 DAILY_SNAPSHOT_LIMIT 份（日期倒序）', () => {
    const list: DailySnapshot[] = Array.from({ length: DAILY_SNAPSHOT_LIMIT + 5 }, (_, i) => ({
      date: new Date(Date.UTC(2026, 0, 1 + i)).toISOString().slice(0, 10),
      savedAt: i,
      recordCount: i,
      change: null,
      data: snap([]),
    }))
    const pruned = pruneDailySnapshots(list)
    expect(pruned).toHaveLength(DAILY_SNAPSHOT_LIMIT)
    expect(pruned[0].date > pruned[pruned.length - 1].date).toBe(true)
  })

  it('dailySnapshotBytes 给出正数', () => {
    expect(dailySnapshotBytes([{ date: '2026-12-15', savedAt: 0, recordCount: 0, change: null, data: snap([]) }])).toBeGreaterThan(0)
  })
})
