import { describe, expect, it } from 'vitest'
import {
  deriveSecid,
  marketIsoDate,
  marketCloseWindow,
  parseEastmoneyCloseDays,
  parseQuote,
  parseTencentCloseHistory,
  pickCompletedClose,
  type CloseDay,
} from './prevClose'

describe('真实完成收盘的日线与时段选择', () => {
  const days: CloseDay[] = [['2026-12-04', 735], ['2026-12-07', 747], ['2026-12-08', 759]]
  const at = (time: string) => new Date(`2026-12-08T${time}+08:00`)
  const evidence = (time: string, priceCents = 759) => ({ priceCents, quoteAtMs: at(time).getTime() })
  const tencent = (extra: Record<string, unknown> = {}, quoteFields: Record<number, unknown> = {}) => {
    const fields: unknown[] = Array.from({ length: 31 }, () => '')
    fields[2] = '000528'
    fields[3] = '7.59'
    fields[4] = '7.47'
    fields[30] = '20261208120430'
    for (const [key, value] of Object.entries(quoteFields)) fields[Number(key)] = value
    return { code: 0, data: { sz000528: { day: [
      ['2026-12-07', '7.350', '7.470', '7.520', '7.320', '321273'],
      ['2026-12-08', '7.46', '7.59', '7.60', '7.44', '146367'],
    ], qt: { sz000528: fields }, ...extra } } }
  }

  it('缓存窗口按上海时间：盘前/午休/14:59:59为previous，15:00起为after-close', () => {
    for (const time of ['08:00:00', '09:30:00', '12:05:00', '14:59:59']) {
      expect(marketCloseWindow(at(time))).toEqual({ day: '2026-12-08', phase: 'previous' })
    }
    expect(marketCloseWindow(at('15:00:00'))).toEqual({ day: '2026-12-08', phase: 'after-close' })
    expect(marketCloseWindow(new Date('2026-12-08T07:00:00Z'))).toEqual({ day: '2026-12-08', phase: 'after-close' })
    expect(marketCloseWindow(new Date('2026-12-06T16:00:00+08:00'))).toEqual({ day: '2026-12-06', phase: 'previous' })
    expect(marketCloseWindow(new Date('invalid'))).toEqual({ day: '', phase: 'previous' })
  })

  it('东财只解析请求股票、有效日期与精确收盘字段，不把开盘价或非法行当收盘', () => {
    expect(parseEastmoneyCloseDays({ rc: 0, data: { code: '000528', klines: [
      '2026-12-07,7.470', '2026-12-08,7.59', '2026-02-30,7.80', '2026-12-03,',
      '2026-12-02,0', '2026-12-01,9007199254740991000', '2026-11-30,7.475', '2026-11-27,0.010',
    ] } }, '000528')).toEqual([['2026-12-07', 747], ['2026-12-08', 759]])
    expect(parseEastmoneyCloseDays({ rc: 0, data: { code: '600031', klines: ['2026-12-07,7.47'] } }, '000528')).toEqual([])
    expect(parseEastmoneyCloseDays({ rc: 102, data: { code: '000528', klines: ['2026-12-07,7.47'] } }, '000528')).toEqual([])
    expect(parseEastmoneyCloseDays(null, '000528')).toEqual([])
  })

  it('腾讯不复权day的第三列才是收盘；报价日期按上海时间解析', () => {
    expect(parseTencentCloseHistory(tencent(), 'sz000528')).toEqual({ days: [['2026-12-07', 747], ['2026-12-08', 759]],
      quote: { priceCents: 759, prevCloseCents: 747, quoteAtMs: at('12:04:30').getTime() } })
    expect(parseTencentCloseHistory(tencent({ day: undefined, qfqday: [['2026-12-07', '7.35', '7.47']] }), 'sz000528').days).toEqual([])
  })

  it('腾讯代码不符拒绝；无缓存时刻、非法日期或24点不能作为当天已收盘证据', () => {
    expect(parseTencentCloseHistory(tencent({}, { 2: '600031' }), 'sz000528').days).toEqual([])
    expect(parseTencentCloseHistory(tencent(), 'sh600031').days).toEqual([])
    for (const value of ['', '20260230150000', '20261208240000', '20261208156000', 20261208150000]) {
      expect(parseTencentCloseHistory(tencent({}, { 30: value }), 'sz000528').quote.quoteAtMs).toBeNull()
    }
  })

  it('腾讯日线的一分钱不能退成可用昨收，也不能由选择器直接接纳', () => {
    const parsed = parseTencentCloseHistory(tencent({ day: [['2026-12-07', '0.01', '0.010']] }), 'sz000528')
    expect(parsed.days).toEqual([])
    expect(pickCompletedClose([['2026-12-07', 1]], at('10:00:00'))).toBeNull()
  })

  it('盘前、盘中、午休均排除当天临时日K，不用实时值替代收盘', () => {
    for (const time of ['08:00:00', '09:30:00', '12:05:00', '14:59:59']) {
      expect(pickCompletedClose(days, at(time), evidence(time))).toEqual({ date: '2026-12-07', closeCents: 747, provisional: false })
    }
  })

  it('节假日与周末只取真实日线日期，不拼接前一个工作日日期', () => {
    expect(pickCompletedClose([['2026-09-30', 730]], new Date('2026-10-08T10:00:00+08:00')))
      .toEqual({ date: '2026-09-30', closeCents: 730, provisional: false })
    expect(pickCompletedClose([['2026-12-04', 735]], new Date('2026-12-06T16:00:00+08:00')))
      .toEqual({ date: '2026-12-04', closeCents: 735, provisional: false })
  })

  it('15点后同日行情确已过15点且价格与日K一致，才接纳当日最终收盘', () => {
    expect(pickCompletedClose(days, at('15:00:00'), evidence('15:00:00')))
      .toEqual({ date: '2026-12-08', closeCents: 759, provisional: false })
    expect(pickCompletedClose(days, at('15:01:00'), evidence('15:00:05')))
      .toEqual({ date: '2026-12-08', closeCents: 759, provisional: false })
  })

  it('15点数据延迟、时刻缺失或价格不一致时暂退真实过去日，不能缓存为当日已完成', () => {
    for (const quote of [evidence('14:59:59'), evidence('15:00:05', 758), { priceCents: 759, quoteAtMs: null }, null]) {
      expect(pickCompletedClose(days, at('15:01:00'), quote))
        .toEqual({ date: '2026-12-07', closeCents: 747, provisional: true })
    }
  })

  it('未来报价不能证明已收盘；缺当日日线也保留provisional供有限重试', () => {
    expect(pickCompletedClose(days, at('15:00:00'), evidence('15:00:01')))
      .toEqual({ date: '2026-12-07', closeCents: 747, provisional: true })
    expect(pickCompletedClose(days.slice(0, 2), at('16:00:00'), evidence('15:30:00')))
      .toEqual({ date: '2026-12-07', closeCents: 747, provisional: true })
  })

  it('缺过去完成日时不凭空造昨收；空或无效输入返回null', () => {
    expect(pickCompletedClose([['2026-12-08', 759]], at('12:05:00'), evidence('12:05:00'))).toBeNull()
    expect(pickCompletedClose([['2026-12-08', 759]], at('15:01:00'), evidence('14:59:00'))).toBeNull()
    expect(pickCompletedClose([], at('16:00:00'))).toBeNull()
    expect(pickCompletedClose(days, new Date('invalid'))).toBeNull()
  })

  it('忽略未来日、脏股价和同日冲突记录，乱序不影响唯一的最近完成日', () => {
    const dirty: CloseDay[] = [['2026-12-09', 800], ['2026-12-07', 747], ['2026-12-04', 735],
      ['2026-12-07', 748], ['2026-12-03', NaN], ['2026-02-30', 740], ['2026-12-02', 7.82]]
    expect(pickCompletedClose(dirty, at('10:00:00'))).toEqual({ date: '2026-12-04', closeCents: 735, provisional: false })
  })
})

describe('deriveSecid', () => {
  it('6 开头（沪市/科创板）→ 1.，其余（深/北）→ 0.', () => {
    expect(deriveSecid('600031')).toBe('1.600031')
    expect(deriveSecid('688111')).toBe('1.688111')
    expect(deriveSecid('000528')).toBe('0.000528')
    expect(deriveSecid('002614')).toBe('0.002614')
    expect(deriveSecid('300750')).toBe('0.300750')
  })
  it('非 6 位数字 / 空 → null', () => {
    expect(deriveSecid('')).toBeNull()
    expect(deriveSecid(null)).toBeNull()
    expect(deriveSecid('60031')).toBeNull()
    expect(deriveSecid('SH600031')).toBeNull()
  })
  it('容忍前后空格', () => {
    expect(deriveSecid(' 000553 ')).toBe('0.000553')
  })
})

describe('parseQuote', () => {
  it('实际小数位取f59，f292状态变化不能把7.82元缩成0.01元', () => {
    for (const f292 of [2, 3, 5]) {
      expect(parseQuote({ rc: 0, data: { f43: 759, f60: 782, f59: 2, f292, f86: 1796192508 } })).toEqual({
        priceCents: 759, prevCloseCents: 782, quoteAtMs: 1796192508000,
      })
    }
  })
  it('解析原始报价按 f59 小数位换算为分', () => {
    const json = { rc: 0, data: { f43: 760, f60: 782, f86: 1796192508, f59: 2, f292: 3 } }
    expect(parseQuote(json)).toEqual({
      priceCents: 760,
      prevCloseCents: 782,
      quoteAtMs: 1796192508000,
    })
  })
  it('缺字段 / data 为空 → 各字段 null，不抛异常', () => {
    expect(parseQuote(null)).toEqual({ priceCents: null, prevCloseCents: null, quoteAtMs: null })
    expect(parseQuote({ data: {} })).toEqual({ priceCents: null, prevCloseCents: null, quoteAtMs: null })
    expect(parseQuote({ rc: 102, data: null })).toEqual({ priceCents: null, prevCloseCents: null, quoteAtMs: null })
  })
  it('缺少真正精度或精度异常时不拿f292兜底猜价格', () => {
    for (const f59 of [undefined, null, true, -1, 2.5, 99, 'bad']) {
      expect(parseQuote({ data: { f43: 782, f60: 782, f59, f292: 2 } })).toMatchObject({ priceCents: null, prevCloseCents: null })
    }
  })
  it('拒绝非整数原始报价、布尔值、溢出和不足一分的数据', () => {
    for (const f43 of [true, 'bad', 7.82, Number.MAX_SAFE_INTEGER + 1, 0, -1]) {
      expect(parseQuote({ data: { f43, f59: 2 } }).priceCents).toBeNull()
    }
    expect(parseQuote({ data: { f43: 9, f59: 3 } }).priceCents).toBeNull()
    expect(parseQuote({ data: { f43: 7820, f59: 3 } }).priceCents).toBe(782)
  })
  it('非正现价视为无（停牌 f43=0 → null），昨收仍保留', () => {
    expect(parseQuote({ data: { f43: 0, f60: 800, f86: 0, f59: 2, f292: 3 } })).toEqual({
      priceCents: null,
      prevCloseCents: 800,
      quoteAtMs: null,
    })
  })
})

describe('marketIsoDate', () => {
  it('行情日固定上海时区：UTC尚未跨日，上海已是次日', () => {
    expect(marketIsoDate(new Date('2026-12-08T16:10:00Z'))).toBe('2026-12-09')
    expect(marketIsoDate(new Date('invalid'))).toBe('')
  })
})
