import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { StockConfig } from '../domain/types'

const stock: StockConfig = {
  id: 'stock:柳工', name: '柳工', code: '000528', intervalCents: 57, priceLimitType: 'main_10',
}
const morning = () => new Date('2026-12-08T10:00:00+08:00')
const expected = (date: string, closeCents: number, fetchedOn = '2026-12-08') => ({
  date, closeCents, fetchedOn, secid: '0.000528', parserVersion: 3,
  phase: 'previous', source: 'eastmoney', provisional: false,
})
const afterClose = () => new Date('2026-12-08T15:05:00+08:00')
const cacheKey = 'grid-trading:prev-close-cache-v3'

function makeStorage(): Storage {
  const values = new Map<string, string>()
  return {
    get length() { return values.size },
    clear: () => values.clear(),
    getItem: key => values.get(key) ?? null,
    key: index => [...values.keys()][index] ?? null,
    removeItem: key => { values.delete(key) },
    setItem: (key, value) => { values.set(key, String(value)) },
  }
}

function daily(close = 782, date = '2026-12-07', code = stock.code, today?: number) {
  const row = (day: string, cents: number) => day + ',' + (cents / 100).toFixed(2)
  const klines = [row(date, close)]
  if (today !== undefined) klines.push(row('2026-12-08', today))
  return { rc: 0, data: { code, klines } }
}

function quote(at: string, f43 = 790, f59 = 2) {
  return { rc: 0, data: { f43, f57: stock.code, f59, f292: 5, f86: Date.parse(at) / 1000 } }
}

function tencent(today?: number, time = '20261208150000') {
  const day = [['2026-12-07', '7.50', '7.82']]
  if (today !== undefined) day.push(['2026-12-08', '7.60', (today / 100).toFixed(2)])
  const qt = Array<string>(31).fill('')
  qt[2] = '000528'
  qt[3] = day.at(-1)![2]
  qt[30] = time
  return { code: 0, data: { sz000528: { day, qt: { sz000528: qt } } } }
}

function response(json: unknown, status = 200): Response {
  return { ok: status >= 200 && status < 300, status, json: vi.fn().mockResolvedValue(json) } as unknown as Response
}

function storedValues(storage: Storage): Record<string, string | null> {
  return Object.fromEntries(Array.from({ length: storage.length }, (_, index) => {
    const key = storage.key(index)!
    return [key, storage.getItem(key)]
  }))
}

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(done => { resolve = done })
  return { promise, resolve }
}

describe('fetchPreviousClose：报价字段、每日缓存和失败恢复', () => {
  let storage: Storage
  let fetchMock: ReturnType<typeof vi.fn<typeof fetch>>
  let fetchPreviousClose: typeof import('./stockQuote')['fetchPreviousClose']

  beforeEach(async () => {
    vi.resetModules()
    storage = makeStorage()
    fetchMock = vi.fn<typeof fetch>().mockImplementation(async input => {
      if (new URL(String(input)).hostname === 'web.ifzq.gtimg.cn') return response({ code: 1 })
      throw new Error('unexpected request ' + String(input))
    })
    vi.stubGlobal('localStorage', storage)
    vi.stubGlobal('navigator', {})
    vi.stubGlobal('fetch', fetchMock)
    ;({ fetchPreviousClose } = await import('./stockQuote'))
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
  })

  it('盘中请求未复权日线，只取上一真实交易日', async () => {
    fetchMock.mockResolvedValueOnce(response(daily(782, '2026-12-07', stock.code, 990)))
    expect(await fetchPreviousClose(stock, morning())).toEqual(expected('2026-12-07', 782))
    const url = new URL(String(fetchMock.mock.calls[0][0]))
    expect(url.searchParams.get('secid')).toBe('0.000528')
    expect(url.hostname).toBe('push2his.eastmoney.com')
    expect(url.searchParams.get('fields2')).toBe('f51,f53')
    expect(url.searchParams.get('fqt')).toBe('0')
  })

  it('没有6位代码时明确报错且不请求网络，旧值不会被当成自动昨收', async () => {
    const noCode = { ...stock, id: 'stock:自定义', name: '自定义股票', code: '' }
    await expect(fetchPreviousClose(noCode, morning())).rejects.toMatchObject({ name: 'MissingStockCodeError' })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('旧v1当日1分缓存不再复用，重新请求API并缓存修正后的真实价格', async () => {
    storage.setItem('grid-trading:prev-close-cache-v1', JSON.stringify({
      '0.000528': { fetchedOn: '2026-12-08', date: '2026-12-07', closeCents: 1 },
    }))
    fetchMock.mockResolvedValueOnce(response(daily()))
    expect(await fetchPreviousClose(stock, morning())).toEqual(expected('2026-12-07', 782))
    expect(await fetchPreviousClose(stock, morning())).toEqual(expected('2026-12-07', 782))
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('缓存按Asia/Shanghai日期：同上海日跨UTC日期复用，上海次日重新请求', async () => {
    vi.stubEnv('TZ', 'UTC')
    fetchMock.mockResolvedValueOnce(response(daily(790, '2026-12-07')))
      .mockResolvedValueOnce(response(daily(812, '2026-12-08')))
    expect(await fetchPreviousClose(stock, new Date('2026-12-07T16:10:00Z'))).toEqual(expected('2026-12-07', 790))
    expect(await fetchPreviousClose(stock, new Date('2026-12-08T06:00:00Z'))).toEqual(expected('2026-12-07', 790))
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(await fetchPreviousClose(stock, new Date('2026-12-08T16:10:00Z'))).toEqual(expected('2026-12-08', 812, '2026-12-09'))
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('force绕过当前时段成功缓存，之后普通读取使用新成功结果', async () => {
    fetchMock.mockResolvedValueOnce(response(daily())).mockResolvedValueOnce(response(daily(805)))
    expect(await fetchPreviousClose(stock, morning())).toEqual(expected('2026-12-07', 782))
    expect(await fetchPreviousClose(stock, morning(), { force: true })).toEqual(expected('2026-12-07', 805))
    expect(await fetchPreviousClose(stock, morning())).toEqual(expected('2026-12-07', 805))
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('网络失败不写成功缓存，下一次可立即重试', async () => {
    fetchMock.mockRejectedValueOnce(new Error('network unavailable')).mockResolvedValueOnce(response({ code: 1 })).mockResolvedValueOnce(response(daily()))
    await expect(fetchPreviousClose(stock, morning())).rejects.toThrow('network unavailable')
    expect(storage.length).toBe(0)
    expect(await fetchPreviousClose(stock, morning())).toEqual(expected('2026-12-07', 782))
    expect(fetchMock).toHaveBeenCalledTimes(3)
  })

  it('HTTP失败不缓存，也不覆盖当天已有的成功缓存', async () => {
    fetchMock.mockResolvedValueOnce(response(daily())).mockResolvedValueOnce(response({}, 503))
    await fetchPreviousClose(stock, morning())
    const before = storedValues(storage)
    await expect(fetchPreviousClose(stock, morning(), { force: true })).rejects.toThrow(/503/)
    expect(storedValues(storage)).toEqual(before)
    expect(await fetchPreviousClose(stock, morning())).toEqual(expected('2026-12-07', 782))
    expect(fetchMock).toHaveBeenCalledTimes(3)
  })

  it('跨日获取失败保留旧成功缓存，并允许同日稍后重新请求', async () => {
    fetchMock.mockResolvedValueOnce(response(daily()))
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce(response({ code: 1 }))
      .mockResolvedValueOnce(response(daily(805, '2026-12-08')))
    await fetchPreviousClose(stock, morning())
    const before = storedValues(storage)
    const nextDay = new Date('2026-12-09T10:00:00+08:00')
    await expect(fetchPreviousClose(stock, nextDay)).rejects.toThrow('offline')
    expect(storedValues(storage)).toEqual(before)
    expect(await fetchPreviousClose(stock, nextDay)).toEqual(expected('2026-12-08', 805, '2026-12-09'))
    expect(fetchMock).toHaveBeenCalledTimes(4)
  })

  it.each([null, {}, { rc: 102, data: null }, daily(782, '2026-12-07', '600031')])(
    '无效主源由相同证券的独立备源接管：%j', async invalid => {
      fetchMock.mockResolvedValueOnce(response(invalid)).mockResolvedValueOnce(response(tencent()))
      expect(await fetchPreviousClose(stock, morning())).toEqual({ ...expected('2026-12-07', 782), source: 'tencent' })
      const url = new URL(String(fetchMock.mock.calls[1][0]))
      expect(url.hostname).toBe('web.ifzq.gtimg.cn')
      expect(url.searchParams.get('param')).toBe('sz000528,day,,,8,')
      expect(await fetchPreviousClose(stock, morning())).toMatchObject({ source: 'tencent' })
      expect(fetchMock).toHaveBeenCalledTimes(2)
    }
  )

  it('同一上海日15点后重新获取，日K须和15点后的东财报价一致', async () => {
    fetchMock.mockResolvedValueOnce(response(daily(782, '2026-12-07', stock.code, 790)))
      .mockResolvedValueOnce(response(daily(782, '2026-12-07', stock.code, 790)))
      .mockResolvedValueOnce(response(quote('2026-12-08T15:00:01+08:00')))
    expect(await fetchPreviousClose(stock, morning())).toEqual(expected('2026-12-07', 782))
    const latest = { ...expected('2026-12-08', 790), phase: 'after-close' }
    expect(await fetchPreviousClose(stock, afterClose())).toEqual(latest)
    expect(await fetchPreviousClose(stock, afterClose())).toEqual(latest)
    const url = new URL(String(fetchMock.mock.calls[2][0]))
    expect(url.searchParams.get('fields')?.split(',')).toContain('f59')
    expect(url.searchParams.get('fltt')).toBe('1')
    expect(fetchMock).toHaveBeenCalledTimes(3)
  })

  it('收盘推送仍为14:59时保留真实历史日期，自动允许下一次请求确认', async () => {
    fetchMock
      .mockResolvedValueOnce(response(daily(782, '2026-12-07', stock.code, 790)))
      .mockResolvedValueOnce(response(quote('2026-12-08T14:59:59+08:00')))
      .mockResolvedValueOnce(response(tencent(790, '20261208145959')))
      .mockResolvedValueOnce(response(daily(782, '2026-12-07', stock.code, 790)))
      .mockResolvedValueOnce(response(quote('2026-12-08T15:00:01+08:00')))
    expect(await fetchPreviousClose(stock, afterClose())).toEqual({
      ...expected('2026-12-07', 782), phase: 'after-close', provisional: true,
    })
    expect(storage.length).toBe(0)
    expect(await fetchPreviousClose(stock, afterClose())).toEqual({ ...expected('2026-12-08', 790), phase: 'after-close' })
    expect(fetchMock).toHaveBeenCalledTimes(5)
  })

  it('盘后两源都断线时继续显示当天已核验的上一收盘，恢复后自动切为当天', async () => {
    fetchMock.mockResolvedValueOnce(response(daily()))
      .mockRejectedValueOnce(new Error('primary offline')).mockRejectedValueOnce(new Error('backup offline'))
      .mockResolvedValueOnce(response(daily(782, '2026-12-07', stock.code, 790)))
      .mockResolvedValueOnce(response(quote('2026-12-08T15:00:00+08:00')))
    await fetchPreviousClose(stock, morning())
    expect(await fetchPreviousClose(stock, afterClose())).toEqual({ ...expected('2026-12-07', 782), phase: 'after-close', provisional: true })
    expect(await fetchPreviousClose(stock, afterClose())).toEqual({ ...expected('2026-12-08', 790), phase: 'after-close' })
  })

  it('东财报价少了正确精度时，即使日K有今天也交由腾讯确认', async () => {
    fetchMock.mockResolvedValueOnce(response(daily(782, '2026-12-07', stock.code, 790)))
      .mockResolvedValueOnce(response(quote('2026-12-08T15:00:00+08:00', 790, 99)))
      .mockResolvedValueOnce(response(tencent(790)))
    expect(await fetchPreviousClose(stock, afterClose())).toEqual({
      ...expected('2026-12-08', 790), phase: 'after-close', source: 'tencent',
    })
  })

  it('当天force得到坏数据时保留此前成功缓存', async () => {
    fetchMock.mockResolvedValueOnce(response(daily())).mockResolvedValueOnce(response({ data: {} }))
    await fetchPreviousClose(stock, morning())
    const before = storedValues(storage)
    expect(await fetchPreviousClose(stock, morning(), { force: true })).toEqual(expected('2026-12-07', 782))
    expect(storedValues(storage)).toEqual(before)
    expect(await fetchPreviousClose(stock, morning())).toEqual(expected('2026-12-07', 782))
    expect(fetchMock).toHaveBeenCalledTimes(3)
  })

  it('同股票同日多个普通调用共享一个正在获取的请求', async () => {
    const pending = deferred<Response>()
    fetchMock.mockImplementation(() => pending.promise)
    const calls = [fetchPreviousClose(stock, morning()), fetchPreviousClose(stock, morning()), fetchPreviousClose(stock, morning())]
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled())
    pending.resolve(response(daily()))
    const values = await Promise.all(calls)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(values).toEqual(Array.from({ length: 3 }, () => expected('2026-12-07', 782)))
  })

  it('force新请求胜出：后续普通调用跟随force，旧请求晚到不能覆盖新成功缓存', async () => {
    const old = deferred<Response>(), latest = deferred<Response>()
    fetchMock.mockReturnValueOnce(old.promise).mockReturnValueOnce(latest.promise)
      .mockResolvedValue(response(daily(999)))
    const original = fetchPreviousClose(stock, morning())
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1))
    const forced = fetchPreviousClose(stock, morning(), { force: true })
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2))
    const follower = fetchPreviousClose(stock, morning())
    latest.resolve(response(daily(805)))
    const newest = await Promise.all([forced, follower])
    old.resolve(response(daily(782)))
    await original
    expect(newest).toEqual([expected('2026-12-07', 805), expected('2026-12-07', 805)])
    expect(await fetchPreviousClose(stock, morning())).toEqual(expected('2026-12-07', 805))
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('两个force交错完成时，最后发起的成功请求保持缓存所有权', async () => {
    const first = deferred<Response>(), second = deferred<Response>()
    fetchMock.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
    const earlier = fetchPreviousClose(stock, morning(), { force: true })
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1))
    const later = fetchPreviousClose(stock, morning(), { force: true })
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2))
    second.resolve(response(daily(805)))
    expect(await later).toEqual(expected('2026-12-07', 805))
    first.resolve(response(daily(782)))
    await earlier
    expect(await fetchPreviousClose(stock, morning())).toEqual(expected('2026-12-07', 805))
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('一个调用方取消等待不应中断同一共享请求的其它调用方', async () => {
    const pending = deferred<Response>()
    const controller = new AbortController()
    fetchMock.mockImplementation(() => pending.promise)
    const cancelable = fetchPreviousClose(stock, morning(), { signal: controller.signal })
    const cancelled = expect(cancelable).rejects.toMatchObject({ name: 'AbortError' })
    const shared = fetchPreviousClose(stock, morning())
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled())
    controller.abort()
    pending.resolve(response(daily()))
    await cancelled
    expect(await shared).toEqual(expected('2026-12-07', 782))
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const requestSignal = fetchMock.mock.calls[0][1]?.signal
    expect(requestSignal?.aborted).toBe(false)
    expect(await fetchPreviousClose(stock, morning())).toEqual(expected('2026-12-07', 782))
  })

  it('已有当天缓存时，普通调用仍跟随正在执行的force刷新', async () => {
    const latest = deferred<Response>()
    fetchMock.mockResolvedValueOnce(response(daily())).mockReturnValueOnce(latest.promise)
    await fetchPreviousClose(stock, morning())
    const forced = fetchPreviousClose(stock, morning(), { force: true })
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2))
    const follower = fetchPreviousClose(stock, morning())
    latest.resolve(response(daily(805)))
    expect(await Promise.all([forced, follower])).toEqual([expected('2026-12-07', 805), expected('2026-12-07', 805)])
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('超时后忽略迟到响应，不写缓存也不阻止下一次请求', async () => {
    vi.useFakeTimers()
    const late = deferred<Response>()
    fetchMock.mockReturnValueOnce(late.promise).mockResolvedValueOnce(response({ code: 1 })).mockResolvedValueOnce(response(daily(805)))
    const timedOut = fetchPreviousClose(stock, morning(), { timeoutMs: 25 })
    const failure = expect(timedOut).rejects.toThrow(/超时/)
    await vi.advanceTimersByTimeAsync(26)
    await failure
    expect(fetchMock.mock.calls[0][1]?.signal?.aborted).toBe(true)
    expect(storage.length).toBe(0)
    late.resolve(response(daily()))
    await vi.advanceTimersByTimeAsync(0)
    expect(storage.length).toBe(0)
    expect(await fetchPreviousClose(stock, morning())).toEqual(expected('2026-12-07', 805))
    expect(fetchMock).toHaveBeenCalledTimes(3)
  })

  it('两只股票并发完成合并持久缓存，重载service后两者均可复用', async () => {
    const secondStock = { ...stock, id: 'stock:三一重工', name: '三一重工', code: '600031' }
    const first = deferred<Response>(), second = deferred<Response>()
    fetchMock.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
    const firstCall = fetchPreviousClose(stock, morning()), secondCall = fetchPreviousClose(secondStock, morning())
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2))
    second.resolve(response(daily(3800, '2026-12-07', secondStock.code)))
    const secondResult = { ...expected('2026-12-07', 3800), secid: '1.600031' }
    expect(await secondCall).toEqual(secondResult)
    first.resolve(response(daily()))
    expect(await firstCall).toEqual(expected('2026-12-07', 782))
    vi.resetModules()
    const reloaded = await import('./stockQuote')
    expect(await reloaded.fetchPreviousClose(stock, morning())).toEqual(expected('2026-12-07', 782))
    expect(await reloaded.fetchPreviousClose(secondStock, morning())).toEqual(secondResult)
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('跨上海午夜的旧请求晚到，不能抹掉次日已成功的缓存导致重复联网', async () => {
    const beforeMidnight = deferred<Response>(), afterMidnight = deferred<Response>()
    fetchMock.mockReturnValueOnce(beforeMidnight.promise).mockReturnValueOnce(afterMidnight.promise)
    const old = fetchPreviousClose(stock, new Date('2026-12-08T23:59:59+08:00'))
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1))
    const nextDay = new Date('2026-12-09T00:00:01+08:00')
    const newer = fetchPreviousClose(stock, nextDay)
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2))
    afterMidnight.resolve(response(daily(790, '2026-12-08')))
    expect(await newer).toEqual(expected('2026-12-08', 790, '2026-12-09'))
    beforeMidnight.resolve(response(daily(782)))
    await old
    expect(await fetchPreviousClose(stock, nextDay)).toEqual(expected('2026-12-08', 790, '2026-12-09'))
    expect(fetchMock).toHaveBeenCalledTimes(3)
  })

  it('昨天磁盘缓存仍可读但配额禁止写入时，当天成功结果从内存复用', async () => {
    storage.setItem(cacheKey, JSON.stringify({
      '0.000528': { ...expected('2026-12-04', 780, '2026-12-07'), checkedAt: Date.parse('2026-12-07T10:00:00+08:00') },
    }))
    storage.setItem = () => { throw new DOMException('Storage quota exceeded', 'QuotaExceededError') }
    fetchMock.mockResolvedValue(response(daily()))
    expect(await fetchPreviousClose(stock, morning())).toEqual(expected('2026-12-07', 782))
    expect(await fetchPreviousClose(stock, morning())).toEqual(expected('2026-12-07', 782))
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('当天force成功但持久化失败时，后续读取内存新值而非磁盘旧值', async () => {
    fetchMock.mockResolvedValueOnce(response(daily())).mockResolvedValueOnce(response(daily(805)))
    expect(await fetchPreviousClose(stock, morning())).toEqual(expected('2026-12-07', 782))
    storage.setItem = () => { throw new DOMException('Storage quota exceeded', 'QuotaExceededError') }
    expect(await fetchPreviousClose(stock, morning(), { force: true })).toEqual(expected('2026-12-07', 805))
    expect(await fetchPreviousClose(stock, morning())).toEqual(expected('2026-12-07', 805))
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it.each([
    { label: '不安全价格', fields: { closeCents: Number.MAX_SAFE_INTEGER + 1 } },
    { label: '同日未来核验时间', fields: { checkedAt: Date.parse('2026-12-08T13:00:00+08:00') } },
    { label: '缺来源日期', fields: { date: undefined } },
  ])('坏v3缓存（$label）不能作为今日成功结果，必须重新请求', async ({ fields }) => {
    storage.setItem(cacheKey, JSON.stringify({
      '0.000528': { ...expected('2026-12-07', 999), checkedAt: morning().getTime(), ...fields },
    }))
    fetchMock.mockResolvedValueOnce(response(daily()))
    expect(await fetchPreviousClose(stock, morning())).toEqual(expected('2026-12-07', 782))
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it.each([0, 1])('API昨收仅%j分时拒绝自动填入，不制造默认价格或成功缓存', async f60 => {
    fetchMock.mockResolvedValueOnce(response(daily(f60)))
    expect(await fetchPreviousClose(stock, morning())).toBeNull()
    expect(storage.length).toBe(0)
  })
})
