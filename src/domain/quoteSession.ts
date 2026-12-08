import { centsToYuan, toCents } from './money'
import { marketCloseWindow, validCloseDate, type PreviousClose } from './prevClose'

type MarketWindow = ReturnType<typeof marketCloseWindow>
type ClosePhase = MarketWindow['phase']

export interface AutoCloseMeta {
  parserVersion: 3
  fetchedOn: string
  secid: string
  phase: ClosePhase
  source: 'eastmoney' | 'tencent'
  provisional: boolean
}

export interface QuoteSession {
  closes: Record<string, string>
  confirmedCents: Record<string, number>
  overrides: Record<string, { up: number; down: number }>
  closeDates: Record<string, string>
  autoCloseMeta?: Record<string, AutoCloseMeta>
  manualCloseWindows?: Record<string, MarketWindow>
}

function without<T>(source: Record<string, T>, stock: string): Record<string, T> {
  const next = { ...source }
  delete next[stock]
  return next
}

export function validAutoCloseMeta(value: AutoCloseMeta | undefined, window: MarketWindow): boolean {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value) && value.parserVersion === 3
    && value.fetchedOn === window.day && value.phase === window.phase
    && (value.source === 'eastmoney' || value.source === 'tencent') && typeof value.provisional === 'boolean'
    && typeof value.secid === 'string' && /^(?:0|1)\.\d{6}$/.test(value.secid))
}

export function validCloseBasis(date: unknown, meta: AutoCloseMeta, window: MarketWindow): boolean {
  if (!validCloseDate(date)) return false
  if (window.phase === 'previous') return !meta.provisional && date < window.day
  return meta.provisional ? date < window.day : date === window.day
}

export function hasManualCloseForWindow(session: QuoteSession, stock: string, window: MarketWindow): boolean {
  const manual = session.manualCloseWindows?.[stock]
  return manual?.day === window.day && manual.phase === window.phase
}

/** 仅有自动来源日期的股票才撤销；没有该日期的人工输入原样保留。 */
export function removeAutoCloseSessionPatch(session: QuoteSession, stock: string): QuoteSession | null {
  if (!Object.prototype.hasOwnProperty.call(session.closeDates, stock)) return null
  return {
    closes: without(session.closes, stock), confirmedCents: without(session.confirmedCents, stock),
    overrides: without(session.overrides, stock), closeDates: without(session.closeDates, stock),
    autoCloseMeta: without(session.autoCloseMeta ?? {}, stock),
  }
}

/** 旧解析器和跨上海日期的自动值不能继续充当已确认昨收；无变更时保留引用。 */
export function sanitizeAutoCloseSession<T extends QuoteSession>(session: T, window: MarketWindow, configuredSecids: Readonly<Record<string, string>> = {}): T {
  let next = session
  for (const stock of Object.keys(session.closeDates)) {
    const price = next.confirmedCents[stock]
    const meta = next.autoCloseMeta?.[stock]
    if (meta && validAutoCloseMeta(meta, window) && validCloseBasis(next.closeDates[stock], meta, window)
      && (!configuredSecids[stock] || configuredSecids[stock] === meta.secid)
      && Number.isSafeInteger(price) && price > 1
      && typeof next.closes[stock] === 'string' && toCents(next.closes[stock]) === price) continue
    const patch = removeAutoCloseSessionPatch(next, stock)
    if (patch) next = { ...next, ...patch }
  }
  return next
}

/** 手动输入、清空和确认共用同一接管规则，不能遗留自动来源身份。 */
export function manualCloseSessionPatch(
  session: QuoteSession, stock: string, text: string, confirmed?: number, window = marketCloseWindow(new Date()),
): QuoteSession {
  const confirmations = without(session.confirmedCents, stock)
  if (confirmed !== undefined) confirmations[stock] = confirmed
  return {
    closes: { ...session.closes, [stock]: text }, confirmedCents: confirmations,
    overrides: without(session.overrides, stock), closeDates: without(session.closeDates, stock),
    autoCloseMeta: without(session.autoCloseMeta ?? {}, stock),
    manualCloseWindows: { ...session.manualCloseWindows, [stock]: window },
  }
}

/** 请求开始时捕获此身份；响应晚于人工修改时必须放弃，force也不能覆盖。 */
export function quoteInputKey(session: QuoteSession, stock: string): string {
  return JSON.stringify([session.closes[stock], session.confirmedCents[stock], session.closeDates[stock],
    session.autoCloseMeta?.[stock], session.overrides[stock], session.manualCloseWindows?.[stock]])
}

export function autoCloseSessionPatch(
  session: QuoteSession, stock: string, quote: PreviousClose & AutoCloseMeta,
  startedWith: string, force = false,
): QuoteSession | null {
  const window: MarketWindow = { day: quote.fetchedOn, phase: quote.phase }
  if (quoteInputKey(session, stock) !== startedWith || !Number.isSafeInteger(quote.closeCents) || quote.closeCents <= 1
    || !validCloseDate(window.day) || !validAutoCloseMeta(quote, window) || !validCloseBasis(quote.date, quote, window)) return null
  if (!force && hasManualCloseForWindow(session, stock, window)) return null
  const { parserVersion, fetchedOn, secid, phase, source, provisional } = quote
  return {
    closes: { ...session.closes, [stock]: centsToYuan(quote.closeCents) },
    confirmedCents: { ...session.confirmedCents, [stock]: quote.closeCents },
    closeDates: { ...session.closeDates, [stock]: quote.date },
    autoCloseMeta: { ...session.autoCloseMeta, [stock]: { parserVersion, fetchedOn, secid, phase, source, provisional } },
    manualCloseWindows: without(session.manualCloseWindows ?? {}, stock),
    overrides: without(session.overrides, stock),
  }
}
