import { useState, type ReactNode } from 'react'
import { serialToIso } from '../domain/defaults'
import { isoToSerial } from '../domain/edit'
import { centsToYuan, parseTradeAmount } from '../domain/money'
import { useApp } from '../store/useApp'
import { useAutoUpdateHold } from '../ui/appUpdateSafety'
import { DateField } from '../ui/DateField'
import { enterSubmit } from '../ui/enterSave'
import { localIso, qty } from '../ui/format'
import { Button, Input } from '../ui/kit'
import { useTradeAmount } from '../ui/useTradeAmount'

export interface RebuyExecEditing {
  id: string
  sourceRow: number
  stockName: string
  qty: number
  priceCents: number
  at: number
}

export function RebuyExecRow({ execution, tChild = false, locked = false, children }: {
  execution: RebuyExecEditing
  tChild?: boolean
  locked?: boolean
  children: ReactNode
}) {
  const [draft, setDraft] = useState<{ editing: RebuyExecEditing; startDelete: boolean } | null>(null)
  if (locked) return <>{children}</>
  if (draft) return <RebuyExecEditor {...draft} tChild={tChild} onClose={() => setDraft(null)} />
  return <>
    {children}
    <div className="acts">
      <Button size="small" type={tChild ? undefined : 'text'} data-action={tChild ? 'base-t-child-edit' : 'rebuy-exec-edit'}
        data-child-id={execution.id} onClick={() => setDraft({ editing: execution, startDelete: false })}>{tChild ? '修改' : '编辑'}</Button>
      <Button size="small" type="text" danger data-action="rebuy-exec-remove"
        onClick={() => setDraft({ editing: execution, startDelete: true })}>{tChild ? '撤销' : '删除'}</Button>
    </div>
  </>
}

/** 已成交回补与做T子单共用行内表单，挂单页只调整价量。 */
export function RebuyExecEditor({ editing, onClose, startDelete = false, hideDate = false, tChild = false }: {
  editing: RebuyExecEditing
  onClose: () => void
  startDelete?: boolean
  hideDate?: boolean
  tChild?: boolean
}) {
  useAutoUpdateHold(true)
  const { executions, editRebuy, removeRebuy } = useApp()
  const { priceText, shares, totalText, changePrice, changeShares, changeTotal, amountError } =
    useTradeAmount(centsToYuan(editing.priceCents), String(editing.qty))
  const [date, setDate] = useState(localIso(editing.at))
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const prefix = tChild ? 'base-t-child-' : 'rebuy-exec-'

  async function submit() {
    if (saving) return
    setSaving(true)
    try {
      const current = executions.find(e => e.id === editing.id)
      if (!current || current.at !== editing.at || current.qty !== editing.qty || current.priceCents !== editing.priceCents) {
        throw new Error('成交数据已变化，请取消后重新核对')
      }
      if (startDelete) await removeRebuy(editing.id)
      else {
        if (amountError) throw new Error(amountError)
        const amount = parseTradeAmount(priceText, shares, '买入')
        const dateIso = hideDate ? localIso(editing.at) : serialToIso(isoToSerial(date))
        if (!dateIso) throw new Error('回补日期不合法')
        await editRebuy(editing.id, { ...amount, dateIso })
      }
      onClose()
    } catch (e) {
      setError(e instanceof Error ? e.message : '操作失败，请重试')
    } finally {
      setSaving(false)
    }
  }

  return <div className="form-grid" style={{ width: '100%', minWidth: 0 }} data-testid="rebuy-exec-editor"
    onKeyDown={startDelete ? undefined : enterSubmit(() => void submit())} onChange={() => setError('')}>
    {startDelete ? <div>撤销 {localIso(editing.at)} 回补 {centsToYuan(editing.priceCents)} × {qty(editing.qty)} 股？</div> : <>
      <div className="rebuy-target-inputs">
        <label><span>回补价（元）</span>
          <Input inputMode="decimal" value={priceText} onFocus={e => e.target.select()} onChange={e => changePrice(e.target.value)} data-field={prefix + 'price'} />
        </label>
        <label><span>回补股数</span>
          <Input inputMode="numeric" value={shares} onFocus={e => e.target.select()} onChange={e => changeShares(e.target.value)} data-field={prefix + 'qty'} />
        </label>
      </div>
      <label><span>金额（元）</span>
        <Input inputMode="decimal" value={totalText} onFocus={e => e.target.select()} onChange={e => changeTotal(e.target.value)} data-field={prefix + 'total'} />
      </label>
      {!hideDate && <label><span>回补日期</span><DateField value={date} onChange={setDate} data-field={prefix + 'date'} /></label>}
    </>}
    {(error || amountError) && <div role="alert" className="tiny up">{error || amountError}</div>}
    <div className="row rebuy-actions">
      {startDelete
        ? <Button danger data-action="rebuy-exec-delete-confirm" disabled={saving} onClick={() => void submit()}>确认删除</Button>
        : <Button type="primary" data-emphasis="true" data-action={prefix + 'save'} disabled={saving} onClick={() => void submit()}>保存</Button>}
      <Button disabled={saving} onClick={onClose}>取消</Button>
    </div>
  </div>
}
