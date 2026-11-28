import { describe, expect, it } from 'vitest'
import { deriveSecid, parseKlineCloses, pickPreviousTradingClose, type CloseDay } from './prevClose'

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
