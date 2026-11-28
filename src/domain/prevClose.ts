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
