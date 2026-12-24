import { useState } from 'react'
import { bookingContributions } from '../domain/booking'
import { inputOrDefault } from '../domain/formDefaults'
import { centsToYuan, parseTradeAmount, toCents, type TradeAmount } from '../domain/money'
import { lotLabel, recordNoLabel } from '../domain/recordNo'
import type { BuySuggestion } from '../domain/suggestions'
import type { SellTarget } from '../domain/types'
import { useApp } from '../store/useApp'
import { bookingFailure } from '../ui/bookingDraft'
import { DateField } from '../ui/DateField'
import { enterSubmit } from '../ui/enterSave'
import { qty, todayIso } from '../ui/format'
import { Button, Input, Modal, notificationOpen } from '../ui/kit'
import { BookingCheck, useBookingCheck } from './BookingCheck'

export type TradeBooking =
  | { side: 'buy'; row: BuySuggestion }
  | { side: 'sell'; row: TradeAmount & { targets: SellTarget[] }; initial?: TradeAmount }

/** 挂单与明细共用同一套来源分配、重复检查和成交回执。明细独立传入实际预填值，保留原档上限。 */
export function TradeBookingModal({ trade, onClose }: { trade: TradeBooking; onClose: () => void }) {
  const { recordNo, recordBuySuggestion, recordLotSales } = useApp()
  const stockName = trade.side === 'buy' ? trade.row.stockName : trade.row.targets[0].stockName
  const initial = trade.side === 'sell' ? trade.initial : undefined
  const [priceText, setPrice] = useState(initial ? centsToYuan(initial.priceCents) : '')
  const [shares, setShares] = useState(initial ? String(initial.qty) : '')
  const [date, setDate] = useState(todayIso)
  const [saving, setSaving] = useState(false)
  const actualPrice = initial ? priceText : inputOrDefault(priceText, centsToYuan(trade.row.priceCents))
  const actualShares = initial ? shares : inputOrDefault(shares, String(trade.row.qty))
  const actualQty = Number(actualShares)
  const check = useBookingCheck('order-trade', {
    side: trade.side, stockName, date, priceCents: toCents(actualPrice), qty: Number.isSafeInteger(actualQty) && actualQty > 0 ? actualQty : 0,
  }, [trade, priceText, shares, date])

  async function save() {
    if (saving) return
    setSaving(true)
    try {
      const amount = parseTradeAmount(actualPrice, actualShares, trade.side === 'buy' ? '买入' : '卖出')
      if (amount.qty > trade.row.qty) throw new Error('本次最多记录 ' + trade.row.qty + ' 股')
      if (!date) throw new Error('成交日期不合法')
      const receipt = trade.side === 'buy'
        ? await recordBuySuggestion(trade.row.sources, amount.qty, amount.priceCents, date, check.options())
        : await recordLotSales(trade.row.targets.map(t => ({ lotId: t.lotId, targetId: t.id, qty: t.qty })), amount.qty, amount.priceCents, date, check.options())
      check.completed()
      onClose()
      notificationOpen({ message: '成交已记录', description: '本次 ' + qty(receipt.qty) + ' 股，可在明细 → 成交流水核对。', type: 'success' })
    } catch (e) {
      notificationOpen({ message: '记录失败', description: bookingFailure(e), type: 'error' })
    } finally {
      setSaving(false)
    }
  }

  return (
    <Modal className="booking-modal" open title={trade.side === 'sell' ? '记卖出成交' : '记买入成交'} typewriter={false}
      onClose={() => !saving && onClose()}
      footer={<div className="row">
        <Button type="primary" data-action="trade-save" data-emphasis="true" disabled={saving} onClick={() => void save()}>
          {saving ? '保存中…' : initial ? '确认成交' : '保存成交'}
        </Button>
        <Button disabled={saving} onClick={onClose}>取消</Button>
      </div>}>
      <div onKeyDown={enterSubmit(() => void save())}>
        <p className="tiny muted" style={{ marginTop: 0 }}>{stockName} · 本档 {qty(trade.row.qty)} 股，部分成交后剩余份数继续挂单。</p>
        <div className="form-grid">
          <label><span>实际成交价</span>
            <Input value={priceText} inputMode="decimal" onFocus={e => e.target.select()} onChange={e => setPrice(e.target.value)}
              placeholder={initial ? undefined : centsToYuan(trade.row.priceCents)} data-field="tradePrice" />
          </label>
          <label><span>实际成交量</span>
            <Input value={shares} inputMode="numeric" onFocus={e => e.target.select()} onChange={e => setShares(e.target.value)}
              placeholder={initial ? undefined : String(trade.row.qty)} data-field="tradeQty" />
          </label>
          <label><span>成交日期</span><DateField value={date} onChange={setDate} data-field="tradeDate" /></label>
        </div>
        <BookingCheck check={check} compact={!!initial} />
        {!initial && <div className="hint-block" data-testid="booking-contributions"><strong>本次来源分配</strong>
          {trade.side === 'buy' ? bookingContributions(trade.row.sources, actualQty).map((s, i) => (
            <div className="tiny" key={i}>{recordNoLabel(s.row, recordNo)} · {s.kind === 'next' ? '可选下一轮' : trade.row.sellFirst ? '基础回补及所含奖励' : '可选再买'} · {qty(s.qty)} 股</div>
          )) : bookingContributions(trade.row.targets, actualQty).map(t => (
            <div className="tiny" key={t.id}>{lotLabel(t.lotId, recordNo)} · 卖出 {qty(t.qty)} 股</div>
          ))}
        </div>}
      </div>
    </Modal>
  )
}
