import { baseTRowSummary } from './gridStrategy'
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
  /** 该行作为回本链锚点或成员时的整链进度。 */
  chainDone?: boolean
  /** 已转为底仓做T的实际配对份额。 */
  convertedQty?: number
}

/** 明细完成状态统一用于标记、淡化和隐藏。卖出行买齐与整链回本是两个层级。 */
export function isDone(row: TradeRow, { chainDone, convertedQty }: CompletionContext = {}): boolean {
  const { rec, sell } = row
  if (rec.deletedAt) return false
  if (sell && sell.qty > 0) {
    if (convertedQty === sell.qty) return true
    if (sell.strategyMode === 'baseT') {
      const { boughtQty, remainingQty } = baseTRowSummary(sell)
      return boughtQty === sell.qty && remainingQty === 0
    }
    // actualRebuyQty 已含同行买入、回补成交和真实覆盖，不能再累加原行买入量。
    if (sell.sellBeforeBuy || (sell.ownLotCoverQty ?? 0) > 0) return sell.actualRebuyQty === sell.qty
    if (sell.rebuyStatus === 'pending') return false
  }
  // 子卖出单独保留回补状态，普通父批次卖光即完成本轮。
  return chainDone ?? isSoldOut(row)
}
