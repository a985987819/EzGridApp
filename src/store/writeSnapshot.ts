import type { LedgerSnapshot } from '../domain/ledgerSnapshot'
import { SYNC_TABLES } from '../domain/sync/document'
import { db, type GridTradingDB, inCloudReplica } from './db'

/** 调用者须先完整校验，再在同一个 Dexie 写事务内替换。每日快照和设备设置始终留在本机。 */
export async function writeSnapshot(target: GridTradingDB, data: LedgerSnapshot) {
  await target.meta.put({ key: 'deriveSellPrice', value: String(data.settings.deriveSellPrice) })
  for (const name of SYNC_TABLES) {
    const table = target.table(name)
    await table.clear()
    const rows = data[name] ?? []
    if (rows.length) await table.bulkAdd(rows)
  }
}

export const SYNC_HOLD = 'grid-sync:manual-review'
/** 文件恢复和本机清空并未授权将整库替换传播到其他设备。 */
export async function requireSyncReview(reason: string) {
  if (inCloudReplica) await db.meta.put({ key: SYNC_HOLD, value: reason })
}
