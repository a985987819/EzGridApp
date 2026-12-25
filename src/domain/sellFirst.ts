import { serialToIso } from './defaults'
import type { HedgeLink, Lot, RawRecord, SellExecution } from './types'

/** 日期缺失时不把一笔未知时间的买入猜成已完成回补。 */
export function isSellFirst(rec: Pick<RawRecord, 'buyPriceCents' | 'buyDateSerial' | 'sellDateSerial' | 'soldQty' | 'soldLotId'>): boolean {
  if (rec.soldLotId || (rec.soldQty ?? 0) <= 0) return false
  const buy = serialToIso(rec.buyDateSerial)
  const sell = serialToIso(rec.sellDateSerial)
  return rec.buyPriceCents === null || (sell !== null && (buy === null || sell <= buy))
}

/** 人工关联、模式切换时保留的原关联先占额度，其余按卖出日和源行号自动分配。 */
export function defaultHedges(records: readonly RawRecord[], lots: readonly Lot[], sells: readonly SellExecution[], manual: readonly HedgeLink[], skipRows: ReadonlySet<number> = new Set(), preserved: readonly HedgeLink[] = []): HedgeLink[] {
  const links = [...manual].sort((a, b) => a.at - b.at)
  const overridden = new Set(manual.map((h) => h.sellRow))
  const byRow = new Map(records.map((r) => [r.sourceRow, r]))
  const available = new Map(lots.map((l) => [l.sourceRow, l.remainingQty]))
  for (const link of preserved) {
    if (overridden.has(link.sellRow) || skipRows.has(link.sellRow) || !byRow.has(link.sellRow)) continue
    overridden.add(link.sellRow)
    // 原来未挂的记录继续按敞口计算，派生结果保持无挂钩。
    const items = link.items.filter(item => byRow.has(item.row))
    if (items.length) links.push({ ...link, items })
  }
  for (const s of sells) {
    const rec = byRow.get(s.sourceRow)
    if (rec?.soldLotId?.startsWith('lot:')) {
      const row = Number(rec.soldLotId.slice(4))
      available.set(row, Math.max(0, (available.get(row) ?? 0) - s.qty))
    }
  }
  for (const h of links) {
    const rec = byRow.get(h.sellRow)
    if (!rec || !isSellFirst(rec)) continue
    let left = rec.soldQty ?? 0
    for (const it of h.items) {
      const lot = lots.find((l) => l.sourceRow === it.row)
      const lotRec = byRow.get(it.row)
      if (!lot || !lotRec || lot.stockName !== rec.stockName || isSellFirst(lotRec)) continue
      const q = Math.min(left, Math.max(0, it.qty), available.get(it.row) ?? 0)
      available.set(it.row, (available.get(it.row) ?? 0) - q)
      left -= q
    }
  }
  const roots = sells.filter((s) => s.sellBeforeBuy && s.soldAt !== null && s.priceCents !== null && !overridden.has(s.sourceRow) && !skipRows.has(s.sourceRow))
    .sort((a, b) => a.soldAt!.localeCompare(b.soldAt!) || a.sourceRow - b.sourceRow)
  for (const s of roots) {
    let left = s.qty
    const items: HedgeLink['items'] = []
    const candidates = lots.filter((l) => l.stockName === s.stockName && l.sourceRow !== s.sourceRow &&
      l.buyDate !== null && l.buyDate <= s.soldAt! && l.buyPriceCents > s.priceCents! &&
      byRow.has(l.sourceRow) && !isSellFirst(byRow.get(l.sourceRow)!))
      .sort((a, b) => b.buyPriceCents - a.buyPriceCents || a.sourceRow - b.sourceRow)
    for (const lot of candidates) {
      const q = Math.min(left, available.get(lot.sourceRow) ?? 0)
      if (q <= 0) continue
      items.push({ row: lot.sourceRow, qty: q })
      available.set(lot.sourceRow, (available.get(lot.sourceRow) ?? 0) - q)
      left -= q
      if (left === 0) break
    }
    if (items.length) links.push({ id: `hedge:${s.sourceRow}`, sellRow: s.sourceRow, items, at: 0 })
  }
  return links
}

/** 仅保留本次切换会改变的其他卖单挂钩，新的卖出仍可使用释放的股数。 */
export function preserveReassignedHedges(
  before: readonly HedgeLink[],
  sellRow: number,
  preview: (preserved: HedgeLink[]) => readonly HedgeLink[],
): HedgeLink[] {
  const old = new Map(before.map(link => [link.sellRow, link]))
  const preserved = new Map<number, HedgeLink>()
  while (true) {
    const current = [...preserved.values()]
    const next = new Map(preview(current).map(link => [link.sellRow, link]))
    for (const row of new Set([...old.keys(), ...next.keys()])) {
      if (row === sellRow || preserved.has(row)) continue
      const items = old.get(row)?.items ?? []
      if (JSON.stringify(items) !== JSON.stringify(next.get(row)?.items ?? [])) {
        preserved.set(row, { id: `hedge:${row}`, sellRow: row, items, at: 0 })
      }
    }
    // 固定前一笔旧卖单后，新腾出的库存仍可能被下一笔旧单占用。重算至无新增变化。
    if (preserved.size === current.length) return current
  }
}
