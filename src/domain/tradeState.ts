import { baseTRowSummary, isTMode } from './gridStrategy'
import type { Lot, RawRecord, SellExecution } from './types'

export interface TradeRow {
  rec: RawRecord
  lot: Lot | null
  sell: SellExecution | null
}

export function isSoldOut(r: TradeRow): boolean {
  return r.lot ? r.lot.soldQty > 0 && r.lot.remainingQty === 0 : r.sell !== null
}

interface CompletionContext {
  /** 独立卖出记录不产生新买入批次，按来源批次累计成交判断。 */
  sourceLot?: Lot
  /** 已转为底仓做T的实际配对份额。 */
  convertedQty?: number
}

/** 明细完成状态统一用于标记、淡化和隐藏。卖出行买齐与整链回本是两个层级。 */
export function isDone(row: TradeRow, { sourceLot, convertedQty }: CompletionContext = {}): boolean {
  const { rec, sell, lot } = row
  if (rec.deletedAt) return false
  if (sell && sell.qty > 0) {
    if (convertedQty === sell.qty) return true
    if (isTMode(sell.strategyMode)) {
      const { boughtQty, remainingQty } = baseTRowSummary(sell)
      return boughtQty === sell.qty && remainingQty === 0
    }
    // actualRebuyQty 已含同行买入、回补成交和真实覆盖，不能再累加原行买入量。
    if (sell.sellBeforeBuy || (sell.ownLotCoverQty ?? 0) > 0) {
      return sell.actualRebuyQty === sell.qty || (lot?.qty === sell.qty && rec.soldQty === sell.qty)
    }
  }
  // 下一轮待买计划与整链是否回本都不改变本轮成交。超卖时 remainingQty 也会归零，必须直接比股数。
  if (rec.soldLotId && (!sell || sourceLot?.id !== rec.soldLotId)) return false
  const batch = rec.soldLotId ? sourceLot : lot
  return !!batch && batch.qty > 0 && batch.soldQty === batch.qty
}
