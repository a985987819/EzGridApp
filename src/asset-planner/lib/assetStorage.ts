import { ASSET_LOCAL_VERSION } from './dataSchema'
import { storageKey } from './syncIdentity'
import { packHistory, unpackHistory } from './assetHistory'
import { checkPortfolios, checkSnapshots, normalizeSettings } from './validateDocument'
import type { Portfolio, Snapshot, UserSettings } from '../types'

interface Parts { portfolios: Portfolio[]; snapshots: Snapshot[]; settings: UserSettings }
type Part = keyof Parts
const keyOf = (part: Part) => storageKey('asset-planner-' + part)

// 读取老数组或普通设置对象，不在读取时回写。识别不了的版本直接阻止初始化。
function read(part: Part): unknown {
  const key = keyOf(part)
  const raw = localStorage.getItem(key)
  if (raw === null) return undefined
  try {
    const value = JSON.parse(raw)
    if (value && typeof value === 'object' && 'schemaVersion' in value) {
      if (value.schemaVersion !== ASSET_LOCAL_VERSION || !('data' in value)) throw new Error('本地版本不支持，请更新应用')
      return part === 'snapshots' ? unpackHistory(value.data) : value.data
    }
    return value
  } catch (error) {
    // 原文不移走。空间充足时额外保留一份，失败也不能降级为空数组。
    try {
      if (localStorage.getItem(key + ':corrupt-backup') === null) localStorage.setItem(key + ':corrupt-backup', raw)
    } catch { /* 原 key 未修改 */ }
    throw new Error(`资产规划读取失败，已保留本机数据。${error instanceof Error ? error.message : ''}`)
  }
}

export function readPortfolios() {
  const value = read('portfolios')
  if (value === undefined) return []
  checkPortfolios(value)
  return value
}
export function readHistory() {
  const value = read('snapshots')
  if (value === undefined) return []
  checkSnapshots(value)
  return value
}

/** 使用实际保存的字节数，旧版全量历史在首次改写前仍按全量计。 */
export function historyUsage() {
  const raw = localStorage.getItem(keyOf('snapshots'))
  if (!raw) return { bytes: 0, count: 0 }
  const saved = JSON.parse(raw)
  const count = saved.schemaVersion === ASSET_LOCAL_VERSION
    ? saved.data.filter((item: { frame: { delta?: unknown } }) => item.frame.delta).length : 0
  return { bytes: new TextEncoder().encode(raw).length, count }
}

export function readSettings() {
  const value = read('settings')
  return normalizeSettings(value === undefined ? {} : value)
}

/** 多项写入时先完成全部序列化。先缩小再扩容，写入失败按相反顺序还原原文。 */
export function writeAssets(parts: Partial<Parts>) {
  const writes = (Object.keys(parts) as Part[]).map(part => {
    const key = keyOf(part)
    const old = localStorage.getItem(key)
    const data = part === 'snapshots' ? packHistory(parts.snapshots!) : parts[part]
    const next = JSON.stringify({ schemaVersion: ASSET_LOCAL_VERSION, data })
    return { key, old, next, growth: next.length - (old?.length ?? 0) }
  }).filter(w => w.old !== w.next).sort((a, b) => a.growth - b.growth)
  const written: typeof writes = []
  try {
    for (const item of writes) {
      localStorage.setItem(item.key, item.next)
      written.push(item)
    }
  } catch {
    for (const { key, old } of written.reverse()) {
      if (old === null) localStorage.removeItem(key)
      else localStorage.setItem(key, old)
    }
    throw new Error('本机写入失败，请检查可用空间和浏览器存储权限后重试')
  }
}
