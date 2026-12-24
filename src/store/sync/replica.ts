import { db, GridTradingDB, inCloudReplica, REPLICA_KEY, selectedReplica } from '../db'
import { readLedgerSnapshot } from '../readSnapshot'
import { SYNC_HOLD, writeSnapshot } from '../writeSnapshot'
import { prepareBackup } from '../../domain/backup'
import { differences, summarize } from '../../domain/sync/diff'
import type { LedgerSnapshot } from '../../domain/ledgerSnapshot'
import { content, makeDocument, readDocument, validCode, validUuid, type CloudVersion, type SyncDocument } from '../../domain/sync/document'
import { endpoint, remote, SyncRejected, type Binding, type Submission, type SyncRemote } from './cloud'

const STATE = 'grid-sync:state'
const CHECKPOINT = 'grid-sync:before-replace'
export const usingCloud = inCloudReplica
export const uuid = () => crypto.randomUUID()
const replicaName = (b: Binding) => `grid-trading:cloud:${b.ledgerId}:${b.deviceId}`
export interface Replica {
  version: 1
  token: string
  binding: Binding
  base: CloudVersion | null
  pending: Submission | null
  syncedAt?: number
  auto: boolean
}
export interface LocalView {
  state: Replica
  snapshot: LedgerSnapshot
  hold?: string
  checkpoint: boolean
}
export interface Review extends LocalView {
  local: SyncDocument
  cloud: CloudVersion | null
}

function decode(raw: string | undefined, name: string): Replica {
  const s = raw ? JSON.parse(raw) as Replica : undefined
  if (s?.version !== 1 || !validUuid(s.token) || !s.binding || !validUuid(s.binding.deviceId) ||
    !validUuid(s.binding.ledgerId) || !validCode(s.binding.code) || replicaName(s.binding) !== name ||
    typeof s.auto !== 'boolean' || (s.base !== null && (!Number.isSafeInteger(s.base?.revision) || s.base.revision <= 0)) ||
    (s.pending !== null && (!validUuid(s.pending?.command) || s.pending.expected !== (s.base?.revision ?? 0))))
    throw new Error('本机同步信息不完整或版本不兼容，已停止同步。请先导出备份。')
  if (s.base) s.base.document = readDocument(s.base.document)
  if (s.pending) s.pending.document = readDocument(s.pending.document)
  return s
}
function save(target: GridTradingDB, state: Omit<Replica, 'token'>) {
  return target.meta.put({ key: STATE, value: JSON.stringify({ ...state, token: uuid() }) })
}
function active() {
  if (selectedReplica() !== db.name) throw new Error('另一窗口已切换账本，请刷新后再操作。')
}
export function switchToLocalLedger() {
  localStorage.removeItem(REPLICA_KEY)
  location.reload()
}

/** 创建独立副本，不在原库里写入云账本。曾连接过时只打开已有副本，保留离线更改。 */
export async function activate(binding: Binding) {
  active()
  if (usingCloud || binding.endpoint !== endpoint || !validUuid(binding.ledgerId) || !validUuid(binding.deviceId))
    throw new Error('请先回到原本机台账再连接。')
  const source = await readLedgerSnapshot()
  const target = new GridTradingDB(replicaName(binding))
  try {
    await target.transaction('rw', target.tables, async () => {
      const stored = await target.meta.get(STATE)
      if (stored) {
        const old = decode(stored.value, target.name)
        if (old.binding.endpoint !== endpoint || old.binding.code !== binding.code) throw new Error('原副本与云端账本不匹配，已保留原样。')
        await save(target, { ...old, binding })
        return
      }
      if ((await Promise.all(target.tables.map(t => t.count()))).some(Boolean)) throw new Error('已有副本缺少同步信息，已停止写入。')
      await writeSnapshot(target, prepareBackup(source))
      await save(target, { version: 1, binding, base: null, pending: null, auto: false })
    })
  } finally { target.close() }
  active()
  localStorage.setItem(REPLICA_KEY, replicaName(binding))
  location.reload()
}

export function localView(): Promise<LocalView> {
  if (!usingCloud) throw new Error('当前为本机台账。')
  return db.transaction('r', db.tables, async () => {
    active()
    const [row, snapshot, hold, checkpoint] = await Promise.all([
      db.meta.get(STATE), readLedgerSnapshot(), db.meta.get(SYNC_HOLD), db.meta.where(':id').equals(CHECKPOINT).count(),
    ])
    return { state: decode(row?.value, db.name), snapshot, hold: hold?.value, checkpoint: !!checkpoint }
  })
}

export class ViewChanged extends Error {
  constructor() { super('台账在核对期间发生变化，请重新检查差异。') }
}
/** 网络请求在事务外。每次替换都在同一写事务里复验本机版本和 13 张业务表。 */
async function transact(view: LocalView, run: (current: LocalView) => Promise<void>, compareData = true) {
  await db.transaction('rw', db.tables, async () => {
    const current = await localView()
    if (current.state.token !== view.state.token || (compareData && (current.hold !== view.hold ||
      content(current.snapshot) !== content(view.snapshot)))) throw new ViewChanged()
    await run(current)
  })
}
async function install(current: LocalView, next: SyncDocument) {
  if (content(current.snapshot) === content(next.snapshot)) return
  await db.meta.put({ key: CHECKPOINT, value: JSON.stringify(current.snapshot) })
  await writeSnapshot(db, next.snapshot)
}
export async function checkpoint() {
  const row = await db.meta.get(CHECKPOINT)
  if (!row) throw new Error('本机尚无替换前备份。')
  return prepareBackup(JSON.parse(row.value))
}

/** 提交前已持久化命令。网络中断时，下次只重发原命令。请求期间新增的交易继续留在当前副本。 */
async function flush(view: LocalView, api: SyncRemote) {
  const { pending } = view.state
  if (!pending) return
  try {
    const receipt = await api.commit(pending)
    const base = receipt.revision === pending.expected ? view.state.base : { revision: receipt.revision, document: pending.document }
    await transact(view, async ({ state }) => {
      await save(db, { ...state, base, pending: null, syncedAt: Date.now() })
    }, false)
  } catch (error) {
    if (error instanceof SyncRejected && ['STALE_HEAD','INVALID_DOCUMENT','EMPTY_LEDGER'].includes(error.reason)) {
      await transact(view, async ({ state }) => {
        await save(db, { ...state, pending: null })
        if (error.reason !== 'STALE_HEAD') await db.meta.put({ key: SYNC_HOLD, value: error.message })
      }, false)
    }
    throw error
  }
}

export async function inspect(): Promise<Review> {
  let view = await localView()
  const api = remote(view.state.binding)
  if (view.state.pending) {
    await flush(view, api)
    view = await localView()
  }
  const { base } = view.state
  const head = await api.head()
  if (head < (base?.revision ?? 0)) throw new Error('云端版本倒退，已保留本机数据。请核对 Supabase 项目。')
  const cloud = !head ? null : head === base?.revision ? base : await api.read(head)
  const local = makeDocument(view.snapshot, base?.document ?? null, uuid)
  return { ...view, cloud, local }
}

export async function download(review: Review) {
  const { cloud, state } = review
  if (!cloud) throw new Error('云端暂无版本。')
  if (await remote(state.binding).head() !== cloud.revision) throw new ViewChanged()
  await transact(review, async current => {
    await install(current, cloud.document)
    await db.meta.delete(SYNC_HOLD)
    await save(db, { ...state, base: cloud, pending: null, syncedAt: Date.now() })
  })
}

export async function upload(review: Review, document = review.local) {
  const { state, cloud } = review
  if (!document.snapshot.records.length) throw new Error('不能上传空台账，请先记入交易。')
  if (cloud && content(cloud.document.snapshot) === content(document.snapshot)) return download(review)
  const pending: Submission = { document, command: uuid(), expected: cloud?.revision ?? 0,
    changes: summarize(differences(cloud?.document ?? null, document, !!state.base)) }
  const api = remote(state.binding)
  if (await api.head() !== pending.expected) throw new ViewChanged()
  await transact(review, async current => {
    await install(current, document)
    await db.meta.delete(SYNC_HOLD)
    await save(db, { ...state, base: cloud, pending })
  })
  const view = await localView()
  if (view.state.pending?.command !== pending.command) throw new ViewChanged()
  await flush(view, api)
}
