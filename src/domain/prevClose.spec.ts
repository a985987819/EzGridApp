import { describe, expect, it } from 'vitest'
import {
  deriveSecid,
  localIsoDate,
  parseKlineCloses,
  parseQuote,
  pickCloseFromQuote,
  pickPreviousTradingClose,
  previousTradingDate,
  type CloseDay,
} from './prevClose'

describe('pickPreviousTradingClose', () => {
  const DAYS: readonly CloseDay[] = [
    ['2026-11-24', 770],
    ['2026-11-25', 775],
    ['2026-11-26', 780],
    ['2026-11-27', 783],
    ['2026-11-28', 790], // 今天（盘中临时价）——必须被排除
  ]

  it('取日期严格小于今天的最后一条（盘中当日价被排除）', () => {
    expect(pickPreviousTradingClose(DAYS, '2026-11-28')).toEqual({ date: '2026-11-27', closeCents: 783 })
  })
  it('今天不在序列里也一样：取最后一个已收盘交易日', () => {
    const noToday = DAYS.slice(0, 4)
    expect(pickPreviousTradingClose(noToday, '2026-11-28')).toEqual({ date: '2026-11-27', closeCents: 783 })
  })
  it('周末/节假日自动往前找：周一早上去取，得到上周五', () => {
    expect(pickPreviousTradingClose(DAYS.slice(0, 4), '2026-11-30')).toEqual({ date: '2026-11-27', closeCents: 783 })
  })
  it('乱序输入按日期取最大者', () => {
    const shuffled: CloseDay[] = [['2026-11-25', 775], ['2026-11-27', 783], ['2026-11-24', 770]]
    expect(pickPreviousTradingClose(shuffled, '2026-11-28')?.date).toBe('2026-11-27')
  })
  it('空序列 / 全部日期都不早于今天 → null', () => {
    expect(pickPreviousTradingClose([], '2026-11-28')).toBeNull()
    expect(pickPreviousTradingClose([['2026-11-28', 790]], '2026-11-28')).toBeNull()
  })
  it('跳过非正/非法收盘', () => {
    const dirty: CloseDay[] = [
      ['2026-11-26', 780],
      ['2026-11-27', 0],
      ['2026-11-28', 790],
    ]
    expect(pickPreviousTradingClose(dirty, '2026-11-28')).toEqual({ date: '2026-11-26', closeCents: 780 })
  })
})

describe('parseKlineCloses', () => {
  it('解析 data.klines 为 [日期, 收盘分]，坏行跳过', () => {
    const json = {
      rc: 0,
      data: {
        klines: ['2026-11-26,7.80', '2026-11-27,7.83', 'bad-line', '2026-11-28,', '2026-11-29,-1', 'not-a-date,5.00'],
      },
    }
    expect(parseKlineCloses(json)).toEqual([
      ['2026-11-26', 780],
      ['2026-11-27', 783],
    ])
  })
  it('结构缺失 / data 为 null → 空数组，不抛异常', () => {
    expect(parseKlineCloses(null)).toEqual([])
    expect(parseKlineCloses({ rc: 102, data: null })).toEqual([])
    expect(parseKlineCloses({ data: {} })).toEqual([])
  })
  it('收盘浮点转分不丢精度（7.83 → 783）', () => {
    expect(parseKlineCloses({ data: { klines: ['2026-11-27,7.83'] } })).toEqual([['2026-11-27', 783]])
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
  it('解析 data.{f43,f60,f86,f292} 为快照（价格已是分，按 f292 小数位换算）', () => {
    const json = { rc: 0, data: { f43: 760, f60: 782, f86: 1796192508, f292: 2 } }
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
  it('非正现价视为无（停牌 f43=0 → null），昨收仍保留', () => {
    expect(parseQuote({ data: { f43: 0, f60: 800, f86: 0, f292: 2 } })).toEqual({
      priceCents: null,
      prevCloseCents: 800,
      quoteAtMs: null,
    })
  })
})

describe('previousTradingDate', () => {
  it('周一 → 上周五；普通工作日 → 前一天；周日 → 上周五', () => {
    expect(previousTradingDate('2026-11-30')).toBe('2026-11-27') // 周一 → 周五
    expect(previousTradingDate('2026-12-02')).toBe('2026-12-01') // 周三 → 周二
    expect(previousTradingDate('2026-12-06')).toBe('2026-12-04') // 周日 → 周五
  })
  it('非法输入原样返回', () => {
    expect(previousTradingDate('not-a-date')).toBe('not-a-date')
  })
})

describe('localIsoDate', () => {
  it('按本地时区输出 YYYY-MM-DD（补零）', () => {
    expect(localIsoDate(new Date(2026, 0, 5, 9, 30))).toBe('2026-01-05')
  })
})

describe('pickCloseFromQuote', () => {
  const at = (y: number, mo: number, d: number, h: number, mi: number) => new Date(y, mo - 1, d, h, mi, 0)

  it('交易日盘中（报价为今天且未到 15:00）→ 取昨日收盘(f60)，日期为上一交易日', () => {
    const q = { priceCents: 759, prevCloseCents: 782, quoteAtMs: at(2026, 12, 2, 14, 21).getTime() }
    expect(pickCloseFromQuote(q, at(2026, 12, 2, 14, 20))).toEqual({ date: '2026-12-01', closeCents: 782 })
  })
  it('交易日已收盘（报价为今天且已过 15:00）→ 取当天收盘(f43)', () => {
    const q = { priceCents: 759, prevCloseCents: 782, quoteAtMs: at(2026, 12, 2, 15, 0).getTime() }
    expect(pickCloseFromQuote(q, at(2026, 12, 2, 16, 0))).toEqual({ date: '2026-12-02', closeCents: 759 })
  })
  it('盘前（报价仍是昨天）→ 用最新价 f43 即昨收，日期取报价日', () => {
    const q = { priceCents: 780, prevCloseCents: 770, quoteAtMs: at(2026, 12, 1, 15, 0).getTime() }
    expect(pickCloseFromQuote(q, at(2026, 12, 2, 8, 0))).toEqual({ date: '2026-12-01', closeCents: 780 })
  })
  it('非交易日（周末）→ 用最新价 f43 即上周五收盘', () => {
    const q = { priceCents: 790, prevCloseCents: 783, quoteAtMs: at(2026, 12, 4, 15, 0).getTime() }
    expect(pickCloseFromQuote(q, at(2026, 12, 6, 10, 0))).toEqual({ date: '2026-12-04', closeCents: 790 })
  })
  it('盘中但缺 f60 → null（绝不用盘中现价冒充昨收）', () => {
    const q = { priceCents: 759, prevCloseCents: null, quoteAtMs: at(2026, 12, 2, 14, 21).getTime() }
    expect(pickCloseFromQuote(q, at(2026, 12, 2, 14, 20))).toBeNull()
  })
  it('全空 → null', () => {
    expect(pickCloseFromQuote({ priceCents: null, prevCloseCents: null, quoteAtMs: null }, at(2026, 12, 2, 10, 0))).toBeNull()
  })
})
