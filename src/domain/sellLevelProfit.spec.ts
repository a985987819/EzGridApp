import { describe, expect, it } from 'vitest'
import { buildLedger } from './ledger'
import { buildSellLevelProfit, dominantSellPriceCents, ownRealSells } from './sellLevelProfit'
import type { RawRecord, StockConfig } from './types'

const stock: StockConfig = { id: 'stock:T', name: 'T', intervalCents: 200, priceLimitType: 'main_10' }

/** 普通行：5 买 7 卖，卖出日 2025-12-11（serial 46010） */
const rec = (sourceRow: number, buyPriceCents: number, soldQty: number, sellPriceCents: number, sellDateSerial = 46010): RawRecord => ({
  sourceRow,
  stockName: 'T',
  buyDateSerial: 46000,
  buyPriceCents,
  buyQtyRaw: 1000,
  qtyNeedsDerive: false,
  targetPriceCents: sellPriceCents,
  targetNeedsDerive: false,
  soldQty,
  sellDateSerial,
  earlyBuyPriceCents: null,
  rawProfitCents: null,
  importKey: `k${sourceRow}`,
})

describe('sellLevelProfit（V9.103：抽屉按卖出价累计 + 逐笔明细）', () => {
  it('同股同卖出价合并：逐笔给买入价、数量与该笔价差，合计等于各笔之和', () => {
    const ledger = buildLedger([rec(2, 500, 500, 700), rec(3, 600, 400, 700)], [stock])
    const detail = buildSellLevelProfit(ledger.sells, stock.id, 700)
    expect(detail).not.toBeNull()
    expect(detail!.sellPriceCents).toBe(700)
    expect(detail!.items.map((i) => [i.sourceRow, i.buyPriceCents, i.qty, i.profitCents])).toEqual([
      [2, 500, 500, 100000],
      [3, 600, 400, 40000],
    ])
    expect(detail!.totalCents).toBe(140000)
    expect(detail!.pendingCount).toBe(0)
  })

  it('不同卖出价不混算：只累计该卖出价的笔', () => {
    const ledger = buildLedger([rec(2, 500, 500, 700), rec(3, 600, 400, 800)], [stock])
    const detail = buildSellLevelProfit(ledger.sells, stock.id, 700)
    expect(detail!.items.map((i) => i.sourceRow)).toEqual([2])
    expect(detail!.totalCents).toBe(100000)
  })

  it('按卖出日升序、无日期排最后', () => {
    const ledger = buildLedger([rec(2, 500, 300, 700, 46020), rec(3, 600, 200, 700, 46010)], [stock])
    const detail = buildSellLevelProfit(ledger.sells, stock.id, 700)
    expect(detail!.items.map((i) => i.sourceRow)).toEqual([3, 2])
  })

  it('还算不出价差的笔（先卖后买未回补）只进 pendingCount，不计入合计', () => {
    // 卖出日 46010 早于买入日 46020 → 先卖后买，profitCents 为 null
    const ledger = buildLedger([rec(2, 500, 500, 700), { ...rec(3, 600, 400, 700), buyDateSerial: 46020 }], [stock])
    const detail = buildSellLevelProfit(ledger.sells, stock.id, 700)
    expect(detail!.items.map((i) => i.sourceRow)).toEqual([2])
    expect(detail!.totalCents).toBe(100000)
    expect(detail!.pendingCount).toBe(1)
  })

  it('找不到该卖出价的笔时仍返回结构；非法卖出价返回 null', () => {
    const ledger = buildLedger([rec(2, 500, 500, 700)], [stock])
    expect(buildSellLevelProfit(ledger.sells, stock.id, 900)!.items).toEqual([])
    expect(buildSellLevelProfit(ledger.sells, stock.id, null)).toBeNull()
    expect(buildSellLevelProfit(ledger.sells, stock.id, 0)).toBeNull()
  })

  it('skip 可排除底仓做T / 单纯做T 等自己另有口径的卖出', () => {
    const ledger = buildLedger([rec(2, 500, 500, 700), rec(3, 600, 400, 700)], [stock])
    const detail = buildSellLevelProfit(ledger.sells, stock.id, 700, { skip: (sell) => sell.sourceRow === 3 })
    expect(detail!.items.map((i) => i.sourceRow)).toEqual([2])
    expect(detail!.totalCents).toBe(100000)
  })

  it('ownRealSells 排除挂钩合成的暂记/了结卖出', () => {
    const ledger = buildLedger([rec(2, 500, 500, 700)], [stock])
    expect(ownRealSells(ledger.sells, 2).map((s) => s.id)).toEqual(['sell:2'])
    expect(ownRealSells(ledger.sells, 99)).toEqual([])
  })

  it('dominantSellPriceCents 取量最大的卖出价，同量取较低价', () => {
    const ledger = buildLedger([rec(2, 500, 900, 700)], [stock])
    expect(dominantSellPriceCents(ledger.sells, 2)).toBe(700)
    expect(dominantSellPriceCents(ledger.sells, 99)).toBeNull()
  })
})
