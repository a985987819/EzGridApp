import type { Portfolio, Snapshot, UserSettings } from '../types'
import { DEFAULT_CATEGORIES, DEFAULT_SETTINGS } from '../types'
import { ASSET_PLANNER_DOCUMENT_VERSION, isSupportedAssetPlannerDocumentVersion } from './dataSchema'
import type { CloudDocument } from './dataDocument'

function check(ok: unknown, name: string): asserts ok {
  if (!ok) throw new Error(`资产备份的${name}缺失或格式错误`)
}

function object(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v)
}
function rows(v: unknown, name: string): asserts v is Record<string, unknown>[] {
  check(Array.isArray(v), name)
  const ids = new Set<string>()
  for (const row of v) {
    check(object(row) && typeof row.id === 'string' && row.id && !ids.has(row.id), name + '编号')
    ids.add(row.id)
  }
}

export function checkPortfolios(value: unknown): asserts value is Portfolio[] {
  rows(value, '方案')
  for (const p of value) {
    check((p.type === 'base' || p.type === 'dca') && typeof p.name === 'string', '方案类型或名称')
    rows(p.assets, '资产')
    for (const a of p.assets) {
      check(typeof a.name === 'string' && typeof a.category === 'string' && Number.isFinite(a.amount), '资产名称、品类或金额')
      check(a.code == null || typeof a.code === 'string', '资产代码')
    }
  }
}

export function normalizeSettings(value: unknown, defaults: UserSettings = DEFAULT_SETTINGS): UserSettings {
  check(object(value), '设置')
  for (const field of ['monthlySalary', 'dcaRatioLimit']) {
    if (field in value) check(Number.isFinite(value[field]), field)
  }
  if ('currency' in value) check(typeof value.currency === 'string', '币种')
  if ('categories' in value) {
    rows(value.categories, '品类')
    for (const item of value.categories) check(typeof item.name === 'string' && typeof item.color === 'string', '品类')
  }
  if ('watchlist' in value) {
    rows(value.watchlist, '自选')
    for (const w of value.watchlist) {
      check(typeof w.name === 'string' && typeof w.categoryId === 'string' &&
        (w.code === undefined || typeof w.code === 'string') && (w.notes === undefined || typeof w.notes === 'string'), '自选条目')
    }
  }
  const s = value as Partial<UserSettings>
  const categories = s.categories?.length ? s.categories : defaults.categories
  return {
    monthlySalary: s.monthlySalary ?? defaults.monthlySalary,
    dcaRatioLimit: s.dcaRatioLimit ?? defaults.dcaRatioLimit,
    currency: s.currency ?? defaults.currency,
    categories: [...categories, ...DEFAULT_CATEGORIES.filter(c => !categories.some(v => v.id === c.id))],
    watchlist: (s.watchlist ?? defaults.watchlist).map(w => ({ ...w, notes: w.notes ?? '', code: w.code ?? '' })),
  }
}

export function checkSnapshots(value: unknown): asserts value is Snapshot[] {
  rows(value, '历史记录')
  for (const row of value) {
    const data = row.snapshotData
    check(typeof row.label === 'string' && typeof row.createdAt === 'string' && Number.isFinite(Date.parse(row.createdAt)) && object(data), '历史记录')
    checkPortfolios([data.basePortfolio, data.dcaPortfolio])
    check(object(data.basePortfolio) && data.basePortfolio.type === 'base' && object(data.dcaPortfolio) && data.dcaPortfolio.type === 'dca', '历史方案')
    normalizeSettings(data.settings)
  }
}

export function reconcileWatchlistLinks(portfolios: Portfolio[], settings: UserSettings): Portfolio[] {
  const valid = new Set(settings.watchlist.map(w => w.id))
  return portfolios.map(p => ({ ...p, assets: p.assets.map(a =>
    a.watchlistId && !valid.has(a.watchlistId) ? { ...a, watchlistId: undefined } : a) }))
}

export function prepareAssetDocument(value: unknown, current: CloudDocument): CloudDocument {
  check(object(value), '内容')
  if (value.schemaVersion !== undefined) throw new Error('请选择资产规划导出的 JSON。网格台账请到「数据与备份」恢复。')
  if (value.version !== undefined && !isSupportedAssetPlannerDocumentVersion(value.version))
    throw new Error('暂不支持此资产备份版本，请检查文件或更新应用')
  checkPortfolios(value.portfolios)
  check(value.portfolios.length, '方案')
  const portfolios = [...value.portfolios]
  for (const type of ['base', 'dca']) {
    if (!portfolios.some(p => p.type === type)) {
      check(value.version !== ASSET_PLANNER_DOCUMENT_VERSION, '底仓或定投方案')
      portfolios.push(...current.portfolios.filter(p => p.type === type))
    }
  }
  const legacy = value.version === undefined || value.version === 1
  const snapshots = legacy && value.snapshots === undefined ? current.snapshots : value.snapshots
  checkSnapshots(snapshots)
  if (!legacy) {
    const s = value.settings
    check(object(s) && Object.keys(DEFAULT_SETTINGS).every(key => Object.hasOwn(s, key)), '完整设置')
  }
  const settings = normalizeSettings(legacy && value.settings === undefined ? {} : value.settings, current.settings)
  return {
    version: current.version,
    exportedAt: typeof value.exportedAt === 'string' ? value.exportedAt : current.exportedAt,
    portfolios: reconcileWatchlistLinks(portfolios, settings),
    snapshots, settings,
  }
}
