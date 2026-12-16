import type { ChainConversionSources } from './chain'
import { remainingSellTargets } from './sellTargets'
import type { ChainConversionPreview, ChainToBaseTConversion, ExtraTarget, HedgeLink, Lot, RawRecord, RebuyExecution, RepairChain, SellExecution, StockConfig } from './types'

type SellSlice = ChainToBaseTConversion['sellSlices'][number]
type BuySlice = ChainToBaseTConversion['buySlices'][number]

export const isPositiveInt = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value > 0
const sumQty = (items: readonly { qty: number }[]) => items.reduce((sum, item) => sum + item.qty, 0)

/** 优先按价格配对，同时给更早的买入保留足够的可配卖出。 */
export function pairConversionSlices(sales: readonly SellSlice[], buys: readonly BuySlice[]): ChainToBaseTConversion['pairs'] | null {
  const total = sumQty(sales)
  if (!isPositiveInt(total) || total !== sumQty(buys)) return null
  const byPriority = <T extends SellSlice | BuySlice>(slices: readonly T[]) => slices.map((slice, index) => ({ ...slice, index }))
    .sort((a, b) => b.priceCents - a.priceCents || a.date.localeCompare(b.date) || a.sourceRow - b.sourceRow || a.index - b.index)
  const dates = [...new Set([...sales, ...buys].map(slice => slice.date))].sort()
  const dateIndexes = new Map(dates.map((date, index) => [date, index]))
  const capacity = dates.map(() => 0)
  for (const sale of sales) capacity[dateIndexes.get(sale.date)!] += sale.qty
  for (const buy of buys) capacity[dateIndexes.get(buy.date)!] -= buy.qty
  for (let i = 1; i < capacity.length; i++) capacity[i] += capacity[i - 1]
  if (capacity.some(qty => qty < 0)) return null

  const pairs: ChainToBaseTConversion['pairs'] = []
  const orderedBuys = byPriority(buys)
  for (const sale of byPriority(sales)) {
    const from = dateIndexes.get(sale.date)!
    for (const buy of orderedBuys) {
      if (sale.qty === 0) break
      if (buy.qty === 0 || sale.date > buy.date) continue
      const to = dateIndexes.get(buy.date)!
      let qty = Math.min(sale.qty, buy.qty)
      // 把早卖份额留到晚买时，[卖出日, 买入日) 的可用余额会减少。
      for (let i = from; i < to && qty > 0; i++) qty = Math.min(qty, capacity[i])
      if (qty === 0) continue
      for (let i = from; i < to; i++) capacity[i] -= qty
      sale.qty -= qty
      buy.qty -= qty
      const profitCents = (sale.priceCents - buy.priceCents) * qty
      if (![sale.priceCents * qty, buy.priceCents * qty, profitCents].every(Number.isSafeInteger)) return null
      pairs.push({ sellIdx: sale.index, buyIdx: buy.index, qty, sellPriceCents: sale.priceCents, buyPriceCents: buy.priceCents, profitCents })
    }
    if (sale.qty > 0) return null
  }
  return pairs
}

export function buildChainConversionPreviews(
  chains: readonly RepairChain[], sources: ReadonlyMap<number, ChainConversionSources>,
  lots: ReadonlyMap<string, Lot>, records: ReadonlyMap<number, RawRecord>, stocks: ReadonlyMap<string, StockConfig>,
  sales: readonly SellExecution[], converted: readonly ChainToBaseTConversion[],
): ReadonlyMap<string, ChainConversionPreview> {
  const saleByRow = new Map(sales.filter(sale => sale.hedgedFromSellRow === undefined).map(sale => [sale.sourceRow, sale]))
  const deliveredByRoot = new Map<number, HedgeLink['items']>()
  for (const sale of sales) {
    if (sale.hedgedFromSellRow === undefined) continue
    const items = deliveredByRoot.get(sale.hedgedFromSellRow) ?? []
    const item = items.find(item => item.row === sale.sourceRow)
    if (item) item.qty += sale.qty
    else items.push({ row: sale.sourceRow, qty: sale.qty })
    deliveredByRoot.set(sale.hedgedFromSellRow, items)
  }
  const existing = new Set(converted.map(item => item.chainId))
  const preview = (chain: RepairChain): ChainConversionPreview => {
    const source = sources.get(chain.anchorRow)
    if (existing.has(chain.id) || chain.closedByUserAt !== null) return { reason: '这条回本链已结束或已转换' }
    if (!source || !source.sales.length || chain.unlinkedQty) return { reason: '原卖出尚未完整关联高位批次' }
    if (source.hasLaterSales || source.buys.some(buy => buy.sold)) return { reason: '链内买回份额已发生后续卖出' }
    const sellSlices: SellSlice[] = []
    const hedges = new Map<number, HedgeLink>()
    for (const accounting of source.sales) {
      const sale = accounting.hedgedFromSellRow === undefined ? accounting : saleByRow.get(accounting.hedgedFromSellRow)
      const high = accounting.lotId ? lots.get(accounting.lotId) : undefined
      if (!high || high.stockName !== chain.stockName || !sale || sale.stockName !== chain.stockName || !isPositiveInt(sale.priceCents) ||
        records.get(sale.sourceRow)?.targetPriceCents !== sale.priceCents || !sale.soldAt || !isPositiveInt(accounting.qty)) {
        return { reason: '原卖出缺实际价格、日期或高位来源' }
      }
      const record = records.get(high.sourceRow)
      const oldTarget = record && !record.soldQty ? record.targetPriceCents : null
      const interval = stocks.get(high.stockName)?.intervalCents
      const targetDerived = !isPositiveInt(oldTarget)
      const targetPriceCents = targetDerived && isPositiveInt(interval) ? high.buyPriceCents + interval : oldTarget
      if (!isPositiveInt(targetPriceCents)) return { reason: '缺原期待卖出价和可用于推导的股票间隔' }
      sellSlices.push({ sellId: sale.id, sourceRow: sale.sourceRow, qty: accounting.qty, priceCents: sale.priceCents,
        date: sale.soldAt, highLotId: high.id, targetPriceCents, targetDerived })
      if (accounting.hedgedFromSellRow !== undefined) hedges.set(sale.sourceRow, { id: `hedge:${sale.sourceRow}`, sellRow: sale.sourceRow, at: 0, items: deliveredByRoot.get(sale.sourceRow)! })
    }
    const qty = sumQty(sellSlices)
    if (qty !== chain.anchorQty) return { reason: '原卖出与可核对的高位份额不一致' }
    const buySlices: BuySlice[] = []
    for (const { lot, qty: assigned, sourceRow } of source.buys) {
      const reward = lot.id.startsWith('lot:exec:') ? 0 : records.get(sourceRow)?.profitRewardQty ?? 0
      const qty = Math.min(assigned, lot.qty - reward)
      if (qty === 0) continue
      if (lot.stockName !== chain.stockName || !isPositiveInt(qty) || !isPositiveInt(lot.buyPriceCents) || !lot.buyDate || lot.remainingQty < qty) {
        return { reason: '买回缺实际价格、日期或可用份额' }
      }
      buySlices.push({ lotId: lot.id, sourceRow, priceCents: lot.buyPriceCents, qty, date: lot.buyDate })
    }
    const bought = sumQty(buySlices)
    if (bought < qty) return { reason: `已确认买回 ${bought} 股，还差 ${qty - bought} 股。独立买入请核对回本链归属。` }
    if (bought > qty) return { reason: `卖出 ${qty} 股，链内买回 ${bought} 股。请先明确多出的 ${bought - qty} 股归属。` }
    const pairs = pairConversionSlices(sellSlices, buySlices)
    if (!pairs) return { reason: '无法按实际买卖日期和数量完整配对' }
    const profitCents = pairs.reduce((sum, pair) => sum + pair.profitCents, 0)
    if (!Number.isSafeInteger(profitCents)) return { reason: '累计做T价差超出可记账范围' }
    return { conversion: { id: `chain-base-t:${chain.anchorRow}`, chainId: chain.id, anchorRow: chain.anchorRow, stockName: chain.stockName,
      qty, profitCents, sellSlices, buySlices, pairs, hedges: [...hedges.values()] } }
  }
  return new Map(chains.map(chain => [chain.id, preview(chain)]))
}

export function conversionTargets(conversions: readonly ChainToBaseTConversion[]): ExtraTarget[] {
  return conversions.flatMap(conversion => conversion.pairs.map((pair, index) => ({
    id: `${conversion.id}:${index}`, lotId: conversion.buySlices[pair.buyIdx].lotId,
    priceCents: conversion.sellSlices[pair.sellIdx].targetPriceCents, qty: pair.qty, at: conversion.at,
  })))
}

export const isRestoredBaseTTarget = (id?: string) => id?.startsWith('target:chain-base-t:') === true

export function validateRestoredBaseTSales(conversions: readonly ChainToBaseTConversion[], records: readonly RawRecord[]): string | null {
  const targets = new Map(conversionTargets(conversions).map(target => [`target:${target.id}`, target]))
  const used = new Map<string, number>()
  for (const row of records) {
    const id = row.soldTargetId
    if (row.deletedAt || !id || !isRestoredBaseTTarget(id)) continue
    const target = targets.get(id)
    if (!target || target.lotId !== row.soldLotId) return `回本链转换：记录 ${row.sourceRow} 的待卖档缺失或来源不一致`
    const total = (used.get(id) ?? 0) + (row.soldQty ?? 0)
    if (total > target.qty) return `回本链转换：记录 ${row.sourceRow} 的成交超过恢复档剩余可卖量`
    used.set(id, total)
  }
  return null
}

export function indexChainConversions(conversions: readonly ChainToBaseTConversion[], records: readonly RawRecord[]) {
  const sellQty = new Map<string, number>()
  const hedgeQty = new Map<string, number>()
  const boughtQty = new Map<string, number>()
  const highTargets = new Map<string, number>()
  const hedges = new Map<number, HedgeLink>()
  const anchorRows = new Set<number>()
  const add = (map: Map<string, number>, key: string, qty: number) => map.set(key, (map.get(key) ?? 0) + qty)
  for (const conversion of conversions) {
    anchorRows.add(conversion.anchorRow)
    for (const slice of conversion.sellSlices) {
      add(sellQty, slice.sellId, slice.qty)
      add(hedgeQty, `${slice.sourceRow}:${slice.highLotId}`, slice.qty)
      highTargets.set(slice.highLotId, slice.targetPriceCents)
    }
    for (const slice of conversion.buySlices) add(boughtQty, slice.lotId, slice.qty)
    for (const link of conversion.hedges) hedges.set(link.sellRow, link)
  }
  const originalTargets = conversionTargets(conversions)
  const targetIds = new Set(originalTargets.map(target => `target:${target.id}`))
  const targets = remainingSellTargets(originalTargets, records.filter(record => record.soldTargetId && targetIds.has(record.soldTargetId)))
  const remainingByLot = new Map<string, number>()
  for (const target of targets) if (target.qty > 0) add(remainingByLot, target.lotId, target.qty)

  return { sellQty, hedgeQty, boughtQty, highTargets, hedges, anchorRows, targets, targetIds, remainingByLot }
}

export function excludeConvertedFromChains(
  converted: ReturnType<typeof indexChainConversions>, lots: readonly Lot[], sells: readonly SellExecution[],
  executions: readonly RebuyExecution[], records: ReadonlyMap<number, RawRecord>,
) {
  const hedgeLeft = new Map(converted.hedgeQty)
  return {
    lots: lots.flatMap(lot => {
      const used = converted.boughtQty.get(lot.id) ?? 0
      if (!used) return [lot]
      if (used >= lot.qty) return []
      const remainingQty = Math.max(0, lot.remainingQty - (converted.remainingByLot.get(lot.id) ?? 0))
      return [{ ...lot, qty: lot.qty - used, remainingQty, soldQty: Math.max(0, lot.qty - used - remainingQty) }]
    }),
    sells: sells.flatMap(sale => {
      const target = records.get(sale.sourceRow)?.soldTargetId
      if (target && converted.targetIds.has(target)) return []
      const hedgeKey = `${sale.hedgedFromSellRow}:${sale.lotId}`
      const used = sale.hedgedFromSellRow === undefined ? converted.sellQty.get(sale.id) ?? 0 : Math.min(sale.qty, hedgeLeft.get(hedgeKey) ?? 0)
      if (!used) return [sale]
      if (sale.hedgedFromSellRow !== undefined) hedgeLeft.set(hedgeKey, (hedgeLeft.get(hedgeKey) ?? 0) - used)
      if (used >= sale.qty) return []
      const qty = sale.qty - used
      const profitCents = sale.profitCents !== null && sale.priceCents !== null && sale.costCents !== null ? (sale.priceCents - sale.costCents) * qty : sale.profitCents
      const ownLotCoverQty = Math.max(0, (sale.ownLotCoverQty ?? 0) - (converted.boughtQty.get(`lot:${sale.sourceRow}`) ?? 0))
      return [{ ...sale, qty, profitCents, ownLotCoverQty }]
    }),
    executions: executions.flatMap(execution => {
      const used = converted.boughtQty.get(`lot:exec:${execution.id}`) ?? 0
      if (!used) return [execution]
      const qty = execution.qty - used
      return qty > execution.rewardQty ? [{ ...execution, qty }] : []
    }),
  }
}

export function conversionSourceRows(conversion: ChainToBaseTConversion): number[] {
  return [...new Set([conversion.anchorRow, ...conversion.sellSlices.flatMap(slice => [slice.sourceRow, Number(slice.highLotId.slice(4))]),
    ...conversion.buySlices.map(slice => slice.sourceRow), ...conversion.hedges.flatMap(link => link.items.map(item => item.row))])]
}

export function isConversionSource(conversions: readonly ChainToBaseTConversion[], rows: readonly number[], executionIds: readonly string[] = []): boolean {
  return conversions.some(conversion => conversionSourceRows(conversion).some(row => rows.includes(row)) ||
    conversion.buySlices.some(slice => slice.lotId.startsWith('lot:exec:') && executionIds.includes(slice.lotId.slice('lot:exec:'.length))))
}
