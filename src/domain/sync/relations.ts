import { tradeFacts } from '../booking'
import { conversionSourceRows } from '../chainToBaseT'
import { stockIdOf } from '../defaults'
import type { LedgerSnapshot } from '../ledgerSnapshot'
import type { SyncTable } from './document'

const key = (table: SyncTable, id: string | number) => table + ':' + id
const record = (n: number | string) => key('records',n)
function lot(id: string) {
  return id.startsWith('lot:exec:') ? key('rebuyExecutions',id.slice(9)) : record(id.slice(4))
}
function target(id: string) {
  const ref = id.replace(/^target:/,'')
  if (ref.startsWith('lot:')) return lot(ref)
  if (ref.startsWith('merge:')) return key('merges',ref.split('@')[0])
  if (ref.startsWith('rb:sell:')) return ref.includes('#') ? key('buyTargets',ref.split('#')[1]) : record(ref.slice(8))
  return key('extraTargets',ref)
}

/** 变动单元的来源，供跨表冲突识别与人工取舍共用。第一项是消费方，第二项是来源。 */
export function relations(s: LedgerSnapshot) {
  const links: [string,string][] = []
  const link = (child:string,parent:string) => links.push([child,parent])
  for (const v of s.records) {
    const k = record(v.sourceRow)
    link(k,key('stocks',stockIdOf(v.stockName)))
    if (v.batchId) link(k,key('batches',v.batchId))
    if (v.soldLotId) link(k,lot(v.soldLotId))
    if (v.soldTargetId) link(k,target(v.soldTargetId))
    if (v.nextRoundOfRow) link(k,record(v.nextRoundOfRow))
  }
  for (const v of s.rebuyExecutions) {
    const k = key('rebuyExecutions',v.id)
    link(k,record(v.sellExecId.slice(5)))
    if (v.buyTargetId && !v.buyTargetId.startsWith('default:')) link(k,key('buyTargets',v.buyTargetId))
  }
  for (const v of s.plans) link(key('plans',v.id),target(v.refId))
  for (const v of s.extraTargets) {
    const k = key('extraTargets',v.id)
    link(k,lot(v.lotId))
    if (v.strategy?.sellRow !== undefined) {
      link(k,record(v.strategy.sellRow))
      const modeKey = key('extraTargets','grid-mode:'+v.strategy.sellRow)
      if (k !== modeKey) link(k,modeKey)
      // 保留分配依赖原成交。该卖单后续的人工挂钩可独立合并并优先生效。
      for (const hedge of v.strategy.preservedHedges ?? []) {
        link(k,record(hedge.sellRow))
        for (const item of hedge.items) link(k,record(item.row))
      }
    }
  }
  for (const v of s.buyTargets) link(key('buyTargets',v.id),record(v.sellRow))
  for (const v of s.hedges) {
    const k = key('hedges',v.id)
    link(k,record(v.sellRow))
    link(k,key('extraTargets','grid-mode:'+v.sellRow))
    for (const it of v.items) link(k,record(it.row))
  }
  for (const v of s.merges) for (const n of v.rows) link(key('merges',v.id),record(n))
  for (const v of s.chainLinks) {
    const chainKey = key('chainLinks',v.id)
    for (const row of [v.anchorRow,...v.memberRows]) {
      link(chainKey,record(row))
      link(chainKey,key('extraTargets','grid-mode:'+row))
    }
  }
  for (const v of s.chainConversions ?? []) {
    const k = key('chainConversions',v.id)
    link(k,key('chainLinks','chainlink:'+v.anchorRow))
    link(k,record(v.anchorRow))
    for (const row of conversionSourceRows(v)) link(k,key('extraTargets','grid-mode:'+row))
    for (const part of v.sellSlices) { link(k,record(part.sourceRow)); link(k,lot(part.highLotId)) }
    for (const part of v.buySlices) { link(k,record(part.sourceRow)); link(k,lot(part.lotId)) }
    for (const h of v.hedges) { link(k,key('hedges',h.id)); for (const it of h.items) link(k,record(it.row)) }
  }
  for (const v of s.bookingReceipts ?? []) {
    const k = key('bookingReceipts',v.id)
    for (const n of v.recordRows) link(k,record(n))
    for (const id of v.executionIds) link(k,key('rebuyExecutions',id))
  }
  for (const v of s.auditLogs) {
    const k = key('auditLogs',v.id!)
    const id = v.entityId
    if (v.entity !== 'chain' && (v.source === 'booking' || v.source === 'booking-review')) link(k,key('bookingReceipts',id))
    else if (v.source === 'plan') link(k,key('plans','plan:'+id))
    else if (id.startsWith('record:')) {
      link(k,record(id.slice(7)))
      if (v.source === 'hedge') link(k,key('hedges','hedge:'+id.slice(7)))
    }
    else if (id.startsWith('rb:sell:')) link(k,record(id.slice(8)))
    else if (id.startsWith('merge:')) link(k,key('merges',id))
    else if (id.startsWith('chainlink:')) link(k,key('chainLinks',id.replace(/^chainlink:chainlink:/,'chainlink:')))
    else if (id.startsWith('chain-base-t:')) link(k,key('chainConversions',id))
    else if (id.startsWith('grid-mode:')) {
      link(k,record(id.slice(10)))
      link(k,key('extraTargets',id))
    }
    else if (id.startsWith('target:')) link(k,target(id))
    else if (id === 'deriveSellPrice') link(k,'settings')
    else if (v.entity === 'stock') link(k,key('stocks',id))
    else link(k,key('bookingReceipts',id))
  }
  return links
}

/** 两台设备登记的相似成交需要核对。券商凭据相同的两笔不能同时入账。 */
export function tradeKeys(s: LedgerSnapshot) {
  const result = new Map<string,string[]>()
  const receipts = new Set(s.bookingReceipts?.map(v=>v.id))
  function add(fact:string, k:string) {
    const list = result.get(fact) ?? []
    list.push(k)
    result.set(fact,list)
  }
  for (const f of tradeFacts(s.records,s.rebuyExecutions,s.bookingReceipts)) {
    if (f.voided) continue
    const keys = [...f.rows.map(record), ...f.executionIds.map(id => key('rebuyExecutions',id))]
    if (receipts.has(f.id)) keys.push(key('bookingReceipts',f.id))
    const signature = JSON.stringify([f.stockName,f.side,f.date,f.priceCents,f.qty])
    for (const k of keys) add(signature,k)
  }
  for (const v of s.bookingReceipts ?? []) if (v.externalRef) add('ref:'+v.externalRef,key('bookingReceipts',v.id))
  return result
}

/** 两边同时动用同一批次/订单的额度时，必须按合并后的总量核对，不能仅看各自的剩余数量。 */
export function allocations(s: LedgerSnapshot) {
  const out = new Map<string,string[]>()
  function add(resource: string, k:string) { const list = out.get(resource) ?? []; list.push(k); out.set(resource,list) }
  for (const r of s.records) {
    if (r.deletedAt) continue
    if (r.soldLotId) add('sell:'+r.soldLotId,record(r.sourceRow))
    if (r.nextRoundOfRow) add('next:'+r.nextRoundOfRow,record(r.sourceRow))
  }
  for (const e of s.rebuyExecutions) add('rebuy:'+e.orderId,key('rebuyExecutions',e.id))
  // 计划和实际成交都消耗同一笔卖出的可安排份额，跨端同时动用时需一起核对。
  for (const t of s.extraTargets) {
    add('target:'+t.lotId,key('extraTargets',t.id))
    if (t.strategy?.sellRow) add('rebuy:rb:sell:'+t.strategy.sellRow,key('extraTargets',t.id))
  }
  for (const t of s.buyTargets) add('rebuy:rb:sell:'+t.sellRow,key('buyTargets',t.id))
  for (const m of s.merges) for (const n of m.rows) add('merge:'+n,key('merges',m.id))
  for (const h of s.hedges) for (const v of h.items) add('sell:lot:'+v.row,key('hedges',h.id))
  for (const l of s.chainLinks) for (const n of l.memberRows) add('member:'+n,key('chainLinks',l.id))
  // 即使回执本身未变，两端分别修改同笔成交的不同分配也必须整体核对。
  for (const v of s.bookingReceipts ?? []) {
    const resource = 'receipt:'+v.id
    add(resource,key('bookingReceipts',v.id))
    for (const n of v.recordRows) add(resource,record(n))
    for (const id of v.executionIds) add(resource,key('rebuyExecutions',id))
  }
  return out
}
