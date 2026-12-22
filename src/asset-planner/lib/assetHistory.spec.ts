import { describe, expect, it, vi } from 'vitest'
import { DEFAULT_SETTINGS, type Portfolio, type Snapshot } from '../types'
import { packHistory, unpackHistory } from './assetHistory'
import { prepareAssetDocument } from './validateDocument'
import { readHistory, readPortfolios, writeAssets } from './assetStorage'
import { ASSET_PLANNER_DOCUMENT_VERSION } from './dataSchema'

vi.mock('./supabase', () => ({ fetchCloudDocument: async () => null }))

const now = '2026-12-17T00:00:00.000Z'
const base: Portfolio = { id: 'b', userId: null, name: '底仓', type: 'base', assets: [
  { id: 'gold', category: 'gold', name: '黄金', amount: 300, sortOrder: 0 },
], createdAt: now, updatedAt: now }
const dca: Portfolio = { ...base, id: 'd', type: 'dca' }
const snapshots: Snapshot[] = Array.from({ length: 10 }, (_, i) => ({
  id: String(i), label: '记录', createdAt: now, userId: null,
  snapshotData: { basePortfolio: base, dcaPortfolio: dca, settings: { ...DEFAULT_SETTINGS, monthlySalary: i } },
}))
const doc = { version: ASSET_PLANNER_DOCUMENT_VERSION, exportedAt: now, portfolios: [base, dca], snapshots, settings: DEFAULT_SETTINGS }

describe('资产规划历史兼容', () => {
  it('增量还原、删除中间版本、导出再导入', () => {
    const packed = packHistory(snapshots)
    expect(packed.filter(s => s.frame.delta)).toHaveLength(8)
    expect(unpackHistory(packed)).toEqual(snapshots)
    const remaining = snapshots.filter(s => s.id !== '5')
    expect(unpackHistory(packHistory(remaining))).toEqual(remaining)
    expect(prepareAssetDocument(JSON.parse(JSON.stringify(doc)), doc)).toEqual(doc)
  })
  it('旧版缺项沿用当前数据，错误或未来版本在写入前拒绝', () => {
    expect(prepareAssetDocument({ version: 1, portfolios: [base] }, doc)).toEqual(doc)
    for (const bad of [{ version: 999 }, { portfolios: [] }, { portfolios: [{ ...base, assets: [null] }] },
      { snapshots: [{}] }, { schemaVersion: 999 }, { settings: {} }, { settings: { ...DEFAULT_SETTINGS, watchlist: [null] } }]) {
      expect(() => prepareAssetDocument({ ...doc, ...bad }, doc)).toThrow()
    }
  })
  it('旧数组无损读取，空间不足时不覆盖原文，未知版本不写回', () => {
    const key = 'asset-planner-portfolios:default'
    const store = new Map([[key, JSON.stringify(doc.portfolios)]])
    const before = new Map(store)
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => store.get(k) ?? null,
      removeItem: (k: string) => store.delete(k),
      setItem(k: string, v: string) {
        if (k.includes('snapshots')) throw new Error('quota')
        store.set(k, v)
      },
    })
    try {
      expect(readPortfolios()).toEqual(doc.portfolios)
      expect(() => writeAssets({ portfolios: [base], snapshots })).toThrow('空间')
      expect(store).toEqual(before)
      store.set('asset-planner-snapshots:default', '{"schemaVersion":9,"data":[]}')
      expect(() => readHistory()).toThrow('版本')
      expect(store.get('asset-planner-snapshots:default')).toContain('9')
    } finally { vi.unstubAllGlobals() }
  })

  it('旧身份数据迁移只在原文备份和新版缓存都写好后移除旧键', async () => {
    const key = 'asset-planner-snapshots'
    const original = JSON.stringify(snapshots)
    const storage = new Map([[key, original], ['asset-planner-sync-uid', 'test']])
    let fail = true
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => storage.get(k) ?? null,
      removeItem: (k: string) => storage.delete(k),
      setItem(k: string, v: string) {
        if (fail && k === key + ':test') throw new Error('quota')
        storage.set(k, v)
      },
    })
    try {
      const { migrateLegacyData } = await import('./dataMigration')
      await expect(migrateLegacyData()).rejects.toThrow('空间')
      expect(storage.get(key)).toBe(original)
      expect(storage.has('asset-planner-migration-v1')).toBe(false)
      fail = false
      await migrateLegacyData()
      expect(storage.get(key + ':backup')).toBe(original)
      expect(storage.has(key)).toBe(false)
      expect(readHistory()).toEqual(snapshots)
    } finally { vi.unstubAllGlobals() }
  })
})
