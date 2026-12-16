/**
 * 文件保存统一入口（V9.120）。
 *
 * iOS 主屏独立 PWA（display-mode: standalone）里 <a download> + blob URL 不生效
 * （WebKit bug 275288）：点击「导出」只弹了应用自己的 toast，文件没有落地。
 * iOS 独立模式的平台正路是把 File 交给系统分享面板（navigator.share），
 * 由用户选「存储到文件」；其它环境（桌面浏览器 / Android / iOS Safari 标签页）
 * 仍走原来的 anchor 下载。
 *
 * 返回 SaveOutcome，调用方据此给出真实提示（成功 / 取消 / 失败），不再「只有 toast」。
 */


export type SaveOutcome = 'saved' | 'shared' | 'cancelled' | 'gesture' | 'unsupported' | 'failed'
export type SaveDelivery = Extract<SaveOutcome, 'saved' | 'shared'>

export function isSaveDelivered(outcome: string): outcome is SaveDelivery {
  return outcome === 'saved' || outcome === 'shared'
}

export interface SaveDeps {
  isIosStandalone?: () => boolean
  share?: (data: ShareData) => Promise<void>
  canShare?: (data: ShareData) => boolean
  download?: (fileName: string, blob: Blob) => void
}

interface NavigatorStandalone extends Navigator {
  standalone?: boolean
}

/** iOS / iPadOS（iPadOS 13+ 的 Safari 默认桌面 UA，用触点数 + platform 区分真 Mac）。 */
export function isIosDevice(): boolean {
  if (typeof navigator === 'undefined') return false
  if (/iP(hone|ad|od)/i.test(navigator.userAgent ?? '')) return true
  return navigator.platform === 'MacIntel' && (navigator.maxTouchPoints ?? 0) > 1
}

/** 是否以「装到桌面」的独立窗口方式运行（iOS 用 navigator.standalone，其它用 display-mode）。 */
export function isStandalonePwa(): boolean {
  if (typeof window === 'undefined') return false
  if ((window.navigator as NavigatorStandalone).standalone === true) return true
  try {
    return typeof window.matchMedia === 'function' && window.matchMedia('(display-mode: standalone)').matches
  } catch {
    return false
  }
}

/** iOS 主屏独立 PWA：<a download> 在这里被 WebKit 忽略，必须走系统分享面板。 */
export function isIosStandalonePwa(): boolean {
  return isIosDevice() && isStandalonePwa()
}

/** 原来的 anchor 下载（V9.69 的延迟 revoke 口径原样保留）。 */
export function anchorDownload(fileName: string, blob: Blob): void {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = fileName
  a.rel = 'noopener'
  a.style.display = 'none'
  document.body.appendChild(a)
  a.click()
  window.setTimeout(() => {
    a.remove()
    URL.revokeObjectURL(url)
  }, 60_000)
}

export function textBlob(text: string, mime = 'text/plain;charset=utf-8'): Blob {
  // CSV 带 BOM 让 Excel 正确识别 UTF-8；JSON/纯文本不加（BOM 会让 JSON.parse 失败）
  const withBom = mime.startsWith('text/csv')
  return new Blob([withBom ? '\uFEFF' + text : text], { type: mime })
}

export function bytesBlob(data: Uint8Array | ArrayBuffer, mime: string): Blob {
  return new Blob([data instanceof Uint8Array ? new Uint8Array(data) : new Uint8Array(data)], { type: mime })
}

function errorName(err: unknown): string {
  return err && typeof err === 'object' ? String((err as { name?: unknown }).name ?? '') : ''
}

/** 先创建 File，系统分享从之后的点击直接执行。 */
export function prepareFileShare(fileName: string, blob: Blob, deps: SaveDeps = {}): (() => Promise<SaveOutcome>) | null {
  const share = deps.share
    ?? (typeof navigator !== 'undefined' && typeof navigator.share === 'function' ? navigator.share.bind(navigator) : undefined)
  const canShare = deps.canShare
    ?? (typeof navigator !== 'undefined' && typeof navigator.canShare === 'function' ? navigator.canShare.bind(navigator) : undefined)
  if (!share || !canShare || typeof File === 'undefined') return null
  let data: ShareData
  try {
    data = { files: [new File([blob], fileName, { type: blob.type || 'application/octet-stream' })], title: fileName }
    if (!canShare({ files: data.files })) return null
  } catch {
    return null
  }
  return async () => {
    try {
      await share(data)
      return 'shared'
    } catch (err) {
      const name = errorName(err)
      if (name === 'AbortError') return 'cancelled'
      if (name === 'NotAllowedError') return 'gesture'
      return 'failed'
    }
  }
}

/**
 * 保存一个文件。非 iOS 独立 PWA 走 anchor（'saved'）；iOS 独立 PWA 走 navigator.share
 * （'shared'）：用户取消 → 'cancelled'，手势失效（NotAllowedError）→ 'gesture'，
 * 没有文件分享能力 → 'unsupported'，其它错误 → 'failed'。
 */
export async function saveBlob(fileName: string, blob: Blob, deps: SaveDeps = {}): Promise<SaveOutcome> {
  if (!(deps.isIosStandalone ?? isIosStandalonePwa)()) {
    ;(deps.download ?? anchorDownload)(fileName, blob)
    return 'saved'
  }
  return prepareFileShare(fileName, blob, deps)?.() ?? 'unsupported'
}

export function saveText(fileName: string, text: string, mime = 'text/plain;charset=utf-8', deps: SaveDeps = {}): Promise<SaveOutcome> {
  return saveBlob(fileName, textBlob(text, mime), deps)
}

export function saveBytes(fileName: string, data: Uint8Array | ArrayBuffer, mime: string, deps: SaveDeps = {}): Promise<SaveOutcome> {
  return saveBlob(fileName, bytesBlob(data, mime), deps)
}
