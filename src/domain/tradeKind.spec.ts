import { describe, expect, it } from 'vitest'
import { resolveTradeKind, sellCountsByLot, sellOrdinalsByRow } from './tradeKind'
import type { SellExecution } from './types'

function sell(over: Partial<SellExecution> & { sourceRow: number; lotId: string | null }): SellExecution {
  return {
    id: `sell:${over.sourceRow}`,
    stockId: 'stock:x',
    stockName: 'X',
    qty: 100,
    priceCents: 700,
    costCents: 600,
    profitCents: 10000,
    soldAt: '2026-01-01',
    dateMissing: false,
    priceSource: 'target',
    rebuyStatus: 'repaid',
    sellBeforeBuy: false,
    groupKey: null,
    costComplete: true,
    targetId: null,
    ...over,
  } as SellExecution
}

describe('resolveTradeKind 互斥优先级', () => {
  const base = { isBaseT: false, isSimpleT: false, isChain: false, sellFirst: false, holding: true }

  it('底仓做T 最高优先', () => {
    expect(resolveTradeKind({ ...base, isBaseT: true, isChain: true, sellFirst: true })).toBe('baseT')
  })
  it('单纯做T 次之，压过回本链/先卖后买', () => {
    expect(resolveTradeKind({ ...base, isSimpleT: true, isChain: true, sellFirst: true })).toBe('simpleT')
  })
  it('回本链压过先卖后买', () => {
    expect(resolveTradeKind({ ...base, isChain: true, sellFirst: true })).toBe('chain')
  })
  it('先卖后买压过常规', () => {
    expect(resolveTradeKind({ ...base, sellFirst: true })).toBe('sellFirst')
  })
  it('都没有就是常规', () => {
    expect(resolveTradeKind(base)).toBe('normal')
  })
})

describe('sellCountsByLot', () => {
  it('按批次累计真实卖出，排除挂钩合成卖出', () => {
    const sells = [
      sell({ sourceRow: 1, lotId: 'lot:1' }),
      sell({ sourceRow: 2, lotId: 'lot:1' }),
      // 挂钩暂记：不算真实卖出
      sell({ sourceRow: 3, lotId: 'lot:1', hedgedFromSellRow: 9 }),
      // 先卖后买无批次：不计
      sell({ sourceRow: 4, lotId: null }),
    ]
    const m = sellCountsByLot(sells)
    expect(m.get('lot:1')).toBe(2)
    expect(m.has('lot:2')).toBe(false)
  })
})

describe('sellOrdinalsByRow', () => {
  it('同批次按日期排序给出第几次卖出，跨批次互不影响', () => {
    const sells = [
      sell({ sourceRow: 12, lotId: 'lot:1', soldAt: '2026-03-10' }),
      sell({ sourceRow: 11, lotId: 'lot:1', soldAt: '2026-02-01' }),
      sell({ sourceRow: 21, lotId: 'lot:2', soldAt: '2026-01-05' }),
    ]
    const m = sellOrdinalsByRow(sells)
    expect(m.get(11)).toEqual({ n: 1, total: 2 })
    expect(m.get(12)).toEqual({ n: 2, total: 2 })
    expect(m.get(21)).toEqual({ n: 1, total: 1 })
  })

  it('空日期的卖出排最前（按行号兜底稳定）', () => {
    const sells = [
      sell({ sourceRow: 30, lotId: 'lot:1', soldAt: '2026-05-01' }),
      sell({ sourceRow: 31, lotId: 'lot:1', soldAt: null, dateMissing: true }),
    ]
    const m = sellOrdinalsByRow(sells)
    expect(m.get(31)!.n).toBe(1)
    expect(m.get(30)!.n).toBe(2)
  })
})
