import { differences, entries, isRemoved, type Change, type Entry, type Item } from './diff'
import { ledgerForSync, readDocument, stable, SYNC_TABLES, type SyncDocument } from './document'
import { disambiguate, type NumberChange } from './remap'
import { allocations, relations, tradeKeys } from './relations'

export type Choice = 'local' | 'cloud' | 'both'
export interface Conflict {
  id: string
  reasons: string[]
  local: Change[]
  cloud: Change[]
  allowBoth: boolean
}
export interface MergeResult {
  moves: NumberChange[]
  conflicts: Conflict[]
  document?: SyncDocument
  blocked?: string
}
interface Unit {
  key: string
  base?: Entry
  local?: Entry
  cloud?: Entry
  left?: Change
  right?: Change
}

/** 业务结果相同，编辑时刻不同也只留一条。回补成交的 at 表示真实成交日，不能忽略。 */
function equivalent(u: Unit, sameCommand: boolean) {
  if (!u.local || !u.cloud) return u.local === u.cloud
  const value = ({item,table}: Entry) => {
    const comparable: Record<string,unknown> = { ...item }
    if (table === 'records') delete comparable.editedAt
    if (table === 'records' && sameCommand) delete comparable.importKey
    if (table !== 'rebuyExecutions' && table !== 'auditLogs') delete comparable.at
    for (const key of ['deletedAt','voidedAt','reviewedAt','closedAt']) {
      if (key in comparable) comparable[key] = !!comparable[key]
    }
    return stable(comparable)
  }
  return value(u.local) === value(u.cloud)
}

function collect(base: SyncDocument, local: SyncDocument, cloud: SyncDocument) {
  // 新增撞号已在 remap 内迁移。剩余 UUID 必须在三个版本中指向同一项，避免错接旧来源。
  const seen = new Map<string,string>()
  const index = (doc: SyncDocument) => new Map(entries(doc).map(e=>{
    const old = seen.get(e.id)
    if (old && old !== e.key) throw new Error('同一同步编号对应不同来源，请核对两端完整备份')
    seen.set(e.id,e.key)
    return [e.key,e] as const
  }))
  const delta = (doc: SyncDocument) => new Map(differences(base,doc,false).map(c=>[c.key,c]))
  const b = index(base), l = index(local), r = index(cloud)
  const left = delta(local), right = delta(cloud)
  for (const [key,prior] of b) {
    if (prior.table !== 'records') continue
    for (const [current,changes] of [[l,left],[r,right]] as const) {
      const next = current.get(key)
      if (next && next.id !== prior.id && !changes.has(key)) {
        changes.set(key,{ ...next, action:'edited', before:prior.item, after:next.item, fields:[] })
      }
    }
  }
  const units = new Map<string, Unit>()
  for (const key of new Set([...left.keys(),...right.keys()])) {
    units.set(key,{key,base:b.get(key),local:l.get(key),cloud:r.get(key),left:left.get(key),right:right.get(key)})
  }
  return { units, original: b }
}

/** 只把同时发生变动的关联行绑在一起，未改动的公共来源不会吞掉无关的编辑。 */
function findConflicts(units: Map<string,Unit>, base: SyncDocument, local: SyncDocument, cloud: SyncDocument, sameCommands: Set<string>) {
  const parent = new Map<string,string>()
  function root(k: string) {
    const path = []
    while (parent.has(k)) { path.push(k); k = parent.get(k)! }
    for (const child of path) parent.set(child,k)
    return k
  }
  function join(a: string,b: string) {
    const first = root(a), second = root(b)
    if (first !== second) parent.set(second,first)
  }
  const problems: { key: string; reason: string; allowBoth: boolean }[] = []
  const flag = (key: string,reason:string,allowBoth=false) => problems.push({key,reason,allowBoth})
  for (const [key,u] of units) {
    if (!u.left || !u.right) continue
    if (u.base?.table === 'records' && u.local && u.cloud && u.local.id !== u.cloud.id) {
      flag(key,'原行号已被另一笔交易复用')
      continue
    }
    if (equivalent(u,sameCommands.has(key))) continue
    if (isRemoved(u.local?.item) && isRemoved(u.cloud?.item)) {
      flag(key,'两端删除前的记录或保留方式不同')
      continue
    }
    flag(key,isRemoved(u.local?.item) || isRemoved(u.cloud?.item) ? '一端删除，另一端修改' : '同一条数据被两端改成不同内容')
  }
  for (const doc of [base,local,cloud]) {
    for (const [child,provider] of relations(doc.snapshot)) {
      const a = units.get(child), b = units.get(provider)
      if (!a || !b) continue
      join(child,provider)
      if (child.startsWith('auditLogs:')) continue
      const crossed = (a.left && !a.right && b.right && !b.left) || (a.right && !a.left && b.left && !b.right)
      if (!crossed) continue
      const x = a.left ?? a.right!, y = b.left ?? b.right!
      if (x.action === 'deleted' && y.action === 'deleted') continue
      flag(child, y.action === 'deleted' ? '来源已删除，另一端还有关联变动' : '来源和关联记录在不同设备上变动')
    }
  }
  function match(a: Map<string,string[]>, b: Map<string,string[]>, mode:'trade'|'allocation') {
    for (const [signature,keys] of a) {
      const left = [...new Set(keys.filter(k=>units.get(k)?.left))]
      const right = [...new Set((b.get(signature) ?? []).filter(k=>units.get(k)?.right))]
      if (!left.length || !right.length || (left.length === right.length && left.every(k=>right.includes(k)))) continue
      const group = [...new Set([...left,...right])]
      for (const k of group) join(group[0],k)
      if (mode === 'trade') {
        if (signature.startsWith('ref:')) flag(group[0],'券商凭据重复')
        else flag(group[0],'股票、方向、日期、价格和数量相同，疑似重复成交',true)
      } else if (signature.startsWith('receipt:')) {
        flag(group[0],'同一成交的多份分配在两端分别变动')
      } else {
        const exclusive = /^(next|member|merge):/.test(signature)
        flag(group[0],'两端使用了同一来源或额度',!exclusive)
      }
    }
  }
  match(tradeKeys(local.snapshot),tradeKeys(cloud.snapshot),'trade')
  match(allocations(local.snapshot),allocations(cloud.snapshot),'allocation')
  const grouped = new Map<string, Conflict>()
  for (const p of problems) {
    const id = root(p.key)
    const c = grouped.get(id) ?? {id, reasons:[] as string[],local:[],cloud:[],allowBoth:true}
    if (!c.reasons.includes(p.reason)) c.reasons.push(p.reason)
    c.allowBoth &&= p.allowBoth
    grouped.set(id,c)
  }
  const owners = new Map<string,Conflict>()
  for (const [key,u] of units) {
    const c = grouped.get(root(key))
    if (!c) continue
    if (u.left) c.local.push(u.left)
    if (u.right) c.cloud.push(u.right)
    owners.set(key,c)
  }
  return { conflicts:[...grouped.values()], owners }
}

function assemble(selected: Map<string, Entry>, cloud: SyncDocument) {
  const identities: Record<string,string> = {}
  const snapshot = { ...cloud.snapshot }
  for (const table of SYNC_TABLES) Object.assign(snapshot,{[table]:[]})
  for (const entry of selected.values()) {
    if (entry.table === 'settings') {
      if ('deriveSellPrice' in entry.item) snapshot.settings = entry.item
      continue
    }
    const rows: Item[] = snapshot[entry.table]!
    rows.push(entry.item)
    identities[entry.key] = entry.id
  }
  return readDocument({protocol:1,snapshot,identities})
}

/** 一次合并必须作为完整账本重算。分支单独合法不表示合在一起仍有可卖股数、回补或奖励额度。 */
export function validateMerge(doc: SyncDocument) {
  const s = doc.snapshot
  const active = new Set(s.records.filter(r=>!r.deletedAt).map(r=>r.sourceRow))
  for (const v of s.records) {
    if (v.deletedAt) continue
    const parent = v.soldLotId?.match(/^lot:(\d+)$/)?.[1]
    if ((parent && !active.has(Number(parent))) || (v.nextRoundOfRow && !active.has(v.nextRoundOfRow)))
      throw new Error(`记录 #${v.sourceRow} 的来源已删除`)
  }
  for (const e of s.rebuyExecutions) if (!active.has(Number(e.sellExecId.slice(5)))) throw new Error('回补成交的卖出来源已删除')
  const ledger = ledgerForSync(s)
  const problem = ledger.checks.find(c=>!c.ok)
  if (problem) throw new Error(`${problem.name}未通过，${problem.actual}`)
  const anomaly = ledger.anomalies.find(a=>['oversell','targetOverflow','hedgeInvalid','hedgeOverflow','hedgeMismatch','buyTargetOverflow'].includes(a.kind))
  if (anomaly) throw new Error(`${anomaly.stockName} #${anomaly.sourceRow} ${anomaly.detail}`)
}

export function mergeDocuments(base: SyncDocument, local: SyncDocument, cloud: SyncDocument,
  choices: ReadonlyMap<string,Choice> = new Map()): MergeResult {
  const result: MergeResult = {moves:[],conflicts:[]}
  try {
    const aligned = disambiguate(base,local,cloud)
    result.moves = aligned.moves
    const { units, original } = collect(base,aligned.local,cloud)
    const { conflicts, owners } = findConflicts(units,base,aligned.local,cloud,aligned.sameCommands)
    result.conflicts = conflicts
    if (conflicts.some(c => !choices.has(c.id) || (choices.get(c.id) === 'both' && !c.allowBoth))) return result
    for (const [key,u] of units) {
      const owner = owners.get(key)
      const choice = owner && choices.get(owner.id)
      const next = choice === 'local' ? u.local : choice === 'cloud' ? u.cloud : u.right ? u.cloud : u.local
      if (next) original.set(key,next)
      else original.delete(key)
    }
    const merged = assemble(original,cloud)
    validateMerge(merged)
    result.document = merged
  } catch (error) {
    result.blocked = error instanceof Error ? error.message : '合并校验未通过'
  }
  return result
}
