import { useEffect, useRef, useState } from 'react'
import { Button, Card } from '../../ui/kit'
import { saveTextWithNotice } from '../../ui/saveFileNotice'
import { content, ledgerForSync, validCode } from '../../domain/sync/document'
import type { LedgerSnapshot } from '../../domain/ledgerSnapshot'
import { configured, devices, identify, pair, type Device } from '../../store/sync/cloud'
import { activate, checkpoint, download, inspect, localView, upload, switchToLocalLedger, usingCloud, type LocalView, type Review } from '../../store/sync/replica'

const message = (error: unknown) => error instanceof Error ? error.message : '操作未完成，请检查网络或本机可用空间。'
function totals(s: LedgerSnapshot) {
  const v = ledgerForSync(s).totals
  return `${v.rows} 条 · 净持仓 ${v.netQty} 股 · 已实现 ${(v.profitCents / 100).toFixed(2)} 元`
}
function useAction() {
  const lock = useRef(false)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')
  async function run(action: () => Promise<string | void>) {
    if (lock.current) return
    lock.current = true
    setBusy(true)
    setNotice('正在处理…')
    try { setNotice((await action()) || '') } catch (error) { setNotice(message(error)) }
    finally { lock.current = false; setBusy(false) }
  }
  return { busy, run, setNotice, status: notice && <p className="sync-notice" role="status">{notice}</p> }
}

function Connect() {
  const [id, setId] = useState('')
  const [name, setName] = useState('')
  const [code, setCode] = useState('')
  const { busy, run, status } = useAction()
  const connect = (create: boolean) => run(async () => {
    setId(await identify())
    const result = await pair(code, name, create)
    if (typeof result === 'string') return result
    if (!window.confirm(`已获授权。打开 ${result.name} 的同步副本？\n首次打开会复制原本机台账，后续使用已保存的副本。原台账保留，核对版本后才传输交易数据。`)) return '已取消打开，原本机台账保持不变。'
    await activate(result)
  })
  const invalid = busy || !validCode(code) || !name.trim()
  return <Card><div className="stack tight">
    <strong>本机台账 · 未启用同步</strong>
    <p className="hint-block">仅同步主台账和核算设置。资产规划、自选、页面偏好和每日快照留在本机。请先导出完整备份。</p>
    {!configured ? <p role="status">站点尚未配置主台账 Supabase 项目。本机功能照常使用。</p> : <>
      <label>设备名称<input maxLength={40} value={name} onChange={e => setName(e.target.value)} placeholder="如 我的手机" autoComplete="off" /></label>
      <label>固定 9 位同步码<input value={code} onChange={e => setCode(e.target.value.trim())} inputMode="numeric" autoComplete="off" placeholder="保留开头的 0" aria-invalid={!!code && !validCode(code)} /></label>
      {code && !validCode(code) && <small>请填写 9 位数字。</small>}
      <Button block type="primary" disabled={invalid} onClick={() => void connect(false)}>加入账本</Button>
      <p className="hint-block">新设备须在原设备核对编号并批准。批准后，再点一次加入账本。</p>
      <details><summary>首次建账</summary><div className="stack tight">
        <p className="hint-block">先获取本机编号，在 Supabase 授予该编号一次建账许可。请保留原设备的浏览器数据。</p>
        <Button block disabled={busy} onClick={() => void run(async () => { setId(await identify()) })}>获取本机编号</Button>
        <Button block disabled={!id || invalid} onClick={() => void connect(true)}>创建同步账本</Button>
      </div></details>
      {id && <div>本机编号 <code data-testid="sync-device-id">{id}</code></div>}
      {status}
    </>}
  </div></Card>
}

function DeviceList({ view }: { view: LocalView }) {
  const { binding } = view.state
  const [rows, setRows] = useState<Device[]>([])
  const { busy, run, status } = useAction()
  const change = (device: Device, action: 'approve' | 'reject' | 'revoke') => run(async () => {
    const label = {approve:'允许读写整个账本',reject:'拒绝申请',revoke:'撤销云端读写权限，已下载的副本会保留'}[action]
    if (!window.confirm(`${device.name}\n${device.deviceId}\n请与设备上显示的完整编号核对。确定${label}？`)) return
    setRows(await devices(binding, action, device.requestId))
    return '设备权限已更新。'
  })
  return <Card><div className="stack tight">
    <strong>{binding.name} · {binding.owner ? '账本所有者' : '已配对设备'}</strong>
    <details><summary>查看同步码与本机编号</summary>
      <p>同步码 <code>{binding.code}</code></p><p>本机编号 <code>{binding.deviceId}</code></p>
    </details>
    {binding.owner && <>
      <Button block disabled={busy} onClick={() => void run(async () => { setRows(await devices(binding)); return '设备列表已更新。' })}>刷新设备与申请</Button>
      {status}
      {rows.filter(d => !d.owner).map(d => <div className="stack tight sync-entry" key={d.requestId}>
        <strong>{d.name} · {d.state === 'pending' ? '待审批' : '已授权'}</strong>
        <code>{d.deviceId}</code>
        <div className="row">
          {d.state === 'pending' ? <>
            <Button disabled={busy} onClick={() => void change(d, 'approve')}>批准</Button>
            <Button disabled={busy} onClick={() => void change(d, 'reject')}>拒绝</Button>
          </> : <Button disabled={busy} onClick={() => void change(d, 'revoke')}>撤销授权</Button>}
        </div>
      </div>)}
    </>}
  </div></Card>
}

function Connected() {
  const [view, setView] = useState<LocalView>()
  const [review, setReview] = useState<Review>()
  const { busy, run, status, setNotice } = useAction()
  useEffect(() => { void localView().then(setView, error => setNotice(message(error))) }, [setNotice])
  const check = () => run(async () => {
    setReview(undefined)
    const next = await inspect()
    setView(next)
    setReview(next)
    return next.cloud ? '已读取云端版本。' : '云端暂无数据，请从有交易记录的设备首次上传。'
  })
  const apply = (direction: 'push' | 'pull') => run(async () => {
    if (!review) return
    const n = review.cloud?.revision ?? 0
    const warning = direction === 'push' ? `确定将当前副本提交到云端？其他授权设备可读取全部台账。${n ? '云端当前内容将被整份替换。' : ''}`
      : `确定采用云端 V${n}？本机同步副本将被替换，原本机台账保留。`
    if (!window.confirm(warning)) return
    setReview(undefined)
    try {
      if (direction === 'push') await upload(review)
      else await download(review)
      return '已同步。'
    } finally { setView(await localView()) }
  })
  const same = review?.cloud && content(review.snapshot) === content(review.cloud.document.snapshot)
  return <>
    <Card><div className="stack tight">
      <strong>主台账 · {view?.state.base ? `共同版本 V${view.state.base.revision}` : '待首次核对'}</strong>
      {view && <span>本机副本 · {totals(view.snapshot)}</span>}
      {view?.state.syncedAt && <small>上次同步 {new Date(view.state.syncedAt).toLocaleString()}</small>}
      {view?.hold && <p className="sync-notice">{view.hold}</p>}
      {view?.state.pending && <p>上次提交尚未确认。再次检查将用原编号重试。</p>}
      <Button block type="primary" disabled={busy || !view} onClick={() => void check()}>检查差异</Button>
      {status}
      {review && <>
        {review.cloud && <strong>云端 V{review.cloud.revision} · {totals(review.cloud.document.snapshot)}</strong>}
        {same ? (review.state.base?.revision === review.cloud?.revision && !review.hold ? <span>两端数据一致。</span> :
          <Button block disabled={busy} onClick={() => void apply('pull')}>确认共同版本</Button>) : <>
          {review.cloud && <Button block disabled={busy} onClick={() => void apply('pull')}>采用云端版本</Button>}
          {!!review.snapshot.records.length && <Button block disabled={busy} onClick={() => void apply('push')}>{review.cloud ? '采用本机整份数据' : '首次上传台账'}</Button>}
        </>}
      </>}
      {view?.checkpoint && <Button block disabled={busy} onClick={() => void run(async () => {
        const data = await checkpoint()
        await saveTextWithNotice('grid-before-sync.json', JSON.stringify(data), 'application/json;charset=utf-8')
      })}>导出上次替换前的副本</Button>}
    </div></Card>
    {view && <DeviceList view={view} />}
    <Button block disabled={busy} onClick={() => {
      if (window.confirm('切回原本机台账并停止该副本的同步？副本及未同步交易会保留在本浏览器，输入同一同步码可重新打开。')) switchToLocalLedger()
    }}>切回原本机台账</Button>
  </>
}
export default function ManageSync() {
  return <div className="stack sync-page" data-testid="ledger-sync">{usingCloud ? <Connected /> : <Connect />}</div>
}
