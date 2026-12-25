import type { ExtraTarget, Ledger, Lot, RawRecord, RebuyExecution, SellExecution } from './types'
import { isSellFirst } from './sellFirst'
import { deriveBuyQty } from './qty'
import { remainingSellTargets } from './sellTargets'

export type GridMode = 'repair' | 'baseT'
export type SellFirstMode = GridMode | 'stepT'
export type TMode = Exclude<SellFirstMode, 'repair'>

export const DEFAULT_SELL_FIRST_MODE: SellFirstMode = 'stepT'

export function isTMode(mode?: SellFirstMode): mode is TMode {
  return mode === 'baseT' || mode === 'stepT'
}

/** 碎步T与底仓做T使用相同的真实价差和库存规则，操作模式独立标记。 */
export function sellFirstMode(strategy?: ExtraTarget['strategy']): SellFirstMode | undefined {
  return strategy?.mode === 'baseT' && strategy.variant === 'stepT' ? 'stepT' : strategy?.mode
}

/** 新增时明确落下模式。旧台账没有标记的卖出仍由原回本链规则处理。 */
export function manualSellMode(record: RawRecord, requested?: SellFirstMode, anchorRow?: number): SellFirstMode | null {
  if (record.rebuyPriceSource === 'repaid' || !isSellFirst(record)) return null
  return anchorRow !== undefined ? 'repair' : requested ?? DEFAULT_SELL_FIRST_MODE
}

/** 零股模式标记不占卖出额度。单独新建不自动扣高位，旧单切换可保留原关联批次。 */
export function baseTMarker(mode: TMode, row: number, sellPrice: number | null, rebuyPrice: number | null, at: number,
  lotId = `lot:${row}`, nextSellPrice = sellPrice): ExtraTarget {
  if (sellPrice === null || !Number.isSafeInteger(sellPrice) || sellPrice <= 0) throw new Error('请填写有效的卖出价')
  if (rebuyPrice === null || !Number.isSafeInteger(rebuyPrice) || rebuyPrice <= 0) throw new Error('请填写有效的目标买入价')
  if (nextSellPrice === null || !Number.isSafeInteger(nextSellPrice) || nextSellPrice <= 0) throw new Error('原底仓卖出目标无效')
  const id = `grid-mode:${row}`
  return { id, lotId, qty: 0, priceCents: sellPrice, at,
    strategy: { mode: 'baseT', ...(mode === 'stepT' ? { variant: 'stepT' as const } : {}),
      groupId: id, sellRow: row, rebuyPriceCents: rebuyPrice, nextSellPriceCents: nextSellPrice } }
}

function isTMarker(target: ExtraTarget, row: number): boolean {
  return target.qty === 0 && target.strategy?.mode === 'baseT' && target.strategy.sellRow === row
    && target.id === `grid-mode:${row}`
}

/** 自身的零股标记跟随软删除和恢复，不是另一笔对库存的占用。 */
export function isOwnBaseTMarker(target: ExtraTarget, row: number): boolean {
  return isTMarker(target, row) && target.lotId === `lot:${row}`
}

/** 回本链仅能把完整单批转作原底仓。碎步T可释放全部挂钩，包括旧模式档指向的外部批次。 */
export function sellModeHedge(ledger: Pick<Ledger, 'effectiveHedges' | 'sells' | 'lots'>, sell: SellExecution,
  targets: readonly ExtraTarget[]): { linked: boolean; baseTLot?: Lot } {
  const row = sell.sourceRow
  if (isTMode(sell.strategyMode)) {
    // 只允许解绑先卖后买的零股标记，不能重写来源批次上的普通拆档策略。
    return { linked: targets.some(t => isTMarker(t, row) && t.lotId !== `lot:${row}`) }
  }
  const link = ledger.effectiveHedges.find(h => h.sellRow === row && h.items.length > 0)
  if (!link) return { linked: false }
  if (link.items.length !== 1 || link.items[0].qty !== sell.qty) return { linked: true }
  const item = link.items[0]
  // 已回补和待回补可形成两段实际分配，合计仍须完整覆盖本单。
  const allocated = ledger.sells.reduce((sum, s) => sum + (s.hedgedFromSellRow === row && s.sourceRow === item.row ? s.qty : 0), 0)
  const baseTLot = allocated === sell.qty ? ledger.lots.find(lot => lot.id === `lot:${item.row}`) : undefined
  return { linked: true, baseTLot }
}

export const GRID_MODE_LABEL = { repair: '低位回本', baseT: '底仓做T', stepT: '碎步T' } as const satisfies Record<SellFirstMode, string>

/** 做T只按已知的真实卖出价与实际买回价计差价。 */
export function tFillProfit(sell: number | null, buy: number | null, shares: number): number | null {
  if (sell == null || buy == null || !Number.isSafeInteger(shares) || shares <= 0) return null
  const profit = (sell - buy) * shares
  return Number.isSafeInteger(profit) ? profit : null
}

/**
 * V9.69：底仓做T行的做T价差与还没买回的量。
 * 只认已经确认的真实买入（本行买入 / 回补成交），不拿计划价凑数。
 * V9.76（用户口径，恢复 V9.72 展示）：**只要已经买回就计已买回那部分的做T价差**，
 * 部分回补也返回 `profitCents`；`remainingQty` 同时给出还没买回的量，界面并排展示。
 */
export function baseTRowSummary(sell: SellExecution): { profitCents: number | null; boughtQty: number; remainingQty: number; fillCount: number } {
  const fills = (sell.actualRebuyFills ?? []).filter(
    (f) => f.priceCents !== null && Number.isSafeInteger(f.qty) && f.qty > 0,
  )
  const boughtQty = (sell.actualRebuyFills ?? []).reduce((a, f) => a + (Number.isSafeInteger(f.qty) ? f.qty : 0), 0)
  const remainingQty = Math.max(0, sell.qty - boughtQty)
  // 子单笔数 = 已确认的真实回补成交笔数（与统计日历每 fill 一个 event 同源）。
  const fillCount = fills.length
  if (sell.priceCents === null || fills.length === 0) {
    return { profitCents: null, boughtQty, remainingQty, fillCount }
  }
  return {
    profitCents: fills.reduce<number | null>((total, f) => {
      const profit = tFillProfit(sell.priceCents, f.priceCents, f.qty)
      return total === null || profit === null ? null : total + profit
    }, 0),
    boughtQty,
    remainingQty,
    fillCount,
  }
}

/** 同行回补多买的份额不是做T还仓，继续使用原行普通目标。 */
export function baseTSurplusTargets(records: readonly RawRecord[], targets: readonly ExtraTarget[], baseAmountYuan = 6000): ExtraTarget[] {
  const modes = strategySales(records, targets)
  return records.flatMap(r => {
    const marker = modes.get(r.sourceRow)
    if (r.deletedAt || !isSellFirst(r) || marker?.strategy?.mode !== 'baseT' || r.buyDateSerial === null || r.sellDateSerial === null || r.sellDateSerial > r.buyDateSerial) return []
    const qty = r.buyQtyRaw ?? (r.qtyNeedsDerive && r.buyPriceCents ? deriveBuyQty(r.buyPriceCents, baseAmountYuan) : 0)
    const surplus = qty - (r.soldQty ?? 0)
    return surplus > 0 && r.targetPriceCents ? [{id:`baseT-surplus:${r.sourceRow}`,lotId:`lot:${r.sourceRow}`,priceCents:r.targetPriceCents,qty:surplus,at:marker.at}] : []
  })
}
export interface LadderInput {
  lotIds: string[]
  startCents: number
  stepCents: number
  direction: 1 | -1
  perQty: number
  rebuyGapCents: number
  mode: GridMode
  targetIds?: string[]
}

/** 只拆当前未被手动档占用的自动档；先预览、保存时用最新账本再验证。 */
export function buildLadder(ledger: Pick<Ledger, 'lots' | 'targets'>, input: LadderInput, groupId: string, at: number): ExtraTarget[] {
  if (!input.lotIds.length || new Set(input.lotIds).size !== input.lotIds.length) throw new Error('请选择不重复的来源批次')
  if (![input.startCents, input.stepCents, input.perQty, input.rebuyGapCents].every(n => Number.isSafeInteger(n) && n > 0)
    || ![1, -1].includes(input.direction) || !['repair', 'baseT'].includes(input.mode)) throw new Error('起始价、档距、每档股数和回补价差必须为正数')
  const stocks = new Set(input.lotIds.map(id => ledger.lots.find(l => l.id === id)?.stockName))
  if (stocks.size !== 1 || stocks.has(undefined)) throw new Error('来源批次必须属于同一股票')
  const out: ExtraTarget[] = []
  let index = 0
  for (const lotId of input.lotIds) {
    const lot = ledger.lots.find(l => l.id === lotId)!
    if (isTMode(lot.strategyOrigin?.mode) && input.mode !== 'baseT') throw new Error('恢复底仓的份额继续使用底仓做T；不能将已有做T库存自动迁入回本链')
    let left = ledger.targets.filter(t => t.lotId === lotId && (input.targetIds ? input.targetIds.includes(t.id) : t.autoGenerated)).reduce((a, t) => a + t.qty, 0)
    if (left <= 0) throw new Error('来源已被占用或没有可拆份额，请重新选择')
    while (left > 0) {
      if (index >= 500) throw new Error('一次最多生成500档，请增大每档股数')
      const p = input.startCents + input.direction * input.stepCents * index
      const rebuy = p - input.rebuyGapCents
      if (!Number.isSafeInteger(p) || !Number.isSafeInteger(rebuy) || rebuy <= 0 || !lot.targetPriceCents) throw new Error('存在非正价位或来源缺少原卖出目标')
      const qty = Math.min(left, input.perQty)
      out.push({ id: `grid:${groupId}:${index++}`, lotId, priceCents: p, qty, at,
        strategy: { mode: input.mode, rebuyPriceCents: rebuy, nextSellPriceCents: input.mode === 'baseT' ? lot.targetPriceCents : p, groupId } })
      left -= qty
    }
  }
  return out
}

/** 成交沿明确来源档读取策略；普通成交不会因碰价自动变为做T。 */
export function strategySales(records: readonly RawRecord[], targets: readonly ExtraTarget[], executions: readonly RebuyExecution[] = []): Map<number, ExtraTarget> {
  const byId = new Map(targets.filter(t => t.strategy).map(t => [`target:${t.id}`, t]))
  const out = new Map(records.filter(r => !r.deletedAt && r.soldTargetId && byId.has(r.soldTargetId)).map(r => [r.sourceRow, byId.get(r.soldTargetId!)!]))
  for (const target of targets) if (target.strategy?.sellRow !== undefined && records.some(r => !r.deletedAt && r.sourceRow === target.strategy?.sellRow)) out.set(target.strategy.sellRow, target)
  const parents = new Map(executions.map(e => [`lot:exec:${e.id}`, Number(e.sellExecId.replace('sell:', ''))]))
  let changed = true
  while (changed) {
    changed = false
    for (const r of records) {
      if (r.deletedAt || out.has(r.sourceRow) || !r.soldLotId) continue
      const parent = out.get(parents.get(r.soldLotId) ?? -1)
      if (parent?.strategy?.mode === 'repair') { out.set(r.sourceRow, parent);changed = true }
    }
  }
  return out
}

export interface GridStatus {
  id: string; lotId: string; stockName: string; mode: GridMode; qty: number; unfilledQty: number
  soldQty: number; repaidQty: number; pendingQty: number; holdingQty: number; spreadCents: number
  sellPriceCents: number; rebuyPriceCents: number; nextSellPriceCents: number
}
export function gridStatuses(targets: readonly ExtraTarget[], records: readonly RawRecord[], executions: readonly RebuyExecution[], lots: readonly Lot[]): GridStatus[] {
  const surplus = remainingSellTargets(baseTSurplusTargets(records, targets), records)
  return targets.filter(t => t.strategy).map(t => {
    const sales = records.filter(r => !r.deletedAt && (r.soldTargetId === `target:${t.id}` || r.sourceRow === t.strategy?.sellRow))
    const soldQty = sales.reduce((a, r) => a + (r.soldQty ?? 0), 0)
    const execs = executions.filter(e => sales.some(r => e.sellExecId === `sell:${r.sourceRow}`))
    const ownQty = (r: RawRecord) => r.buyDateSerial !== null && r.sellDateSerial !== null && r.sellDateSerial <= r.buyDateSerial && r.buyPriceCents !== null && !r.soldLotId
      ? Math.min(r.soldQty ?? 0, r.buyQtyRaw ?? (r.qtyNeedsDerive ? deriveBuyQty(r.buyPriceCents) : 0)) : 0
    const repaidQty = sales.reduce((a,r)=>a+ownQty(r),0) + execs.reduce((a, e) => a + e.qty - e.rewardQty, 0)
    const spreadCents = sales.reduce((sum, r) => sum + ((r.targetPriceCents ?? 0) - (r.buyPriceCents ?? 0)) * ownQty(r) + execs.filter(e => e.sellExecId === `sell:${r.sourceRow}`)
      .reduce((a, e) => a + ((r.targetPriceCents ?? 0) - e.priceCents) * (e.qty - e.rewardQty), 0), 0)
    return { id: t.id, lotId: t.lotId, stockName: lots.find(l => l.id === t.lotId)?.stockName ?? records.find(r => r.sourceRow === t.strategy?.sellRow)?.stockName ?? '', mode: t.strategy!.mode,
      qty: t.strategy?.sellRow !== undefined ? soldQty : t.qty, unfilledQty: t.strategy?.sellRow !== undefined ? 0 : Math.max(0, t.qty - soldQty), soldQty, repaidQty, pendingQty: Math.max(0, soldQty - repaidQty), spreadCents,
      holdingQty: sales.reduce((a,r)=>a+Math.max(0,Math.min(ownQty(r),(lots.find(l=>l.id===`lot:${r.sourceRow}`)?.remainingQty??0)-(surplus.find(s=>s.lotId===`lot:${r.sourceRow}`)?.qty??0))),0)
        + execs.reduce((a, e) => a + (lots.find(l => l.id === `lot:exec:${e.id}`)?.remainingQty ?? 0), 0),
      sellPriceCents: t.priceCents, rebuyPriceCents: t.strategy!.rebuyPriceCents, nextSellPriceCents: t.strategy!.nextSellPriceCents }
  })
}
