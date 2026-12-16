import { isSaveDelivered, type SaveDelivery, type SaveOutcome } from './saveFile'

type SharePhase = 'ready' | 'sharing' | Exclude<SaveOutcome, SaveDelivery>
interface PendingShare {
  fileName: string
  phase: SharePhase
  share: (() => Promise<SaveOutcome>) | null
  resolve: (outcome: SaveOutcome) => void
}

// 应用外壳只显示一份待保存文件；被取消的系统分享仍可用同一个 File 重试。
let pending: PendingShare | null = null
const listeners = new Set<() => void>()
export const getPendingShare = () => pending
export function subscribePendingShare(listener: () => void) {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}
function setPending(value: PendingShare | null) {
  pending = value
  for (const listener of listeners) listener()
}
function finish(task: PendingShare, outcome: SaveOutcome) {
  setPending(null)
  task.resolve(outcome)
}

export function requestFileShare(fileName: string, share: PendingShare['share']): Promise<SaveOutcome> {
  if (pending) return Promise.resolve('cancelled')
  return new Promise(resolve => {
    setPending({ fileName, share, resolve, phase: share ? 'ready' : 'unsupported' })
  })
}

export function openSystemShare() {
  const task = pending
  if (!task?.share || task.phase === 'sharing') return
  // 同步消费真实点击手势，不等待读库、Excel 转码或界面更新。
  setPending({ ...task, phase: 'sharing' })
  void task.share().then(outcome => {
    if (isSaveDelivered(outcome)) finish(task, outcome)
    else setPending({ ...task, phase: outcome })
  })
}

export function dismissPendingShare() {
  const task = pending
  if (task && task.phase !== 'sharing') finish(task, task.phase === 'unsupported' ? 'unsupported' : 'cancelled')
}
