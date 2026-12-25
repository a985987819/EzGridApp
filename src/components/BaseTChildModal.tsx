/** 两种做T的真实成交。按目标档预填价量，修改子单时保留原成交身份。 */
import type { RebuyDraft } from '../domain/rebuyTargets'
import { useState } from 'react'
import { Button, Input, Modal, notificationOpen } from '../ui/kit'
import { useApp } from '../store/useApp'
import { BookingCheck, useBookingCheck } from './BookingCheck'
import { centsToYuan, parseTradeAmount, toCents } from '../domain/money'
import { enterSubmit } from '../ui/enterSave'
import { DateField } from '../ui/DateField'
import { qty, todayIso } from '../ui/format'
import { serialToIso } from '../domain/defaults'
import { isoToSerial } from '../domain/edit'

/** V9.79：改一笔已有子单时传进来的现值 */
export interface BaseTChildEditing {
  /** RebuyExecution.id */
  id: string
  /** 父底仓做T记录的 sourceRow（取 order / 标题用） */
  sourceRow: number
  stockName: string
  qty: number
  priceCents: number
  /** YYYY-MM-DD */
  dateIso: string
}

type Props = { onClose: () => void } & (
  | (RebuyDraft & { editing?: never })
  | { editing: BaseTChildEditing; split?: never; initial?: never }
)

export function BaseTChildModal({ split, initial, editing, onClose }: Props) {
  const { ledger, recordRebuy, editRebuy } = useApp()
  const { sourceRow, stockName } = editing ?? split
  const order = ledger.orders.find(o => o.sourceRow === sourceRow)
  const modeName = order?.strategyMode === 'stepT' ? '碎步T' : '底仓做T'
  const soldAt = ledger.sells.find(s => s.id === order?.sellExecId)?.soldAt
  const isEdit = editing !== undefined
  const [qText, setQText] = useState(String((editing ?? initial).qty))
  const [pText, setPText] = useState(centsToYuan((editing ?? initial).priceCents))
  const [date, setDate] = useState(isEdit ? editing.dateIso : todayIso())
  const [saving, setSaving] = useState(false)
  const priceCents = toCents(pText)
  const q = Number(qText)
  const normalizedDate = serialToIso(isoToSerial(date))
  const check = useBookingCheck('base-t-child', {
    side: 'buy',
    stockName,
    date: normalizedDate,
    priceCents,
    qty: Number.isInteger(q) && q > 0 ? q : 0,
  }, [sourceRow, split?.key, editing?.id, pText, qText, normalizedDate])

  async function save() {
    if (saving) return
    setSaving(true)
    try {
      const { qty: buyQty, priceCents: p } = parseTradeAmount(pText, qText, '买入')
      const iso = normalizedDate
      if (!iso) throw new Error('回补日期不合法')

      if (isEdit) {
        await editRebuy(editing.id, { qty: buyQty, priceCents: p, dateIso: iso })
        check.completed()
        notificationOpen({
          message: '子单已修改',
          description: `${qty(buyQty)} 股 @ ${centsToYuan(p)} 元 · ${iso}`,
          type: 'success',
        })
        onClose()
        return
      }

      if (!order || order.id !== split.orderId) throw new Error('待买单已变化，请重新打开明细')
      const receipt = await recordRebuy(order, buyQty, p, 0, modeName + '子单', split, check.options(), iso)
      check.completed()
      notificationOpen({
        message: '已记' + modeName + '成交',
        description: `编号 ${receipt.id} · ${qty(buyQty)} 股 @ ${centsToYuan(p)} 元 · ${iso}，仅在本记录详情显示`,
        type: 'success',
      })
      onClose()
    } catch (e) {
      notificationOpen({
        message: isEdit ? '修改成交失败' : '成交未保存',
        description: e instanceof Error ? e.message : String(e),
        type: 'error',
      })
    } finally {
      setSaving(false)
    }
  }

  return (
    <Modal
      open
      className="booking-modal"
      title={`${stockName} · ${modeName}买入成交${isEdit ? '（修改）' : ''}`}
      typewriter={false}
      onClose={() => !saving && onClose()}
      footer={
        <div className="row nowrap" style={{ gap: 8 }}>
          <Button type="primary" data-emphasis="true" data-action="base-t-child-save" style={{ flex: 1 }} disabled={saving} onClick={() => void save()}>{isEdit ? '保存修改' : '确认成交'}</Button>
          <Button disabled={saving} onClick={onClose}>取消</Button>
        </div>
      }
    >
      <div className="stack tight" onKeyDown={split?.strategyMode === 'stepT' ? undefined : enterSubmit(() => void save())}>
        <BookingCheck check={check} compact />
        <p className="tiny muted" style={{ margin: 0 }}>
          {isEdit
            ? '修改成交后，持仓、做T价差与统计日历会重新计算。'
            : split.strategyMode === 'stepT'
              ? '本档待买 ' + qty(split.baseRemainingQty) + ' 股。确认成交后按实际份数扣减，买齐才完成。'
              : (soldAt ? '卖出日 ' + soldAt + '。' : '') + '确认后按实际买入价和份数更新持仓及做T盈利。'}
        </p>
        <div className="form-grid">
          <label>
            <span>实际买入份数（股）</span>
            <Input inputMode="numeric" value={qText} onFocus={e => e.target.select()} onChange={(e) => setQText(e.target.value)} data-field="base-t-child-qty" />
          </label>
          <label>
            <span>实际买入价（元）</span>
            <Input inputMode="decimal" value={pText} onFocus={e => e.target.select()} onChange={(e) => setPText(e.target.value)} data-field="base-t-child-price" />
          </label>
          <label>
            <span>回补日期</span>
            <DateField value={date} onChange={setDate} data-field="base-t-child-date" />
          </label>
        </div>
      </div>
    </Modal>
  )
}
