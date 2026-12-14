import type { SellExecution } from './types'

/**
 * V9.105（用户口径）：明细抽屉的「成交数据」不再用两列 8 格的键值对，
 * 改成「买入价×买入数量｜卖出价格×卖出数量｜累计盈利｜买入日期-卖出日期」
 * 的逐组成交行（每组一行）。
 *
 * 一组 = 该行自己的一条真实卖出（同股同行的逐笔卖出各成一行）；没卖过
 * 就只留一行买入信息（卖出与盈利留空）。纯展示，不改账务、不进备份。
 */
export interface TradeDataGroup {
  key: string
  buyPriceCents: number | null
  buyQty: number | null
  sellPriceCents: number | null
  sellQty: number | null
  profitCents: number | null
  buyDate: string | null
  sellDate: string | null
}

export interface TradeDataGroupInput {
  sourceRow: number
  buyPriceCents: number | null
  buyQty: number | null
  buyDate: string | null
  /** 行级盈利（无卖出明细时的兜底，沿用抽屉原来的口径）。 */
  profitCents: number | null
  /** 该行自己的真实卖出（含挂钩合成卖出时由调用方先过滤）。 */
  sells: readonly SellExecution[]
  /** 可按成交另给盈利（单纯做T / 底仓做T 有自己的口径）；省略取 sell.profitCents。 */
  profitOf?: (sell: SellExecution) => number | null
}

const bySellDate = (a: SellExecution, b: SellExecution): number => {
  if (a.soldAt === b.soldAt) return a.sourceRow - b.sourceRow
  if (a.soldAt === null) return 1
  if (b.soldAt === null) return -1
  return a.soldAt < b.soldAt ? -1 : 1
}

export function buildTradeDataGroups(input: TradeDataGroupInput): TradeDataGroup[] {
  const sells = input.sells
    .filter((s) => s.sourceRow === input.sourceRow && s.hedgedFromSellRow === undefined)
    .filter((s) => Number.isSafeInteger(s.qty) && s.qty > 0)
    .slice()
    .sort(bySellDate)

  if (sells.length === 0) {
    return [{
      key: `row:${input.sourceRow}`,
      buyPriceCents: input.buyPriceCents,
      buyQty: input.buyQty,
      sellPriceCents: null,
      sellQty: null,
      profitCents: input.profitCents,
      buyDate: input.buyDate,
      sellDate: null,
    }]
  }

  return sells.map((sell) => ({
    key: sell.id,
    buyPriceCents: input.buyPriceCents,
    buyQty: sell.qty,
    sellPriceCents: sell.priceCents,
    sellQty: sell.qty,
    profitCents: input.profitOf ? input.profitOf(sell) : sell.profitCents,
    buyDate: input.buyDate,
    sellDate: sell.soldAt,
  }))
}
