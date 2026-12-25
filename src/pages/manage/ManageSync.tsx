import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { Button, Card } from '../../ui/kit'
import { buildManageHash } from '../../ui/nav'
import { useAutoUpdateHold, withAutoUpdateHold } from '../../ui/appUpdateSafety'
import { saveTextWithNotice } from '../../ui/saveFileNotice'
import { content, ledgerForSync, validCode, type CloudVersion, type SyncDocument } from '../../domain/sync/document'
import { SyncMerge } from './SyncMerge'
import { compare, differences, type Comparison } from '../../domain/sync/diff'
import { describeSummary, SyncDifferences } from './SyncDifferences'
import { centsToYuan } from '../../domain/money'
import type { LedgerSnapshot } from '../../domain/ledgerSnapshot'
import { configured, devices, identify, pair, remote, type Device, type VersionInfo } from '../../store/sync/cloud'
import { activate, checkpoint, download, inspect, localView, observeReplica, setAutomatic, upload, switchToLocalLedger, usingCloud, type LocalView, type Review } from '../../store/sync/replica'
import { dirty, pauseForReview, subscribeStatus, syncStatus } from '../../store/sync/automatic'

const message = (error: unknown) => error instanceof Error ? error.message : '操作未完成，请检查网络或本机可用空间。'
function totals(s: LedgerSnapshot) {
  const v = ledgerForSync(s).totals
  return `${v.rows} 条 · 净持仓 ${v.netQty} 股 · 已实现 ${centsToYuan(v.profitCents)} 元`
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
    try { setNotice((await withAutoUpdateHold(action)) || '') } catch (error) { setNotice(message(error)) }
    finally { lock.current = false; setBusy(false) }
  }
  return { busy, run, setNotice, status: notice && <p className="sync-notice" role="status">{notice}</p> }
}

function Connect() {
  const [id, setId] = useState('')
  const [name, setName] = useState('')
  const [code, setCode] = useState('')
  useAutoUpdateHold(!!(name || code))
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

function Changes({ review }: { review: Review }) {
  const { local, cloud, state: { base } } = review
  const lists = useMemo(() => {
    if (!base) return cloud ? [{ title:'本机 → 云端', changes:differences(local,cloud.document,false) }] : []
    return [
      { title:`V${base.revision} → 本机`, changes:differences(base.document,local) },
      ...(cloud && base.revision !== cloud.revision ? [{ title:`V${base.revision} → 云端`, changes:differences(base.document,cloud.document) }] : []),
    ]
  }, [base,local,cloud])
  return <>{lists.map(list => <SyncDifferences key={list.title} {...list} />)}</>
}

function VersionHistory({ review, busy, restore }: { review: Review; busy: boolean; restore: (v: CloudVersion) => void }) {
  const { status, run, busy: loading } = useAction()
  const [rows, setRows] = useState<VersionInfo[]>([])
  const [preview, setPreview] = useState<CloudVersion>()
  const latest = review.cloud!
  const list = useMemo(() => preview ? differences(latest.document,preview.document) : [], [latest,preview])
  const unchanged = preview && content(latest.document.snapshot) === content(preview.document.snapshot)
  const request = () => run(async () => {
    setPreview(undefined)
    const result = await remote(review.state.binding).history()
    if (result[0]?.revision !== latest.revision) throw new Error('云端版本已变化，请先重新检查差异。')
    setRows(result)
  })
  return <details className="sync-entry">
    <summary>查看和恢复云端历史</summary>
    <div className="stack tight">
      <p className="hint-block">保留最近 30 版及近 30 天每天的末版，按上海日期去重。恢复会另存为新版本。</p>
      <Button block disabled={busy || loading} onClick={() => void request()}>读取历史版本</Button>
      {status}
      {!!rows.length && <label>版本与设备<select aria-label="版本与设备" value={preview?.revision ?? ''} disabled={busy || loading}
        onChange={event => {
          const n = Number(event.target.value)
          setPreview(undefined)
          if (n) void run(async () => { setPreview(await remote(review.state.binding).read(n)) })
        }}>
        <option value="">请选择要核对的历史版本</option>
        {rows.map(row => <option key={row.revision} value={row.revision} disabled={row.revision === latest.revision}>
          V{row.revision} · {new Date(row.at).toLocaleString()} · {row.name}{row.revision === latest.revision ? '（当前）' : ''}
        </option>)}
      </select></label>}
      {preview && <>
        <strong>历史 V{preview.revision} · {totals(preview.document.snapshot)}</strong>
        <small>当时提交 · {describeSummary(rows.find(row => row.revision === preview.revision)!.changes)}</small>
        <SyncDifferences title={`当前 → V${preview.revision}`} changes={list} />
        {unchanged ? <p>已与当前版本一致。</p> : <Button block disabled={busy || loading} onClick={() => restore(preview)}>恢复为新版本</Button>}
      </>}
    </div>
  </details>
}

function Connected() {
  const [view, setView] = useState<LocalView>()
  const [review, setReview] = useState<Review>()
  const { busy, run, status, setNotice } = useAction()
  const auto = useSyncExternalStore(subscribeStatus,syncStatus)
  const reviewing = busy || !!review
  useAutoUpdateHold(!!review)
  useEffect(() => reviewing ? pauseForReview() : undefined,[reviewing])
  useEffect(() => observeReplica(setView,error => setNotice(message(error))),[setNotice])
  const toggle = () => run(async () => {
    if (!view) return
    const enable = !view.state.auto
    if (enable && !window.confirm('开启自动同步？联网时会上传已保存的台账改动，并接收其他授权设备的变动。发生冲突时会暂停等待核对。')) return
    setReview(undefined)
    await setAutomatic(enable)
    return enable ? '已开启自动同步。' : '已关闭自动同步，本机仍可正常记账。'
  })
  const check = () => run(async () => {
    if (view?.state.pending && !window.confirm('上次提交尚未确认。继续检查会先重试原提交，内容为当时保存的台账。之后的本机更改仍会保留。是否继续？')) return
    setReview(undefined)
    const next = await inspect()
    setReview(next)
    return next.cloud ? '已读取云端版本。' : '云端暂无数据，请从有交易记录的设备首次上传。'
  })
  const apply = (direction: 'push' | 'pull') => run(async () => {
    if (!review) return
    const n = review.cloud?.revision ?? 0
    const warning = direction === 'push' ? `确定将当前副本提交到云端？其他授权设备可读取全部台账。${n ? '云端当前内容将被整份替换。' : ''}`
      : comparison === 'same' ? `两端内容一致，确认将 V${n} 作为共同版本？`
        : `确定采用云端 V${n}？本机同步副本将被替换，原本机台账保留。`
    if (!window.confirm(warning)) return
    setReview(undefined)
    try {
      if (direction === 'push') await upload(review)
      else await download(review)
      return '已同步。'
    } finally { setView(await localView()) }
  })
  const restore = (version: CloudVersion) => run(async () => {
    if (!review?.cloud || !window.confirm(`确认把 V${version.revision} 的内容恢复为新版本？当前 V${review.cloud.revision} 仍可从历史查看。其他授权设备会收到这次变更。`)) return
    setReview(undefined)
    try {
      await upload(review, version.document)
      return `已用 V${version.revision} 的内容创建新版本。`
    } finally { setView(await localView()) }
  })
  const merge = (result: SyncDocument) => run(async () => {
    if (!review?.cloud || !window.confirm(`确定合并到云端 V${review.cloud.revision}？\n${totals(result.snapshot)}\n本机将保留一份替换前备份。`)) return
    setReview(undefined)
    try {
      await upload(review,result)
      return '已按核对结果合并。'
    } finally { setView(await localView()) }
  })
  const comparison = useMemo<Comparison | undefined>(() => review && compare(review.state.base?.document ?? null, review.local, review.cloud?.document ?? null), [review])
  const aligned = comparison === 'same' && review?.state.base?.revision === review?.cloud?.revision && !review?.hold
  return <>
    <Card><div className="stack tight">
      <strong>主台账 · {view?.state.base ? `共同版本 V${view.state.base.revision}` : '待首次核对'}</strong>
      {view && <span>本机副本 · {totals(view.snapshot)}</span>}
      {view?.state.syncedAt && <small>上次同步 {new Date(view.state.syncedAt).toLocaleString()}</small>}
      {view?.hold && <p className="sync-notice">{view.hold}</p>}
      {view?.state.pending && <p>上次提交尚未确认。再次检查将用原编号重试。</p>}
      {view?.state.base && <>
        {view.state.auto ? <small role="status" data-testid="auto-sync-status">{review ? '核对中，已暂缓自动写入' : auto.message} · {auto.realtime ? '实时通知已连接' : '定期核对'}</small>
          : <small>{dirty(view) ? '本机有未同步更改' : '手动同步'}</small>}
        <Button block disabled={busy || (!!view.hold && !view.state.auto)} onClick={()=>void toggle()}>{view.state.auto ? '关闭自动同步' : '开启自动同步'}</Button>
      </>}
      <Button block type="primary" disabled={busy || !view} onClick={() => void check()}>检查差异</Button>
      {review && <Button block disabled={busy} onClick={()=>{setReview(undefined);setNotice('')}}>结束核对</Button>}
      {status}
      {review && <>
        {review.cloud && <strong>云端 V{review.cloud.revision} · {totals(review.cloud.document.snapshot)}</strong>}
        {aligned ? <>
          <span>两端数据一致。</span>
          <VersionHistory review={review} busy={busy} restore={v => void restore(v)} />
        </> : comparison === 'same' ? <Button block disabled={busy} onClick={() => void apply('pull')}>确认共同版本</Button> : <>
          {comparison === 'first' && review.cloud && !!review.snapshot.records.length && <p className="sync-notice">两端尚无共同版本。请先核对差异，再选择一份作为基准。</p>}
          {comparison === 'both' && <p className="sync-notice">两端都已修改，暂不覆盖。请展开核对双方差异。{review.hold && '整份恢复或清空后，请先备份再选择要保留的版本。'}</p>}
          <Changes review={review} />
          {comparison === 'both' && !review.hold && <SyncMerge review={review} busy={busy} submit={d=>void merge(d)} />}
          {review.cloud && (!review.snapshot.records.length || (comparison !== 'both' && comparison !== 'local')) && <Button block disabled={busy} onClick={() => void apply('pull')}>采用云端版本</Button>}
          {!!review.snapshot.records.length && comparison !== 'both' && comparison !== 'cloud' && <Button block disabled={busy} onClick={() => void apply('push')}>{review.cloud ? '采用本机整份数据' : '首次上传台账'}</Button>}
          {review.cloud && !!review.snapshot.records.length && (comparison === 'local' || comparison === 'both' || comparison === 'cloud') && <details>
            <summary>整份替换与放弃更改</summary>
            <p className="hint-block">整份替换会放弃另一份中的独有改动。建议先导出本机完整备份。云端旧版按历史策略保留。</p>
            {comparison !== 'cloud' && <Button block disabled={busy} onClick={() => void apply('pull')}>放弃本机改动，采用云端</Button>}
            {!!review.snapshot.records.length && comparison !== 'local' && <Button block disabled={busy} onClick={() => void apply('push')}>放弃云端改动，采用本机</Button>}
          </details>}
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
  return <div className="stack sync-page" data-testid="ledger-sync">
    {usingCloud ? <Connected /> : <Connect />}
    <a href={buildManageHash({section:'guide',doc:'grid-sync'})}>查看配对、合并和恢复说明</a>
  </div>
}
