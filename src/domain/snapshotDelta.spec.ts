import { describe, expect, it } from 'vitest'
import { decodeFrame, encodeFrame, jsonBytes, SNAPSHOT_INTERVAL, type Decoded } from './snapshotDelta'
import { readDailyFrame, rebaseDaily, type StoredDailySnapshot } from './dailySnapshot'
import type { LedgerSnapshot } from './ledgerSnapshot'

const records = Array.from({ length: 100 }, (_, sourceRow) => ({ sourceRow, name: '股票', amount: 200 }))
const base = { records, settings: { show: true }, memo: '旧' }

describe('本机快照', () => {
  it('一条修改只记字段，能还原插入、移除、重排、空值和嵌套配置', () => {
    const a = decodeFrame(encodeFrame(base))
    const b = { ...base, records: records.map((r, i) => i === 1 ? { ...r, amount: 0 } : r) }
    const frame = encodeFrame(b, a)
    expect(jsonBytes(frame)).toBeLessThan(jsonBytes(base) / 10)
    const decoded = decodeFrame(frame, a)
    expect(decoded.value).toEqual(b)
    const c = { records: [...records.slice(3).reverse(), { sourceRow: 300, name: '新', amount: 42 }], settings: { show: false, value: null } }
    const next = encodeFrame<object>(c, decoded)
    expect(decodeFrame<object>(JSON.parse(JSON.stringify(next)), decoded).value).toEqual(c)
    expect(a.value).toEqual(base)
  })
  it('拒绝错接、缺失、损坏的快照和未知版本', () => {
    const first = decodeFrame(encodeFrame(base))
    const next = encodeFrame({ ...base, memo: '新' }, first)
    expect(() => decodeFrame(next)).toThrow()
    expect(() => decodeFrame(next, { ...first, checksum: 'bad' })).toThrow()
    expect(() => decodeFrame({ ...next, checksum: 'bad' }, first)).toThrow()
    expect(() => decodeFrame({ ...next, format: 2 } as unknown as typeof next, first)).toThrow()
    const future = { schemaVersion: 999, records: [] } as unknown as LedgerSnapshot
    expect(() => readDailyFrame([{ date: '2026-12-17', recordCount: 0, savedAt: 0, change: null, data: future }], 0))
      .toThrow('版本不受支持')
  })
  it('兼容未标记的旧全量，周期性保存完整快照，裁剪后任意日期仍可独立还原', () => {
    const entries: StoredDailySnapshot[] = []
    let prev: Decoded<LedgerSnapshot> | undefined
    for (let i = 0; i < 31; i++) {
      const meta = { date: String(i), savedAt: i, change: null, recordCount: records.length }
      const value = { records, exportedAt: String(i), schemaVersion: i ? 15 : 14 } as unknown as LedgerSnapshot
      entries.push(i === 0 ? { ...meta, data: value } : { ...meta, ...encodeFrame(value, prev) })
      prev = readDailyFrame(entries, i)
      expect(prev.depth).toBe(i % SNAPSHOT_INTERVAL)
    }
    const updated = rebaseDaily(entries, 1)
    entries.splice(0, 1 + updated.length, ...updated)
    for (let i = 0; i < 30; i++) expect(readDailyFrame(entries, i).value.exportedAt).toBe(String(i + 1))
  })
})
