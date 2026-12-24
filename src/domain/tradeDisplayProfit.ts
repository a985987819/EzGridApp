import { baseTRowSummary, GRID_MODE_LABEL, isTMode } from './gridStrategy'
import { simpleTProfitCents } from './simpleT'
import type { TradeRow } from './tradeState'

export type TradeProfitBasis = 'raw' | 'simpleT' | 'baseT' | 'stepT' | 'converted'

export interface TradeDisplayProfit {
  /** 页面展示、排序和当前可见行合计统一使用的盈利。 */
  profitCents: number | null
  /** 原始卖出记录里的盈利，只用于导出留痕和核对。 */
  rawProfitCents: number | null
  basis: TradeProfitBasis
  label: string
  hint: string
  /** 非 raw 口径时，行卡片需要用它覆盖原始 sell.profitCents。 */
  overridesRow: boolean
}

export interface TradeDisplayProfitOptions {
  /** 回本链转入底仓做T时，这一行已配对价差的合计。 */
  convertedProfitCents?: number | null
}

/**
 * 明细页唯一的展示盈利口径。
 *
 * 回本链转换、底仓做T和单纯做T有自己的实际价差；其余行沿用原始卖出盈利。
 * 这里只读派生数据，不反写 sell.profitCents，也不改变账本合计。
 */
export function resolveTradeDisplayProfit(
  row: TradeRow,
  options: TradeDisplayProfitOptions = {},
): TradeDisplayProfit {
  const rawProfitCents = row.sell?.profitCents ?? null
  if (options.convertedProfitCents !== undefined) {
    return {
      profitCents: options.convertedProfitCents,
      rawProfitCents,
      basis: 'converted',
      label: '回本链转入价差',
      hint: '按转换时的实际买卖配对计算，不再套用原回本链记录盈利。',
      overridesRow: true,
    }
  }
  if (row.sell && isTMode(row.sell.strategyMode)) {
    return {
      profitCents: baseTRowSummary(row.sell).profitCents,
      rawProfitCents,
      basis: row.sell.strategyMode,
      label: GRID_MODE_LABEL[row.sell.strategyMode] + '盈利',
      hint: '按已经确认买回的份额计算；尚未买回的部分不计入。',
      overridesRow: true,
    }
  }
  if (row.sell?.simpleT === true) {
    return {
      profitCents: simpleTProfitCents(row.sell),
      rawProfitCents,
      basis: 'simpleT',
      label: '单纯做T盈利',
      hint: '按每一笔实际买入价与卖出价的价差计算。',
      overridesRow: true,
    }
  }
  if (!row.sell) {
    return {
      profitCents: null,
      rawProfitCents: null,
      basis: 'raw',
      label: '实现盈利',
      hint: '这一行还没有卖出记录。',
      overridesRow: false,
    }
  }
  return {
    profitCents: rawProfitCents,
    rawProfitCents,
    basis: 'raw',
    label: '实现盈利',
    hint: row.sell.hedgedHold
      ? row.sell.rebuyStatus === 'pending'
        ? '这笔卖出正挂在回本链中，买回后再结算实现盈利。'
        : '这笔卖出已回补，按原始卖出记录展示。'
      : '按该行卖出记录计算。',
    overridesRow: false,
  }
}

export function sumTradeDisplayProfit(
  rows: readonly TradeRow[],
  convertedProfitOf: (row: TradeRow) => number | null | undefined = () => undefined,
): number {
  return rows.reduce(
    (sum, row) => sum + (resolveTradeDisplayProfit(row, {
      convertedProfitCents: convertedProfitOf(row),
    }).profitCents ?? 0),
    0,
  )
}
