import { describe, expect, it } from 'vitest'
import type { RawRecord, SellExecution } from './types'
import { resolveTradeDisplayProfit, sumTradeDisplayProfit } from './tradeDisplayProfit'
import type { TradeRow } from './tradeState'

const rec = (sourceRow: number): RawRecord => ({
  sourceRow,
  stockName: 'T',
  buyDateSerial: 46000,
  buyPriceCents: 500,
  buyQtyRaw: 1000,
  qtyNeedsDerive: false,
  targetPriceCents: 1000,
  targetNeedsDerive: false,
  soldQty: 1000,
  sellDateSerial: 46010,
  earlyBuyPriceCents: 600,
  rawProfitCents: -12345,
  importKey: `row:${sourceRow}`,
})

const sell = (patch: Partial<SellExecution> = {}): SellExecution => ({
  id: 'sell:100',
  sourceRow: 100,
  stockId: 'stock:T',
  stockName: 'T',
  qty: 1000,
  priceCents: 1000,
  costCents: 500,
  profitCents: 500_000,
  soldAt: '2026-01-10',
  dateMissing: false,
  priceSource: 'target',
  rebuyStatus: 'repaid',
  sellBeforeBuy: false,
  groupKey: 'stock:T|500',
  costComplete: true,
  lotId: 'lot:100',
  targetId: null,
  ...patch,
})

const row = (s: SellExecution | null, sourceRow = s?.sourceRow ?? 100): TradeRow => ({
  rec: rec(sourceRow),
  lot: null,
  sell: s,
})

describe('明细展示盈利口径', () => {
  it('普通卖出沿用原始记录，并保留原始值供导出核对', () => {
    const result = resolveTradeDisplayProfit(row(sell()))
    expect(result).toMatchObject({
      profitCents: 500_000,
      rawProfitCents: 500_000,
      basis: 'raw',
      label: '实现盈利',
      overridesRow: false,
    })
  })

  it('底仓做T只按已确认买回的份额展示做T盈利', () => {
    const result = resolveTradeDisplayProfit(row(sell({
      id: 'sell:110',
      sourceRow: 110,
      strategyMode: 'baseT',
      profitCents: -999,
      actualRebuyFills: [
        { sourceLotId: 'lot:exec:a', qty: 400, priceCents: 500, date: '2026-01-11' },
        { sourceLotId: 'lot:exec:b', qty: 600, priceCents: 600, date: '2026-01-12' },
      ],
    }), 110))
    expect(result).toMatchObject({
      profitCents: 440_000,
      rawProfitCents: -999,
      basis: 'baseT',
      label: '底仓做T盈利',
      overridesRow: true,
    })
  })

  it('单纯做T按每笔实际买回价计算，不沿用原 sell.profitCents', () => {
    const result = resolveTradeDisplayProfit(row(sell({
      id: 'sell:120',
      sourceRow: 120,
      sellBeforeBuy: true,
      simpleT: true,
      profitCents: -300_000,
      actualRebuyFills: [
        { sourceLotId: 'lot:120', qty: 400, priceCents: 500, date: '2026-01-11' },
        { sourceLotId: 'lot:exec:a', qty: 600, priceCents: 600, date: '2026-01-12' },
      ],
    }), 120))
    expect(result).toMatchObject({
      profitCents: 440_000,
      rawProfitCents: -300_000,
      basis: 'simpleT',
      label: '单纯做T盈利',
      overridesRow: true,
    })
  })

  it('回本链转入底仓做T时优先展示已经配对的转换价差', () => {
    const result = resolveTradeDisplayProfit(row(sell({
      id: 'sell:130',
      sourceRow: 130,
      strategyMode: 'baseT',
      profitCents: -400_000,
    }), 130), { convertedProfitCents: 125_000 })
    expect(result).toMatchObject({
      profitCents: 125_000,
      rawProfitCents: -400_000,
      basis: 'converted',
      label: '回本链转入价差',
      overridesRow: true,
    })
  })

  it('当前可见行合计按统一口径逐行相加，不以原始字段代替', () => {
    const normal = row(sell(), 100)
    const baseT = row(sell({
      id: 'sell:110',
      sourceRow: 110,
      strategyMode: 'baseT',
      profitCents: -999,
      actualRebuyFills: [{ sourceLotId: 'lot:exec:a', qty: 200, priceCents: 500, date: '2026-01-11' }],
    }), 110)
    expect(sumTradeDisplayProfit([normal, baseT])).toBe(500_000 + 100_000)
    expect(sumTradeDisplayProfit([normal], () => 12_345)).toBe(12_345)
  })
})
