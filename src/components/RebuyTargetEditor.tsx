import { useState } from 'react'
import { centsToYuan, parseTradeAmount, toCents } from '../domain/money'
import type { RebuyDraft } from '../domain/rebuyTargets'
import type { BuySplit } from '../domain/types'
import { useApp } from '../store/useApp'
import { price, qty } from '../ui/format'
import { Button, Input, notificationOpen } from '../ui/kit'
import { enterSubmit } from '../ui/enterSave'

/** 只操作未买回的基础份额。拆分保存目标，成交另行核对价格、份数及日期。 */
export function RebuyTargetEditor({ targets, sellPrice, soldQty, onExecute }: {
  targets: readonly BuySplit[]
  sellPrice: number | null
  soldQty: number
  onExecute: (draft: RebuyDraft) => void
}) {
  const [active, setActive] = useState<string | null | undefined>()
  const editable = targets.filter(t => t.baseRemainingQty > 0)
  const selected = editable.find(t => t.targetId === active) ?? editable[0]
  if (!selected) return null
  return <TargetForm key={JSON.stringify([selected.key, selected.priceCents, selected.baseRemainingQty, selected.executedQty, selected.strategyMode])}
    selected={selected} editable={editable} sellPrice={sellPrice} soldQty={soldQty} onSelect={setActive} onExecute={onExecute} />
}

/** 保留刚拆出的那一档，即使新目标低于其他档，下一次成交也按它预填。 */
function TargetForm({ selected, editable, sellPrice, soldQty, onSelect, onExecute }: {
  selected: BuySplit
  editable: readonly BuySplit[]
  sellPrice: number | null
  soldQty: number
  onSelect: (targetId: string | null) => void
  onExecute: (draft: RebuyDraft) => void
}) {
  const { saveRebuyTarget } = useApp()
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [priceText, setPriceText] = useState<string | null>(null)
  const [shares, setShares] = useState<string | null>(null)
  const targetPrice = priceText ?? centsToYuan(selected.priceCents)
  const targetQty = shares ?? String(selected.baseRemainingQty)
  const remaining = selected.baseRemainingQty - Number(targetQty)
  const enteredPrice = toCents(targetPrice)
  const changed = enteredPrice !== selected.priceCents || Number(targetQty) !== selected.baseRemainingQty
  const stepT = selected.strategyMode === 'stepT'

  function clearInput() {
    setPriceText(null)
    setShares(null)
    setError('')
  }

  function execute() {
    try {
      const initial = parseTradeAmount(targetPrice, targetQty, '买入', '目标')
      if (initial.qty > selected.baseRemainingQty) throw new Error('本档最多可成交 ' + selected.baseRemainingQty + ' 股')
      onExecute({ split: selected, initial })
    } catch (e) {
      setError(e instanceof Error ? e.message : '请核对目标价和份数')
    }
  }

  async function save(reset = false) {
    if (saving) return
    setSaving(true)
    setError('')
    try {
      const goal = reset ? null : parseTradeAmount(targetPrice, targetQty, '买入', '目标')
      const savedId = await saveRebuyTarget(selected, goal)
      clearInput()
      onSelect(savedId)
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

  return (
    <section className="rebuy-targets" data-testid="buy-split-section" aria-label="买入目标">
      <div className="stack tight">
        <div className="tiny muted">卖出 {price(sellPrice)} × {qty(soldQty)} 股 · 待买回 {qty(editable.reduce((sum, t) => sum + t.baseRemainingQty, 0))} 股</div>
        {(editable.length > 1 || stepT) && editable.map(t => (
          <div className="row rebuy-target" data-buy-split={t.key} data-price={t.priceCents} key={t.key}>
            <strong className="num">{stepT ? '待买' : '挂买'} {price(t.priceCents)} × {qty(t.baseRemainingQty)}</strong>
            <div className="acts">
              {editable.length > 1 && <Button size="small" disabled={saving || selected.key === t.key} data-action="select-buy-target" onClick={() => onSelect(t.targetId)}>
                {selected.key === t.key ? '已选' : '选此档'}
              </Button>}
              {stepT && <Button size="small" data-action="complete-step-child" disabled={saving}
                onClick={() => onExecute({ split: t, initial: { priceCents: t.priceCents, qty: t.baseRemainingQty } })}>
                标记完成
              </Button>}
            </div>
          </div>
        ))}
      </div>
      <div className="form-grid" onKeyDown={enterSubmit(() => void save())}>
        <div className="rebuy-target-inputs">
          <label>
            <span>目标买入价（元）</span>
            <Input data-field="target-buy-price" inputMode="decimal" value={targetPrice} onFocus={e => e.target.select()}
              onChange={e => { setPriceText(e.target.value); setError('') }} />
          </label>
          <label>
            <span>买入份数（股）</span>
            <Input data-field="target-buy-qty" inputMode="numeric" value={targetQty} onFocus={e => e.target.select()}
              onChange={e => { setShares(e.target.value); setError('') }} />
          </label>
        </div>
        {error && <div className="tiny up" role="alert">{error}</div>}
        <div className="tiny muted" aria-live="polite">
          {Number.isInteger(remaining) && remaining > 0 && remaining < selected.baseRemainingQty
            ? <>其余 {qty(remaining)} 股仍挂 {price(selected.priceCents)} 元。</>
            : <>拆分只保存目标，确认成交后才入账。</>}
          {sellPrice != null && enteredPrice != null && enteredPrice >= sellPrice && ' 目标买入价不低于原卖出价。'}
        </div>
        <div className="row rebuy-actions">
          <Button data-action="save-buy-target" disabled={saving} onClick={() => void save()}>拆分</Button>
          <Button type="primary" data-emphasis="true" data-action="split-exec" disabled={saving} onClick={execute}>成交</Button>
          {changed ? <Button size="small" disabled={saving} onClick={clearInput}>取消修改</Button>
            : selected.targetId && <Button size="small" data-action="reset-buy-target" disabled={saving} onClick={() => void save(true)}>恢复默认价</Button>}
        </div>
      </div>
    </section>
  )
}
