import { useState } from 'react'
import type { BookingOptions } from '../domain/booking'
import type { TradeAmount } from '../domain/money'
import { rebuyTargetLimit } from '../domain/rebuyTargets'
import type { BuySplit } from '../domain/types'
import { useApp } from '../store/useApp'
import { bookingDraft, clearBookingDraft } from '../ui/bookingDraft'
import { price, qty, todayIso } from '../ui/format'
import { Button, notificationOpen } from '../ui/kit'
import { SplitModal } from './SplitModal'

export function RebuyTargetEditor({ targets, sellPrice, soldQty }: {
  targets: readonly BuySplit[]
  sellPrice: number | null
  soldQty: number
}) {
  const { saveRebuyTarget, ledger, recordRebuy } = useApp()
  const [active, setActive] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const editable = targets.filter(t => t.baseRemainingQty > 0)
  if (!editable.length) return null
  const selected = editable.find(t => t.key === active)
  const close = () => setActive(null)

  async function execute(target: BuySplit, amount: TradeAmount, date: string, options: BookingOptions, reward: number) {
    const order = ledger.orders.find(o => o.id === target.orderId)
    if (!order) throw new Error('待买单已变化')
    await recordRebuy(order, amount.qty, amount.priceCents, reward, undefined, target, options, date, !!target.targetId)
    notificationOpen({ message: '已买回 ' + price(amount.priceCents) + ' × ' + qty(amount.qty) + ' 股', type: 'success' })
  }

  async function complete(t: BuySplit) {
    if (busy) return
    setBusy(true)
    try {
      const date = todayIso()
      const commandId = bookingDraft('split-rebuy', JSON.stringify([t.key, t.executedQty, t.priceCents, t.baseRemainingQty, date]))
      await execute(t, { priceCents: t.priceCents, qty: t.baseRemainingQty }, date, { commandId }, 0)
      clearBookingDraft('split-rebuy')
    } catch (e) {
      setActive(t.key)
      notificationOpen({ message: '成交未保存', description: e instanceof Error ? e.message : '请核对目标价和份数', type: 'error' })
    } finally { setBusy(false) }
  }

  return (
    <section className="rebuy-targets" data-testid="buy-split-section" aria-label="买入目标">
      <div className="tiny muted">卖出 {price(sellPrice)} × {qty(soldQty)} 股 · 待买回 {qty(editable.reduce((sum, t) => sum + t.baseRemainingQty, 0))} 股</div>
      {editable.sort((a,b) => Number(!a.targetId) - Number(!b.targetId)).map(t => (
        <div key={t.key} className="row rebuy-target" data-buy-split={t.key} data-price={t.priceCents}>
          <strong className="num">{t.targetId ? '待买' : '剩余'} {price(t.priceCents)} × {qty(t.baseRemainingQty)}</strong>
          <div className="acts">
            <Button size="small" disabled={busy} data-action={t.targetId ? 'edit-step-child' : 'open-buy-split'} onClick={() => setActive(t.key)}>{t.targetId ? '编辑' : '拆分'}</Button>
            <Button size="small" disabled={busy} data-action={t.targetId ? 'complete-step-child' : 'complete-buy-default'} onClick={() => void complete(t)}>{t.targetId ? '完成' : '成交'}</Button>
          </div>
        </div>
      ))}
      {selected && <SplitModal key={JSON.stringify([selected.key, selected.priceCents, selected.baseRemainingQty, selected.executedQty, selected.strategyMode])}
        side="buy" stockName={selected.stockName} targetKey={selected.key} editing={!!selected.targetId}
        initialPrice={selected.priceCents} initialQty={selected.baseRemainingQty} limit={rebuyTargetLimit(selected, editable)}
        sellPrice={sellPrice} rewardLimit={selected.qty - selected.baseRemainingQty} onClose={close}
        onSave={async amount => {
          await saveRebuyTarget(selected, amount, !!selected.targetId)
          notificationOpen({ message: '已保存买入目标', description: price(amount.priceCents) + ' × ' + qty(amount.qty) + ' 股，未记成交', type: 'success' })
        }}
        onReset={selected.targetId ? async () => {
          await saveRebuyTarget(selected, null, true)
          notificationOpen({ message: '已恢复默认买入价', type: 'success' })
        } : undefined}
        onExecute={(amount, date, options, reward) => execute(selected, amount, date, options, reward)} />}
    </section>
  )
}
