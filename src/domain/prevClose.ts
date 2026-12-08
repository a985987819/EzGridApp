/**
 * 昨收与收盘参考价的纯口径，网络和缓存位于ui/stockQuote.ts。
 * 收盘价来自不复权的实际日线，上海盘中排除当天临时日K。
 * 当天日K仅在15点后的同源报价时刻与价格均核对后才视为完成；延迟时暂退实际过去日。
 * 原始报价仍按f59精度转整数分，用作当天日K完成证据。
 */

import { toCents } from './money'

/** [YYYY-MM-DD, 收盘分] */
export type CloseDay = readonly [string, number]

export interface PreviousClose {
  /** 该收盘对应的交易日 */
  date: string
  /** 收盘价（整数分） */
  closeCents: number
}

export interface MarketCloseWindow {
  day: string
  phase: 'previous' | 'after-close'
}

export interface CompletedCloseSelection extends PreviousClose {
  /** 工作日15点后尚无可靠的当日完成日K，允许IO层有限重试。 */
  provisional: boolean
}

/** 6位证券代码统一成东方财富 secid；识别不出返回 null。 */
export function deriveSecid(code: string | null | undefined): string | null {
  const raw = (code ?? '').trim()
  if (!/^\d{6}$/.test(raw)) return null
  // 沪深北：6 开头（含 688 科创板）在上交所 → 1.；其余（0/3/2/4/8 等）→ 0.
  return raw.startsWith('6') ? `1.${raw}` : `0.${raw}`
}

/** 东方财富 push2 报价接口的关键字段 */
export interface QuoteSnapshot {
  /** 现价（分）：盘中=最新价，收盘后=当日收盘价；字段 f43 */
  priceCents: number | null
  /** 昨收（分）：相对报价日的前一交易日收盘价；字段 f60 */
  prevCloseCents: number | null
  /** 报价数据时间（毫秒时间戳，按上海时间判定交易日）；字段 f86（秒）×1000 */
  quoteAtMs: number | null
}

/** 东方财富报价把价格存成「整数 × 10^小数位」；换算成分（×100） */
function quoteRawToCents(raw: unknown, decimals: number): number | null {
  if (typeof raw !== 'number' && (typeof raw !== 'string' || !/^\d+$/.test(raw.trim()))) return null
  const n = Number(raw)
  if (!Number.isSafeInteger(n) || n <= 0 || !Number.isInteger(decimals) || decimals < 0 || decimals > 6) return null
  const exact = decimals >= 2 ? n / 10 ** (decimals - 2) : n * 10 ** (2 - decimals)
  // 小于一分的异常报价不能被四舍五入成一个看似合法的0.01元。
  if (exact < 1) return null
  const cents = Math.round(exact)
  return Number.isSafeInteger(cents) && cents > 0 ? cents : null
}

/** 原始报价的精度只由f59指定；f292不能用来缩放价格。缺精度不猜。 */
export function parseQuote(json: unknown): QuoteSnapshot {
  const response = json as { rc?: unknown; data?: Record<string, unknown> } | null | undefined
  const data = response?.rc !== undefined && response.rc !== 0 ? undefined : response?.data
  const precision = data?.f59
  const decimals = typeof precision === 'number' || (typeof precision === 'string' && /^\d+$/.test(precision)) ? Number(precision) : NaN
  const rawTime = data?.f86
  const quoteSec = typeof rawTime === 'number' || (typeof rawTime === 'string' && /^\d+$/.test(rawTime)) ? Number(rawTime) : NaN
  return {
    priceCents: quoteRawToCents(data?.f43, decimals),
    prevCloseCents: quoteRawToCents(data?.f60, decimals),
    quoteAtMs: Number.isSafeInteger(quoteSec) && quoteSec > 0 && quoteSec <= 8640000000000 ? quoteSec * 1000 : null,
  }
}

const marketFormatter = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
})

function marketParts(date: Date): Record<string, string> {
  if (!Number.isFinite(date.getTime())) return {}
  return Object.fromEntries(marketFormatter.formatToParts(date).map(part => [part.type, part.value]))
}

/** A股的缓存日与交易时段固定按上海时间，不受设备时区影响。 */
export function marketIsoDate(date: Date): string {
  const parts = marketParts(date)
  return parts.year ? `${parts.year}-${parts.month}-${parts.day}` : ''
}

function marketHhmm(date: Date): string {
  const parts = marketParts(date)
  return parts.hour ? `${parts.hour}:${parts.minute}` : ''
}

const MARKET_CLOSE_HHMM = '15:00'

/** 缓存阶段是上海交易时段；休市与节假日的实际收盘日期由日线决定。 */
export function marketCloseWindow(now: Date): MarketCloseWindow {
  const day = marketIsoDate(now)
  if (!day) return { day: '', phase: 'previous' }
  const weekday = new Date(`${day}T00:00:00Z`).getUTCDay()
  return { day, phase: weekday !== 0 && weekday !== 6 && marketHhmm(now) >= MARKET_CLOSE_HHMM ? 'after-close' : 'previous' }
}

function objectOf(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null
}

export function validCloseDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const timestamp = Date.parse(`${value}T00:00:00Z`)
  return Number.isFinite(timestamp) && new Date(timestamp).toISOString().slice(0, 10) === value
}

/** A股收盘按分报价；容忍7.470这种补零，拒绝无法精确落到分的价格。 */
function closePriceCents(value: unknown): number | null {
  if (typeof value !== 'string' && typeof value !== 'number') return null
  if (typeof value === 'number' && !Number.isFinite(value)) return null
  const text = String(value).trim()
  if (!/^\d+(?:\.\d{1,2}0*|\.0+)?$/.test(text)) return null
  const cents = toCents(text)
  return cents !== null && Number.isSafeInteger(cents) && cents > 1 ? cents : null
}

/** 同日冲突不能靠数组先后决定收盘价；只保留唯一有效值，并按日期排序。 */
function uniqueCloseDays(days: readonly CloseDay[]): CloseDay[] {
  const byDate = new Map<string, number | null>()
  for (const [date, cents] of days) {
    if (!validCloseDate(date) || !Number.isSafeInteger(cents) || cents <= 1) continue
    const previous = byDate.get(date)
    byDate.set(date, previous === undefined || previous === cents ? cents : null)
  }
  return [...byDate].filter((entry): entry is [string, number] => entry[1] !== null)
    .sort(([left], [right]) => left.localeCompare(right))
}

/** IO须请求fields2=f51,f53及fqt=0；这里严格读取股票身份与[真实日期,收盘]。 */
export function parseEastmoneyCloseDays(json: unknown, code: string): CloseDay[] {
  const response = objectOf(json), data = objectOf(response?.data)
  if (!/^\d{6}$/.test(code) || response?.rc !== 0 || data?.code !== code || !Array.isArray(data.klines)) return []
  const days: CloseDay[] = []
  for (const line of data.klines) {
    if (typeof line !== 'string') continue
    const fields = line.split(',')
    if (fields.length !== 2 || !validCloseDate(fields[0])) continue
    const cents = closePriceCents(fields[1])
    if (cents !== null) days.push([fields[0], cents])
  }
  return uniqueCloseDays(days)
}

function tencentQuoteTime(value: unknown): number | null {
  if (typeof value !== 'string' || !/^\d{14}$/.test(value)) return null
  const date = `${value.slice(0, 4)}-${value.slice(4, 6)}-${value.slice(6, 8)}`
  const hour = Number(value.slice(8, 10)), minute = Number(value.slice(10, 12)), second = Number(value.slice(12, 14))
  if (!validCloseDate(date) || hour > 23 || minute > 59 || second > 59) return null
  const timestamp = Date.parse(`${date}T${value.slice(8, 10)}:${value.slice(10, 12)}:${value.slice(12, 14)}+08:00`)
  return Number.isSafeInteger(timestamp) && timestamp > 0 ? timestamp : null
}

/** 腾讯不复权day：[日期,开,收,高,低,量]；报价qt中的代码和时刻独立核验。 */
export function parseTencentCloseHistory(json: unknown, symbol: string): { days: CloseDay[]; quote: QuoteSnapshot } {
  const empty = () => ({ days: [] as CloseDay[], quote: { priceCents: null, prevCloseCents: null, quoteAtMs: null } as QuoteSnapshot })
  const response = objectOf(json), data = objectOf(response?.data), security = objectOf(data?.[symbol])
  if (!/^(?:sh|sz|bj)\d{6}$/.test(symbol) || response?.code !== 0 || !security || !Array.isArray(security.day)) return empty()
  const quoteFields = objectOf(security.qt)?.[symbol]
  if (Array.isArray(quoteFields) && quoteFields[2] !== symbol.slice(2)) return empty()
  const days: CloseDay[] = []
  for (const line of security.day) {
    if (!Array.isArray(line) || line.length < 3 || !validCloseDate(line[0])) continue
    const cents = closePriceCents(line[2])
    if (cents !== null) days.push([line[0], cents])
  }
  return { days: uniqueCloseDays(days), quote: Array.isArray(quoteFields) ? {
    priceCents: closePriceCents(quoteFields[3]), prevCloseCents: closePriceCents(quoteFields[4]), quoteAtMs: tencentQuoteTime(quoteFields[30]),
  } : empty().quote }
}

/**
 * 仅取已完成日线。今天的行在盘中只是实时投影；盘后必须同时有同源15点后时间与同价报价。
 * 缺证据时保留实际过去日及其日期，不把猜测的工作日或实时值写成收盘。
 */
export function pickCompletedClose(
  days: readonly CloseDay[],
  now: Date,
  quote?: Pick<QuoteSnapshot, 'priceCents' | 'quoteAtMs'> | null,
): CompletedCloseSelection | null {
  const window = marketCloseWindow(now)
  if (!window.day) return null
  const sorted = uniqueCloseDays(days)
  const past = sorted.filter(([date]) => date < window.day).at(-1)
  if (window.phase === 'previous') return past ? { date: past[0], closeCents: past[1], provisional: false } : null
  const today = sorted.find(([date]) => date === window.day)
  const quoteAt = quote?.quoteAtMs
  const closeAt = Date.parse(`${window.day}T${MARKET_CLOSE_HHMM}:00+08:00`)
  if (today && typeof quoteAt === 'number' && Number.isSafeInteger(quoteAt) && quoteAt >= closeAt && quoteAt <= now.getTime() &&
    marketIsoDate(new Date(quoteAt)) === window.day && quote?.priceCents === today[1]) {
    return { date: today[0], closeCents: today[1], provisional: false }
  }
  return past ? { date: past[0], closeCents: past[1], provisional: true } : null
}
