import type { LedgerSnapshot } from '../ledgerSnapshot'
import { content, identityKey, stable, SYNC_TABLES, type SyncDocument, type SyncItem, type SyncTable } from './document'

export type Area = SyncTable | 'settings'
export type Item = SyncItem | LedgerSnapshot['settings']
export interface Entry { id: string; key: string; table: Area; item: Item }
export type Operation = 'added' | 'edited' | 'deleted' | 'restored'
export interface Change extends Entry {
  action: Operation
  before?: Item
  after?: Item
  fields: string[]
}
export interface Summary extends Record<string, number> {
  added: number; edited: number; deleted: number; restored: number; audits: number
}
export function entries(d: SyncDocument): Entry[] {
  const result: Entry[] = [{ id: 'settings', key: 'settings', table: 'settings', item: d.snapshot.settings }]
  for (const table of SYNC_TABLES) {
    for (const item of d.snapshot[table] ?? []) {
      const key = identityKey(table, item)
      result.push({ id: d.identities[key], key, table, item })
    }
  }
  return result
}
export const isRemoved = (item?: Item) => !item || !!(('deletedAt' in item && item.deletedAt) || ('voidedAt' in item && item.voidedAt))
export function fieldValue(item: Item | undefined, field: string): unknown {
  return item && Object.hasOwn(item, field) ? (item as unknown as Record<string, unknown>)[field] : undefined
}
export function changedFields(before?: Item, after?: Item): string[] {
  const fields = new Set([...Object.keys(before ?? {}), ...Object.keys(after ?? {})])
  return [...fields].filter(key => stable(fieldValue(before, key)) !== stable(fieldValue(after, key)))
}
/** 共同版本存在时用 UUID 比对。两台首次独立建库没有共同身份，只按原主键展示，不能据此自动合并。 */
export function differences(from: SyncDocument | null, to: SyncDocument, shared = true): Change[] {
  const index = (d: SyncDocument | null) => new Map((d ? entries(d) : []).map(e => [shared ? e.id : e.key, e]))
  const left = index(from), right = index(to)
  const result: Change[] = []
  for (const k of new Set([...left.keys(), ...right.keys()])) {
    const a = left.get(k), b = right.get(k)
    const before = a?.item, after = b?.item
    if (stable(before) === stable(after)) continue
    const action = !after || (before && !isRemoved(before) && isRemoved(after)) ? 'deleted'
      : !before ? 'added' : isRemoved(before) && !isRemoved(after) ? 'restored' : 'edited'
    result.push({ ...(b ?? a!), action, before, after, fields: changedFields(before, after) })
  }
  return result
}
export function summarize(list: Change[]): Summary {
  const out: Summary = { added: 0, edited: 0, deleted: 0, restored: 0, audits: 0 }
  for (const change of list) {
    if (change.table === 'auditLogs') out.audits++
    else out[change.action]++
  }
  return out
}
export type Comparison = 'first' | 'same' | 'local' | 'cloud' | 'both'
export function compare(base: SyncDocument | null, local: SyncDocument, cloud: SyncDocument | null): Comparison {
  if (!cloud) return 'first'
  const l = content(local.snapshot), r = content(cloud.snapshot)
  if (l === r) return 'same'
  if (!base) return 'first'
  const b = content(base.snapshot)
  return b === l ? 'cloud' : b === r ? 'local' : 'both'
}
