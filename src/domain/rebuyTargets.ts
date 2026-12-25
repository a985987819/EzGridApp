import type { TradeAmount } from './money'
import { isTMode } from './gridStrategy'
import type { BuySplit, ExtraBuyTarget, Ledger, RebuyExecution, RebuyOrder, TradePlan } from './types'

export function compareBuyPrice(a: { priceCents: number }, b: { priceCents: number }): number {
  return b.priceCents - a.priceCents
}

/** 新的目标档只能分配未回补份额。旧版没有来源档的成交仍先冲抵旧计划。 */
export function isRebuyGoal(id: string | null): boolean {
  return id !== null && /^buytarget:\d+:goal:/.test(id)
}

/** 用户指定的回补价有独立改单身份，避免普通同价挂单的历史限量占用新档。 */
export function buyPlanRef(stockName: string, priceCents: number, purpose: 'cover' | 'optional',
  mode?: BuySplit['strategyMode'], manualTarget = false) {
  return ['buy', purpose, stockName, priceCents, ...(mode ? [mode] : []), ...(manualTarget && mode !== 'stepT' ? ['goal'] : [])].join(':')
}

export function openBuyTargets(splits: readonly BuySplit[]) {
  const byRow = new Map<number, BuySplit[]>()
  for (const split of splits) {
    if (split.qty <= 0) continue
    const list = byRow.get(split.sourceRow) ?? []
    list.push(split)
    byRow.set(split.sourceRow, list)
  }
  for (const list of byRow.values()) list.sort(compareBuyPrice)
  return byRow
}

/** 同时核对确认时和当前的份额，避免拆走余量把历史部分成交变成完成。 */
export function completedStepTChildren(splits: readonly BuySplit[], fillsByDate: readonly RebuyExecution[]): Set<string> {
  const completed = new Set<string>()
  if (!fillsByDate.length) return completed
  const filled = new Map<string, BuySplit>()
  for (const split of splits) {
    if (split.strategyMode === 'stepT' && split.plannedQty > 0 && split.executedQty === split.plannedQty && split.baseRemainingQty === 0) {
      filled.set(split.targetId ?? 'default:' + split.orderId, split)
    }
  }
  for (let i = fillsByDate.length - 1; i >= 0; --i) {
    const { id, buyTargetId, orderId, qty, rewardQty, stepTargetFilled } = fillsByDate[i]
    if (stepTargetFilled && buyTargetId && qty > rewardQty && filled.get(buyTargetId)?.orderId === orderId) {
      completed.add(id)
      filled.delete(buyTargetId)
    }
  }
  return completed
}

/** 所有买回入口使用同一时间约束，合并成交只校验实际分配到的来源。 */
export function checkRebuyDate(ledger: Ledger, order: RebuyOrder, date: string | null) {
  if (!date) throw new Error('回补日期不合法')
  if (!isTMode(order.strategyMode)) return
  const soldAt = ledger.sells.find(sell => sell.id === order.sellExecId)?.soldAt
  if (soldAt && date < soldAt) throw new Error('买回日期不能早于卖出日期')
}

/** 成交预填值可以改，保留打开时的原始分档供入账时再次核对。 */
export interface RebuyDraft { split: BuySplit; initial: TradeAmount }

export function currentRebuyTarget(selected: BuySplit, splits: readonly BuySplit[]): BuySplit {
  const fresh = splits.find(s => s.key === selected.key)
  if (!fresh || fresh.stockName !== selected.stockName || fresh.orderId !== selected.orderId || fresh.sourceRow !== selected.sourceRow
    || fresh.targetId !== selected.targetId || fresh.strategyMode !== selected.strategyMode || fresh.priceCents !== selected.priceCents
    || fresh.executedQty !== selected.executedQty || fresh.baseRemainingQty !== selected.baseRemainingQty
    || fresh.plannedQty !== selected.plannedQty || fresh.qty !== selected.qty || fresh.qty <= 0) {
    throw new Error('待买目标已变化，请重新选择价位和份数')
  }
  return fresh
}

/** 修改回补子单时，只能调配该档余量和同一卖单的未规划份额。 */
export function rebuyTargetLimit(selected: BuySplit, splits: readonly BuySplit[]): number {
  const free = splits.find(s => s.orderId === selected.orderId && s.targetId === null)
  return selected.baseRemainingQty + (selected.targetId ? free?.baseRemainingQty ?? 0 : 0)
}

/** 只调整所选档的未成交基础股。留在原档的成交仍沿用原 ID，撤销后回到原价。 */
export function changeRebuyTarget(input: {
  selected: BuySplit
  splits: readonly BuySplit[]
  targets: readonly ExtraBuyTarget[]
  plans: readonly TradePlan[]
  goal: TradeAmount | null
  at: number
  uid: string
  defaultPrice?: number
  editTarget?: boolean
}): { put: ExtraBuyTarget[]; remove?: string } {
  const { selected, splits, targets, plans, goal, at, uid } = input
  const fresh = currentRebuyTarget(selected, splits)
  if (fresh.baseRemainingQty <= 0) throw new Error('本档已全部买回')
  const source = targets.find(t => t.id === fresh.targetId)
  const editing = input.editTarget === true
  if (editing && !source) throw new Error('请选择已规划的子单')
  if (fresh.targetId && (!source || source.sellRow !== fresh.sourceRow || source.qty !== fresh.plannedQty || source.priceCents !== fresh.priceCents)) {
    throw new Error('原待买档与剩余份数不一致，请先核对挂单')
  }
  if (goal) {
    if (!Number.isSafeInteger(goal.priceCents) || goal.priceCents <= 0) throw new Error('目标买入价须大于 0')
    if (!Number.isSafeInteger(goal.qty) || goal.qty <= 0) throw new Error('买入份数须为正整数')
    const limit = editing ? rebuyTargetLimit(fresh, splits) : fresh.baseRemainingQty
    if (goal.qty > limit) throw new Error('本档最多可安排 ' + limit + ' 股')
    if (!Number.isSafeInteger(goal.qty * goal.priceCents)) throw new Error('目标买入金额超出可精确计算的范围')
  } else if (!source) throw new Error('默认档无需撤销')

  // 挂单页限量可能盖住新目标，不能静默清掉其它来源的计划。
  const mode = fresh.strategyIsDefault ? undefined : fresh.strategyMode
  const purpose = fresh.sellFirst ? 'cover' : 'optional'
  const fromGoal = isRebuyGoal(fresh.targetId)
  const defaultPrice = input.defaultPrice ?? splits.find(s => s.orderId === fresh.orderId && !s.targetId)?.originalPriceCents
  const refs = new Set([fresh.orderId, buyPlanRef(fresh.stockName, fresh.priceCents, purpose, mode, fromGoal)])
  if (goal) refs.add(buyPlanRef(fresh.stockName, goal.priceCents, purpose, mode, true))
  if (defaultPrice && (!goal || (editing && goal.qty !== fresh.baseRemainingQty))) {
    refs.add(buyPlanRef(fresh.stockName, defaultPrice, purpose, mode))
  }
  if (!mode && !fromGoal) refs.add('buy:' + fresh.stockName + ':' + fresh.priceCents)
  if (plans.some(p => p.kind === 'buy' && refs.has(p.refId))) {
    throw new Error('该价位已有挂单页的改单，请先在「挂单 → 改单」清除原计划，再设置目标')
  }

  const change: { put: ExtraBuyTarget[]; remove?: string } = { put: [] }
  if (source) {
    if (goal?.priceCents === fresh.priceCents && goal.qty === fresh.baseRemainingQty && isRebuyGoal(source.id)) return change
    if (editing && goal && !fresh.executedQty && isRebuyGoal(source.id)) {
      return { put: [{ ...source, ...goal }] }
    }
    const left = source.qty - (editing ? fresh.baseRemainingQty : goal?.qty ?? fresh.baseRemainingQty)
    if (left > 0) change.put.push({ ...source, qty: left })
    else if (goal && isRebuyGoal(source.id)) return { put: [{ ...source, priceCents: goal.priceCents }] }
    else change.remove = source.id
  }
  if (goal) change.put.push({ id: `buytarget:${fresh.sourceRow}:goal:${uid}`, sellRow: fresh.sourceRow, ...goal, at })
  return change
}
