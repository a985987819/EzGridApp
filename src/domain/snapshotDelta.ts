/** 本机历史专用。存 JSON 值，数组元素按稳定身份匹配，位置变化不复制未变的记录。 */
export const SNAPSHOT_INTERVAL = 7
type Fields = Record<string, unknown>
type Patch = ['set', unknown] | ['object', Record<string, Patch>, string[]]
  | ['array', Record<number, Patch>, number[]?]
type Stamp = { format: 1; checksum: string }
export type Frame<T> = Stamp & (
  { data: T; delta?: never; parent?: never; depth: 0 } |
  { data?: never; delta: Patch; parent: string; depth: number }
)

export function jsonBytes(value: unknown): number {
  return new TextEncoder().encode(JSON.stringify(value)).length
}

function fields(value: unknown): value is Fields {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function identity(item: unknown, index: number) {
  if (fields(item)) {
    if (item.id != null) return 'id:' + item.id
    if (item.sourceRow != null) return 'row:' + item.sourceRow
  }
  return 'index:' + index
}

function diff(a: unknown, b: unknown): Patch | null {
  if (a === b) return null
  if (Array.isArray(a) && Array.isArray(b)) {
    const indexes = new Map(a.map((item, i) => [identity(item, i), i]))
    const changes: Record<number, Patch> = {}
    let moved = a.length !== b.length
    const order = b.map((item, i) => {
      const from = indexes.get(identity(item, i)) ?? -1
      if (from !== i) moved = true
      const patch = diff(a[from], item)
      if (patch) changes[i] = patch
      return from
    })
    if (moved) return ['array', changes, order]
    return Object.keys(changes).length ? ['array', changes] : null
  }
  if (fields(a) && fields(b)) {
    const changes: Record<string, Patch> = Object.create(null)
    const removed = Object.keys(a).filter(k => !Object.hasOwn(b, k))
    for (const [k, value] of Object.entries(b)) {
      const patch = diff(Object.hasOwn(a, k) ? a[k] : undefined, value)
      if (patch) changes[k] = patch
    }
    return removed.length || Object.keys(changes).length ? ['object', changes, removed] : null
  }
  return ['set', b]
}

function apply(a: unknown, patch: Patch): unknown {
  if (patch[0] === 'set') return patch[1]
  if (patch[0] === 'array' && Array.isArray(a)) {
    const out = patch[2] ? patch[2].map(i => a[i]) : [...a]
    for (const [key, part] of Object.entries(patch[1])) {
      const i = Number(key)
      if (!Number.isInteger(i) || i < 0 || i >= out.length) throw new Error('快照数组位置无效')
      out[i] = apply(out[i], part)
    }
    return out
  }
  if (patch[0] === 'object' && fields(a)) {
    const out = { ...a }
    for (const k of patch[2]) delete out[k]
    for (const [k, part] of Object.entries(patch[1])) {
      Object.defineProperty(out, k, { value: apply(a[k], part), enumerable: true, configurable: true, writable: true })
    }
    return out
  }
  throw new Error('快照增量格式不正确')
}

// 校验意外损坏和错接的增量。对象字段顺序不影响内容。
function checksum(value: unknown): string {
  const text = JSON.stringify(value, (_, v) => fields(v)
    ? Object.fromEntries(Object.keys(v).sort().map(k => [k, v[k]])) : v)
  let hash = 2166136261
  for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 16777619)
  return text.length + '-' + (hash >>> 0).toString(16)
}

export interface Decoded<T> { value: T; depth: number; checksum: string }

export function fullSnapshot<T>(value: T): Decoded<T> {
  return { value, depth: 0, checksum: checksum(value) }
}

export function encodeFrame<T>(value: T, previous?: Decoded<T>): Frame<T> {
  // 与 JSON 导出一致，先去掉可选字段里的 undefined。
  const data: T = JSON.parse(JSON.stringify(value))
  const full = { format: 1, data, depth: 0, checksum: checksum(data) } as const
  if (!previous || previous.depth >= SNAPSHOT_INTERVAL - 1) return full
  const delta = diff(previous.value, data) ?? ['object', {}, []]
  const frame: Frame<T> = { format: 1, delta, depth: previous.depth + 1, parent: previous.checksum, checksum: full.checksum }
  return jsonBytes(frame) < jsonBytes(full) ? frame : full
}

export function decodeFrame<T>(frame: Frame<T>, previous?: Decoded<T>): Decoded<T> {
  if (frame?.format !== 1) throw new Error('不支持的本地快照版本，请更新应用')
  const { depth } = frame
  let value: T
  if (frame.delta !== undefined) {
    if (!previous || previous.checksum !== frame.parent || depth !== previous.depth + 1 || depth >= SNAPSHOT_INTERVAL)
      throw new Error('缺少匹配的上一份快照，已停止恢复')
    value = apply(previous.value, frame.delta) as T
  } else {
    if (depth !== 0 || !fields(frame.data)) throw new Error('完整快照缺失')
    value = frame.data
  }
  if (checksum(value) !== frame.checksum) throw new Error('快照校验失败，原数据已保留')
  return { value, depth, checksum: frame.checksum }
}
