/**
 * 回补成交（RebuyExecution）「修改 / 删除」弹窗。
 *
 * 先卖后买的订单在「记成交」记下部分回补后，需要能改这一笔的价量日期、或直接删掉它：
 * 删除后待回补数量按剩余重算（卖 400 买 200 → 删掉这 200 → 又需要买 400），改完按新价算账。
 * 走 store 的 editRebuy（原地改，不新增批次）/ removeRebuy（删这笔并回滚单据）。
 *
 * 与底仓做T 子单（BaseTChildModal）分开：那个只挂在父记录详情、新建子单；
 * 这个用于台账/明细里任意一笔回补成交的行内编辑与删除。
 */
import { useState } from 'react'
import { Button, Input, Modal, notificationOpen } from 'animal-island-ui'
import { useApp } from '../store/useApp'
import { centsToYuan, toCents } from '../domain/money'
import { inputOrDefault } from '../domain/formDefaults'
import { serialToIso } from '../domain/defaults'
import { isoToSerial } from '../domain/edit'
import { enterSubmit } from '../ui/enterSave'
import { DateField } from '../ui/DateField'
import { qty } from '../ui/format'

export interface RebuyExecEditing {
  /** RebuyExecution.id */
  id: string
  /** 父卖单/回补单的 sourceRow（标题定位用） */
  sourceRow: number
  stockName: string
  qty: number
  priceCents: number
  /** 成交时刻（毫秒时间戳），用来预填日期 */
  at: number
}

function localIso(at: number): string {
  const d = new Date(at)
  if (Number.isNaN(d.getTime())) return ''
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

export function RebuyExecModal({
  editing,
  onClose,
  startDelete = false,
}: {
  editing: RebuyExecEditing
  onClose: () => void
  /** 从台账/明细行的「删除」直接进来时，省掉一次点击，直接停在确认删除态 */
  startDelete?: boolean
}) {
  const { editRebuy, removeRebuy, recordNo } = useApp()
  const [qText, setQText] = useState(String(editing.qty))
  const [pText, setPText] = useState(centsToYuan(editing.priceCents))
  const [date, setDate] = useState(localIso(editing.at))
  const [saving, setSaving] = useState(false)
  const [confirming, setConfirming] = useState(startDelete)

  const no = recordNo.of(editing.sourceRow)
  const titleTail = no === null ? `第 ${editing.sourceRow} 行` : `第 ${no} 笔`

  async function save() {
    if (saving) return
    setSaving(true)
    try {
      const q = Number(inputOrDefault(qText, String(editing.qty)))
      const p = toCents(inputOrDefault(pText, centsToYuan(editing.priceCents)))
      if (!Number.isInteger(q) || q <= 0) throw new Error('回补股数要填正整数')
      if (p === null || p <= 0) throw new Error('回补价不合法')
      const iso = serialToIso(isoToSerial(date))
      if (!iso) throw new Error('回补日期不合法')
      await editRebuy(editing.id, { qty: q, priceCents: p, dateIso: iso })
      notificationOpen({
        message: '回补成交已修改',
        description: `${qty(q)} 股 @ ${centsToYuan(p)} 元 · ${iso}，已按新价重算`,
        type: 'success',
      })
      onClose()
    } catch (e) {
      notificationOpen({ message: '修改回补成交失败', description: e instanceof Error ? e.message : String(e), type: 'error' })
    } finally {
      setSaving(false)
    }
  }

  async function remove() {
    if (saving) return
    setSaving(true)
    try {
      await removeRebuy(editing.id)
      notificationOpen({ message: '已删除这笔回补成交', description: '待回补数量已按剩余重算', type: 'success' })
      onClose()
    } catch (e) {
      notificationOpen({ message: '删除回补成交失败', description: e instanceof Error ? e.message : String(e), type: 'error' })
    } finally {
      setSaving(false)
    }
  }

  return (
    <Modal
      open
      className="booking-modal"
      title={`${editing.stockName} · ${titleTail} · 回补成交${confirming ? '（确认删除）' : ''}`}
      typewriter={false}
      onClose={() => !saving && onClose()}
      footer={
        <div className="row nowrap" style={{ gap: 8, alignItems: 'center' }}>
          {confirming ? (
            <Button danger data-action="rebuy-exec-delete-confirm" disabled={saving} onClick={() => void remove()}>
              确认删除
            </Button>
          ) : (
            <Button danger type="text" data-action="rebuy-exec-delete" disabled={saving} onClick={() => setConfirming(true)}>
              删除这笔
            </Button>
          )}
          <div className="spacer" />
          <Button type="primary" data-emphasis="true" data-action="rebuy-exec-save" disabled={saving} onClick={() => void save()}>
            保存
          </Button>
          <Button disabled={saving} onClick={onClose}>
            取消
          </Button>
        </div>
      }
    >
      <div className="stack tight" data-testid="rebuy-exec-modal" onKeyDown={enterSubmit(() => void save())}>
        <p className="tiny muted" style={{ margin: 0 }}>
          改的是这一笔真实回补：价、量、日期都会重算持仓、回本链与统计。删除后这部分又回到待回补，可以重新挂单。
        </p>
        <div className="form-grid">
          <label>
            <span>回补股数</span>
            <Input value={qText} onChange={(e) => setQText(e.target.value)} placeholder={String(editing.qty)} data-field="rebuy-exec-qty" />
          </label>
          <label>
            <span>回补价（元）</span>
            <Input value={pText} onChange={(e) => setPText(e.target.value)} placeholder={centsToYuan(editing.priceCents)} data-field="rebuy-exec-price" />
          </label>
          <label>
            <span>回补日期</span>
            <DateField value={date} onChange={setDate} data-field="rebuy-exec-date" />
          </label>
        </div>
      </div>
    </Modal>
  )
}
