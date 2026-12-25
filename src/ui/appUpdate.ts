import { useSyncExternalStore } from 'react'
import { canAutoUpdate } from './appUpdateSafety'
import { parseRelease, type AppRelease } from './release'

export const CURRENT_RELEASE = __APP_BUILD__
const BASE = import.meta.env.BASE_URL
const LAST_KEY = `ezgrid-release:${BASE}`
const RECEIPT_KEY = `ezgrid-update:${BASE}`
const CHECK_INTERVAL = 5 * 60_000
const RECEIPT_TTL = 10 * 60_000
interface UpdateReceipt { from: string; target: string; at: number; previousAutoAt?: number }
type Phase = 'idle' | 'checking' | 'current' | 'available' | 'updating' | 'error' | 'development'
export interface UpdateState {
  phase: Phase
  latest: AppRelease | null
  checkedAt: number | null
  verified: boolean
  message: string
  result: 'updated' | 'refreshed' | 'mismatch' | null
}

function readPrevious(): Pick<UpdateState, 'latest' | 'checkedAt'> {
  let latest: AppRelease | null = null, checkedAt: number | null = null
  try {
    const saved = JSON.parse(localStorage.getItem(LAST_KEY) ?? 'null') as { release: unknown; at: number } | null
    if (saved && Number.isFinite(saved.at)) { latest = parseRelease(saved.release, BASE); checkedAt = saved.at }
  } catch { /* Private mode or old storage cannot prevent application startup. */ }
  return { latest, checkedAt }
}

function readReceipt(): UpdateReceipt | null {
  let receipt: UpdateReceipt | null = null
  try { receipt = JSON.parse(sessionStorage.getItem(RECEIPT_KEY) ?? 'null') as UpdateReceipt | null; sessionStorage.removeItem(RECEIPT_KEY) } catch { /* URL receipt is a fallback when sessionStorage is unavailable. */ }
  const url = new URL(location.href)
  const fromUrl = url.searchParams.get('_ezupdate')?.split('.')
  if (!receipt && fromUrl && [3, 4].includes(fromUrl.length)) {
    receipt = { target: fromUrl[0], from: fromUrl[1], at: Number(fromUrl[2]), previousAutoAt: Number(fromUrl[3]) || undefined }
  }
  if (url.searchParams.has('_ezupdate')) { url.searchParams.delete('_ezupdate'); history.replaceState(history.state, '', url) }
  if (!receipt || !Number.isFinite(receipt.at)) return null
  const age = Date.now() - receipt.at
  return age >= 0 && age < RECEIPT_TTL ? receipt : null
}

const previous = readReceipt()
function updateResult(): UpdateState['result'] {
  if (!previous) return null
  if (previous.target !== CURRENT_RELEASE.buildId) return 'mismatch'
  return previous.from === previous.target ? 'refreshed' : 'updated'
}

let state: UpdateState = { phase: import.meta.env.DEV ? 'development' : 'idle', ...readPrevious(), result: updateResult(), verified: false, message: '' }
const listeners = new Set<() => void>()
const publish = (patch: Partial<UpdateState>) => { state = { ...state, ...patch }; listeners.forEach(fn => fn()) }
const subscribe = (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn) } }
export function useAppUpdate(): UpdateState { return useSyncExternalStore(subscribe, () => state) }

let started = false
let running: Promise<AppRelease | null> | null = null
let retryTimer: ReturnType<typeof setTimeout> | undefined
let navigating = false
const pause = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))
async function within<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try { return await Promise.race([promise, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(message)), ms) })]) }
  finally { clearTimeout(timer) }
}

function backgroundCheck() {
  if (document.visibilityState === 'visible') void checkLatestVersion()
}

// 等待时只检查本页的编辑状态。可启用后重新联网核对，避免使用编辑前的发布信息。
function waitForIdle(force: boolean) {
  if (document.visibilityState !== 'visible' || !navigator.onLine) return
  if (canAutoUpdate()) void runUpdate(force)
  else retryTimer = setTimeout(() => waitForIdle(force), 1_000)
}

function deferIfBusy(force: boolean): boolean {
  if (canAutoUpdate({ manual: force })) return false
  publish({ phase: 'available', message: '资源已准备好，当前操作结束后自动刷新。' })
  retryTimer = setTimeout(() => waitForIdle(force), 1_000)
  return true
}

export function startAppUpdater() {
  if (started || import.meta.env.DEV) return
  started = true
  if ('serviceWorker' in navigator) {
    // 其他标签接管后，本页仍按自身的编辑状态决定何时切换。
    navigator.serviceWorker.addEventListener('controllerchange', backgroundCheck)
  }
  document.addEventListener('visibilitychange', backgroundCheck)
  window.addEventListener('pageshow', event => { if (event.persisted) backgroundCheck() })
  window.addEventListener('online', backgroundCheck)
  window.addEventListener('offline', () => {
    clearTimeout(retryTimer)
    publish({ phase: 'error', verified: false, message: '当前离线，无法确认线上版本。联网后自动检查。' })
  })
  setInterval(backgroundCheck, CHECK_INTERVAL)
  backgroundCheck()
}

async function fetchLatest(): Promise<AppRelease> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 12_000)
  try {
    const url = new URL(`${BASE}version.json`, location.origin)
    url.searchParams.set('check', `${Date.now()}-${Math.random().toString(36).slice(2)}`)
    const response = await fetch(url, { cache: 'no-store', signal: controller.signal, headers: { Accept: 'application/json' } })
    if (!response.ok) throw new Error(`版本检查返回 ${response.status}`)
    const release = parseRelease(await response.json(), BASE)
    const at = Date.now()
    try { localStorage.setItem(LAST_KEY, JSON.stringify({ release, at })) } catch { /* optional display cache */ }
    publish({ latest: release, checkedAt: at, verified: true })
    return release
  } finally { clearTimeout(timer) }
}

const errorMessage = (error: unknown) => error instanceof Error && error.name !== 'AbortError' ? error.message : '网络请求超时，请稍后重试'

/** 自动检查和手动操作共用一次请求，防止回到前台、联网和切换控制器同时触发刷新。 */
export function checkLatestVersion(): Promise<AppRelease | null> {
  return runUpdate(false)
}

export async function updateToLatest(force = false): Promise<void> {
  await runUpdate(force)
}

function runUpdate(force: boolean): Promise<AppRelease | null> {
  if (import.meta.env.DEV || navigating) return Promise.resolve(null)
  if (running) return running
  clearTimeout(retryTimer)
  running = checkAndApply(force).finally(() => { running = null })
  return running
}

function registerWorker(target: AppRelease, force: boolean) {
  const url = new URL(`${BASE}sw.js`, location.origin)
  url.searchParams.set('build', target.buildId)
  if (force) url.searchParams.set('force', String(Date.now()))
  return within(navigator.serviceWorker.register(url, { scope: BASE, updateViaCache: 'none' }), 25_000, '更新脚本下载超时，请联网后重试')
}

async function verifyEntry(target: AppRelease) {
  const url = new URL(`${BASE}index.html`, location.origin)
  url.searchParams.set('_ezupdate', String(Date.now()))
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 12_000)
  try {
    const response = await fetch(url, { cache: 'no-store', signal: controller.signal })
    const html = new DOMParser().parseFromString(await response.text(), 'text/html')
    if (!response.ok || html.querySelector('meta[name="ezgrid-build"]')?.getAttribute('content') !== target.buildId) {
      throw new Error('线上页面与版本信息尚未一致，请稍后重试')
    }
  } finally { clearTimeout(timer) }
}

function workerVersion(worker: ServiceWorker): Promise<AppRelease | null> {
  return new Promise(resolve => {
    const channel = new MessageChannel()
    const finish = (value: AppRelease | null) => { clearTimeout(timer); channel.port1.close(); resolve(value) }
    const timer = setTimeout(() => finish(null), 1500)
    channel.port1.onmessage = ({ data }) => { try { finish(parseRelease(data, BASE)) } catch { finish(null) } }
    try { worker.postMessage({ type: 'EZGRID_VERSION' }, [channel.port2]) } catch { finish(null) }
  })
}

async function targetWorker(reg: ServiceWorkerRegistration, target: AppRelease): Promise<ServiceWorker> {
  const deadline = Date.now() + 45_000
  let idleSince = Date.now()
  let rechecked = false
  while (Date.now() < deadline) {
    for (const worker of [reg.waiting, reg.active]) {
      if (worker && ['installed', 'activated'].includes(worker.state) && (await workerVersion(worker))?.buildId === target.buildId) return worker
    }
    if (!navigator.onLine) throw new Error('下载过程中网络已断开，当前页面仍保留，请联网后重试')
    if (reg.installing) idleSince = Date.now()
    else if (!rechecked) {
      // 分批发布时，上次用新地址注册的可能仍是旧脚本。同一地址再次 register 会直接复用。
      rechecked = true
      await within(reg.update(), 25_000, '更新脚本检查超时，请稍后重试')
      idleSince = Date.now()
    } else if (Date.now() - idleSince > 3000) {
      throw new Error('线上版本号与已下载资源尚未一致，可能正在发布，请稍后重试')
    }
    await pause(200)
  }
  throw new Error('新版资源尚未完整准备好，可能正在发布或下载失败；当前版本保留，请重试')
}

async function activateTarget(worker: ServiceWorker, target: AppRelease): Promise<void> {
  if (worker.state === 'installed') worker.postMessage({ type: 'SKIP_WAITING' })
  const deadline = Date.now() + 12_000
  while (Date.now() < deadline) {
    const controller = navigator.serviceWorker.controller
    if (controller?.state === 'activated' && (await workerVersion(controller))?.buildId === target.buildId) return
    await pause(100)
  }
  throw new Error('新版尚未接管页面，请稍后重试')
}

function retryDelay(target: AppRelease): number {
  if (!previous) return 0
  // 本标签已尝试同一目标却仍加载了旧页面。允许用户手动重试，自动流程先冷却。
  if (previous.target === target.buildId) return Math.max(0, previous.at + RECEIPT_TTL - Date.now())
  // 允许正常发布后立即回滚，限制不同节点短时间内交替返回两个版本造成的刷新循环。
  if (previous.previousAutoAt && previous.previousAutoAt <= previous.at) {
    return Math.max(0, previous.previousAutoAt + 60_000 - Date.now())
  }
  return 0
}

function refreshPage(target: AppRelease, force: boolean) {
  const receipt: UpdateReceipt = { from: CURRENT_RELEASE.buildId, target: target.buildId, at: Date.now() }
  if (!force && previous && previous.from !== previous.target) receipt.previousAutoAt = previous.at
  try { sessionStorage.setItem(RECEIPT_KEY, JSON.stringify(receipt)) } catch { /* URL carries a fallback receipt. */ }
  const url = new URL(location.href)
  const fields = [receipt.target, receipt.from, receipt.at]
  if (receipt.previousAutoAt) fields.push(receipt.previousAutoAt)
  url.searchParams.set('_ezupdate', fields.join('.'))
  location.replace(url)
  navigating = true
}

async function checkAndApply(force: boolean): Promise<AppRelease | null> {
  publish({ phase: force ? 'updating' : 'checking', verified: false, message: '正在读取线上版本…' })
  try {
    // 首访就建立离线缓存，版本接口不可用时也能安装。安装失败后下次检查会再试。
    if (!force && 'serviceWorker' in navigator && !navigator.serviceWorker.controller) {
      void registerWorker(CURRENT_RELEASE, false).catch(() => {})
    }
    const target = await fetchLatest()
    if (!force && target.buildId === CURRENT_RELEASE.buildId) {
      publish({ phase: 'current', message: '当前运行版本与线上发布一致。', result: state.result === 'mismatch' ? null : state.result })
      return target
    }
    const delay = force ? 0 : retryDelay(target)
    if (delay > 0) {
      publish({ phase: 'available', message: '线上版本仍在切换，稍后自动重试。' })
      retryTimer = setTimeout(backgroundCheck, delay)
      return target
    }
    publish({ phase: 'updating', message: '正在准备新版资源…', result: null })
    await verifyEntry(target)
    if ('serviceWorker' in navigator) {
      const reg = await registerWorker(target, force)
      const worker = await targetWorker(reg, target)
      if (deferIfBusy(force)) return target
      if ((await fetchLatest()).buildId !== target.buildId) throw new Error('下载期间线上版本已变化，稍后重新检查')
      if (deferIfBusy(force)) return target
      await activateTarget(worker, target)
    }
    if (deferIfBusy(force)) return target
    refreshPage(target, force)
    return target
  } catch (error) {
    const message = state.phase === 'updating' || force
      ? `更新未完成：${errorMessage(error)}`
      : `${errorMessage(error)}。无法确认是否最新，联网后自动重试。`
    publish({ phase: 'error', verified: false, message })
    if (navigator.onLine && document.visibilityState === 'visible') retryTimer = setTimeout(backgroundCheck, 60_000)
    return null
  }
}
