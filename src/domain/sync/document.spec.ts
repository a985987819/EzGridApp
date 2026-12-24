import { describe, it, expect } from 'vitest'
import { buildManualRecord } from '../manual'
import { prepareBackup } from '../backup'
import { content, identityDraft, makeDocument, readDocument, validCode } from './document'

const uuid = () => crypto.randomUUID()
function fixture() {
  const { record } = buildManualRecord({ stockName: '柳工', kind: 'buy', date: '2026-12-22', price: '8.40', qty: '100' }, 100000)
  return prepareBackup({ records: [record] })
}

describe('主台账同步协议', () => {
  it('只接受固定九位数字，保留前导零', () => {
    expect(validCode('001234567')).toBe(true)
    for (const v of ['00123456', ' 12345678', '１２３４５６７８９', '1234567890', '1a2345678']) expect(validCode(v)).toBe(false)
  })
  it('导出时间、对象键顺序和表的主键顺序不会制造新版本', () => {
    const s = fixture()
    const d = makeDocument(s, null, uuid)
    const reversed = { ...s, exportedAt: '2026-12-23T00:00:00Z', stocks: [...s.stocks].reverse().map(row => Object.fromEntries(Object.entries(row).reverse()) as typeof row) }
    expect(content(s)).toBe(content(reversed))
    expect(makeDocument(reversed, d, uuid).identities).toEqual(d.identities)
    expect(readDocument(JSON.parse(JSON.stringify(d)))).toEqual(d)
  })
  it('修改保留同步身份，同一行号重新建单时分配新身份', () => {
    const s = fixture()
    const d = makeDocument(s, null, uuid)
    const key = 'records:100000'
    s.records[0].buyPriceCents = 841
    expect(d.snapshot.records[0].buyPriceCents).toBe(840)
    expect(makeDocument(s, d, uuid).identities[key]).toBe(d.identities[key])
    s.records[0].importKey += '-new'
    expect(makeDocument(s, d, uuid).identities[key]).not.toBe(d.identities[key])
  })
  it('拒绝不支持的版本、缺表、损坏的价量及重复身份', () => {
    const d = makeDocument(fixture(), null, uuid)
    expect(() => readDocument({ ...d, protocol: 2 })).toThrow()
    expect(() => readDocument({ ...d, snapshot: { ...d.snapshot, schemaVersion: 16 } })).toThrow()
    expect(() => readDocument({ ...d, snapshot: { ...d.snapshot, chainConversions: undefined } })).toThrow()
    expect(() => readDocument({ ...d, identities: {} })).toThrow()
    expect(() => readDocument({ ...d, snapshot: {...d.snapshot, futureTable:[]} })).toThrow()
    expect(() => readDocument({ ...d, identities: { ...d.identities, 'records:100000': d.identities['stocks:stock:柳工'] } })).toThrow()
    const broken = structuredClone(d)
    broken.snapshot.records[0].buyQtyRaw = -50
    expect(() => readDocument(broken)).toThrow()
  })
  it('反复核对及编辑未提交的新增记录时沿用同一个 UUID', () => {
    const s=fixture(), d=makeDocument(s,null,uuid)
    const draft=identityDraft(d,null)
    s.records[0].buyPriceCents=865
    expect(makeDocument(s,null,uuid,draft).identities).toEqual(d.identities)
    s.records[0].importKey+=':replaced'
    expect(makeDocument(s,null,uuid,draft).identities).not.toEqual(d.identities)
    expect(identityDraft(d,d)).toEqual({})
  })
})
