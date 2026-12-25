import { useEffect, useRef, useState } from 'react'
import type { BookingOptions } from '../domain/booking'
import { centsToYuan, type TradeAmount } from '../domain/money'
import { splitAmount } from '../domain/splitAmount'
import { useTradeAmount } from '../ui/useTradeAmount'
import { DateField } from '../ui/DateField'
import { enterSubmit } from '../ui/enterSave'
import { qty, todayIso } from '../ui/format'
import { Button, Input } from '../ui/kit'
import { BookingCheck, useBookingCheck } from './BookingCheck'

interface Props {
  side: 'buy' | 'sell'
  stockName: string
  targetKey: string
  editing: boolean
  initialPrice: number | null
  initialQty: number
  limit: number
  sellPrice?: number | null
  rewardLimit?: number
  onSave?: (amount: TradeAmount) => Promise<void>
  onReset?: () => Promise<void>
  onExecute?: (amount: TradeAmount, date: string, options: BookingOptions, reward: number) => Promise<void>
  onClose: () => void
}

export function SplitRow({ side, stockName, targetKey, editing, initialPrice, initialQty, limit, sellPrice,
  rewardLimit = 0, onSave, onReset, onExecute, onClose }: Props) {
  const buy = side === 'buy'
  const label = buy ? '买入' : '卖出'
  const prefix = 'target-' + side + '-'
  const root = useRef<HTMLDivElement>(null)
  const { priceText, shares: quantity, totalText, changePrice, changeShares, changeTotal, amountError } = useTradeAmount(
    initialPrice == null ? '' : centsToYuan(initialPrice), editing ? String(initialQty) : '', editing ? '' : String(limit))
  const shares = !editing && !quantity.trim() ? String(limit) : quantity
  const [reward, setReward] = useState('')
  const [date, setDate] = useState(todayIso)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  let amount: TradeAmount | undefined
  let validation = ''
  try {
    if (amountError) throw new Error(amountError)
    amount = splitAmount(priceText, shares, label, limit + rewardLimit)
  } catch (e) {
    validation = (e as Error).message
  }
  const check = useBookingCheck(buy ? 'split-rebuy' : 'split-sell', {
    side, stockName, date, priceCents: amount?.priceCents ?? null, qty: Number(shares),
  }, [targetKey, priceText, shares, reward, date])
  const remaining = limit - Number(shares)

  useEffect(() => {
    const input = root.current?.querySelector<HTMLInputElement>('[data-field="target-' + side + '-price"]')
    root.current?.scrollIntoView({ block: 'nearest' })
    input?.focus({ preventScroll: true })
    input?.select()
  }, [side])

  async function submit(action: 'plan' | 'execute' | 'reset') {
    if (busy) return
    setBusy(true)
    try {
      if (action === 'reset') await onReset?.()
      else {
        if (!amount) throw new Error(validation)
        if (action === 'plan') {
          if (!onSave) return
          if (amount.qty > limit) throw new Error('最多可规划 ' + limit + ' 股')
          await onSave(amount)
        } else {
          if (!onExecute) return
          if (!/^[0-9]*$/.test(reward) || Number(reward) > rewardLimit || amount.qty - Number(reward) > limit) throw new Error('请核对成交份数和奖励股数')
          await onExecute(amount, date, check.options(), Number(reward))
          check.completed()
        }
        if (!editing && amount.qty < limit) return
      }
      onClose()
    } catch (e) {
      setError(e instanceof Error ? e.message : '保存失败，请重试')
    } finally { setBusy(false) }
  }

  return (
    <div ref={root} className="form-grid split-row" data-testid="split-row" onChange={() => setError('')} onKeyDown={onSave ? enterSubmit(() => void submit('plan')) : undefined}>
      <div className="rebuy-target-inputs">
        <label><span>目标{label}价（元）</span>
          <Input aria-label="拆分目标价" data-field={prefix + 'price'} inputMode="decimal" value={priceText} onFocus={e => e.target.select()}
            onChange={e => changePrice(e.target.value)} /></label>
        <label><span>最多 {qty(limit)} 股</span>
          <Input aria-label="拆分股数" data-field={prefix + 'qty'} inputMode="numeric" max={limit} placeholder={String(limit)} value={quantity} onFocus={e => e.target.select()}
            onChange={e => changeShares(e.target.value)} /></label>
      </div>
      <div className="rebuy-target-inputs">
        <label><span>金额（元）</span><Input data-field={prefix + 'total'} inputMode="decimal" onFocus={e => e.target.select()}
          value={totalText} onChange={e => changeTotal(e.target.value)} /></label>
        {onExecute && <label><span>成交日期</span><DateField value={date} onChange={setDate} data-field={buy ? 'target-buy-date' : 'tradeDate'} /></label>}
      </div>
      {rewardLimit > 0 && <label><span>成交份数中含奖励股（最多 {qty(rewardLimit)} 股）</span>
        <Input inputMode="numeric" value={reward} placeholder="0" onChange={e => setReward(e.target.value)} /></label>}
      {onExecute && check.candidates.length > 0 && <BookingCheck check={check} compact />}
      {(error || validation) && <div className="tiny up" role="alert">{error || validation}</div>}
      <div className="tiny muted" aria-live="polite">
        {amount && remaining > 0 && <>还可规划 {qty(remaining)} 股。 </>}
        {amount && remaining === 0 && <>本次填满可用份额。 </>}
        {Number.isSafeInteger(remaining) && remaining < 0 && <>已超出可规划数量 {qty(Math.abs(remaining))} 股。 </>}
        {onSave && '拆分或保存只改计划。'}{onExecute && '完成或成交直接记账。'}
        {sellPrice != null && amount && amount.priceCents >= sellPrice && ' 目标买入价不低于原卖出价。'}
      </div>
      {onReset && <Button size="small" data-action="reset-buy-target" disabled={busy} onClick={() => void submit('reset')}>恢复默认价</Button>}
      <div className="row rebuy-actions">
        {onSave && <Button data-action={'save-' + side + '-target'} disabled={busy} onClick={() => void submit('plan')}>{editing ? '保存' : '拆分'}</Button>}
        {onExecute && <Button type="primary" data-emphasis="true" data-action={buy ? 'split-exec' : 'sell-split-exec'} disabled={busy} onClick={() => void submit('execute')}>{editing ? '完成' : '成交'}</Button>}
        <Button data-action="cancel-split" disabled={busy} onClick={onClose}>取消</Button>
      </div>
    </div>
  )
}
