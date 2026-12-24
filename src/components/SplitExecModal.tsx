/** 回本链按档记真实成交，基础股和奖励股分别核对额度。 */
import { useState } from 'react'
import { Button, Input, Modal, notificationOpen } from '../ui/kit'
import { useApp } from '../store/useApp'
import { BookingCheck, useBookingCheck } from './BookingCheck'
import { centsToYuan, parseTradeAmount, toCents, type TradeAmount } from '../domain/money'
import { serialToIso } from '../domain/defaults'
import { isoToSerial } from '../domain/edit'
import { DateField } from '../ui/DateField'
import { enterSubmit } from '../ui/enterSave'
import { qty, todayIso } from '../ui/format'
import type { BuySplit } from '../domain/types'

export function SplitExecModal({ split, initial, onClose }: { split: BuySplit; initial?: TradeAmount; onClose: () => void }) {
  const { ledger, recordRebuy } = useApp()
  const order = ledger.orders.find((o) => o.id === split.orderId)
  const soldAt = ledger.sells.find(s => s.id === order?.sellExecId)?.soldAt
  const [qText, setQText] = useState(String(initial?.qty ?? split.baseRemainingQty))
  const [pText, setPText] = useState(centsToYuan(initial?.priceCents ?? split.priceCents))
  const [rText, setRText] = useState('')
  const [date, setDate] = useState(todayIso)
  const normalizedDate = serialToIso(isoToSerial(date))
  const reward = split.qty - split.baseRemainingQty
  const [saving, setSaving] = useState(false)

  const check = useBookingCheck('split-rebuy', {
    side: 'buy',
    stockName: split.stockName,
    date: normalizedDate,
    priceCents: toCents(pText),
    qty: Number.isSafeInteger(Number(qText)) ? Number(qText) : 0,
  }, [split.key, qText, pText, rText, normalizedDate])

  async function save() {
    if (saving) return
    setSaving(true)
    try {
      if (!order) throw new Error('待买单已变化，请重新打开明细')
      const { qty: q, priceCents: p } = parseTradeAmount(pText, qText, '买入')
      const r = Number(rText.trim() || '0')
      if (!/^\d*$/.test(rText.trim()) || !Number.isSafeInteger(r)) throw new Error('奖励股数不合法')
      if (!normalizedDate) throw new Error('回补日期不合法')
      const receipt = await recordRebuy(order, q, p, r, undefined, split, check.options(), normalizedDate)
      check.completed()
      notificationOpen({
        message: '已记这一档的成交',
        description: `编号 ${receipt.id} · ${qty(q)} 股 @ ${centsToYuan(p)} 元`,
        type: 'success',
      })
      onClose()
    } catch (e) {
      notificationOpen({ message: '记录失败', description: e instanceof Error ? e.message : String(e), type: 'error' })
    } finally {
      setSaving(false)
    }
  }

  return (
    <Modal
      open
      className="booking-modal"
      title={`${split.stockName} · 买入成交`}
      typewriter={false}
      onClose={() => !saving && onClose()}
      footer={
        <div className="row nowrap" style={{ gap: 8 }}>
          <Button type="primary" data-emphasis="true" data-action="split-exec-save" style={{ flex: 1 }} disabled={saving} onClick={() => void save()}>确认成交</Button>
          <Button disabled={saving} onClick={onClose}>取消</Button>
        </div>
      }
    >
      <div className="stack tight" onKeyDown={enterSubmit(() => void save())}>
        <BookingCheck check={check} compact />
        <p className="tiny muted" style={{ margin: 0 }}>
          卖出日 {soldAt ?? '未填'}，本档待买回 {qty(split.baseRemainingQty)} 股。
          {reward > 0 && <>最多另买 {qty(reward)} 股奖励股，计入本次买入总数。</>}
        </p>
        <div className="form-grid">
          <label>
            <span>实际买入份数（股）</span>
            <Input inputMode="numeric" value={qText} onFocus={e => e.target.select()} onChange={(e) => setQText(e.target.value)} data-field="split-exec-qty" />
          </label>
          <label>
            <span>实际买入价（元）</span>
            <Input inputMode="decimal" value={pText} onFocus={e => e.target.select()} onChange={(e) => setPText(e.target.value)} data-field="split-exec-price" />
          </label>
          <label>
            <span>回补日期</span>
            <DateField value={date} onChange={setDate} data-field="split-exec-date" />
          </label>
          {reward > 0 && <label>
            <span>其中的奖励股数（默认 0）</span>
            <Input inputMode="numeric" value={rText} onChange={(e) => setRText(e.target.value)} placeholder="0" data-field="split-exec-reward" />
          </label>}
        </div>
      </div>
    </Modal>
  )
}
