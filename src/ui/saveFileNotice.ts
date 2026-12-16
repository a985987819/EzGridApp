/**
 * saveFile 的提示层（V9.120）：把 SaveOutcome 翻译成用户看的提示。
 * 与 saveFile.ts 拆开，让纯保存逻辑不依赖 UI 库（单测在 node 环境里不加载 animal-island-ui）。
 */
import { notificationOpen } from './kit'
import { bytesBlob, isIosStandalonePwa, isSaveDelivered, prepareFileShare, saveBlob, textBlob, type SaveDelivery, type SaveDeps, type SaveOutcome } from './saveFile'
import { getPendingShare, requestFileShare } from './saveFileShare'

export function saveDeliveryLabel(outcome: SaveDelivery) {
  return outcome === 'saved' ? '已发起浏览器下载' : '已交给系统分享'
}

interface SaveNoticeOptions {
  description?: string
  onDelivered?: () => void | Promise<void>
}

/** 按真实结果给提示：成功才说成功，取消说取消，失败说失败并说明怎么办。 */
function announceSaveOutcome(outcome: SaveOutcome, fileName: string, options: SaveNoticeOptions): void {
  if (outcome === 'saved' || outcome === 'shared') {
    const nextStep = outcome === 'saved' ? '请查看浏览器下载记录。' : '请在「文件」中核对保存结果。'
    notificationOpen({ message: saveDeliveryLabel(outcome), description: [fileName, options.description, nextStep].filter(Boolean).join(' · '), type: 'success' })
    return
  }
  if (outcome === 'cancelled') {
    notificationOpen({ message: '未交付导出文件', description: fileName, type: 'info' })
    return
  }
  if (outcome === 'unsupported') {
    notificationOpen({
      message: '当前环境不支持直接下载',
      description: '可改在 Safari 导出；先核对 Safari 中是否是同一份本地台账。',
      type: 'warning',
      duration: 0,
    })
    return
  }
  notificationOpen({ message: '导出失败', description: `${fileName} 没有保存，请重试。`, type: 'error' })
}

/** saveBlob + 结果提示（大多数导出入口用这个）。 */
export async function saveBlobWithNotice(fileName: string, blob: Blob, options: SaveNoticeOptions = {}, deps: SaveDeps = {}): Promise<SaveOutcome> {
  const needsGesture = (deps.isIosStandalone ?? isIosStandalonePwa)()
  if (needsGesture && getPendingShare()) {
    notificationOpen({ message: '还有一个文件待保存', description: '请先完成或关闭当前保存面板。', type: 'warning' })
    return 'cancelled'
  }
  let outcome: SaveOutcome
  try {
    outcome = needsGesture
      ? await requestFileShare(fileName, prepareFileShare(fileName, blob, deps))
      : await saveBlob(fileName, blob, deps)
  } catch { outcome = 'failed' }
  if (isSaveDelivered(outcome)) {
    try { await options.onDelivered?.() } catch {
      notificationOpen({ message: '备份时间未能记录', description: '文件已交给保存通道，请核对保存结果。', type: 'warning' })
    }
  }
  announceSaveOutcome(outcome, fileName, options)
  return outcome
}

export function saveTextWithNotice(fileName: string, text: string, mime: string, options: SaveNoticeOptions = {}, deps: SaveDeps = {}): Promise<SaveOutcome> {
  return saveBlobWithNotice(fileName, textBlob(text, mime), options, deps)
}

export function saveBytesWithNotice(fileName: string, data: Uint8Array | ArrayBuffer, mime: string, options: SaveNoticeOptions = {}, deps: SaveDeps = {}): Promise<SaveOutcome> {
  return saveBlobWithNotice(fileName, bytesBlob(data, mime), options, deps)
}
