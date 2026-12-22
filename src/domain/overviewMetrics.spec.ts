import { describe, expect, it } from 'vitest'
import { marketYearSellCount } from './overviewMetrics'
import type { BookingReceipt } from './booking'
import type { SellExecution } from './types'

function sell(over: Partial<SellExecution> & { sourceRow: number }): SellExecution {
  return {
    id: `sell:${over.sourceRow}`,
    stockId: 'stock:T',
    stockName: 'T',
    qty: 100,
    priceCents: 700,
    costCents: 600,
    profitCents: 10000,
    soldAt: '2027-01-01',
    dateMissing: false,
    priceSource: 'target',
    rebuyStatus: 'repaid',
    sellBeforeBuy: false,
    groupKey: null,
    costComplete: true,
    lotId: null,
    targetId: null,
    ...over,
  } as SellExecution
}

describe('概览年度卖出统计', () => {
  it('按上海市场日期跨年，并按成交回执合并同一真实卖出的多行', () => {
    const receipt: BookingReceipt = {
      id: 'op-sell',
      payload: '{}',
      kind: 'sell',
      stockName: 'T',
      qty: 200,
      priceCents: 700,
      date: '2027-01-01',
      at: 1,
      recordRows: [1, 2],
      executionIds: [],
    }
    const sells = [
      sell({ sourceRow: 1, qty: 100 }),
      sell({ sourceRow: 2, qty: 100 }),
      sell({ sourceRow: 3, soldAt: '2026-12-31' }),
      sell({ sourceRow: 4, hedgedFromSellRow: 1, stockName: 'T' }),
    ]
    // UTC 仍是 2026-12-31，上海市场已经进入 2027 年。
    expect(marketYearSellCount(sells, [receipt], 'T', new Date('2026-12-31T16:30:00Z'))).toBe(1)
  })
})
