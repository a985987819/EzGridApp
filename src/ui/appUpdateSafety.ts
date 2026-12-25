import { useLayoutEffect } from 'react'

const QUIET_MS = 2_000
const interactions = ['pointerdown', 'pointerup', 'keydown', 'input', 'click', 'scroll', 'focusout']
let lastInteraction = -Infinity
const holds = new Set<symbol>()

/** 文件恢复、手动同步等任务切页后仍可能在进行，完成后在 finally 里释放。 */
export function holdAutoUpdate(): () => void {
  const token = Symbol()
  holds.add(token)
  return () => { holds.delete(token) }
}

/** 任务可能跨路由继续执行。立即调用操作以保留文件选择和分享所需的用户手势。 */
export async function withAutoUpdateHold<T>(operation: () => T | Promise<T>): Promise<T> {
  const release = holdAutoUpdate()
  try { return await operation() }
  finally { release() }
}

/** 弹层共用滚动锁。页内草稿、预览与异步操作另行声明，失焦后仍受保护。 */
export function useAutoUpdateHold(held: boolean): void {
  useLayoutEffect(() => held ? holdAutoUpdate() : undefined, [held])
}

export function trackUpdateActivity(): () => void {
  const mark = () => { lastInteraction = performance.now() }
  for (const name of interactions) document.addEventListener(name, mark, { capture: true, passive: true })
  return () => {
    for (const name of interactions) document.removeEventListener(name, mark, { capture: true })
  }
}

/** 手动更新可以跳过点击后的静默期，但下载期间新打开的表单和正在进行的任务仍需保护。 */
export function canAutoUpdate({ manual = false } = {}): boolean {
  if (document.visibilityState !== 'visible' || !navigator.onLine || holds.size) return false
  if (!manual && performance.now() - lastInteraction < QUIET_MS) return false
  if ('pageScrollHeld' in document.documentElement.dataset || document.querySelector('[role="combobox"][aria-expanded="true"]')) return false
  return !document.activeElement?.matches('input:not([type="checkbox"], [type="radio"], [type="button"]), textarea, select, [contenteditable]:not([contenteditable="false"])')
}
