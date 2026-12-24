import { readDocument, validCode, validUuid, type CloudVersion, type SyncDocument } from '../../domain/sync/document'
import type { SupabaseClient } from '@supabase/supabase-js'

export const endpoint = (import.meta.env.VITE_GRID_SUPABASE_URL ?? '').trim().replace(/\/+$/, '')
const publicKey = (import.meta.env.VITE_GRID_SUPABASE_PUBLISHABLE_KEY ?? '').trim()
export const configured = (/^https:\/\/[a-z0-9.-]+$/i.test(endpoint) || (import.meta.env.DEV && /^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(endpoint)))
  && /^sb_publishable_[a-zA-Z0-9_-]+$/.test(publicKey)

export interface Binding {
  ledgerId: string
  deviceId: string
  code: string
  name: string
  owner: boolean
  endpoint: string
}
export interface Device {
  requestId: string; deviceId: string; name: string; state: 'active' | 'pending'; owner: boolean; at: string
}
export interface VersionInfo { revision: number; at: string; name: string; changes: Record<string, number> }
export interface Submission {
  document: SyncDocument
  expected: number
  command: string
  changes: Record<string, number>
  /** 仅用于本机。手动确认的合并、整份替换或恢复只授权当时看到的云端版号。 */
  reviewOnStale?: boolean
}
export interface SyncRemote {
  head(): Promise<number>
  read(revision: number): Promise<CloudVersion>
  history(): Promise<VersionInfo[]>
  commit(data: Submission): Promise<{revision: number; head: number}>
}

let instance: Promise<SupabaseClient> | undefined
async function client() {
  if (!configured) throw new Error('此站点尚未配置主台账同步。本地功能可继续使用。')
  instance ??= import('@supabase/supabase-js').then(({ createClient }) => createClient(endpoint, publicKey, {
    auth: { storageKey: 'ezgrid.auth.v1.' + new URL(endpoint).host, detectSessionInUrl: false },
  })).catch(error => { instance = undefined; throw error })
  return instance
}

/** 只在用户主动配对时申请设备身份。会话遗失不能在后台替用户注册另一个身份。 */
export async function identify() {
  const c = await client()
  const session = await c.auth.getSession()
  if (session.error) throw new Error('无法读取设备身份，请检查网络或浏览器存储。')
  if (session.data.session) return session.data.session.user.id
  const { data, error } = await c.auth.signInAnonymously()
  if (error || !data.user) throw new Error('无法创建设备身份，请检查网络和 Supabase 匿名登录设置。')
  return data.user.id
}

const messages: Record<string,string> = {
  FORBIDDEN: '此设备未获授权或授权已撤销，本机数据仍然保留。',
  STALE_HEAD: '云端已有新版，请重新核对。', STALE_REQUEST: '申请已过期或处理过，请刷新设备列表。',
  EMPTY_LEDGER: '不能上传空台账，云端数据保持不变。',
  COMMAND_MISMATCH: '提交编号与原请求不一致，已停止同步。',
  INVALID_DOCUMENT: '云端拒绝了当前数据，请检查版本、数据完整性及容量。',
  MISSING_REVISION: '云端版本已过期或缺失，请重新获取版本列表。',
}
export class SyncRejected extends Error {
  constructor(readonly reason: string) { super(messages[reason] ?? '云端操作未通过校验。') }
}
async function rpc<T>(user: string, fn: string, args: Record<string, unknown>): Promise<T> {
  const c = await client()
  const { data: auth } = await c.auth.getSession()
  if (!auth.session || auth.session.user.id !== user) throw new Error('本机身份已变化或过期，已停止同步。请重新申请授权。')
  const ctrl = new AbortController()
  const timer = window.setTimeout(() => ctrl.abort(), 20000)
  try {
    const { data, error } = await c.rpc(fn, args).abortSignal(ctrl.signal)
    if (error && Object.hasOwn(messages, error.message)) throw new SyncRejected(error.message)
    if (error?.code === 'PGRST202') throw new Error('请先在 Supabase 中安装主台账同步 SQL。')
    if (error || data == null) throw new Error('云端请求未确认，请检查网络和配置后重试。本地数据已保留。')
    return data as T
  } finally { clearTimeout(timer) }
}

export async function pair(code: string, name: string, create: boolean): Promise<Binding | string> {
  if (!validCode(code) || !name.trim() || name.trim().length > 40) throw new Error('请输入固定 9 位数字与设备名称。')
  const uid = await identify()
  const reply = await rpc<Binding & { state: string }>(uid, 'ezg_pair', {p_code: code, p_name: name.trim(), p_create: create})
  switch (reply.state) {
    case 'pending': return '请核对同步码，在原设备批准下方设备编号后再次点「加入账本」。申请 10 分钟内有效。'
    case 'limited': return '配对次数过多，请 10 分钟后再试。'
    case 'permit': return '请先在 Supabase 为本机编号授予一次建账许可。'
    case 'revoked': return '此设备已被拒绝或撤销，请联系账本所有者。'
    case 'unavailable': return '同步码不可用，请换一个 9 位数字。'
  }
  if (reply.state !== 'active' || !validUuid(reply.ledgerId) || reply.deviceId !== uid) throw new Error('设备授权未确认。')
  return { ledgerId: reply.ledgerId, deviceId: uid, name: reply.name, owner: reply.owner, code, endpoint }
}

export function devices(b: Binding, action: 'list' | 'approve' | 'reject' | 'revoke' = 'list', request: string | null = null) {
  if (b.endpoint !== endpoint) throw new Error('云端项目已改变。')
  return rpc<Device[]>(b.deviceId, 'ezg_devices', { p_ledger: b.ledgerId, p_request: request, p_action: action })
}
function revision(v: number) {
  if (!Number.isSafeInteger(v) || v < 0) throw new Error('云端版本号无效。')
  return v
}
export function remote(b: Binding): SyncRemote {
  if (b.endpoint !== endpoint) throw new Error('云端项目已改变，请核对配置。')
  const read = <T,>(n: number) => rpc<T>(b.deviceId, 'ezg_read', { p_ledger: b.ledgerId, p_revision: n })
  return {
    head: async () => revision((await read<{head:number}>(0)).head),
    async read(n) {
      const data = await read<CloudVersion>(n)
      if (n <= 0 || revision(data.revision) !== n) throw new Error('返回版本与请求不符。')
      return { revision: n, document: readDocument(data.document) }
    },
    async history() {
      const list = await read<VersionInfo[]>(-1)
      if (!Array.isArray(list) || list.some(row => !revision(row.revision) || typeof row.name !== 'string' ||
        !Number.isFinite(Date.parse(row.at)) || !row.changes || Object.values(row.changes).some(v => !Number.isSafeInteger(v) || v < 0)))
        throw new Error('无法读取历史目录。请重新检查。')
      return list
    },
    async commit(s) {
      const data = await rpc<{revision:number; head:number}>(b.deviceId, 'ezg_commit', { p_ledger:b.ledgerId,
        p_expected:s.expected, p_command:s.command, p_document:s.document, p_changes:s.changes })
      if (revision(data.head) < revision(data.revision) || ![s.expected,s.expected+1].includes(data.revision) || !data.revision)
        throw new Error('云端提交回执异常，请重新核对。')
      return data
    },
  }
}

/** Realtime 只处理版号通知。正文、授权状态和最终版本总是再经 RPC 确认。 */
export async function watchVersions(b: Binding, notify: (n: number) => void, online: (ready: boolean) => void) {
  if (endpoint !== b.endpoint) throw new Error('云端项目已改变，请核对配置。')
  const c = await client()
  const { data } = await c.auth.getSession()
  if (data.session?.user.id !== b.deviceId) throw new Error('设备身份已变化，请重新申请授权。')
  const channel = c.channel('ezgrid-head-' + b.ledgerId).on('postgres_changes', {
    event:'UPDATE', schema:'public', table:'ezg_heads', filter:'ledger_id=eq.' + b.ledgerId,
  }, change => {
    const row = change.new as {ledger_id:string;revision:number}
    if (row.ledger_id === b.ledgerId && Number.isSafeInteger(row.revision)) notify(row.revision)
  }).subscribe(state => online(state === 'SUBSCRIBED'))
  return () => { void c.removeChannel(channel) }
}
