import { describe, it, expect } from 'vitest'
import { compare, differences, summarize } from './diff'
import { buy, change, fixture } from './fixture'

describe('差异识别', () => {
  it('记录总数相等时也能分辨一删一增、原行修改及核算设置变化', () => {
    const base = fixture()
    const l = change(base, s => {
      s.records[0] = buy(100000,'7.00')
      s.records[1].buyPriceCents = 900
      s.settings.deriveSellPrice = true
      s.auditLogs.push({id:1, entity:'record', entityId:'100001', field:'price', oldValue:'850', newValue:'900', at:1, source:'manual'})
    })
    const changes = differences(base,l)
    expect(summarize(changes)).toEqual({added:1,deleted:1,edited:2,restored:0,audits:1})
    expect(changes.find(c => c.table === 'records' && c.action === 'edited')?.fields).toEqual(['buyPriceCents'])
    expect(compare(base,l,base)).toBe('local')
    expect(compare(base,base,l)).toBe('cloud')
    expect(compare(base,l,l)).toBe('same')
    expect(compare(null,l,base)).toBe('first')
  })
  it('软删除、成交作废及恢复单独计数，保留前后值', () => {
    const base = change(fixture(), s => s.bookingReceipts!.push({id:'a',payload:'{}',kind:'buy',stockName:'柳工',qty:100,priceCents:840,date:'2026-12-22',at:1,recordRows:[100000],executionIds:[]}))
    const removed = change(base,s => { s.records[0].deletedAt = 5; s.bookingReceipts![0].voidedAt = 5 })
    const edited = change(base,s => { s.records[0].buyPriceCents = 830 })
    expect(summarize(differences(base,removed)).deleted).toBe(2)
    expect(summarize(differences(removed,base)).restored).toBe(2)
    expect(compare(base,removed,edited)).toBe('both')
    expect(differences(base,removed)[0].before).toEqual(base.snapshot.records[0])
  })
})
