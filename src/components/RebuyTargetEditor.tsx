import { useState } from 'react'
import { centsToYuan, parseTradeAmount, toCents } from '../domain/money'
import { rebuyTargetLimit } from '../domain/rebuyTargets'
import type { BuySplit } from '../domain/types'
import { useApp } from '../store/useApp'
import { price, qty, todayIso } from '../ui/format'
import { Button, Input, notificationOpen } from '../ui/kit'
import { enterSubmit } from '../ui/enterSave'
import { DateField } from '../ui/DateField'
import { BookingCheck, useBookingCheck } from './BookingCheck'

export function RebuyTargetEditor({ targets, sellPrice, soldQty }: {
  targets: readonly BuySplit[]
  sellPrice: number | null
  soldQty: number
}) {
  const [active, setActive] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const editable = targets.filter(t => t.baseRemainingQty > 0)
  if (!editable.length) return null
  const editing = editable.find(t => t.targetId && t.targetId === active)
  return (
    <section className="rebuy-targets" data-testid="buy-split-section" aria-label="买入目标">
      <div className="tiny muted">卖出 {price(sellPrice)} × {qty(soldQty)} 股 · 待买回 {qty(editable.reduce((sum, t) => sum + t.baseRemainingQty, 0))} 股</div>
      {editable.filter(t => t.targetId !== null || !editing).sort((a,b) => Number(!a.targetId) - Number(!b.targetId)).map(t => (
        <TargetForm key={JSON.stringify([t.key, t.priceCents, t.baseRemainingQty, t.executedQty, t.strategyMode, editing === t])}
          selected={t} editable={editable} sellPrice={sellPrice} onSelect={setActive} busy={busy} setBusy={setBusy}
          expanded={!t.targetId || editing === t} hideActions={!!editing} />
      ))}
    </section>
  )
}

function TargetForm({ selected, editable, sellPrice, onSelect, busy: saving, setBusy: setSaving, expanded, hideActions }: {
  selected: BuySplit
  editable: readonly BuySplit[]
  sellPrice: number | null
  onSelect: (targetId: string | null) => void
  busy: boolean
  setBusy: (value: boolean) => void
  expanded: boolean
  hideActions: boolean
}) {
  const { saveRebuyTarget, ledger, recordRebuy } = useApp()
  const [date, setDate] = useState<string | null>(null)
  const [reward, setReward] = useState('')
  const [error, setError] = useState('')
  const [targetPrice, setPriceText] = useState(centsToYuan(selected.priceCents))
  const [targetQty, setShares] = useState(String(selected.baseRemainingQty))
  const editing = selected.targetId !== null
  const limit = rebuyTargetLimit(selected, editable)
  const remaining = limit - Number(targetQty)
  const enteredPrice = toCents(targetPrice)
  const changed = enteredPrice !== selected.priceCents || Number(targetQty) !== selected.baseRemainingQty
  const check = useBookingCheck('split-rebuy', {
    side: 'buy', stockName: selected.stockName, date: date ?? todayIso(), priceCents: enteredPrice, qty: Number(targetQty),
  }, [selected.key, selected.executedQty, targetPrice, targetQty, reward, date ?? todayIso()])

  function clearInput() {
    setPriceText(centsToYuan(selected.priceCents))
    setShares(String(selected.baseRemainingQty))
    setDate(null)
    setReward('')
    setError('')
  }

  async function execute() {
    if (saving) return
    setSaving(true)
    try {
      const amount = parseTradeAmount(targetPrice, targetQty, '买入')
      const order = ledger.orders.find(o => o.id === selected.orderId)
      if (!order) throw new Error('待买单已变化')
      if (!/^[0-9]*$/.test(reward)) throw new Error('奖励股数不合法')
      if (amount.qty - Number(reward) > limit) throw new Error('本档最多可成交 ' + limit + ' 股')
      await recordRebuy(order, amount.qty, amount.priceCents, Number(reward), undefined, selected, check.options(), date ?? todayIso(), editing)
      check.completed()
      onSelect(null)
      notificationOpen({ message: '已买回 ' + price(amount.priceCents) + ' × ' + qty(amount.qty) + ' 股', type: 'success' })
    } catch (e) {
      const message = e instanceof Error ? e.message : '请核对目标价和份数'
      if (expanded) setError(message)
      else {
        onSelect(selected.targetId)
        notificationOpen({ message: '成交未保存', description: message, type: 'error' })
      }
    } finally { setSaving(false) }
  }

  async function save(reset = false) {
    if (saving) return
    setSaving(true)
    setError('')
    try {
      const goal = reset ? null : parseTradeAmount(targetPrice, targetQty, '买入', '目标')
      await saveRebuyTarget(selected, goal, editing)
      clearInput()
      onSelect(null)
      notificationOpen({
        message: goal ? '已保存买入目标' : '已恢复默认买入价',
        description: goal ? price(goal.priceCents) + ' × ' + qty(goal.qty) + ' 股，未记成交' : '仅恢复本档未成交的份数',
        type: 'success',
      })
    } catch (e) {
      setError(e instanceof Error ? e.message : '保存失败，请重试')
    } finally {
      setSaving(false)
    }
  }

  return <div className="stack tight">
    {editing && <div className="row rebuy-target" data-buy-split={selected.key} data-price={selected.priceCents}>
      <strong className="num">待买 {price(selected.priceCents)} × {qty(selected.baseRemainingQty)}</strong>
      {!hideActions && <div className="acts">
        <Button size="small" disabled={saving} data-action="edit-step-child" onClick={() => onSelect(selected.targetId)}>编辑</Button>
        <Button size="small" disabled={saving} data-action="complete-step-child" onClick={() => void execute()}>完成</Button>
      </div>}
    </div>}
    {expanded && (
      <div className="form-grid" onKeyDown={enterSubmit(() => void save())}>
        <div className="rebuy-target-inputs">
          <label>
            <span>目标买入价（元）</span>
            <Input data-field="target-buy-price" inputMode="decimal" value={targetPrice} onFocus={e => e.target.select()}
              onChange={e => { setPriceText(e.target.value); setError('') }} />
          </label>
          <label>
            <span>最多 {qty(limit)} 股</span>
            <Input data-field="target-buy-qty" inputMode="numeric" max={limit} value={targetQty} onFocus={e => e.target.select()}
              onChange={e => { setShares(e.target.value); setError('') }} />
          </label>
        </div>
        <label><span>成交日期</span><DateField value={date ?? todayIso()} onChange={setDate} data-field="target-buy-date" /></label>
        {selected.qty > selected.baseRemainingQty && <label><span>成交份数中含奖励股</span>
          <Input inputMode="numeric" value={reward} placeholder="0" onChange={e => setReward(e.target.value)} /></label>}
        {check.candidates.length > 0 && <BookingCheck check={check} compact />}
        {error && <div className="tiny up" role="alert">{error}</div>}
        <div className="tiny muted" aria-live="polite">
          {Number.isInteger(remaining) && remaining > 0 && remaining < limit
            ? <>还可规划 {qty(remaining)} 股</>
            : <>拆分只保存计划，完成或成交直接记账。</>}
          {sellPrice != null && enteredPrice != null && enteredPrice >= sellPrice && ' 目标买入价不低于原卖出价。'}
        </div>
        <div className="row rebuy-actions">
          <Button data-action="save-buy-target" disabled={saving} onClick={() => void save()}>{editing ? '保存' : '拆分'}</Button>
          <Button type="primary" data-emphasis="true" data-action="split-exec" disabled={saving} onClick={() => void execute()}>{editing ? '完成' : '成交'}</Button>
          {editing && <Button disabled={saving} onClick={() => onSelect(null)}>取消</Button>}
          {changed && !editing ? <Button size="small" disabled={saving} onClick={clearInput}>取消修改</Button>
            : selected.targetId && <Button size="small" data-action="reset-buy-target" disabled={saving} onClick={() => void save(true)}>恢复默认价</Button>}
        </div>
      </div>
    )}
  </div>
}
