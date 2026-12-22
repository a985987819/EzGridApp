import { saleFacts, type BookingReceipt } from './booking'
import { marketIsoDate } from './prevClose'
import type { SellExecution } from './types'

/** 当前股票按上海市场年份统计真实卖出笔数；同一成交回执的多行只算一笔。 */
export function marketYearSellCount(
  sells: readonly SellExecution[],
  receipts: readonly BookingReceipt[],
  stockName: string,
  now: Date = new Date(),
): number {
  const year = marketIsoDate(now).slice(0, 4)
  return saleFacts(sells, receipts).filter(
    (sell) => sell.stockName === stockName && (sell.soldAt ?? '').startsWith(year),
  ).length
}
