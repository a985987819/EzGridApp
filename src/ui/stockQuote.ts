/**
 * 行情获取（2026-12-02，V9.86 起）——挂单页「昨收价」自动填充的唯一网络入口。
 *
 * 需求（用户 m01173）：昨收价要用**不限流的 API**，并**按天缓存、当天只取一次**，日内不再刷新：
 * - 数据源：东方财富 push2 轻量报价接口（`/api/qt/stock/get`，一次只回几个字段，不是日 K 全历史），
 *   实测对任意 Origin 反射 `Access-Control-Allow-Origin`，浏览器可直连（简单 GET 无预检），
 *   比原日 K 接口更轻、更不易被限流。
 * - 时段口径交给 `domain/prevClose.ts#pickCloseFromQuote`：盘中取「昨日收盘价」，已收盘取「当天收盘价」。
 * - 缓存：localStorage 按 secid 记 `{ fetchedOn(本地日期), date, closeCents }`；同一交易日再次打开直接读缓存、
 *   不再联网（`force` 用于「自动获取」按钮强制刷新）。
 *
 * 藏在 ui 层（网络 IO），口径全部委托给 domain 的纯函数。识别不出股票代码 → 直接返回 null、不发请求
 * （自定义股票如 e2e 的 'T'/'U' 不会联网）；自动化环境（navigator.webdriver）也直接返回 null，
 * 避免无头 e2e 访问真实行情造成不确定性。
 */
import type { StockConfig } from '../domain/types'
import {
  deriveSecid,
  localIsoDate,
  parseQuote,
  pickCloseFromQuote,
  type PreviousClose,
} from '../domain/prevClose'
import { loadValuationData } from '../domain/valuation'

const QUOTE_URL = 'https://push2.eastmoney.com/api/qt/stock/get'
const QUOTE_FIELDS = 'f43,f57,f58,f60,f86,f107,f292'
const DEFAULT_TIMEOUT_MS = 12_000
const CACHE_KEY = 'grid-trading:prev-close-cache-v1'

interface CacheEntry {
  /** 写入缓存的本地日期（用于「当天只取一次」） */
  fetchedOn: string
  /** 该收盘对应的交易日 */
  date: string
  closeCents: number
}
type CacheMap = Record<string, CacheEntry>

function readCache(): CacheMap {
  try {
    const raw = localStorage.getItem(CACHE_KEY)
    const parsed = raw ? (JSON.parse(raw) as unknown) : null
    return parsed && typeof parsed === 'object' ? (parsed as CacheMap) : {}
  } catch {
    return {}
  }
}

function writeCache(cache: CacheMap): void {
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify(cache))
  } catch {
    /* 隐私模式 / 配额不足：缓存失败不影响本次返回 */
  }
}

/** 解析股票的数字代码（6 位）：配置里的 code > 名称中的 6 位数字 > 估值快照 name→code */
async function resolveCode(stock: StockConfig): Promise<string | null> {
  const direct = (stock.code ?? '').trim()
  if (/^\d{6}$/.test(direct)) return direct
  const inName = /(\d{6})/.exec(stock.name)
  if (inName) return inName[1]
  // 老库里的内置股票没有 code 字段：用随包发布的估值快照兜底（离线、无网络）。
  try {
    const snapshot = await loadValuationData()
    const code = snapshot.stocks[stock.name]?.code
    if (code && /^\d{6}$/.test(code)) return code
  } catch {
    /* 快照缺失只影响兜底，不影响其它途径 */
  }
  return null
}

/**
 * 抓该股票「昨收价」（按交易时段择取，见模块头注释）。
 * @param now 当前时刻（默认 new Date()，便于测试注入）
 * @param opts.force 忽略当天缓存强制刷新（「自动获取」按钮用）
 * @returns 成功 -> { date, closeCents }；识别不出代码 / 无有效数据 / 自动化环境 -> null；网络或 HTTP 失败 -> 抛错
 */
export async function fetchPreviousClose(
  stock: StockConfig,
  now: Date = new Date(),
  opts: { force?: boolean; timeoutMs?: number; signal?: AbortSignal } = {},
): Promise<PreviousClose | null> {
  // 无头 e2e（navigator.webdriver）不访问真实行情，保证测试确定性；真实浏览器不受影响。
  if (typeof navigator !== 'undefined' && navigator.webdriver === true) return null

  const code = await resolveCode(stock)
  const secid = deriveSecid(code)
  if (!secid) return null

  const todayIso = localIsoDate(now)
  const cache = readCache()
  const hit = cache[secid]
  if (!opts.force && hit && hit.fetchedOn === todayIso && Number.isFinite(hit.closeCents) && hit.closeCents > 0) {
    return { date: hit.date, closeCents: hit.closeCents }
  }

  const url = `${QUOTE_URL}?secid=${encodeURIComponent(secid)}&fields=${QUOTE_FIELDS}`
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), opts.timeoutMs ?? DEFAULT_TIMEOUT_MS)
  if (opts.signal) {
    if (opts.signal.aborted) controller.abort()
    else opts.signal.addEventListener('abort', () => controller.abort(), { once: true })
  }
  try {
    const res = await fetch(url, { signal: controller.signal, headers: { Accept: 'application/json' } })
    if (!res.ok) throw new Error(`行情接口 HTTP ${res.status}`)
    const json: unknown = await res.json()
    const close = pickCloseFromQuote(parseQuote(json), now)
    if (!close) return null
    cache[secid] = { fetchedOn: todayIso, date: close.date, closeCents: close.closeCents }
    writeCache(cache)
    return close
  } finally {
    clearTimeout(timer)
  }
}
