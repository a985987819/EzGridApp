import { db } from './db'
import { readLedgerSnapshot } from './readSnapshot'
import {
  diffDailySnapshots,
  hasDailySnapshotChange,
  pruneDailySnapshots,
  sameDailySnapshotContent,
} from '../domain/dailySnapshot'
import type { DailySnapshot, DailySnapshotChange } from '../domain/dailySnapshot'
import { marketIsoDate } from '../domain/prevClose'

/**
 * 每日快照（V9.108）：每天第一次进入项目（与自动获取昨收同期）留一份本地全量快照。
 * 只存 IndexedDB 的 dailySnapshots 表，不进 JSON / Excel 备份的 schema。
 * 先按记录条数快速对比；条数相同再逐条比内容（避免漏掉只改一条）。
 * 有新增 / 修改 / 删除时只更新「当天」这一份快照并声明变动摘要。
 */
export interface DailySnapshotSyncResult {
  /** baseline=首份；created=今天第一次有变动、新建当天快照；updated=当天快照原地更新；unchanged=无变化 */
  kind: 'baseline' | 'created' | 'updated' | 'unchanged'
  snapshot: DailySnapshot | null
  change: DailySnapshotChange | null
}

export async function listDailySnapshots(): Promise<DailySnapshot[]> {
  const all = await db.dailySnapshots.toArray()
  return all.sort((a, b) => b.date.localeCompare(a.date))
}

async function pruneOldDailySnapshots(): Promise<void> {
  const all = await listDailySnapshots()
  const keep = new Set(pruneDailySnapshots(all).map((s) => s.date))
  for (const snapshot of all) {
    if (!keep.has(snapshot.date)) await db.dailySnapshots.delete(snapshot.date)
  }
}

export async function syncDailySnapshot(now: Date = new Date()): Promise<DailySnapshotSyncResult> {
  const date = marketIsoDate(now)
  if (!date) return { kind: 'unchanged', snapshot: null, change: null }

  const snapshot = await readLedgerSnapshot()
  const all = await listDailySnapshots()
  const today = all.find((s) => s.date === date) ?? null
  const previous = all.find((s) => s.date < date) ?? null

  if (today) {
    if (sameDailySnapshotContent(today.data, snapshot)) {
      return { kind: 'unchanged', snapshot: today, change: today.change }
    }
    // 同一天的后续变动：原地更新当天这一份，不新增记录。
    // 有上一份就按上一份算；没有（这是第一份快照）就跟当天旧内容比。
    const change = diffDailySnapshots(previous?.data ?? today.data, snapshot)
    const updated: DailySnapshot = {
      ...today,
      savedAt: now.getTime(),
      recordCount: snapshot.records.length,
      change,
      data: snapshot,
    }
    await db.dailySnapshots.put(updated)
    return { kind: 'updated', snapshot: updated, change }
  }

  if (previous) {
    const change = diffDailySnapshots(previous.data, snapshot)
    if (!hasDailySnapshotChange(change)) {
      // 条数不变（也没有任何内容变化）：不新建当天快照。
      return { kind: 'unchanged', snapshot: previous, change: null }
    }
    const created: DailySnapshot = {
      date,
      savedAt: now.getTime(),
      recordCount: snapshot.records.length,
      change,
      data: snapshot,
    }
    await db.dailySnapshots.put(created)
    await pruneOldDailySnapshots()
    return { kind: 'created', snapshot: created, change }
  }

  // 第一份快照（基线）：无上一份可比。
  const baseline: DailySnapshot = {
    date,
    savedAt: now.getTime(),
    recordCount: snapshot.records.length,
    change: null,
    data: snapshot,
  }
  await db.dailySnapshots.put(baseline)
  await pruneOldDailySnapshots()
  return { kind: 'baseline', snapshot: baseline, change: null }
}
