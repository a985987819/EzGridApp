import { describe, expect, it } from 'vitest'
import { buildLedger, type BuildOptions } from './ledger'
import { buildTradingStatistics } from './statistics'
import { isoToSerial } from './edit'
import { prepareBackup, validateBackup } from './backup'
import { CURRENT_BACKUP_SCHEMA_VERSION } from './backupSchemaPolicy'
import type { LedgerSnapshot } from './ledgerSnapshot'
import type { RawRecord, StockConfig } from './types'
import { pairConversionSlices } from './chainToBaseT'

const stock: StockConfig = { id: 'stock:T', name: 'T', intervalCents: 50, priceLimitType: 'main_10' }
const time = (day: number) => `2026-01-${String(day).padStart(2, '0')}`
const serial = (day: number) => isoToSerial(time(day))!
const buy = (sourceRow: number, price: number, qty: number, day: number, target = price + stock.intervalCents): RawRecord => ({
  sourceRow, stockName: stock.name, importKey: `test:${sourceRow}`, buyPriceCents: price, buyQtyRaw: qty,
  buyDateSerial: serial(day), soldQty: null, sellDateSerial: null, targetPriceCents: target, earlyBuyPriceCents: null,
  rawProfitCents: null, qtyNeedsDerive: false, targetNeedsDerive: false,
})
const sale = (sourceRow: number, price: number, qty: number, day: number, fields: Partial<RawRecord> = {}): RawRecord => ({
  ...buy(sourceRow, 1, 1, 1), buyPriceCents: null, buyQtyRaw: null, buyDateSerial: null,
  soldQty: qty, sellDateSerial: serial(day), targetPriceCents: price, ...fields,
})
const linked = (anchorRow: number, ...memberRows: number[]): BuildOptions => ({ chainLinks: [{
  id: `chainlink:${anchorRow}`, anchorRow, memberRows, stockName: stock.name, closedAt: null, at: 0,
}] })

function plan(records: RawRecord[], options: BuildOptions = {}, anchorRow = 1) {
  const before = buildLedger(records, [stock], options)
  const result = before.chainConversionPreviews.get(`chain:${anchorRow}`)
  if (!result || 'reason' in result) throw new Error(JSON.stringify(result) ?? '没有可转换的回本链')
  const conversion = { ...result.conversion, at: 42 }
  const applied = { ...options, chainConversions: [conversion] }
  const after = buildLedger(records, [stock], applied)
  expect(after.repairChains.some(chain => chain.anchorRow === anchorRow)).toBe(false)
  expect(after.checks.filter(check => !check.ok)).toEqual(before.checks.filter(check => !check.ok))
  for (const key of ['buyQty', 'buyAmountCents', 'sellQty', 'sellAmountCents', 'sellCount', 'profitCents', 'netQty'] as const) expect(after.totals[key], key).toBe(before.totals[key])
  return { before, after, conversion, applied }
}

describe('回本链转底仓做T', () => {
  it('11买500 → 9卖500 → 跨日8买500，按独立P档来源买齐，价差归卖出日', () => {
    const records = [{ ...buy(1, 1100, 500, 2), soldQty: 500, targetPriceCents: 900, sellDateSerial: serial(5), earlyBuyPriceCents: 800 }, buy(2, 800, 500, 8)]
    const { after, conversion } = plan(records)
    expect(conversion).toMatchObject({ qty: 500, profitCents: 50_000, pairs: [{ qty: 500, sellPriceCents: 900, buyPriceCents: 800 }] })
    expect(after.targets).toMatchObject([{ qty: 500, priceCents: 1150, lotId: 'lot:2', strategyMode: 'baseT' }])
    expect(after.orders).toEqual([])
    expect(buildTradingStatistics(after, records).events).toMatchObject([{ kind: 'baseT', date: time(5), profitCents: 50_000 }])
    expect(after.groups.every(group => group.grossProfitCents <= 0)).toBe(true)
  })

  it('例二按价格配对 9↔7、8↔6，恢复原 E 列目标，同一买回份额只使用一次', () => {
    const records = [buy(1, 1100, 1000, 1, 1250), sale(2, 900, 500, 3, { soldLotId: 'lot:1' }), sale(3, 800, 500, 4, { soldLotId: 'lot:1' }),
      buy(4, 600, 500, 8), buy(5, 700, 500, 9)]
    const { conversion, after } = plan(records, linked(1, 4, 5))
    expect(conversion.pairs.map(p => [p.sellPriceCents, p.buyPriceCents, p.qty])).toEqual([[900, 700, 500], [800, 600, 500]])
    expect(conversion.profitCents).toBe(200_000)
    expect(after.targets.every(target => target.priceCents === 1250)).toBe(true)
  })

  it('例三分两次买回 1100 股，原有 200 股一起按底仓目标可卖', () => {
    const records = [buy(1, 1500, 1300, 1, 1600), sale(2, 1300, 1100, 5, { soldLotId: 'lot:1', earlyBuyPriceCents: 1200 }),
      buy(3, 1200, 600, 6), buy(4, 900, 500, 8)]
    const { after, conversion, applied } = plan(records, linked(1, 3, 4))
    expect(conversion.pairs.map(p => [p.buyPriceCents, p.qty, p.profitCents])).toEqual([[1200, 600, 60_000], [900, 500, 200_000]])
    expect(after.targets.map(t => [t.lotId, t.priceCents, t.qty])).toEqual([['lot:1', 1600, 200], ['lot:3', 1600, 600], ['lot:4', 1600, 500]])
    const restored = after.targets.find(t => t.lotId === 'lot:4')!
    const later = buildLedger([...records, sale(5, 1600, 300, 9, { soldLotId: restored.lotId, soldTargetId: restored.id })], [stock], applied)
    expect(later.targets.find(t => t.id === restored.id)?.qty).toBe(200)
    expect(later.sells.find(s => s.sourceRow === 5)?.profitCents).toBe(210_000)
    expect(later.repairChains).toEqual([])
    expect(later.checks.every(check => check.ok)).toBe(true)
  })

  it('跨日交错在可全量配对的前提下按价格优先，保证早买的份额有卖出可配', () => {
    const records = [buy(1, 1100, 1000, 1), sale(2, 800, 500, 3, { soldLotId: 'lot:1' }), sale(3, 900, 500, 5, { soldLotId: 'lot:1' }),
      buy(4, 700, 200, 4), buy(5, 750, 300, 6), buy(6, 600, 500, 7)]
    const { conversion } = plan(records, linked(1, 4, 5, 6))
    expect(conversion.pairs.map(p => [p.sellPriceCents, p.buyPriceCents, p.qty])).toEqual([[900, 750, 300], [900, 600, 200], [800, 700, 200], [800, 600, 300]])
    const slice = conversion.sellSlices[0]
    expect(pairConversionSlices([{ ...slice, date: time(7), qty: 200 }], [conversion.buySlices[0]])).toBeNull()
  })

  it('同行先卖后买 500/600，回补 500 承接高位目标，额外买入 100 保留原价', () => {
    const records = [buy(1, 1100, 500, 1, 1250), sale(2, 900, 500, 3, { buyPriceCents: 800, buyQtyRaw: 600, buyDateSerial: serial(4), earlyBuyPriceCents: 800 })]
    const { conversion, after } = plan(records, {}, 2)
    expect(conversion.buySlices).toMatchObject([{ sourceRow: 2, lotId: 'lot:2', qty: 500 }])
    expect(conversion.hedges).toMatchObject([{ sellRow: 2, items: [{ row: 1, qty: 500 }] }])
    expect(after.targets.find(t => t.strategyMode === 'baseT')).toMatchObject({ lotId: 'lot:2', priceCents: 1250, qty: 500 })
    expect(after.targets.find(t => t.strategyMode !== 'baseT')).toMatchObject({ lotId: 'lot:2', qty: 100 })
  })

  it('一笔裸卖分属两个高位成本，实际买回一次，按各自原目标恢复两档', () => {
    const records = [buy(1, 1100, 300, 1, 1300), buy(2, 1050, 200, 1, 1200),
      sale(3, 900, 500, 5, { buyPriceCents: 800, buyQtyRaw: 500, buyDateSerial: serial(6) })]
    const { after, conversion } = plan(records, {}, 3)
    expect(conversion.pairs).toHaveLength(2)
    expect(conversion.hedges[0].items).toEqual([{ row: 1, qty: 300 }, { row: 2, qty: 200 }])
    expect(after.targets.map(target => [target.lotId, target.priceCents, target.qty])).toEqual([['lot:3', 1300, 300], ['lot:3', 1200, 200]])
    expect(buildTradingStatistics(after, records).events.reduce((qty, event) => qty + event.qty, 0)).toBe(500)
  })

  it('先卖后分档实买，奖励股留库存，负价差照实，JSON 和快照往返', () => {
    const records = [buy(1, 1100, 500, 1), sale(2, 900, 500, 3, { earlyBuyPriceCents: 800 })]
    const executions = [
      { id: 'small', sellExecId: 'sell:2', orderId: 'rb:sell:2', stockId: stock.id, stockName: stock.name, qty: 200, priceCents: 910, rewardQty: 0, groupKeyAtExecution: 'stock:T|800', at: new Date(`${time(3)}T12:00`).getTime() },
      { id: 'large', sellExecId: 'sell:2', orderId: 'rb:sell:2', stockId: stock.id, stockName: stock.name, qty: 400, priceCents: 800, rewardQty: 100, groupKeyAtExecution: 'stock:T|800', at: new Date(`${time(6)}T12:00`).getTime() },
    ]
    const { conversion, after } = plan(records, { executions }, 2)
    expect(conversion.pairs.map(p => [p.buyPriceCents, p.qty, p.profitCents])).toEqual([[910, 200, -2000], [800, 300, 30_000]])
    expect(after.targets.filter(t => t.strategyMode !== 'baseT')).toMatchObject([{ qty: 100, priceCents: 850 }])
    const snapshot: LedgerSnapshot = { schemaVersion: CURRENT_BACKUP_SCHEMA_VERSION, exportedAt: '2026-01-07T00:00:00Z', settings: { deriveSellPrice: false },
      records, stocks: [stock], chainConversions: [conversion], rebuyExecutions: executions, batches: [], auditLogs: [], plans: [],
      extraTargets: [], buyTargets: [], hedges: [], merges: [], chainLinks: [], bookingReceipts: [] }
    expect(prepareBackup(JSON.parse(JSON.stringify(snapshot)))).toEqual(snapshot)
    const { chainConversions, ...old } = snapshot
    expect(prepareBackup({ ...old, schemaVersion: 14 }).chainConversions).toEqual([])
    expect(validateBackup(old)).toContain('chainConversions')
    expect(validateBackup({ ...snapshot, chainConversions: [{ ...chainConversions![0], qty: 501 }] })).toContain('股数或价差不一致')
    expect(validateBackup({ ...snapshot, rebuyExecutions: executions.slice(0, 1) })).toContain('回补成交来源')
  })

  it.each([[300, 0, '还差 200 股'], [600, 0, '多出的 100 股'], [500, 100, '已发生后续卖出']])('禁止不完整、归属超量和已再卖的链（买 %i、再卖 %i）', (qty, sold, reason) => {
    const records = [buy(1, 1100, 500, 1), sale(2, 900, 500, 3, { soldLotId: 'lot:1' }), buy(3, 800, qty, 4)]
    if (sold) records.push(sale(4, 800, sold, 6, { soldLotId: 'lot:3' }))
    expect(buildLedger(records, [stock], linked(1, 3)).chainConversionPreviews.get('chain:1')).toMatchObject({ reason: expect.stringContaining(reason) })
  })
})
