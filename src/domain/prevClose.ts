/**
 * 前一交易日收盘价（2026-11-28）——挂单页「昨收价」自动填充的纯口径。
 *
 * 用户诉求：用公开行情 API 自动拿到「前一交易日收盘价」填进昨收，省掉手工输入；
 * 盘中不取实时价（盘中价格还会变，拿它当昨收会算错涨跌停区间）。
 *
 * 口径：在日 K 序列里取「日期严格小于今天」的最后一条收盘价。
 * - 用 `todayIso`（本地日期）做严格小于比较：今天产生的临时/盘中 K 线日期 == 今天 → 被排除，
 *   天然实现「盘中不管」。
 * - 取到的就是上一个已收盘交易日的收盘价（遇到周末/节假日自动往前找，不需要交易日历）。
 * - 前复权（fqt=1）下最新完成日的收盘 == 真实价，除权日也以最新价重定基，直接用作昨收合理。
 *
 * 纯函数、无 IO；网络请求在 `src/ui/stockQuote.ts`。东方财富日 K 的返回结构见
 * `scripts/fetchValuation.mjs`（`data.klines` 形如 `["2026-11-27,7.83", ...]`，
 * `fields2=f51,f53` 时第二列即收盘）。
 */

/** [YYYY-MM-DD, 收盘分] */
export type CloseDay = readonly [string, number]

export interface PreviousClose {
  /** 该收盘对应的交易日 */
  date: string
  /** 收盘价（整数分） */
  closeCents: number
}

/** 把秒/毫秒时间戳或 6 位代码统一成东方财富 secid；识别不出返回 null */
export function deriveSecid(code: string | null | undefined): string | null {
  const raw = (code ?? '').trim()
  if (!/^\d{6}$/.test(raw)) return null
  // 沪深北：6 开头（含 688 科创板）在上交所 → 1.；其余（0/3/2/4/8 等）→ 0.
  return raw.startsWith('6') ? `1.${raw}` : `0.${raw}`
}

/**
 * 解析东方财富 `data.klines` 为 [日期, 收盘分] 数组。
 * 坏行（缺字段 / 收盘非数 / 非正）跳过，不抛异常——行情接口偶发脏数据不该让整页报错。
 */
export function parseKlineCloses(json: unknown): CloseDay[] {
  const klines = (json as { data?: { klines?: unknown } } | null | undefined)?.data?.klines
  if (!Array.isArray(klines)) return []
  const out: CloseDay[] = []
  for (const line of klines) {
    if (typeof line !== 'string') continue
    const comma = line.indexOf(',')
    if (comma <= 0) continue
    const date = line.slice(0, comma).trim()
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) continue
    const closeRaw = Number(line.slice(comma + 1).split(',')[0].trim())
    if (!Number.isFinite(closeRaw) || closeRaw <= 0) continue
    out.push([date, Math.round(closeRaw * 100)])
  }
  return out
}

/**
 * 取「日期严格早于 todayIso」的最后一个交易日收盘。
 * 空序列 / 全部日期都 ≥ todayIso → null。
 */
export function pickPreviousTradingClose(
  days: readonly CloseDay[],
  todayIso: string,
): PreviousClose | null {
  let best: CloseDay | null = null
  for (const day of days) {
    const [date, closeCents] = day
    if (date >= todayIso) continue
    if (!Number.isFinite(closeCents) || closeCents <= 0) continue
    if (best === null || date > best[0]) best = day
  }
  return best ? { date: best[0], closeCents: best[1] } : null
}

// —— 行情快照（V9.86 起）：改走东方财富「不限流的轻量报价接口」，按交易时段择取昨收 ——
//
// 需求（用户 m01173）：昨收价要用不限流的 API + 当天只取一次（缓存），并区分时段——
// 盘中（未收盘）取「昨日收盘价」，已收盘则用「当天收盘价」。这里把「取哪个数」的纯口径
// 放在 domain，网络与缓存在 `src/ui/stockQuote.ts`。

/** 东方财富 push2 报价接口的关键字段 */
export interface QuoteSnapshot {
  /** 现价（分）：盘中=最新价，收盘后=当日收盘价；字段 f43 */
  priceCents: number | null
  /** 昨收（分）：相对报价日的前一交易日收盘价；字段 f60 */
  prevCloseCents: number | null
  /** 报价数据时间（毫秒时间戳，本地时区口径）；字段 f86（秒）×1000 */
  quoteAtMs: number | null
}

/** 东方财富报价把价格存成「整数 × 10^小数位」；换算成分（×100） */
function quoteRawToCents(raw: unknown, decimals: number): number | null {
  const n = Number(raw)
  if (!Number.isFinite(n) || n <= 0) return null
  const scale = Number.isFinite(decimals) && decimals >= 0 ? 10 ** decimals : 100
  return Math.round((n * 100) / scale)
}

/** 解析 push2 报价 JSON（`data.{f43,f60,f86,f292}`）为快照；坏数据字段置 null，不抛。 */
export function parseQuote(json: unknown): QuoteSnapshot {
  const data = (json as { data?: Record<string, unknown> } | null | undefined)?.data
  const dec = Number(data?.f292)
  const decimals = Number.isFinite(dec) && dec >= 0 ? dec : 2
  const quoteSec = Number(data?.f86)
  return {
    priceCents: quoteRawToCents(data?.f43, decimals),
    prevCloseCents: quoteRawToCents(data?.f60, decimals),
    quoteAtMs: Number.isFinite(quoteSec) && quoteSec > 0 ? quoteSec * 1000 : null,
  }
}

/** Date → 本地 YYYY-MM-DD */
export function localIsoDate(date: Date): string {
  const y = date.getFullYear()
  const m = String(date.getMonth() + 1).padStart(2, '0')
  const d = String(date.getDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

function localHhmm(date: Date): string {
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
}

/** 往前找最近的工作日（周一~周五）；不含节假日日历（节假日会退化成上一个工作日，仅影响来源日期标注） */
export function previousTradingDate(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso)
  if (!m) return iso
  const dt = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]))
  do {
    dt.setDate(dt.getDate() - 1)
  } while (dt.getDay() === 0 || dt.getDay() === 6)
  return localIsoDate(dt)
}

/** A 股收盘时刻（本地）；>= 此点视为「已收盘」 */
const MARKET_CLOSE_HHMM = '15:00'

/**
 * 依据报价快照与当前时刻决定「昨收价」用哪个数：
 * - 交易日且未收盘（报价时间==今天 且 当前 < 15:00，含盘前集合竞价/盘中/午休）→ f60（昨日收盘）
 * - 其余（当日已收盘 / 非交易日 / 盘前报价尚未更新到今天）→ f43（最新价=最近一个已收盘交易日的收盘）
 * 取不到对应字段 → null。
 */
export function pickCloseFromQuote(q: QuoteSnapshot, now: Date): PreviousClose | null {
  const todayIso = localIsoDate(now)
  const quoteIso = q.quoteAtMs != null ? localIsoDate(new Date(q.quoteAtMs)) : null
  const tradingDayBeforeClose = quoteIso === todayIso && localHhmm(now) < MARKET_CLOSE_HHMM
  if (tradingDayBeforeClose) {
    return q.prevCloseCents != null ? { date: previousTradingDate(todayIso), closeCents: q.prevCloseCents } : null
  }
  if (q.priceCents != null && quoteIso) {
    return { date: quoteIso, closeCents: q.priceCents }
  }
  if (q.prevCloseCents != null) {
    return { date: previousTradingDate(todayIso), closeCents: q.prevCloseCents }
  }
  return null
}
