/** 不复权日线主备取价。每股每个上海取价时段只缓存已确认结果。 */
import type { StockConfig } from '../domain/types'
import {
  deriveSecid, marketCloseWindow, parseEastmoneyCloseDays, parseQuote, parseTencentCloseHistory,
  pickCompletedClose, type PreviousClose,
} from '../domain/prevClose'
import { validAutoCloseMeta, validCloseBasis, type AutoCloseMeta } from '../domain/quoteSession'
import { loadValuationData } from '../domain/valuation'

const EASTMONEY_DAILY = 'https://push2his.eastmoney.com/api/qt/stock/kline/get'
const EASTMONEY_QUOTE = 'https://push2.eastmoney.com/api/qt/stock/get'
const TENCENT_DAILY = 'https://web.ifzq.gtimg.cn/appstock/app/fqkline/get'
const DEFAULT_TIMEOUT_MS = 5_000
const CACHE_KEY = 'grid-trading:prev-close-cache-v3'

export interface FetchedPreviousClose extends PreviousClose, AutoCloseMeta {}
/** 没有 6 位代码就无法联网取价，必须显式告知，不能继续沿用旧值当作自动结果。 */
export class MissingStockCodeError extends Error {
  constructor() { super('未找到 6 位股票代码'); this.name = 'MissingStockCodeError' }
}
interface CacheEntry extends FetchedPreviousClose { checkedAt: number }
type CacheMap = Record<string, CacheEntry>
interface PendingRequest { promise: Promise<FetchedPreviousClose | null> }
const pendingRequests = new Map<string, PendingRequest>()
const memoryCache: CacheMap = {}

function isEntry(value: unknown, secid: string): value is CacheEntry {
  if (!value || typeof value !== 'object') return false
  const entry = value as CacheEntry
  if (!Number.isSafeInteger(entry.checkedAt) || entry.checkedAt <= 0 || entry.checkedAt > 8_640_000_000_000_000) return false
  const window = marketCloseWindow(new Date(entry.checkedAt))
  return entry.secid === secid && validAutoCloseMeta(entry, window) && validCloseBasis(entry.date, entry, window)
    && !entry.provisional && Number.isSafeInteger(entry.closeCents) && entry.closeCents > 1
}

function readCache(): CacheMap {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(CACHE_KEY) ?? '{}')
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    return Object.fromEntries(Object.entries(parsed).filter(([secid, value]) => isEntry(value, secid)))
  } catch { return {} }
}

/** 存储写入失败时，仍选已成功请求的较新缓存。 */
function latestCache(secid: string, stored: CacheMap): CacheEntry | undefined {
  const disk = stored[secid]
  const memory = memoryCache[secid]
  if (!disk) return memory
  if (!memory) return disk
  return memory.checkedAt >= disk.checkedAt ? memory : disk
}

function writeCache(entry: CacheEntry): void {
  const stored = readCache()
  const newer = latestCache(entry.secid, stored)
  // 跨时段的旧请求即使晚返回，也不能覆盖更新的成功结果。
  if (newer && newer.checkedAt > entry.checkedAt) return
  memoryCache[entry.secid] = entry
  try {
    // 在响应完成时合并，避免两个股票并发返回时互相抹掉缓存。
    localStorage.setItem(CACHE_KEY, JSON.stringify({ ...stored, [entry.secid]: entry }))
  } catch { /* 存储不可用时仍复用本次会话已成功获取的结果。 */ }
}

function resultOf(entry: CacheEntry): FetchedPreviousClose {
  const { date, closeCents, fetchedOn, secid, parserVersion, phase, source, provisional } = entry
  return { date, closeCents, fetchedOn, secid, parserVersion, phase, source, provisional }
}

/** 配置代码优先；旧内置股票从随包快照补代码，不上传个人交易。 */
async function resolveCode(stock: StockConfig): Promise<string | null> {
  const direct = (stock.code ?? '').trim()
  if (/^\d{6}$/.test(direct)) return direct
  const inName = /(?:^|\D)(\d{6})(?!\d)/.exec(stock.name)
  if (inName) return inName[1]
  try {
    const code = (await loadValuationData()).stocks[stock.name]?.code
    if (code && /^\d{6}$/.test(code)) return code
  } catch { /* 无可用代码时由页面提示人工填写。 */ }
  return null
}

function abortError(): DOMException {
  return new DOMException('已取消获取昨收价', 'AbortError')
}

/** 一个页面离开只取消自己的等待，不中断其它页面共享的网络请求。 */
function waitForRequest<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise
  if (signal.aborted) return Promise.reject(abortError())
  return new Promise((resolve, reject) => {
    const abort = () => { signal.removeEventListener('abort', abort); reject(abortError()) }
    signal.addEventListener('abort', abort, { once: true })
    promise.then(value => { signal.removeEventListener('abort', abort); resolve(value) },
      error => { signal.removeEventListener('abort', abort); reject(error) })
  })
}

async function fetchJson(url: string, signal: AbortSignal): Promise<unknown> {
  const response = await fetch(url, { signal, cache: 'no-store', headers: { Accept: 'application/json' } })
  if (!response.ok) throw new Error(`行情接口 HTTP ${response.status}`)
  return response.json()
}

async function withTimeout<T>(load: (signal: AbortSignal) => Promise<T>, timeoutMs: number): Promise<T> {
  const controller = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort()
      reject(new Error('获取收盘价超时'))
    }, timeoutMs)
  })
  try {
    return await Promise.race([timeout, load(controller.signal)])
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
}

function tencentSymbol(code: string): string {
  const market = code.startsWith('6') ? 'sh' : /^[489]/.test(code) ? 'bj' : 'sz'
  return `${market}${code}`
}

async function lookupClose(code: string, secid: string, now: Date, timeoutMs: number): Promise<FetchedPreviousClose | null> {
  const { day, phase } = marketCloseWindow(now)
  const result = (close: ReturnType<typeof pickCompletedClose>, source: AutoCloseMeta['source']): FetchedPreviousClose | null =>
    close ? { ...close, source, secid, fetchedOn: day, phase, parserVersion: 3 } : null

  let eastmoney: FetchedPreviousClose | null = null
  let requestError: unknown
  try {
    const days = await withTimeout(async signal => {
      const url = `${EASTMONEY_DAILY}?secid=${secid}&fields1=f1,f2,f3,f4,f5,f6&fields2=f51,f53&klt=101&fqt=0&lmt=8&end=20500101`
      return parseEastmoneyCloseDays(await fetchJson(url, signal), code)
    }, timeoutMs)
    eastmoney = result(pickCompletedClose(days, now), 'eastmoney')
    if (eastmoney && !eastmoney.provisional) return eastmoney

    if (phase === 'after-close' && days.some(([date]) => date === day)) {
      const quote = await withTimeout(async signal => {
        const url = `${EASTMONEY_QUOTE}?secid=${secid}&fields=f43,f57,f59,f86&fltt=1`
        const json = await fetchJson(url, signal) as { rc?: unknown; data?: { f57?: unknown } } | null
        return json?.rc === 0 && json.data?.f57 === code ? parseQuote(json) : null
      }, timeoutMs)
      eastmoney = result(pickCompletedClose(days, now, quote), 'eastmoney')
      if (eastmoney && !eastmoney.provisional) return eastmoney
    }
  } catch (error) {
    requestError = error
  }

  try {
    const symbol = tencentSymbol(code)
    const url = `${TENCENT_DAILY}?param=${symbol},day,,,8,`
    const json = await withTimeout(signal => fetchJson(url, signal), timeoutMs)
    const { days, quote } = parseTencentCloseHistory(json, symbol)
    const tencent = result(pickCompletedClose(days, now, quote), 'tencent')
    if (tencent && (!eastmoney || tencent.date > eastmoney.date)) return tencent
  } catch (error) {
    requestError ??= error
  }
  if (eastmoney) return eastmoney
  if (requestError) throw requestError
  return null
}

/** 同时段确认后复用。盘后待确认、异常和超时可重试。 */
export async function fetchPreviousClose(
  stock: StockConfig,
  now: Date = new Date(),
  opts: { force?: boolean; timeoutMs?: number; signal?: AbortSignal } = {},
): Promise<FetchedPreviousClose | null> {
  // 既有无头回归不访问实盘行情；行情专项在隔离页面中显式mock并验证真实IO路径。
  if (typeof navigator !== 'undefined' && navigator.webdriver === true) return null
  if (opts.signal?.aborted) throw abortError()
  const code = await resolveCode(stock)
  const secid = deriveSecid(code)
  const window = marketCloseWindow(now)
  if (!code || !secid) throw new MissingStockCodeError()
  if (!window.day) return null
  if (opts.signal?.aborted) throw abortError()
  const key = `${secid}|${window.day}|${window.phase}`
  const pending = pendingRequests.get(key)
  if (!opts.force && pending) return waitForRequest(pending.promise, opts.signal)
  const cached = latestCache(secid, readCache())
  const checkedCache = cached && cached.checkedAt <= now.getTime() ? cached : undefined
  const cachedForWindow = checkedCache && validAutoCloseMeta(checkedCache, window) ? checkedCache : undefined
  if (!opts.force && cachedForWindow) return resultOf(cachedForWindow)
  const precedingClose = window.phase === 'after-close' && checkedCache?.fetchedOn === window.day && checkedCache.phase === 'previous'
    ? { ...resultOf(checkedCache), phase: window.phase, provisional: true } : undefined

  const request = {} as PendingRequest
  // 后发force拥有缓存写入权；已确认数据不能被待确认结果替代。
  request.promise = Promise.resolve().then(async () => {
    const timeoutMs = opts.timeoutMs !== undefined && Number.isFinite(opts.timeoutMs) && opts.timeoutMs > 0 ? opts.timeoutMs : DEFAULT_TIMEOUT_MS
    try {
      const close = await lookupClose(code, secid, now, timeoutMs)
      if (close && !close.provisional && pendingRequests.get(key) === request) writeCache({ ...close, checkedAt: now.getTime() })
      if ((!close || close.provisional) && cachedForWindow) return resultOf(cachedForWindow)
      if (precedingClose && (!close || (close.provisional && precedingClose.date >= close.date))) return precedingClose
      return close
    } catch (error) {
      if (precedingClose) return precedingClose
      throw error
    } finally {
      if (pendingRequests.get(key) === request) pendingRequests.delete(key)
    }
  })
  pendingRequests.set(key, request)
  return waitForRequest(request.promise, opts.signal)
}
