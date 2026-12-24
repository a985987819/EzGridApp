import type { BookingReceipt } from './booking'
import { isSellFirst } from './sellFirst'
import { isTMode } from './gridStrategy'
import type { DayBucket, Ledger, MonthlyBucket, RawRecord } from './types'

export interface StatisticsEvent {
  id: string
  /** sale = 正常盈利卖出；rebuy = 先卖后买全部回补；baseT = 底仓做T的已实现价差 */
  kind: 'sale' | 'rebuy' | 'baseT' | 'stepT'
  stockName: string
  sourceRows: number[]
  date: string | null
  originalSoldAt: string | null
  qty: number
  sellPriceCents: number
  buyPriceCents: number
  sellAmountCents: number
  buyAmountCents: number
  profitCents: number
}

export interface TradingStatistics {
  events: StatisticsEvent[]
  daily: DayBucket[]
  monthly: MonthlyBucket[]
  pendingRebuyCount: number
  unpricedCount: number
  /** 告警对应的来源行，供页面定位到具体明细；同一来源只保留一次。 */
  pendingRebuyRows: number[]
  unpricedRows: number[]
}

/** 网格表现视图：正收益卖出 + 全部回补后的实际价差；不回写总账、回本链或奖励池。 */
export function buildTradingStatistics(
  ledger: Pick<Ledger, 'sells' | 'lots'> & Partial<Pick<Ledger, 'chainConversions'>>,
  records: readonly RawRecord[],
  receipts: readonly BookingReceipt[] = [],
): TradingStatistics {
  const recordByRow = new Map(records.filter(r => !r.deletedAt).map(r => [r.sourceRow, r]))
  const lotById = new Map(ledger.lots.map(l => [l.id, l]))
  const realSells = ledger.sells.filter(s => s.hedgedFromSellRow === undefined && recordByRow.has(s.sourceRow))
  const sellByRow = new Map(realSells.map(s => [s.sourceRow, s]))
  const receiptByRow = new Map<number, string>()
  for (const receipt of receipts) {
    if (receipt.kind !== 'sell' || receipt.voidedAt) continue
    const parts = receipt.recordRows.flatMap(row => sellByRow.has(row) ? [sellByRow.get(row)!] : [])
    if (parts.length && parts.every(s => s.soldAt === parts[0].soldAt && s.priceCents === parts[0].priceCents && s.stockName === parts[0].stockName)) {
      for (const part of parts) receiptByRow.set(part.sourceRow, receipt.id)
    }
  }
  const grouped = new Map<string, StatisticsEvent>()
  const convertedSales = new Map<string, number>()
  const convertedBuys = new Map<string, number>()
  for (const conversion of ledger.chainConversions ?? []) {
    for (const buy of conversion.buySlices) convertedBuys.set(buy.lotId, (convertedBuys.get(buy.lotId) ?? 0) + buy.qty)
    conversion.pairs.forEach((pair, index) => {
      const sale = conversion.sellSlices[pair.sellIdx]
      const buy = conversion.buySlices[pair.buyIdx]
      convertedSales.set(sale.sellId, (convertedSales.get(sale.sellId) ?? 0) + pair.qty)
      const id = `${conversion.id}:${index}`
      grouped.set(id, { id, kind: 'baseT', stockName: conversion.stockName, sourceRows: [...new Set([sale.sourceRow, buy.sourceRow])],
        date: sale.date, originalSoldAt: sale.date, qty: pair.qty, sellPriceCents: sale.priceCents, buyPriceCents: buy.priceCents,
        sellAmountCents: sale.priceCents * pair.qty, buyAmountCents: buy.priceCents * pair.qty, profitCents: pair.profitCents })
    })
  }
  let pendingRebuyCount = 0, unpricedCount = 0
  const pendingRebuyRows = new Set<number>()
  const unpricedRows = new Set<number>()
  const markPendingRebuy = (sourceRow: number) => {
    pendingRebuyCount++
    pendingRebuyRows.add(sourceRow)
  }
  const markUnpriced = (sourceRow: number) => {
    unpricedCount++
    unpricedRows.add(sourceRow)
  }
  for (const original of realSells) {
    const convertedQty = convertedSales.get(original.id) ?? 0
    if (convertedQty >= original.qty) continue
    const sell = convertedQty > 0 ? { ...original, qty: original.qty - convertedQty } : original
    const record = recordByRow.get(sell.sourceRow)!
    // repair 的低位后续卖出也继承 sellBeforeBuy 标记，但已完成的是正常买入后卖出。
    const lowRepairSale = sell.lotId !== null && lotById.get(sell.lotId)?.strategyOrigin?.mode === 'repair'
    const sellFirst = isSellFirst(record) || (sell.sellBeforeBuy && !lowRepairSale)
    /**
     * V9.76（用户口径，恢复 V9.72）：显式「底仓做T」**只要买回了就计做T价差**——
     * 部分回补先按已买回份额结算，后续继续买回累加成整笔；日期按**卖出日**归属，
     * 日历也按卖出日汇总做T笔数与卖出金额，不等全部回补。
     */
    if (isSellFirst(record) && isTMode(sell.strategyMode)) {
      const fills = sell.actualRebuyFills ?? []
      if (sell.qty <= 0) continue
      if (fills.length === 0) { markPendingRebuy(sell.sourceRow); continue }
      if (sell.priceCents === null) { markUnpriced(sell.sourceRow); continue }
      const date = sell.soldAt
      // 每笔回补成交各自算一笔做T：笔数=已回补子单数，盈利按各自的 (卖价−该笔买价)×该笔数量。
      // 全部落在卖出日（用户口径），不按回补日分散。
      let index = 0
      for (const fill of fills) {
        if (fill.priceCents === null || !Number.isSafeInteger(fill.qty) || fill.qty <= 0) { markUnpriced(sell.sourceRow); continue }
        const qty = fill.qty
        const buyAmountCents = qty * fill.priceCents
        const sellAmountCents = sell.priceCents * qty
        if (![buyAmountCents, sellAmountCents].every(Number.isSafeInteger)) { markUnpriced(sell.sourceRow); continue }
        const id = `${sell.id}:${sell.strategyMode}:${index++}:${date ?? 'missing'}`
        grouped.set(id, {
          id, kind: sell.strategyMode, stockName: sell.stockName, sourceRows: [sell.sourceRow], date, originalSoldAt: sell.soldAt,
          qty, sellPriceCents: sell.priceCents, buyPriceCents: fill.priceCents,
          sellAmountCents, buyAmountCents, profitCents: sellAmountCents - buyAmountCents,
        })
      }
      continue
    }
    let date = sell.soldAt
    let buyAmountCents: number
    if (sellFirst) {
      if (!convertedQty && (sell.actualRebuyQty ?? 0) < sell.qty) { markPendingRebuy(sell.sourceRow); continue }
      let left = sell.qty
      const actualFills = sell.actualRebuyFills ?? []
      const fills = convertedQty ? actualFills.flatMap(fill => {
        const qty = Math.min(left, Math.max(0, fill.qty - (convertedBuys.get(fill.sourceLotId) ?? 0)))
        left -= qty
        return qty ? [{ ...fill, qty }] : []
      }) : actualFills
      if (convertedQty && left > 0) { markPendingRebuy(sell.sourceRow); continue }
      if (fills.reduce((sum, fill) => sum + fill.qty, 0) !== sell.qty || fills.some(fill => fill.priceCents === null)) {
        markUnpriced(sell.sourceRow); continue
      }
      buyAmountCents = fills.reduce((sum, fill) => sum + fill.qty * fill.priceCents!, 0)
      date = fills.some(fill => fill.date === null) ? null : fills.reduce((last, fill) => fill.date! > last ? fill.date! : last, '') || null
    } else {
      // 本视图不展示高买低卖亏损，也不把缺成本或未确认的盈利当成已赚。
      if (sell.profitCents === null || sell.profitCents <= 0 || sell.costCents === null) continue
      buyAmountCents = sell.costCents * sell.qty
    }
    if (sell.priceCents === null) { markUnpriced(sell.sourceRow); continue }
    const sellAmountCents = sell.priceCents * sell.qty
    if (![buyAmountCents, sellAmountCents].every(Number.isSafeInteger) || !Number.isSafeInteger(sell.qty) || sell.qty <= 0) { markUnpriced(sell.sourceRow); continue }
    const kind = sellFirst ? 'rebuy' : 'sale'
    // 同一回执若分配到不同完成日/方向，分别展示；不能把未回补部分并入完成记录。
    const id = `${receiptByRow.get(sell.sourceRow) ?? sell.id}:${kind}:${date ?? 'missing'}`
    const hit = grouped.get(id)
    if (hit) {
      hit.sourceRows.push(sell.sourceRow)
      hit.qty += sell.qty
      hit.buyAmountCents += buyAmountCents
      hit.sellAmountCents += sellAmountCents
      hit.profitCents += sellAmountCents - buyAmountCents
      hit.buyPriceCents = Math.round(hit.buyAmountCents / hit.qty)
    } else grouped.set(id, {
      id, kind, stockName: sell.stockName, sourceRows: [sell.sourceRow], date, originalSoldAt: sell.soldAt,
      qty: sell.qty, sellPriceCents: sell.priceCents, buyPriceCents: Math.round(buyAmountCents / sell.qty),
      sellAmountCents, buyAmountCents, profitCents: sellAmountCents - buyAmountCents,
    })
  }
  const events = [...grouped.values()].sort((a, b) => (a.date ?? '').localeCompare(b.date ?? '') || a.id.localeCompare(b.id))
  const days = new Map<string, DayBucket>(), months = new Map<string, MonthlyBucket>()
  for (const event of events) {
    const day = event.date ?? '未填日期', month = event.date?.slice(0, 7) ?? '未填日期'
    const daily = days.get(day) ?? {
      day, sellCount: 0, sellQty: 0, sellAmountCents: 0,
      baseTRebuyCount: 0, baseTProfitCents: 0,
      profitCents: 0, dateMissing: event.date === null,
    }
    daily.sellCount++; daily.sellQty += event.qty; daily.sellAmountCents += event.sellAmountCents; daily.profitCents += event.profitCents
    if (event.kind === 'baseT' || event.kind === 'stepT') {
      // 做T盈利直接并入当日 profitCents（用户口径：与常规已实现盈利合并展示），这里只额外记回补次数。
      daily.baseTRebuyCount++; daily.baseTProfitCents += event.profitCents
    }
    days.set(day, daily)
    const monthly = months.get(month) ?? { month, sellCount: 0, sellQty: 0, sellAmountCents: 0, profitCents: 0, dateMissing: event.date === null }
    monthly.sellCount++; monthly.sellQty += event.qty; monthly.sellAmountCents += event.sellAmountCents; monthly.profitCents += event.profitCents
    months.set(month, monthly)
  }
  return { events, daily: [...days.values()].sort((a,b) => a.day.localeCompare(b.day)),
    monthly: [...months.values()].sort((a,b) => a.month.localeCompare(b.month)), pendingRebuyCount, unpricedCount,
    pendingRebuyRows: [...pendingRebuyRows].sort((a, b) => a - b),
    unpricedRows: [...unpricedRows].sort((a, b) => a - b) }
}
