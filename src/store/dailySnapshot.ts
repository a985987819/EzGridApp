import { db } from './db'
import { readLedgerSnapshot } from './readSnapshot'
import {
  DAILY_SNAPSHOT_LIMIT, diffDailySnapshots, readDailyFrame, rebaseDaily,
  sameDailySnapshotContent, snapshotInfo, type DailySnapshotInfo,
} from '../domain/dailySnapshot'
import { encodeFrame, SNAPSHOT_INTERVAL } from '../domain/snapshotDelta'
import { marketIsoDate } from '../domain/prevClose'

export async function listDailySnapshots(): Promise<DailySnapshotInfo[]> {
  return (await db.dailySnapshots.orderBy('date').reverse().toArray()).map(snapshotInfo)
}

export async function readDailySnapshot(date: string) {
  const rows = await db.dailySnapshots.where('date').belowOrEqual(date).reverse().limit(SNAPSHOT_INTERVAL).toArray()
  if (rows[0]?.date !== date) throw new Error('快照已过期，请刷新后再试')
  return readDailyFrame(rows.reverse(), rows.length - 1).value
}

// 事务覆盖读取、计算、写入和裁剪，避免两个窗口同时修改同一日期的基线。
export async function syncDailySnapshot(now = new Date()) {
  const date = marketIsoDate(now)
  return db.transaction('rw', db.tables, async () => {
    // 当天可能已经是新的完整快照。回看上一个日期时仍需保留它完整的一段。
    const rows = (await db.dailySnapshots.orderBy('date').reverse().limit(SNAPSHOT_INTERVAL + 1).toArray()).reverse()
    if (!date || (rows.length && rows[rows.length - 1].date > date))
      throw new Error('快照日期异常，请检查设备日期')
    const snapshot = await readLedgerSnapshot()
    const last = rows.length - 1
    const today = rows[last]?.date === date
    const latest = last >= 0 ? readDailyFrame(rows, last) : undefined
    if (latest && sameDailySnapshotContent(latest.value, snapshot)) {
      return { kind: 'unchanged', snapshot: rows[last], change: null }
    }
    const prior = today ? (last > 0 ? readDailyFrame(rows, last - 1) : undefined) : latest
    const change = diffDailySnapshots(prior?.value ?? latest?.value ?? null, snapshot)
    const entry = {
      date, savedAt: now.getTime(), recordCount: snapshot.records.length, change,
      ...encodeFrame(snapshot, prior),
    }
    await db.dailySnapshots.put(entry)
    const cut = today ? 0 : (await db.dailySnapshots.count()) - DAILY_SNAPSHOT_LIMIT
    if (cut > 0) {
      const oldest = await db.dailySnapshots.orderBy('date').limit(cut + SNAPSHOT_INTERVAL).toArray()
      const updates = rebaseDaily(oldest, cut)
      if (updates.length) await db.dailySnapshots.bulkPut(updates)
      await db.dailySnapshots.bulkDelete(oldest.slice(0, cut).map(r => r.date))
    }
    return { kind: today ? 'updated' : prior ? 'created' : 'baseline', snapshot: entry, change }
  })
}
