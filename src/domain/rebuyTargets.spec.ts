import { describe, expect, it } from 'vitest'
import { buildLedger } from './ledger'
import { baseTMarker, baseTRowSummary, manualSellMode, sellFirstMode } from './gridStrategy'
import { buildManualRecord } from './manual'
import { buildTradingStatistics } from './statistics'
import { changeRebuyTarget, checkRebuyDate, completedStepTChildren, openBuyTargets } from './rebuyTargets'
import { parseTradeAmount } from './money'
import { resolveTradeDisplayProfit } from './tradeDisplayProfit'
import { isDone } from './tradeState'
import { buildBuySuggestions } from './suggestions'
import { buildBuyWindow, selectBuyWindow } from './buyWindow'
import { limitRange } from './limit'
import { prepareBackup, validateBackup } from './backup'
import type { BuySplit, ExtraBuyTarget, RebuyExecution, TradePlan } from './types'

const stock = { id: 'stock:柳工', name: '柳工', intervalCents: 57, priceLimitType: 'main_10' as const }
const { record: rec } = buildManualRecord({ kind: 'sell', stockName: '柳工', date: '2026-12-24', price: '8.08', qty: '2000' }, 2, stock)
const marker = baseTMarker('stepT', 2, 808, 751, 1)
const goal = { priceCents: 791, qty: 2000 }
const exec = (qty: number, priceCents: number, buyTargetId?: string, id = 'exec:1'): RebuyExecution => ({
  id, stockId: stock.id, stockName: stock.name, sellExecId: 'sell:2', orderId: 'rb:sell:2',
  qty, priceCents, rewardQty: 0, groupKeyAtExecution: 'stock:柳工|751', at: Date.UTC(2026, 11, 24, 4), buyTargetId,
})
function book(targets: ExtraBuyTarget[] = [], executions: RebuyExecution[] = []) {
  const ledger = buildLedger([rec], [stock], { extraTargets: [marker], buyTargets: targets, executions })
  const sell = ledger.sells[0]
  const row = { rec, lot: null, sell }
  const open = openBuyTargets(ledger.buySplits).get(2) ?? []
  return {
    ledger, open, done: isDone(row), summary: baseTRowSummary(sell), display: resolveTradeDisplayProfit(row),
    stats: buildTradingStatistics(ledger, [rec]),
    change(selected: BuySplit, next: typeof goal | null, plans: TradePlan[] = [], editTarget = false) {
      const result = changeRebuyTarget({ selected, splits: ledger.buySplits, targets, plans, goal: next, editTarget,
        uid: String(targets.length + 1), at: targets.length + 1 })
      return [...targets.filter(t => t.id !== result.remove && !result.put.some(v => v.id === t.id)), ...result.put]
    },
  }
}
const before = book()
const targets = before.change(before.open[0], goal)
const targetId = targets[0].id

describe('碎步T目标与成交彼此独立', () => {
  it('已部分成交的子单只编辑余量，保留已成交来源并能重新分配未规划股数', () => {
    const one = before.change(before.open[0], {priceCents:781, qty:800})
    const fill = exec(100, 780, one[0].id)
    const partial = book(one, [fill])
    const revise = (qty: number) => partial.change(partial.open[0], {priceCents:780, qty}, [], true)
    expect(() => revise(1901)).toThrow('最多可安排 1900')
    const changed = revise(900)
    const after = book(changed, [fill])
    expect(after.open.map(t => [t.priceCents,t.qty])).toEqual([[780,900],[751,1000]])
    expect(after.stats.events).toEqual(partial.stats.events)
    expect(book(changed).open.map(t => [t.priceCents,t.qty])).toEqual([[781,100],[780,900],[751,1000]])
  })
  it('同价子单按来源独立完成，部分成交、撤销及无来源的旧成交都不标满档', () => {
    const two = book(targets).change(book(targets).open[0], { priceCents: 791, qty: 400 })
    const first = exec(100, 789, two[1].id)
    const second = { ...exec(300, 790, two[1].id, 'exec:2'), stepTargetFilled: true }
    const third = { ...exec(1600, 791, targetId, 'exec:3'), stepTargetFilled: true }
    const done = (...fills: RebuyExecution[]) => completedStepTChildren(book(two, fills).ledger.buySplits, fills)
    expect(done()).toEqual(new Set())
    expect(done(first)).toEqual(new Set())
    expect(done(first, second)).toEqual(new Set([second.id]))
    expect(done(first, second, third)).toEqual(new Set([second.id, third.id]))
    expect(done(first, third)).toEqual(new Set([third.id]))
    expect(done(exec(2000, 791))).toEqual(new Set())
  })
  it('默认档与手动档同价也能分别标记完成，未买齐不标父单', () => {
    const plans = before.change(before.open[0], { priceCents: 751, qty: 400 })
    const fill = { ...exec(1600, 750, 'default:rb:sell:2'), stepTargetFilled: true }
    const partial = book(plans, [fill])
    expect(partial.done).toBe(false)
    expect(partial.open).toMatchObject([{ targetId: plans[0].id, qty: 400 }])
    expect(completedStepTChildren(partial.ledger.buySplits, [fill])).toEqual(new Set([fill.id]))
    expect(completedStepTChildren(partial.ledger.buySplits, [{ ...fill, stepTargetFilled: false }])).toEqual(new Set())
    expect(completedStepTChildren(partial.ledger.buySplits, [{ ...fill, stepTargetFilled: undefined }])).toEqual(new Set())
  })
  it('默认值只在新建手工先卖单时生效，历史未标记、旧底仓和原链追加各自保留', () => {
    expect(manualSellMode(rec)).toBe('stepT')
    expect(manualSellMode(rec, 'repair')).toBe('repair')
    expect(manualSellMode(rec, 'baseT')).toBe('baseT')
    expect(manualSellMode(rec, 'stepT', 5)).toBe('repair')
    expect(manualSellMode({ ...rec, rebuyPriceSource: 'repaid' })).toBeNull()
    expect(manualSellMode({ ...rec, soldQty: null, sellDateSerial: null })).toBeNull()
    expect(buildLedger([rec], [stock]).orders[0]).toMatchObject({ strategyMode: 'repair', strategyIsDefault: true })
    expect(sellFirstMode(baseTMarker('baseT', 2, 808, 751, 1).strategy)).toBe('baseT')
    expect(before.open[0]).toMatchObject({ priceCents: 751, qty: 2000, strategyMode: 'stepT' })
    expect(before.ledger.orders[0].rewardQty).toBe(0)
  })
  it('8.08卖2000改成7.91买2000，只动目标，确认成交后才完成且计340元一次', () => {
    const planned = book(targets)
    expect(planned.open).toMatchObject([goal])
    expect(planned.ledger.sells).toEqual(before.ledger.sells)
    expect(planned.ledger.lots).toEqual(before.ledger.lots)
    expect(planned.ledger.repairChains).toEqual([])
    expect(planned.summary).toMatchObject({ profitCents: null, boughtQty: 0, remainingQty: 2000 })
    expect(planned.done).toBe(false)
    expect(planned.stats.events).toHaveLength(0)
    const filled = book(targets, [exec(2000, 791, targetId)])
    expect(filled.done).toBe(true)
    expect(filled.open).toEqual([])
    expect(filled.display).toMatchObject({ profitCents: 34000, basis: 'stepT' })
    expect(filled.stats.events).toMatchObject([{ kind: 'stepT', qty: 2000, profitCents: 34000 }])
    expect(filled.stats.daily).toMatchObject([{ day: '2026-12-24', profitCents: 34000, baseTProfitCents: 34000, baseTRebuyCount: 1 }])
    expect(filled.ledger.targets).toMatchObject([{ priceCents: 808, qty: 2000, strategyMode: 'stepT' }])
    expect(filled.ledger.checks.filter(c => !c.ok)).toEqual([])
    expect(book(targets).open).toEqual(planned.open)
  })
  it('分档允许实际成交价不同，改剩余不动历史，撤销恢复原档，全部买齐才完成', () => {
    const first = book(targets)
    const two = first.change(first.open[0], { priceCents: 785, qty: 600 })
    const split = book(two)
    expect(split.open.map(t => [t.priceCents, t.qty])).toEqual([[791, 1400], [785, 600]])
    const oneFill = exec(400, 784, split.open[1].targetId!)
    const partial = book(two, [oneFill])
    expect(partial.summary).toMatchObject({ profitCents: 9600, remainingQty: 1600 })
    expect(partial.done).toBe(false)
    expect(partial.open.map(t => [t.priceCents,t.qty])).toEqual([[791,1400],[785,200]])
    const revised = partial.change(partial.open[1], { priceCents: 780, qty: 200 })
    const second = book(revised, [oneFill])
    expect(second.open.map(t => [t.priceCents,t.qty])).toEqual([[791,1400],[780,200]])
    expect(second.stats.events).toEqual(partial.stats.events)
    expect(book(revised).open.map(t => [t.priceCents,t.qty])).toEqual([[791,1400],[785,400],[780,200]])
    const filled = book(revised, [oneFill, exec(1400, 791, targetId, 'exec:2'), exec(200, 782, second.open[1].targetId!, 'exec:3')])
    expect(filled.summary).toMatchObject({ profitCents: 38600, remainingQty: 0, fillCount: 3 })
    expect(filled.done).toBe(true)
    expect(filled.ledger.checks.filter(c => !c.ok)).toEqual([])
  })
  it('修改整档、恢复默认价都保留其他档，撤销成交后回到原价', () => {
    const planned = book(targets)
    const changed = planned.change(planned.open[0], { priceCents: 792, qty: 2000 })
    expect(changed).toMatchObject([{ id: targetId, priceCents: 792, qty: 2000 }])
    const fill = exec(500, 789, targetId)
    const partial = book(changed,[fill])
    const reset = partial.change(partial.open[0], null)
    expect(reset).toMatchObject([{ id: targetId, qty: 500 }])
    expect(book(reset,[fill]).open).toMatchObject([{ priceCents: 751, qty: 1500 }])
    expect(book(reset).open).toMatchObject([{ priceCents: 792, qty: 500 }, { priceCents: 751, qty: 1500 }])
  })
  it('历史无来源回补不因新档同价被重分配，默认档、旧手工档和新档互不抢占', () => {
    const old = { ...targets[0], id: 'buytarget:2:1', priceCents: 758, qty: 800 }
    const fills = [exec(400, 758), exec(300, 791, undefined, 'exec:2')]
    const historical = book([old], fills)
    const free = historical.open.find(t => !t.targetId)!
    const updated = historical.change(free, { priceCents: 791, qty: free.baseRemainingQty })
    const next = book(updated, fills)
    expect(next.open.find(t => t.priceCents === 791)).toMatchObject({ qty: free.baseRemainingQty, executedQty: 0 })
    expect(next.summary).toEqual(historical.summary)
    expect(next.open.reduce((n,t) => n + t.qty,0)).toBe(1300)
  })
  it('拒绝过期、超量和挂单改单冲突，原卖出价不动，买回不得早于卖出', () => {
    expect(() => book(targets).change(before.open[0],goal)).toThrow('已变化')
    expect(() => before.change(before.open[0], { ...goal, qty: 2001 })).toThrow('最多')
    expect(() => before.change(before.open[0], goal, [{ id: 'plan', kind: 'buy', refId:'buy:cover:柳工:791:stepT', ...goal, at:1 }])).toThrow('改单')
    expect(() => checkRebuyDate(before.ledger, before.ledger.orders[0], '2026-12-23')).toThrow('早于')
    expect(() => checkRebuyDate(before.ledger, before.ledger.orders[0], '2026-12-24')).not.toThrow()
    expect(rec.targetPriceCents).toBe(808)
  })
  it('同价普通回本单不会绕过成本限制，碎步T在缺昨收时可核对，超区间单列', () => {
    const step = book(targets).open[0]
    const ordinary: BuySplit = { ...step, key:'rb:sell:3', orderId:'rb:sell:3', sourceRow:3, targetId:null, strategyMode:'repair', strategyIsDefault:true, qty:100 }
    const splits = [step, ordinary]
    const window = { ...buildBuyWindow({ lots:[], stockName:'柳工', intervalCents:57, range:limitRange(800,'main_10') }), referenceCents:771 }
    const select = (w: typeof window) => selectBuyWindow(buildBuySuggestions(splits, [], [], [], w), w)
    expect(select(window).today).toMatchObject([{ qty:2000, priceCents:791 }])
    expect(select(window).excluded).toMatchObject([{ qty:100 }])
    expect(select({ ...window, marketRange:null }).today).toMatchObject([{ qty:2000 }])
    expect(select({ ...window, marketRange:limitRange(700,'main_10') }).outside).toMatchObject([{ qty:2000 }])
    expect(select({ ...window, referenceCents:810 }).today).toMatchObject([{ qty:2100, mixedStrategy:true }])
    const explicit = { ...step, strategyMode:'repair' as const, strategyIsDefault:true as const }
    expect(selectBuyWindow(buildBuySuggestions([explicit,ordinary],[],[],[],window),window).today).toMatchObject([{ qty:2000 }])
  })
  it('旧数据与新版碎步T都能回读，未知标记不能静默当成底仓', () => {
    const snapshot = prepareBackup({ records:[rec], stocks:[stock], extraTargets:[marker], buyTargets:targets })
    expect(validateBackup(snapshot)).toBeNull()
    expect(prepareBackup(JSON.parse(JSON.stringify(snapshot))).extraTargets).toEqual([marker])
    expect(validateBackup({ ...snapshot, extraTargets:[{ ...marker, strategy:{ ...marker.strategy, variant:'unknown' } }] })).toContain('模式不合法')
  })
  it('价量为绝对值，允许小份额，错误输入不能保存或确认', () => {
    expect(parseTradeAmount('7.91','25','买入','目标')).toEqual({ priceCents:791,qty:25 })
    for (const [p,q] of [['7.915','1'],['0','2'],['-1','100'],['','2000'],['7.91','0'],['7.91','2.5'],['7.91','1e3'],['9999999999999','2000']]) {
      expect(() => parseTradeAmount(p,q,'买入','目标')).toThrow()
      expect(() => parseTradeAmount(p,q,'卖出')).toThrow()
    }
  })
})
