import { decodeFrame, encodeFrame, fullSnapshot, jsonBytes, type Decoded, type Frame } from './snapshotDelta'
import type { LedgerSnapshot } from './ledgerSnapshot'
import { isValidBackupSchemaVersion } from './backupSchemaPolicy'

/** 每日快照最多保留多少份（每天至多一份，约 30 天）。 */
export const DAILY_SNAPSHOT_LIMIT = 30

/** 当天快照相对上一份快照的变动摘要（首次 / 无变化时 change 为 null）。 */
export interface DailySnapshotChange {
  added: number
  modified: number
  deleted: number
  other: boolean
}

export interface SnapshotHeader {
  /** 上海日期 YYYY-MM-DD，作为主键：一天只有一份，当天后续变动原地更新 */
  date: string
  savedAt: number
  recordCount: number
  change: DailySnapshotChange | null
}

export interface DailySnapshot extends SnapshotHeader {
  data: LedgerSnapshot
}
export type StoredDailySnapshot = (DailySnapshot & { format?: undefined }) | (SnapshotHeader & Frame<LedgerSnapshot>)
export interface DailySnapshotInfo extends SnapshotHeader { bytes: number; incremental: boolean }

function header({ date, savedAt, recordCount, change }: SnapshotHeader): SnapshotHeader {
  return { date, savedAt, recordCount, change }
}

export function snapshotInfo(entry: StoredDailySnapshot): DailySnapshotInfo {
  return { ...header(entry), bytes: jsonBytes(entry), incremental: entry.format === 1 && !!entry.delta }
}

/** 按日期升序，从最近的完整版本还原。旧版没有 format，本身就是完整快照。 */
export function readDailyFrame(entries: StoredDailySnapshot[], index: number): Decoded<LedgerSnapshot> {
  if (!entries[index]) throw new Error('找不到对应日期的快照')
  let start = index
  while (start > 0) {
    const item = entries[start]
    if (item.format === undefined || !item.delta) break
    start--
  }
  let decoded: Decoded<LedgerSnapshot> | undefined
  for (let i = start; i <= index; i++) {
    const item = entries[i]
    decoded = item.format === undefined ? fullSnapshot(item.data) : decodeFrame(item, decoded)
    if (!isValidBackupSchemaVersion(decoded.value?.schemaVersion))
      throw new Error('快照中的台账版本不受支持，已保留原数据')
    if (!Array.isArray(decoded.value?.records) || decoded.value.records.length !== item.recordCount)
      throw new Error('快照条数与内容不一致')
  }
  return decoded!
}

/** 裁剪只重写受影响的第一段，在同一事务中先建立新基线，再删除过期版本。 */
export function rebaseDaily(entries: StoredDailySnapshot[], cut: number): StoredDailySnapshot[] {
  const updates: StoredDailySnapshot[] = []
  let previous: Decoded<LedgerSnapshot> | undefined
  for (let i = cut; i < entries.length; i++) {
    const item = entries[i]
    if (item.format === undefined || !item.delta) break
    const { value } = readDailyFrame(entries, i)
    const frame = encodeFrame(value, previous)
    updates.push({ ...header(item), ...frame })
    previous = { value, depth: frame.depth, checksum: frame.checksum }
  }
  return updates
}

/** 稳定序列化：object 的 key 排序，避免读库先后造成的假差异。 */
function stableStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`
  if (value !== null && typeof value === 'object') {
    const obj = value as Record<string, unknown>
    return `{${Object.keys(obj).filter(k => obj[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${stableStringify(obj[k])}`).join(',')}}`
  }
  return JSON.stringify(value) ?? 'null'
}

function contentPart(snapshot: LedgerSnapshot): unknown {
  const copy: Record<string, unknown> = { ...snapshot }
  delete copy.exportedAt
  return copy
}

function withoutRecords(snapshot: LedgerSnapshot): unknown {
  const copy: Record<string, unknown> = { ...snapshot }
  delete copy.exportedAt
  copy.records = []
  return copy
}

/** 两份快照的主体内容是否相同（忽略每次读取都会变的 exportedAt）。 */
export function sameDailySnapshotContent(a: LedgerSnapshot, b: LedgerSnapshot): boolean {
  return stableStringify(contentPart(a)) === stableStringify(contentPart(b))
}

/**
 * 逐条对比上一份快照与下一份：按 sourceRow 身份识别新增 / 修改 / 删除；
 * 其余部分（股票配置、审计、计划等）不同则 other=true。
 * previous 为 null（第一份快照）时返回 null。
 */
export function diffDailySnapshots(previous: LedgerSnapshot | null, next: LedgerSnapshot): DailySnapshotChange | null {
  if (previous === null) return null
  const before = new Map(previous.records.map((r) => [String(r.sourceRow), stableStringify(r)]))
  const after = new Map(next.records.map((r) => [String(r.sourceRow), stableStringify(r)]))
  let added = 0
  let modified = 0
  let deleted = 0
  for (const [key, value] of after) {
    const old = before.get(key)
    if (old === undefined) added += 1
    else if (old !== value) modified += 1
  }
  for (const key of before.keys()) if (!after.has(key)) deleted += 1
  const other = stableStringify(withoutRecords(previous)) !== stableStringify(withoutRecords(next))
  return { added, modified, deleted, other }
}

export function hasDailySnapshotChange(change: DailySnapshotChange | null): boolean {
  return change !== null && (change.added > 0 || change.modified > 0 || change.deleted > 0 || change.other)
}

/** 给快照行显示的一句话：首份快照 / 无变化 / 新增 2 条 · 修改 1 条 · 删除 1 条 */
export function describeDailySnapshotChange(change: DailySnapshotChange | null): string {
  if (change === null) return '首份快照'
  const parts: string[] = []
  if (change.added > 0) parts.push(`新增 ${change.added} 条`)
  if (change.modified > 0) parts.push(`修改 ${change.modified} 条`)
  if (change.deleted > 0) parts.push(`删除 ${change.deleted} 条`)
  if (change.other) parts.push('其它数据有变动')
  return parts.length > 0 ? parts.join(' · ') : '无变化'
}

/** 只留最近 limit 份（按日期倒序）；多余的旧快照即可删掉，省存储。 */
export function pruneDailySnapshots(list: DailySnapshot[], limit = DAILY_SNAPSHOT_LIMIT): DailySnapshot[] {
  if (limit <= 0) return []
  return [...list].sort((a, b) => b.date.localeCompare(a.date)).slice(0, limit)
}

/** 所有快照 JSON 字节数的粗略值，给界面显示占用。 */
export function dailySnapshotBytes(list: (DailySnapshotInfo | DailySnapshot)[]): number {
  return list.reduce((total, row) => total + ('bytes' in row ? row.bytes : jsonBytes(row)), 0)
}
