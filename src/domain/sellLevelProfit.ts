import type { SellExecution } from './types'

/**
 * V9.104（用户口径）：明细抽屉的「当前价位累计盈利」改按**卖出价**归组，
 * 并把每一笔的盈利逐条列出来（买入价 × 数量 + 该笔盈利）。
 *
 * 与 `buildRewardProfit` 的区别：那份是「买入成本价」价位的可奖励额度池
 * （决定能再买几股），这份是「卖出价」价位的实际价差累计，只用于展示，
 * 不进账务、不进备份、不参与奖励预算。
 */
export interface SellLevelProfitItem {
  sellId: string
  sourceRow: number
  qty: number
  /** 该笔的买入成本价（回补批次取实际回补价）。 */
  buyPriceCents: number
  sellPriceCents: number
  /** 该笔实际盈利 =（卖出价 − 买入价）× 数量。 */
  profitCents: number
  soldAt: string | null
}

export interface SellLevelProfit {
  stockId: string
  sellPriceCents: number
  /** 逐笔盈利合计；只累计能算出盈利的笔。 */
  totalCents: number
  /** 按卖出日升序（无日期排最后，同日按行号）。 */
  items: SellLevelProfitItem[]
  /** 同股同卖出价里还算不出盈利的笔数（成本缺失等），不计入合计。 */
  pendingCount: number
}

export interface SellLevelProfitOptions {
  /** 排除不按普通价差记账的卖出（底仓做T / 单纯做T 有自己的口径与展示）。 */
  skip?: (sell: SellExecution) => boolean
}

const validPrice = (value: number | null | undefined): value is number =>
  value !== null && value !== undefined && Number.isSafeInteger(value) && value > 0

/** 该行自己的真实卖出（排除挂钩合成的暂记/了结卖出）。 */
export function ownRealSells(sells: readonly SellExecution[], sourceRow: number): SellExecution[] {
  return sells.filter((sell) => sell.sourceRow === sourceRow && sell.hedgedFromSellRow === undefined && validPrice(sell.priceCents))
}

/**
 * 这一行的卖出价：同价多笔时取数量最大的价位（同量取较低价，保证稳定）。
 * 部分卖出跨多个价位时，抽屉按主价位归组，避免把两个价位硬加成一个数。
 */
export function dominantSellPriceCents(sells: readonly SellExecution[], sourceRow: number): number | null {
  const sums = new Map<number, number>()
  for (const sell of ownRealSells(sells, sourceRow)) {
    if (!Number.isSafeInteger(sell.qty) || sell.qty <= 0) continue
    sums.set(sell.priceCents!, (sums.get(sell.priceCents!) ?? 0) + sell.qty)
  }
  let best: number | null = null
  let bestQty = 0
  for (const [priceCents, qty] of sums) {
    if (qty > bestQty || (qty === bestQty && best !== null && priceCents < best)) {
      best = priceCents
      bestQty = qty
    }
  }
  return best
}

/**
 * 取「同股票 + 同卖出价」的全部真实卖出，逐笔算价差。
 * 暂记/了结的合成卖出（hedgedFromSellRow）不重复计入——它们挂在高位批次上展示。
 */
export function buildSellLevelProfit(
  sells: readonly SellExecution[],
  stockId: string,
  sellPriceCents: number | null | undefined,
  options: SellLevelProfitOptions = {},
): SellLevelProfit | null {
  if (!validPrice(sellPriceCents)) return null
  const items: SellLevelProfitItem[] = []
  let pendingCount = 0
  for (const sell of sells) {
    if (sell.stockId !== stockId) continue
    if (sell.hedgedFromSellRow !== undefined) continue
    if (options.skip?.(sell)) continue
    if (sell.priceCents !== sellPriceCents) continue
    if (!Number.isSafeInteger(sell.qty) || sell.qty <= 0) continue
    if (sell.profitCents === null || !Number.isSafeInteger(sell.profitCents) || !validPrice(sell.costCents)) {
      pendingCount++
      continue
    }
    items.push({
      sellId: sell.id,
      sourceRow: sell.sourceRow,
      qty: sell.qty,
      buyPriceCents: sell.costCents,
      sellPriceCents,
      profitCents: sell.profitCents,
      soldAt: sell.soldAt,
    })
  }
  items.sort((a, b) => {
    if (a.soldAt !== b.soldAt) {
      if (a.soldAt === null) return 1
      if (b.soldAt === null) return -1
      return a.soldAt < b.soldAt ? -1 : 1
    }
    return a.sourceRow - b.sourceRow
  })
  const totalCents = items.reduce((sum, item) => sum + item.profitCents, 0)
  return { stockId, sellPriceCents, totalCents, items, pendingCount }
}
