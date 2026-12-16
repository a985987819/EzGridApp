import { isSaveDelivered, type SaveDelivery } from './saveFile'
import { saveTextWithNotice } from './saveFileNotice'

/** 快照未交付时，再明确询问一次；不让导出失败阻断有意的恢复。 */
export async function backupBeforeRestore({ exportBackup, markBackupDelivered }: {
  exportBackup: () => Promise<string>
  markBackupDelivered: () => Promise<void>
}): Promise<SaveDelivery | 'confirmed-without-backup' | false> {
  try {
    const json = await exportBackup()
    const stamp = new Date().toISOString().slice(0, 19).replace(/[T:]/g, '-')
    const result = await saveTextWithNotice(`grid-backup-before-restore-${stamp}.json`, json, 'application/json;charset=utf-8', {
      description: '恢复前快照', onDelivered: markBackupDelivered,
    })
    if (isSaveDelivered(result)) return result
  } catch { /* 准备失败同样不能当作已备份。 */ }
  return window.confirm('恢复前快照未交给下载或系统分享。继续会覆盖本机台账，且没有这次的恢复前备份。仍要恢复吗？')
    ? 'confirmed-without-backup' : false
}
