import { prepareBackup } from '../backup'
import { CURRENT_BACKUP_SCHEMA_VERSION } from '../backupSchemaPolicy'
import { buildLedger } from '../ledger'
import type { LedgerSnapshot } from '../ledgerSnapshot'
import { jsonBytes } from '../snapshotDelta'

export const SYNC_TABLES = [
  'records', 'stocks', 'batches', 'auditLogs', 'rebuyExecutions', 'plans', 'extraTargets',
  'buyTargets', 'hedges', 'merges', 'chainLinks', 'chainConversions', 'bookingReceipts',
] as const satisfies readonly (keyof LedgerSnapshot)[]
export type SyncTable = typeof SYNC_TABLES[number]
export type SyncItem = NonNullable<LedgerSnapshot[SyncTable]>[number]
export interface SyncDocument {
  protocol: 1
  snapshot: LedgerSnapshot
  /** 独立于原始主键，旧文件、成交凭据、批次和来源引用均不改型。 */
  identities: Record<string, string>
}
export interface CloudVersion { revision: number; document: SyncDocument }
export type IdentityDraft = Record<string,{ id:string; origin?:string }>
export const validCode = (v: unknown): v is string => typeof v === 'string' && /^[0-9]{9}$/.test(v)
export const validUuid = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(v)
export const primaryKey = (item: SyncItem) => 'sourceRow' in item ? item.sourceRow : item.id!
export const identityKey = (table: SyncTable, item: SyncItem) => table + ':' + primaryKey(item)

// PostgreSQL jsonb 会重排对象键，索引按表的主键排序。成交分配、配对等内部数组保持原序。
export function stable(value: unknown): string {
  return JSON.stringify(value, (_, v) => v && typeof v === 'object' && !Array.isArray(v)
    ? Object.fromEntries(Object.keys(v).sort().map(k => [k, v[k]])) : v)
}
export function ordered(snapshot: LedgerSnapshot): LedgerSnapshot {
  const copy = { ...snapshot }
  for (const table of SYNC_TABLES) {
    const rows: SyncItem[] = [...(snapshot[table] ?? [])]
    rows.sort((a,b) => primaryKey(a) < primaryKey(b) ? -1 : primaryKey(a) > primaryKey(b) ? 1 : 0)
    Object.assign(copy, { [table]: rows })
  }
  return copy
}
export function content(snapshot: LedgerSnapshot): string {
  return stable({ ...ordered(snapshot), exportedAt: undefined })
}

export function ledgerForSync(s: LedgerSnapshot) {
  return buildLedger(s.records, s.stocks, { ...s.settings, executions: s.rebuyExecutions,
    plans: s.plans, extraTargets: s.extraTargets, buyTargets: s.buyTargets, hedges: s.hedges,
    chainLinks: s.chainLinks, chainConversions: s.chainConversions })
}

/** 只有通过结构、引用、金额和身份校验的完整包才能用于同步。 */
export function readDocument(input: unknown): SyncDocument {
  const doc = input as SyncDocument
  if (doc?.protocol !== 1 || doc.snapshot?.schemaVersion !== CURRENT_BACKUP_SCHEMA_VERSION ||
    !doc.identities || typeof doc.identities !== 'object' || Array.isArray(doc.identities)) {
    throw new Error('同步版本或身份表不兼容，请更新应用后重试。')
  }
  const supported = new Set<string>(['schemaVersion','exportedAt','settings',...SYNC_TABLES])
  if (Object.keys(doc.snapshot).some(key=>!supported.has(key)) ||
    Object.keys(doc.snapshot.settings ?? {}).some(key=>key !== 'deriveSellPrice'))
    throw new Error('同步内容包含当前版本无法保存的表或设置，请先更新应用。')
  if (jsonBytes(input) > 4 * 1024 ** 2) throw new Error('完整台账超过同步容量，请先导出本地备份。')
  const s = prepareBackup(doc.snapshot)
  const seen = new Set<string>()
  for (const table of SYNC_TABLES) {
    const rows = s[table]
    if (!Array.isArray(rows)) throw new Error('云端缺少完整数据表 ' + table)
    for (const row of rows) {
      const id = doc.identities[identityKey(table, row)]
      if (primaryKey(row) == null || !validUuid(id) || seen.has(id)) throw new Error('记录身份缺失或重复，保留本地台账。')
      seen.add(id)
    }
  }
  if (seen.size !== Object.keys(doc.identities).length) throw new Error('同步身份表与记录不一致。')
  ledgerForSync(s)
  // 共同版本是独立的 JSON 值，编辑草稿和待提交内容不能持有它的可变引用。
  return JSON.parse(JSON.stringify({ protocol: 1, snapshot: ordered(s), identities: doc.identities })) as SyncDocument
}

/** 随机数由 store 注入。同一个行号在清空、重新导入后可能已经属于另一笔。 */
export function makeDocument(snapshot: LedgerSnapshot, base: SyncDocument | null, uuid: () => string, draft: IdentityDraft = {}): SyncDocument {
  const identities: Record<string, string> = {}
  const previous = new Map(base?.snapshot.records.map(r => [r.sourceRow, r.importKey]))
  const audits = new Map(base?.snapshot.auditLogs.map(a => [a.id, stable(a)]))
  for (const table of SYNC_TABLES) {
    for (const row of snapshot[table] ?? []) {
      const key = identityKey(table, row)
      const reuse = 'sourceRow' in row ? previous.get(row.sourceRow) === row.importKey
        : 'entityId' in row ? audits.get(row.id) === stable(row) : true
      const origin = 'sourceRow' in row ? row.importKey : 'entityId' in row ? stable(row) : undefined
      const saved = draft[key]
      identities[key] = (reuse && base?.identities[key]) || (saved?.origin === origin && saved?.id) || uuid()
    }
  }
  return readDocument({ protocol: 1, snapshot, identities })
}

/** 仅缓存还没有共同版本归属的新增项，反复预览或离线编辑时身份保持不变。 */
export function identityDraft(doc: SyncDocument, base: SyncDocument | null): IdentityDraft {
  const result: IdentityDraft = {}
  for (const table of SYNC_TABLES) for (const item of doc.snapshot[table] ?? []) {
    const key = identityKey(table,item), id = doc.identities[key]
    if (base?.identities[key] !== id) result[key] = {id, origin:'sourceRow' in item ? item.importKey : 'entityId' in item ? stable(item) : undefined}
  }
  return result
}
