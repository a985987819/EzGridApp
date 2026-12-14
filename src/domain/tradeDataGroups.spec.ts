import { describe, expect, it } from 'vitest'
import { buildTradeDataGroups } from './tradeDataGroups'
import type { SellExecution } from './types'

const sell = (over: Partial<SellExecution> & { id: string; sourceRow: number }): SellExecution => ({
  stockId: 'stock:T',
  stockName: 'T',
  qty: 500,
  priceCents: 700,
  costCents: 500,
  profitCents: 100000,
  soldAt: '2025-12-19',
  dateMissing: false,
  priceSource: 'target',
  rebuyStatus: 'repaid',
  sellBeforeBuy: false,
  groupKey: 'stock:T|500',
  costComplete: true,
  lotId: 'lot:2',
  targetId: 'target:2',
  ...over,
})

describe('tradeDataGroups（V9.105：成交数据一行一组）', () => {
  it('一条真实卖出 → 一组：买入价×数量｜卖价×数量｜累计盈利｜买入日-卖出日', () => {
    const groups = buildTradeDataGroups({
      sourceRow: 2,
      buyPriceCents: 500,
      buyQty: 500,
      buyDate: '2025-12-09',
      profitCents: 100000,
      sells: [sell({ id: 'sell:2', sourceRow: 2 })],
    })
    expect(groups).toEqual([{
      key: 'sell:2',
      buyPriceCents: 500,
      buyQty: 500,
      sellPriceCents: 700,
      sellQty: 500,
      profitCents: 100000,
      buyDate: '2025-12-09',
      sellDate: '2025-12-19',
    }])
  })

  it('多笔卖出按卖出日升序各占一行（无日期排最后）', () => {
    const groups = buildTradeDataGroups({
      sourceRow: 2,
      buyPriceCents: 500,
      buyQty: 800,
      buyDate: '2025-12-09',
      profitCents: null,
      sells: [
        sell({ id: 'sell:2', sourceRow: 2, soldAt: '2025-12-20', qty: 300, profitCents: 60000 }),
        sell({ id: 'sell:2b', sourceRow: 2, soldAt: '2025-12-15', qty: 200, profitCents: 40000 }),
        sell({ id: 'sell:2c', sourceRow: 2, soldAt: null, qty: 100, profitCents: null }),
        sell({ id: 'sell:9', sourceRow: 9, soldAt: '2025-12-01' }),
      ],
    })
    expect(groups.map((g) => g.key)).toEqual(['sell:2b', 'sell:2', 'sell:2c'])
    expect(groups.map((g) => g.sellQty)).toEqual([200, 300, 100])
    expect(groups[2].sellDate).toBeNull()
  })

  it('没卖过 → 只留一行买入，卖出与盈利为空', () => {
    const groups = buildTradeDataGroups({
      sourceRow: 4,
      buyPriceCents: 500,
      buyQty: 500,
      buyDate: '2025-12-09',
      profitCents: null,
      sells: [],
    })
    expect(groups).toEqual([{
      key: 'row:4',
      buyPriceCents: 500,
      buyQty: 500,
      sellPriceCents: null,
      sellQty: null,
      profitCents: null,
      buyDate: '2025-12-09',
      sellDate: null,
    }])
  })

  it('挂钩合成的卖出不单独成组；profitOf 可按成交另给盈利（做T口径）', () => {
    const groups = buildTradeDataGroups({
      sourceRow: 2,
      buyPriceCents: 500,
      buyQty: 500,
      buyDate: '2025-12-09',
      profitCents: null,
      sells: [
        sell({ id: 'sell:2', sourceRow: 2 }),
        sell({ id: 'sell:hedged:3:2', sourceRow: 2, hedgedFromSellRow: 3, qty: 100 }),
      ],
      profitOf: () => 12345,
    })
    expect(groups).toHaveLength(1)
    expect(groups[0].key).toBe('sell:2')
    expect(groups[0].profitCents).toBe(12345)
  })
})
