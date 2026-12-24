import { content } from '../../domain/sync/document'
import { compare } from '../../domain/sync/diff'
import { mergeDocuments, validateMerge } from '../../domain/sync/merge'
import { SyncRejected, watchVersions } from './cloud'
import { download, EditorBusy, holdEditor, inspect, observeReplica, upload, ViewChanged, withSyncLock, type LocalView } from './replica'

type Phase = 'off' | 'saved' | 'syncing' | 'idle' | 'review' | 'offline' | 'error'
interface Status { phase: Phase; message: string; realtime: boolean }
let status: Status = {phase:'off',message:'',realtime:false}
const listeners = new Set<() => void>()
export function subscribeStatus(fn: () => void) {
  listeners.add(fn)
  return () => { listeners.delete(fn) }
}
export function syncStatus() { return status }
function announce(next: Partial<Status>) {
  status = { ...status, ...next }
  for (const listener of listeners) listener()
}
let manual = 0
let resume: (()=>void) | undefined
export function pauseForReview() {
  const release = holdEditor()
  manual++
  return () => { release(); manual--; if (!manual) resume?.() }
}
export function dirty(view: LocalView) {
  return !!view.state.pending || !view.state.base || content(view.snapshot) !== content(view.state.base.document.snapshot)
}

/** 观察本机事务、网络与版本通知。所有路径走同一个共同版本比对流程。 */
export function startAutomatic(editing: () => boolean) {
  let stopped = false, running = false, again = false, denied = false
  let timer = 0, subscription = 0
  let view: LocalView | undefined
  let unsubscribe: (()=>void) | undefined
  const enabled = () => !!view?.state.auto && !!view.state.base && !view.hold && !denied && !stopped
  const ready = () => enabled() && !manual && !editing() && !document.hidden && navigator.onLine
  function set(phase: Phase, message: string) { if (!stopped) announce({phase,message}) }
  const offline = () => {
    if (enabled()) set('offline','离线 · 本机已保存，联网后自动核对')
  }
  function schedule(delay = 900) {
    if (!enabled()) return
    clearTimeout(timer)
    timer = window.setTimeout(() => void run(),delay)
  }
  function disconnect() {
    subscription++
    unsubscribe?.()
    unsubscribe = undefined
    announce({realtime:false})
  }
  function connect(current: LocalView) {
    disconnect()
    const ticket = subscription
    void watchVersions(current.state.binding, n=>{
      if (ticket === subscription && n > (view?.state.base?.revision ?? 0)) schedule(250)
    }, live=>{
      if (ticket !== subscription) return
      announce({ realtime:live })
      if (live) schedule(400)
    }).then(stop => {
      if (ticket === subscription) unsubscribe = stop
      else stop()
    }).catch(()=>{ /* 鉴权和网络错误由核对版号的请求呈现。 */ })
  }
  async function sync() {
    if (!ready()) return
    const review = await inspect(ready)
    const {base} = review.state
    if (!ready() || !review.state.auto || !base || !review.cloud || review.hold) { again = true; return }
    const {local,cloud} = review
    const comparison = compare(base.document,local,cloud.document)
    if (comparison === 'same' && base.revision === cloud.revision) {
      set('idle',`已同步 · V${cloud.revision}`)
      return
    }
    set('syncing','正在核对两端台账…')
    if (comparison === 'cloud' || comparison === 'same') {
      validateMerge(cloud.document)
      await download(review,ready)
    } else if (comparison === 'local') {
      if (!local.snapshot.records.length) { set('review','本机台账已空，自动上传已暂停'); return }
      validateMerge(local)
      await upload(review,local,ready)
    } else {
      const result = mergeDocuments(base.document,local,cloud.document)
      if (!result.document) {
        set('review',result.blocked ? '合并未通过核对 · '+result.blocked : `有 ${result.conflicts.length} 组冲突，双方改动都已保留`)
        return
      }
      await upload(review,result.document,ready)
    }
    again = true
  }
  async function run() {
    if (!enabled() || document.hidden || manual) return
    if (!navigator.onLine) { offline(); return }
    if (running) { again=true; return }
    if (editing()) { schedule(2000); return }
    running = true
    try {
      await withSyncLock(sync)
    } catch (error) {
      if (!enabled()) return
      if (!navigator.onLine) offline()
      else if (error instanceof EditorBusy) {
        set('saved','另一窗口正在编辑或核对，暂缓自动同步')
        again=false
        schedule(5000)
      }
      else if (error instanceof ViewChanged || (error instanceof SyncRejected && error.reason === 'STALE_HEAD')) again = true
      else {
        if (error instanceof SyncRejected && error.reason === 'FORBIDDEN') { denied = true; disconnect() }
        set('error',error instanceof Error ? error.message : '自动同步中断，请在云同步页检查。')
        again = false
      }
    } finally {
      running=false
      if (again) { again=false; schedule(1000) }
    }
  }
  const unwatch = observeReplica(current=>{
    if (stopped) return
    const wasEnabled = enabled()
    const oldToken = view?.state.token
    view = current
    if (!current.state.auto) denied=false
    if (!enabled()) {
      if (wasEnabled) disconnect()
      clearTimeout(timer)
      if (current.hold) set('review',current.hold)
      else if (!denied) set('off',current.state.pending ? '有尚未确认的提交' : '自动同步已关闭')
      return
    }
    if (!wasEnabled) connect(current)
    if (!navigator.onLine) { offline(); return }
    if (dirty(current)) set('saved',current.state.pending ? '提交待确认' : '本机已保存，等待同步')
    else if (current.state.base) set('idle',`已同步 · V${current.state.base.revision}`)
    if (!running || oldToken === current.state.token) schedule()
  },error=>{
    denied = true
    disconnect()
    set('error', error instanceof Error ? error.message : '同步信息读取失败，请保留原数据。')
  })
  const refresh = () => schedule(150)
  resume = refresh
  const poll = window.setInterval(()=>schedule(200),60_000)
  window.addEventListener('online',refresh)
  window.addEventListener('offline',offline)
  document.addEventListener('visibilitychange',refresh)
  window.addEventListener('pageshow',refresh)
  return () => {
    stopped=true
    resume=undefined
    disconnect()
    clearTimeout(timer)
    clearInterval(poll)
    unwatch()
    window.removeEventListener('online',refresh)
    window.removeEventListener('offline',offline)
    document.removeEventListener('visibilitychange',refresh)
    window.removeEventListener('pageshow',refresh)
  }
}
