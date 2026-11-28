/**
 * 行情获取（2026-11-28）——挂单页「昨收价」自动填充的唯一网络入口。
 *
 * 只取**前一交易日收盘价**（`pickPreviousTradingClose` 口径：日期严格早于今天），盘中不取实时价。
 * 数据源：东方财富日 K（与 `scripts/fetchValuation.mjs`、`npm run refresh-valuation` 同源），
 * 实测该接口对任意 Origin 反射 `Access-Control-Allow-Origin`，浏览器可直连（简单 GET 无预检）。
 *
 * 藏在 ui 层（网络 IO），口径全部委托给 `domain/prevClose.ts` 的纯函数。
 * 识别不出股票代码时直接返回 null、**不发请求**——自定义股票（如 e2e 的 'T'/'U'）不会联网。
 */
import type { StockConfig } from '../domain/types'
import { deriveSecid, parseKlineCloses, pickPreviousTradingClose, type PreviousClose } from '../domain/prevClose'
import { loadValuationData } from '../domain/valuation'

const KLINE_URL = 'https://push2his.eastmoney.com/api/qt/stock/kline/get'
const DEFAULT_TIMEOUT_MS = 12_000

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

/** todayIso 往前推 n 天的 YYYYMMDD（给 beg 参数用；不依赖时区偏移的天数误差） */
function yyyymmddMinus(todayIso: string, days: number): string | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(todayIso)
  if (!m) return null
  const dt = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]) - days)
  if (Number.isNaN(dt.getTime())) return null
  return `${dt.getFullYear()}${String(dt.getMonth() + 1).padStart(2, '0')}${String(dt.getDate()).padStart(2, '0')}`
}

/**
 * 抓该股票「前一交易日收盘价」。
 * @returns 成功 -> { date, closeCents }；识别不出代码 / 无有效数据 -> null；网络或 HTTP 失败 -> 抛错
 */
export async function fetchPreviousClose(
  stock: StockConfig,
  todayIso: string,
  opts: { timeoutMs?: number; signal?: AbortSignal } = {},
): Promise<PreviousClose | null> {
  const code = await resolveCode(stock)
  const secid = deriveSecid(code)
  if (!secid) return null

  const beg = yyyymmddMinus(todayIso, 400)
  if (!beg) return null
  const url =
    `${KLINE_URL}?secid=${encodeURIComponent(secid)}` +
    `&fields1=f1,f2,f3,f4,f5,f6&fields2=f51,f53&klt=101&fqt=1&beg=${beg}&end=20500101`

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
    return pickPreviousTradingClose(parseKlineCloses(json), todayIso)
  } finally {
    clearTimeout(timer)
  }
}
