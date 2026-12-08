import { describe, expect, it } from 'vitest'
import { autoCloseSessionPatch, manualCloseSessionPatch, quoteInputKey, sanitizeAutoCloseSession, type QuoteSession } from './quoteSession'

const morning = { day: '2026-12-08', phase: 'previous' } as const
const afternoon = { day: '2026-12-08', phase: 'after-close' } as const
const metadata = { parserVersion: 3, fetchedOn: morning.day, secid: '0.000528', phase: morning.phase, source: 'eastmoney', provisional: false } as const
const close = { date: '2026-12-07', closeCents: 800, ...metadata }

const current = (): QuoteSession => ({
  closes: { T: '7.82', Manual: '0.01' }, confirmedCents: { T: 782, Manual: 1 },
  overrides: { T: { up: 900, down: 700 }, Manual: { up: 2, down: 1 } },
  closeDates: { T: '2026-12-07' },
  autoCloseMeta: { T: { ...metadata } },
})

describe('自动昨收会话迁移与手工接管', () => {
  it('旧自动值无v3来源时整套撤销，人工0.01与其它字段不变', () => {
    const s = current(); delete s.autoCloseMeta
    const next = sanitizeAutoCloseSession(s, morning)
    expect(next).toMatchObject({ closes: { Manual: '0.01' }, confirmedCents: { Manual: 1 }, overrides: { Manual: { up: 2, down: 1 } }, closeDates: {} })
    expect(s.closes.T).toBe('7.82')
  })
  it('当天合格v3保持引用，上海日期变化撤销旧自动值', () => {
    const s = current()
    expect(sanitizeAutoCloseSession(s, morning)).toBe(s)
    expect(sanitizeAutoCloseSession(s, { ...morning, day: '2026-12-09' }).confirmedCents).toEqual({ Manual: 1 })
  })
  it('有自动来源但价格为0.01或来源元数据非法时不允许继续确认', () => {
    const s = current(); s.closes.T = '0.01'; s.confirmedCents.T = 1
    expect(sanitizeAutoCloseSession(s, morning).closes.T).toBeUndefined()
    const invalid = current(); invalid.autoCloseMeta!.T.secid = 'bad'
    expect(sanitizeAutoCloseSession(invalid, morning).confirmedCents.T).toBeUndefined()
  })
  it('同名股票配置明确变更代码时撤销旧自动价格，缺显式代码的名称回退不误清', () => {
    const s = current()
    expect(sanitizeAutoCloseSession(s, morning, { T: '1.600031' }).confirmedCents.T).toBeUndefined()
    expect(sanitizeAutoCloseSession(s, morning, {}).confirmedCents.T).toBe(782)
    expect(sanitizeAutoCloseSession(s, morning, { Manual: '1.600031' }).confirmedCents.Manual).toBe(1)
  })
  it('损坏的自动值/元数据不会触发金额解析异常，也不清理无自动日期的人工值', () => {
    const s = current()
    s.closes.T = {} as unknown as string
    s.autoCloseMeta!.T = true as unknown as NonNullable<QuoteSession['autoCloseMeta']>[string]
    expect(() => sanitizeAutoCloseSession(s, morning)).not.toThrow()
    expect(sanitizeAutoCloseSession(s, morning).confirmedCents).toEqual({ Manual: 1 })
  })
  it('输入和确认均清自动日期/元数据；输入撤销旧确认，确认保存新值', () => {
    const s = current()
    const draft = manualCloseSessionPatch(s, 'T', '8.20')
    expect(draft).toMatchObject({ closes: { T: '8.20', Manual: '0.01' }, confirmedCents: { Manual: 1 }, closeDates: {}, autoCloseMeta: {} })
    expect(manualCloseSessionPatch(s, 'T', '8.20', 820).confirmedCents.T).toBe(820)
  })
  it('自动写入保存v3来源，force也不能覆盖请求开始后的新人工输入', () => {
    const s = current(), started = quoteInputKey(s, 'T')
    const quote = close
    expect(autoCloseSessionPatch(s, 'T', quote, started, true)?.confirmedCents.T).toBe(800)
    const edited = { ...s, ...manualCloseSessionPatch(s, 'T', '8.25', 825) }
    expect(autoCloseSessionPatch(edited, 'T', quote, started, true)).toBeNull()
  })
  it('当前时段保护手工值，主动force可在输入未变时覆盖', () => {
    const s = manualCloseSessionPatch(current(), 'Manual', '0.01', 1, morning), quote = close
    expect(autoCloseSessionPatch(s, 'Manual', quote, quoteInputKey(s, 'Manual'))).toBeNull()
    expect(autoCloseSessionPatch(s, 'Manual', quote, quoteInputKey(s, 'Manual'), true)?.autoCloseMeta?.Manual.parserVersion).toBe(3)
  })

  it('15点移除上午自动确认，接受待确认历史日期并在最终证实后切换到当天', () => {
    const s = sanitizeAutoCloseSession(current(), afternoon)
    expect(s.confirmedCents.T).toBeUndefined()
    const previous = { ...close, phase: afternoon.phase, provisional: true }
    const pending = autoCloseSessionPatch(s, 'T', previous, quoteInputKey(s, 'T'))!
    expect(pending.closeDates.T).toBe('2026-12-07')
    expect(sanitizeAutoCloseSession(pending, afternoon)).toBe(pending)
    const final = { ...previous, date: afternoon.day, provisional: false }
    expect(autoCloseSessionPatch(pending, 'T', final, quoteInputKey(pending, 'T'))?.closeDates.T).toBe(afternoon.day)
  })

  it('过往手工值在成功获取后自动接管，当前时段的一分钱人工值仍可保留', () => {
    const s = current()
    expect(autoCloseSessionPatch(s, 'Manual', close, quoteInputKey(s, 'Manual'))?.confirmedCents.Manual).toBe(800)
    const edited = manualCloseSessionPatch(s, 'Manual', '0.01', 1, morning)
    const final = { ...close, date: afternoon.day, phase: afternoon.phase }
    expect(autoCloseSessionPatch(edited, 'Manual', final, quoteInputKey(edited, 'Manual'))?.confirmedCents.Manual).toBe(800)
  })
})
