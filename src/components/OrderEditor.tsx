import { useState } from 'react'
import { allocatePlan, bookingContributions } from '../domain/booking'
import { inputOrDefault } from '../domain/formDefaults'
import { isTMode } from '../domain/gridStrategy'
import type { TargetRow } from '../domain/merge'
import { centsToYuan, parseTradeAmount, toCents, type TradeAmount } from '../domain/money'
import { lotLabel, recordNoLabel } from '../domain/recordNo'
import type { BuySuggestion } from '../domain/suggestions'
import type { BuySplit, RebuyOrder } from '../domain/types'
import { useApp } from '../store/useApp'
import { useAutoUpdateHold } from '../ui/appUpdateSafety'
import { bookingFailure } from '../ui/bookingDraft'
import { enterSubmit } from '../ui/enterSave'
import { qty, todayIso } from '../ui/format'
import { Button, Input } from '../ui/kit'
import { useTradeAmount } from '../ui/useTradeAmount'
import { BookingCheck, useBookingCheck } from './BookingCheck'

interface PlanDraft {
  kind: 'plan'
  side: 'buy' | 'sell'
  row: TradeAmount
  refId: string
  price?: number | null
  quantity?: number | null
  excludedReason?: string
  members?: { key: string; qty: number; availableQty?: number }[]
  planRefs?: string[]
}

export type OrderDraft = { rowKey: string; stockName: string } & (
  | PlanDraft
  | { kind: 'exec'; side: 'buy'; order: RebuyOrder; split: BuySplit; row: TradeAmount }
  | { kind: 'trade'; side: 'buy'; row: BuySuggestion }
  | { kind: 'trade'; side: 'sell'; row: TargetRow }
)

export function OrderEditor({ draft, onClose }: { draft: OrderDraft; onClose: () => void }) {
  useAutoUpdateHold(true)
  const { recordNo, recordBuySuggestion, recordLotSales, recordRebuy, savePlans } = useApp()
  const { side, stockName, kind, row } = draft
  const plan = kind === 'plan' ? draft : null
  const defaultPrice = centsToYuan(row.priceCents)
  const defaultQty = String(row.qty)
  const defaultReward = kind === 'exec' ? Math.max(0, row.qty - draft.split.baseRemainingQty) : 0
  const [reward, setReward] = useState('')
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const { priceText, shares, totalText, amountError, changePrice, changeShares, changeTotal } = useTradeAmount(
    plan?.price ? centsToYuan(plan.price) : '', plan?.quantity ? String(plan.quantity) : '', defaultQty, defaultPrice)
  const actualPrice = inputOrDefault(priceText, defaultPrice)
  const actualShares = inputOrDefault(shares, defaultQty)
  const actualQty = Number(actualShares)
  const date = todayIso()
  const check = useBookingCheck(kind === 'exec' ? 'order-rebuy' : 'order-trade', {
    side, stockName, date, priceCents: amountError ? null : toCents(actualPrice), qty: Number.isSafeInteger(actualQty) && actualQty > 0 ? actualQty : 0,
  }, [draft, priceText, shares, reward, date])

  async function submit(clear = false) {
    if (saving) return
    setSaving(true)
    try {
      if (clear && plan) {
        // 撞价合并后须同时清除成员计划与沿改价追踪到的旧计划。
        const refs = new Set(plan.planRefs)
        if (plan.members && plan.members.length > 1) {
          for (const member of plan.members) refs.add(member.key)
        } else refs.add(plan.refId)
        await savePlans(side, [], [...refs])
      } else {
        if (amountError) throw new Error(amountError)
        const { qty: count, priceCents } = parseTradeAmount(actualPrice, actualShares, side === 'buy' ? '买入' : '卖出', plan ? '目标' : '实际')
        if (kind === 'plan') {
          const members = draft.members && draft.members.length > 1 ? draft.members : null
          const available = side === 'sell' ? draft.members?.[0]?.availableQty : undefined
          if (!members && available !== undefined && count > available) throw new Error('计划量最多 ' + qty(available) + ' 股')
          const allocated = members ? allocatePlan(count > row.qty
            ? members.map(member => ({ key: member.key, qty: member.availableQty ?? member.qty }))
            : members, count) : [{ key: draft.refId, qty: count }]
          await savePlans(side, allocated.map(member => ({ ...member, priceCents })), side === 'buy' ? draft.planRefs : undefined)
        } else {
          if (kind === 'exec') {
            const rewardQty = Number(inputOrDefault(reward, String(defaultReward)))
            if (!Number.isInteger(rewardQty) || rewardQty < 0) throw new Error('奖励股数不合法')
            await recordRebuy(draft.order, count, priceCents, rewardQty, undefined, draft.split, check.options(), date)
          } else {
            if (count > row.qty) throw new Error('本次最多记录 ' + row.qty + ' 股')
            if (side === 'buy') await recordBuySuggestion(draft.row.sources, count, priceCents, date, check.options())
            else await recordLotSales(draft.row.targets.map(t => ({ lotId: t.lotId, targetId: t.id, qty: t.qty })), count, priceCents, date, check.options())
          }
          check.completed()
        }
      }
      onClose()
    } catch (e) {
      setError(plan ? (e instanceof Error ? e.message : String(e)) : bookingFailure(e))
    } finally { setSaving(false) }
  }

  return <div className="stack tight order-inline-editor" data-testid="order-editor" onClick={e => e.stopPropagation()}
    onChange={() => setError('')} onKeyDown={enterSubmit(() => void submit())}>
    {plan?.excludedReason && <p className="tiny muted" data-testid="plan-excluded-reason">未纳入推荐，{plan.excludedReason}。</p>}
    {!plan && <div className="tiny muted hint-block">{stockName} · {date} · {side === 'buy' ? '买入' : '卖出'}成交</div>}
    <div className="rebuy-target-inputs">
      <label><span>{plan ? (side === 'buy' ? '买入价（元）' : '卖出价（元）') : '实际成交价'}</span>
        <Input inputMode="decimal" data-field={kind + 'Price'} value={priceText} placeholder={defaultPrice}
          onFocus={e => e.target.select()} onChange={e => changePrice(e.target.value)} /></label>
      <label><span>{kind === 'exec' ? '本次回补股数' : '数量（股）'}</span>
        <Input inputMode="numeric" data-field={kind + 'Qty'} value={shares} placeholder={defaultQty}
          onFocus={e => e.target.select()} onChange={e => changeShares(e.target.value)} /></label>
      <label><span>金额（元）</span>
        <Input inputMode="decimal" data-field={kind + 'Total'} value={totalText}
          onFocus={e => e.target.select()} onChange={e => changeTotal(e.target.value)} /></label>
      {kind === 'exec' && !isTMode(draft.order.strategyMode) && <label><span>其中奖励股数</span>
        <Input inputMode="numeric" value={reward} placeholder={String(defaultReward)} onChange={e => setReward(e.target.value)} data-field="execReward" />
      </label>}
    </div>
    {!plan && <BookingCheck check={check} compact />}
    {kind === 'trade' && <details className="tiny" data-testid="booking-contributions"><summary>本次来源分配</summary>
      {side === 'buy' ? bookingContributions(draft.row.sources, actualQty).map((s, i) => (
        <div key={i}>{recordNoLabel(s.row, recordNo)} · {s.kind === 'next' ? '可选下一轮' : draft.row.sellFirst ? '基础回补及所含奖励' : '可选再买'} · {qty(s.qty)} 股</div>
      )) : bookingContributions(draft.row.targets, actualQty).map(t => (
        <div key={t.id}>{lotLabel(t.lotId, recordNo)} · 卖出 {qty(t.qty)} 股</div>
      ))}
    </details>}
    {(amountError || error) && <div role="alert" className="tiny up">{amountError || error}</div>}
    <div className="row">
      <Button size="small" type="primary" data-action={kind + '-save'} data-emphasis="true" disabled={saving} onClick={() => void submit()}>{kind === 'trade' ? '保存成交' : '保存'}</Button>
      <Button size="small" disabled={saving} onClick={onClose}>取消</Button>
      {plan && <Button size="small" disabled={saving} data-action="clear-order-plan" onClick={() => void submit(true)}>清除改单（恢复建议）</Button>}
    </div>
  </div>
}
