/**
 * 回本链浮亏（V9.110）：统计页「回本链浮亏」入口的纯派生。
 *
 * 用户口径：只看「先卖后买」当中与回本链相关的那部分浮亏，按每笔卖出显示。
 * 一条先卖后买的卖出单 = 一笔（以卖出价为准）；这笔卖出即便关联多笔高位成本，
 * 也只算一笔，不再按高位批次拆行。浮亏取这条链的原始亏损（≤0）。
 */
import type { Ledger, SellExecution } from './types'

export interface ChainLossRow {
  chainId: string
  stockName: string
  /** 先卖后买这笔卖出的源行号 */
  sourceRow: number
  soldAt: string | null
  sellPriceCents: number | null
  qty: number
  /** 关联高位成本（加权，分） */
  anchorCostCents: number
  /** 回本链原始亏损（≤0） */
  lossCents: number
  /** 距离回本（正数，已回本为 0） */
  gapCents: number
  /** 后续归属交易的已实现净盈利 */
  profitCents: number
  covered: number
  done: boolean
  /** 尚未找到高位成本的股数（>0 = 待关联，浮亏还不能算） */
  unlinkedQty: number
}

/**
 * 从账本取「先卖后买 · 回本链相关」的浮亏行。
 * 只认得清先卖后买身份的回本链（anchorRow 就是那笔先卖单的 sourceRow）；
 * 普通亏着清仓的回本链不属于这里。同一链上多笔先卖单各占一行。
 */
export function buildChainLossRows(
  ledger: Pick<Ledger, 'repairChains' | 'sells'>,
): ChainLossRow[] {
  const sellFirstRows = new Set<number>()
  const sellByRow = new Map<number, SellExecution>()
  for (const s of ledger.sells) {
    if (s.sellBeforeBuy && s.hedgedFromSellRow === undefined) sellFirstRows.add(s.sourceRow)
    sellByRow.set(s.sourceRow, s)
  }

  const rows: ChainLossRow[] = []
  for (const chain of ledger.repairChains) {
    const candidates = [...new Set([chain.anchorRow, ...chain.relatedSellRows])]
      .filter((row) => sellFirstRows.has(row) && sellByRow.has(row))
    for (const row of candidates) {
      const sell = sellByRow.get(row)!
      rows.push({
        chainId: chain.id,
        stockName: chain.stockName,
        sourceRow: row,
        soldAt: sell.soldAt,
        sellPriceCents: sell.priceCents,
        qty: sell.qty,
        anchorCostCents: chain.anchorCostCents,
        lossCents: chain.lossCents,
        gapCents: chain.gapCents,
        profitCents: chain.profitCents,
        covered: chain.covered,
        done: chain.done,
        unlinkedQty: chain.unlinkedQty ?? 0,
      })
    }
  }
  // 浮亏大的在前；同额按卖出日期（无日期排最后）、源行号。
  return rows.sort((a, b) => a.lossCents - b.lossCents || (b.soldAt ?? '').localeCompare(a.soldAt ?? '') || a.sourceRow - b.sourceRow)
}
