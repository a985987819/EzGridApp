import type { HedgeLink } from '../types'
import { MANUAL_ROW_BASE } from '../manual'
import { identityKey, readDocument, stable, SYNC_TABLES, type SyncDocument } from './document'

export interface NumberChange { from: number; to: number }

/** 只识别业务引用。成交命令、券商凭据、执行 ID、导入键和历史原文都是不透明值。 */
function rewriteRef(id: string, row: (n: number) => number) {
  if (id.includes('lot:exec:') || id.startsWith('exec:')) return id
  return id.replace(/(^|[:#])(record|lot|sell|merge|buytarget|hedge|chainlink|chain|chain-base-t|grid-mode|baseT-surplus):(\d+)(?=[:#@]|$)/g,
    (_, prefix, kind, n) => prefix + kind + ':' + row(Number(n)))
}
function hedge(h: HedgeLink, row: (n: number) => number) {
  h.sellRow = row(h.sellRow)
  h.id = 'hedge:' + h.sellRow
  for (const it of h.items) it.row = row(it.row)
}

function bookingKeys(doc: SyncDocument) {
  const keys = new Map<number,string[]>()
  for (const r of doc.snapshot.bookingReceipts ?? []) {
    for (const [index,n] of r.recordRows.entries()) {
      const parts = keys.get(n) ?? []
      parts.push(stable([r.id,r.payload,index]))
      keys.set(n,parts)
    }
  }
  return keys
}

/** 仅移动双方独立新增而撞号的本机记录，绝不改动共同版本的行号。绑定的所有外键一并转移。 */
export function disambiguate(base: SyncDocument, local: SyncDocument, cloud: SyncDocument) {
  const reserved = new Set(base.snapshot.records.map(r => r.sourceRow))
  const incoming = new Map(cloud.snapshot.records.map(r => [r.sourceRow,r]))
  const used = new Set([...reserved,...incoming.keys(),...local.snapshot.records.map(r => r.sourceRow)])
  const moves: NumberChange[] = []
  const sameCommands = new Set<string>()
  const leftKeys = bookingKeys(local), rightKeys = bookingKeys(cloud)
  const rowMap = new Map<number,number>()
  const next = [1, MANUAL_ROW_BASE]
  for (const n of used) {
    const i = n >= MANUAL_ROW_BASE ? 1 : 0
    next[i] = Math.max(next[i], n + 1)
  }
  for (const l of local.snapshot.records) {
    const from = l.sourceRow, r = incoming.get(from)
    if (!r || reserved.has(from) ||
        local.identities['records:'+from] === cloud.identities['records:'+from]) continue
    const left = leftKeys.get(from), right = rightKeys.get(from)
    if (left && right && stable(left) === stable(right)) { sameCommands.add('records:'+from); continue }
    if (!left && !right && l.origin === 'excel' && r.origin === 'excel' && l.importKey === r.importKey) continue
    const i = from >= MANUAL_ROW_BASE ? 1 : 0
    if (next[i] >= (i ? 200000 : MANUAL_ROW_BASE)) throw new Error('可用行号不足，已保留两份台账。')
    const to = next[i]++
    rowMap.set(from,to)
    moves.push({from,to})
  }
  const row = (n: number) => rowMap.get(n) ?? n
  const ref = (id: string) => rewriteRef(id,row)
  const s = structuredClone(local.snapshot)
  if (moves.length) {
    for (const v of s.records) {
      if (rowMap.has(v.sourceRow) && v.origin === 'excel') v.excelRow ??= v.sourceRow
      v.sourceRow = row(v.sourceRow)
      if (v.soldLotId) v.soldLotId = ref(v.soldLotId)
      if (v.soldTargetId) v.soldTargetId = ref(v.soldTargetId)
      if (v.nextRoundOfRow) v.nextRoundOfRow = row(v.nextRoundOfRow)
    }
    for (const v of s.rebuyExecutions) {
      v.orderId = ref(v.orderId)
      v.sellExecId = ref(v.sellExecId)
      if (v.buyTargetId) v.buyTargetId = ref(v.buyTargetId)
    }
    for (const v of s.plans) { v.refId = ref(v.refId); v.id = 'plan:' + v.refId }
    for (const v of s.extraTargets) {
      v.id = ref(v.id)
      v.lotId = ref(v.lotId)
      if (v.strategy?.sellRow) {
        v.strategy.sellRow = row(v.strategy.sellRow)
        v.strategy.groupId = ref(v.strategy.groupId)
        for (const link of v.strategy.preservedHedges ?? []) hedge(link,row)
      }
    }
    for (const v of s.buyTargets) { v.id = ref(v.id); v.sellRow = row(v.sellRow) }
    for (const h of s.hedges) hedge(h,row)
    for (const v of s.merges) { v.id = ref(v.id); v.rows = v.rows.map(row).sort((a,b) => a-b) }
    for (const v of s.chainLinks) {
      v.id = ref(v.id); v.anchorRow = row(v.anchorRow); v.memberRows = v.memberRows.map(row)
    }
    for (const v of s.chainConversions ?? []) {
      v.id = ref(v.id); v.chainId = ref(v.chainId); v.anchorRow = row(v.anchorRow)
      for (const part of v.sellSlices) {
        part.sourceRow = row(part.sourceRow); part.highLotId = ref(part.highLotId); part.sellId = ref(part.sellId)
      }
      for (const part of v.buySlices) { part.sourceRow = row(part.sourceRow); part.lotId = ref(part.lotId) }
      for (const h of v.hedges) hedge(h,row)
    }
    for (const v of s.bookingReceipts ?? []) v.recordRows = v.recordRows.map(row)
    for (const v of s.auditLogs) {
      if (v.entity === 'chain' || (v.entity !== 'stock' && v.source !== 'booking-review' && v.source !== 'booking')) v.entityId = ref(v.entityId)
    }
  }
  // 自增审计主键属于本机，业务记录的 UUID 不随它变化。
  const original = new Set(base.snapshot.auditLogs.map(v => v.id))
  const audits = new Map(cloud.snapshot.auditLogs.map(v => [v.id,v]))
  let greatest = 0
  for (const a of [...s.auditLogs,...cloud.snapshot.auditLogs,...base.snapshot.auditLogs]) greatest = Math.max(greatest,a.id!)
  for (const a of s.auditLogs) {
    if (!original.has(a.id) && audits.has(a.id) && stable(audits.get(a.id)) !== stable(a)) a.id = ++greatest
  }
  // 按移动前的数组位置带走 UUID，排序只在全部引用迁移完毕后进行。
  const identities: Record<string,string> = {}
  for (const t of SYNC_TABLES) {
    const old = local.snapshot[t]!
    for (const [i,item] of s[t]!.entries()) identities[identityKey(t,item)] = local.identities[identityKey(t,old[i])]
  }
  return { local: readDocument({protocol:1,snapshot:s,identities}), moves, sameCommands }
}
