import { afterEach, describe, expect, it, vi } from 'vitest'
import { bytesBlob, isIosDevice, isStandalonePwa, saveBlob, saveText, textBlob } from './saveFile'

const jsonBlob = () => new Blob(['{"a":1}'], { type: 'application/json' })

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('saveFile — 保存通道选择', () => {
  it('非 iOS 独立 PWA：走 anchor 下载，不调用 share', async () => {
    const download = vi.fn()
    const share = vi.fn(async () => {})
    const outcome = await saveBlob('backup.json', jsonBlob(), { isIosStandalone: () => false, download, share })
    expect(outcome).toBe('saved')
    expect(download).toHaveBeenCalledTimes(1)
    expect(download.mock.calls[0][0]).toBe('backup.json')
    expect(share).not.toHaveBeenCalled()
  })

  it('iOS 独立 PWA：把 File 交给 navigator.share（文件名与 MIME 保留）', async () => {
    let data: ShareData | undefined
    const share = vi.fn(async (d: ShareData) => { data = d })
    const canShare = vi.fn(() => true)
    const download = vi.fn()
    const outcome = await saveBlob('backup.json', jsonBlob(), { isIosStandalone: () => true, share, canShare, download })
    expect(outcome).toBe('shared')
    expect(download).not.toHaveBeenCalled()
    expect(canShare).toHaveBeenCalledTimes(1)
    const file = data?.files?.[0]
    expect(file).toBeInstanceOf(File)
    expect(file?.name).toBe('backup.json')
    expect(file?.type).toBe('application/json')
    expect(data?.title).toBe('backup.json')
  })

  it('canShare({ files }) 为 false → unsupported，不调用 share', async () => {
    const share = vi.fn(async () => {})
    const outcome = await saveBlob('a.xlsx', jsonBlob(), { isIosStandalone: () => true, share, canShare: () => false })
    expect(outcome).toBe('unsupported')
    expect(share).not.toHaveBeenCalled()
  })

  it('没有 navigator.share / canShare → unsupported', async () => {
    const outcome = await saveBlob('a.xlsx', jsonBlob(), { isIosStandalone: () => true, share: undefined, canShare: undefined })
    // deps 里显式 undefined 会回退到全局 navigator（node 下没有 share）→ unsupported
    expect(outcome).toBe('unsupported')
  })

  it('share 被用户取消（AbortError）→ cancelled', async () => {
    const err = new Error('cancel')
    err.name = 'AbortError'
    const outcome = await saveBlob('a.json', jsonBlob(), { isIosStandalone: () => true, share: async () => { throw err }, canShare: () => true })
    expect(outcome).toBe('cancelled')
  })

  it('share 失去用户手势（NotAllowedError）→ gesture', async () => {
    const err = new Error('no gesture')
    err.name = 'NotAllowedError'
    const outcome = await saveBlob('a.json', jsonBlob(), { isIosStandalone: () => true, share: async () => { throw err }, canShare: () => true })
    expect(outcome).toBe('gesture')
  })

  it('share 其它错误 → failed', async () => {
    const outcome = await saveBlob('a.json', jsonBlob(), { isIosStandalone: () => true, share: async () => { throw new Error('boom') }, canShare: () => true })
    expect(outcome).toBe('failed')
  })

  it('saveText: CSV 带 BOM，JSON 不带', async () => {
    const seen: Blob[] = []
    await saveText('a.csv', 'x,y', 'text/csv;charset=utf-8', { isIosStandalone: () => false, download: (_n, b) => seen.push(b) })
    const csvBytes = new Uint8Array(await seen[0].arrayBuffer())
    expect(Array.from(csvBytes.slice(0, 3))).toEqual([0xef, 0xbb, 0xbf])
    expect(await seen[0].text()).toBe('x,y')
    await saveText('a.json', '{}', 'application/json', { isIosStandalone: () => false, download: (_n, b) => seen.push(b) })
    const jsonBytes = new Uint8Array(await seen[1].arrayBuffer())
    expect(jsonBytes[0]).not.toBe(0xef)
    expect(await seen[1].text()).toBe('{}')
  })

  it('bytesBlob 保留 mime 与字节', async () => {
    const b = bytesBlob(new Uint8Array([1, 2, 3]), 'application/vnd.ms-excel')
    expect(b.type).toBe('application/vnd.ms-excel')
    expect(new Uint8Array(await b.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3]))
    expect(textBlob('a').type).toContain('text/plain')
  })
})

describe('saveFile — 环境判定', () => {
  it('iPhone UA 识别为 iOS 设备', () => {
    vi.stubGlobal('navigator', { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15', platform: 'iPhone', maxTouchPoints: 5 })
    expect(isIosDevice()).toBe(true)
  })

  it('桌面 Chrome 不是 iOS 设备', () => {
    vi.stubGlobal('navigator', { userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131', platform: 'Win32', maxTouchPoints: 0 })
    expect(isIosDevice()).toBe(false)
  })

  it('iPadOS 桌面 UA（MacIntel + 多触点）也识别为 iOS 设备', () => {
    vi.stubGlobal('navigator', { userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Safari/605.1.15', platform: 'MacIntel', maxTouchPoints: 5 })
    expect(isIosDevice()).toBe(true)
  })

  it('display-mode: standalone → isStandalonePwa 为 true', () => {
    vi.stubGlobal('window', { navigator: {}, matchMedia: () => ({ matches: true }) })
    expect(isStandalonePwa()).toBe(true)
    vi.stubGlobal('window', { navigator: {}, matchMedia: () => ({ matches: false }) })
    expect(isStandalonePwa()).toBe(false)
  })

  it('window.navigator.standalone === true（iOS 老口径）也算独立模式', () => {
    vi.stubGlobal('window', { navigator: { standalone: true }, matchMedia: () => ({ matches: false }) })
    expect(isStandalonePwa()).toBe(true)
  })
})
