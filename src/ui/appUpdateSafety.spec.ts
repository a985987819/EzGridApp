import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { canAutoUpdate, holdAutoUpdate, trackUpdateActivity, withAutoUpdateHold } from './appUpdateSafety'

function page() {
  return Object.assign(new EventTarget(), {
    visibilityState: 'visible',
    documentElement: { dataset: {} as Record<string, string> },
    activeElement: { matches: vi.fn(() => false) },
    querySelector: vi.fn(() => false),
  })
}

describe('自动启用版本的页面保护', () => {
  let doc: ReturnType<typeof page>
  beforeEach(() => {
    doc = page()
    vi.stubGlobal('document', doc)
    vi.stubGlobal('navigator', { onLine: true })
  })
  afterEach(() => vi.unstubAllGlobals())

  it('仅前台联网的页面允许启用', () => {
    expect(canAutoUpdate()).toBe(true)
    doc.visibilityState = 'hidden'
    expect(canAutoUpdate()).toBe(false)
    doc.visibilityState = 'visible'
    vi.stubGlobal('navigator', { onLine: false })
    expect(canAutoUpdate()).toBe(false)
  })

  it('输入失焦后仍需等弹层和下拉关闭', () => {
    doc.activeElement.matches.mockReturnValue(true)
    expect(canAutoUpdate()).toBe(false)
    doc.activeElement.matches.mockReturnValue(false)
    doc.documentElement.dataset.pageScrollHeld = ''
    expect(canAutoUpdate()).toBe(false)
    delete doc.documentElement.dataset.pageScrollHeld
    doc.querySelector.mockReturnValue(true)
    expect(canAutoUpdate()).toBe(false)
    doc.querySelector.mockReturnValue(false)
    expect(canAutoUpdate()).toBe(true)
  })

  it('预览与写入分别保护，重复释放不会提前解除其他保护', () => {
    const closePreview = holdAutoUpdate()
    const finishSaving = holdAutoUpdate()
    expect(canAutoUpdate()).toBe(false)
    closePreview()
    closePreview()
    expect(canAutoUpdate()).toBe(false)
    finishSaving()
    expect(canAutoUpdate()).toBe(true)
  })

  it('关闭预览或切页后仍等异步恢复完成，保留返回值与同步调用时机', async () => {
    const leavePage = holdAutoUpdate()
    let finish!: (count: number) => void
    const restore = vi.fn(() => new Promise<number>(resolve => { finish = resolve }))
    const result = withAutoUpdateHold(restore)
    expect(restore).toHaveBeenCalledOnce()
    leavePage()
    expect(canAutoUpdate()).toBe(false)
    finish(62)
    await expect(result).resolves.toBe(62)
    expect(canAutoUpdate()).toBe(true)
  })

  it('取消、同步异常和异步失败均释放任务保护，错误仍交给原调用方', async () => {
    await expect(withAutoUpdateHold(() => false)).resolves.toBe(false)
    expect(canAutoUpdate()).toBe(true)
    const error = new Error('未完成')
    await expect(withAutoUpdateHold(() => { throw error })).rejects.toBe(error)
    expect(canAutoUpdate()).toBe(true)
    await expect(withAutoUpdateHold(() => Promise.reject(error))).rejects.toBe(error)
    expect(canAutoUpdate()).toBe(true)
  })

  it('交互后重新计算空闲时间，解除监听后不再受事件影响', () => {
    let time = 0
    vi.stubGlobal('performance', { now: () => time })
    const stop = trackUpdateActivity()
    doc.dispatchEvent(new Event('scroll'))
    time = 1_999
    expect(canAutoUpdate()).toBe(false)
    expect(canAutoUpdate({ manual: true })).toBe(true)
    const finishSaving = holdAutoUpdate()
    expect(canAutoUpdate({ manual: true })).toBe(false)
    finishSaving()
    doc.documentElement.dataset.pageScrollHeld = ''
    expect(canAutoUpdate({ manual: true })).toBe(false)
    delete doc.documentElement.dataset.pageScrollHeld
    doc.dispatchEvent(new Event('focusout'))
    time += 1_000
    expect(canAutoUpdate()).toBe(false)
    time += 1_000
    expect(canAutoUpdate()).toBe(true)
    stop()
    doc.dispatchEvent(new Event('click'))
    expect(canAutoUpdate()).toBe(true)
  })
})
