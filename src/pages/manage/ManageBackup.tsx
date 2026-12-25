import { useState } from 'react'
import { Button, Card, Tag, notificationOpen } from '../../ui/kit'
import { useApp } from '../../store/useApp'
import { usingCloud } from '../../store/sync/replica'
import { saveBytesWithNotice, saveDeliveryLabel, saveTextWithNotice } from '../../ui/saveFileNotice'
import { backupBeforeRestore } from '../../ui/backupBeforeRestore'
import { FilePicker } from '../../ui/FilePicker'
import { withAutoUpdateHold } from '../../ui/appUpdateSafety'
import { readFileAsArrayBuffer, readFileAsText } from '../../ui/readFile'
import { IconDownload, IconUpload } from '../../ui/icons'

import { exportLedgerWorkbook, parseLedgerWorkbook, type LedgerWorkbookPreview } from '../../io/ledgerWorkbook'
import type { LedgerSnapshot } from '../../domain/ledgerSnapshot'
import { dailySnapshotBytes, describeDailySnapshotChange } from '../../domain/dailySnapshot'
import { LedgerRestorePreview } from '../../components/LedgerRestorePreview'

export function ManageBackup() {
  const {
    exportBackup,
    markBackupDelivered,
    restoreBackup,
    resetAll,
    records,
    audits,
    basename,
    lastBackupAt,
    dailySnapshots,
    dailySnapshotError,
    readDailySnapshot,
    reloadDailySnapshots,
  } = useApp()
  const [excelPreview, setExcelPreview] = useState<LedgerWorkbookPreview | null>(null)
  const [excelBusy, setExcelBusy] = useState(false)
  const [jsonBusy, setJsonBusy] = useState(false)

  return (
    <div className="stack">
      <Card>
        <div className="stack tight">
          <strong>完整台账 Excel</strong>
          <p className="hint-block">导出全部交易、成交、配置、人工关联与操作历史，以及自动关联和回本链的核对快照。可编辑数据后整库恢复；明细页也可导出完整台账，另有仅供查看的明细 Excel/CSV。</p>
          <Button block type="primary" disabled={excelBusy} data-action="export-ledger" onClick={() => {
            setExcelBusy(true)
            void withAutoUpdateHold(async () => {
              try {
                const snapshot = JSON.parse(await exportBackup()) as LedgerSnapshot
                const data = await exportLedgerWorkbook(snapshot)
                await saveBytesWithNotice(`网格完整台账-${new Date().toISOString().slice(0, 10)}.xlsx`, data, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', { onDelivered: markBackupDelivered })
              } catch (e) { notificationOpen({ message: '导出失败', description: e instanceof Error ? e.message : String(e), type: 'error' }) }
              finally { setExcelBusy(false) }
            })
          }}><IconDownload /> 导出完整台账 Excel</Button>
          <FilePicker id="ledger-file-input" label="从完整 Excel 恢复" format="xlsx" disabled={excelBusy}
            onFile={async file => {
              setExcelPreview(null)
              setExcelBusy(true)
              try {
                const result = await parseLedgerWorkbook(await readFileAsArrayBuffer(file))
                if (!result) throw new Error('这不是完整台账，请到导入页使用普通 Excel/CSV 导入')
                setExcelPreview(result)
              } catch (err) { notificationOpen({ message: '完整台账校验失败（当前数据未动）', description: err instanceof Error ? err.message : String(err), type: 'error' }) }
              finally { setExcelBusy(false) }
            }}>
            <div style={{pointerEvents:'none'}}><Button block tabIndex={-1} disabled={excelBusy}><IconUpload /> {excelBusy ? '处理中…' : '从完整 Excel 恢复（先预览）'}</Button></div>
          </FilePicker>
        </div>
      </Card>
      {excelPreview && <LedgerRestorePreview preview={excelPreview} onClose={() => setExcelPreview(null)} />}
      <Card>
        <div className="sec-head">
          <strong>备份</strong>
          <div className="spacer" />
          <Tag size="small" variant="soft">{records.length} 条记录 · {audits.length} 条审计</Tag>
        </div>
        <div className="stack tight">
          <Button
            block
            type="primary"
            disabled={jsonBusy}
            data-action="export-json"
            onClick={() => {
              setJsonBusy(true)
              void withAutoUpdateHold(async () => {
                try {
                  const json = await exportBackup()
                  const stamp = new Date().toISOString().slice(0, 10)
                  await saveTextWithNotice(`grid-backup-${stamp}.json`, json, 'application/json;charset=utf-8', { onDelivered: markBackupDelivered })
                } catch (e) {
                  notificationOpen({ message: '导出失败', description: e instanceof Error ? e.message : String(e), type: 'error' })
                } finally { setJsonBusy(false) }
              })
            }}
          >
            <IconDownload /> 导出全量 JSON
          </Button>
          <FilePicker id="restore-file-input" label="从 JSON 恢复" format="json" disabled={jsonBusy}
            onFile={async file => {
              setJsonBusy(true)
              try {
                const text = await readFileAsText(file)
                const backup = await backupBeforeRestore({ exportBackup, markBackupDelivered })
                if (!backup) return
                await restoreBackup(text)
                notificationOpen({
                  message: '备份已恢复',
                  description: backup === 'confirmed-without-backup' ? '已按确认覆盖，未保存恢复前快照。' : `恢复前快照${saveDeliveryLabel(backup)}。`,
                  type: 'success',
                })
              } catch (err) {
                notificationOpen({ message: '恢复失败（当前数据未动）', description: err instanceof Error ? err.message : String(err), type: 'error' })
              } finally { setJsonBusy(false) }
            }}>
            <div style={{pointerEvents:'none'}}><Button block tabIndex={-1} disabled={jsonBusy}><IconUpload /> 从 JSON 恢复</Button></div>
          </FilePicker>
          <Button
            block
            danger
            onClick={() => {
              if (!window.confirm('清空本地交易记录与审计？股票配置保留。建议先导出备份。')) return
              void withAutoUpdateHold(resetAll)
                .then(() => notificationOpen({ message: '已清空', type: 'info' }))
                .catch(() => notificationOpen({ message: '清空未完成', description: '当前台账已保留，请重试。', type: 'error' }))
            }}
          >
            清空交易记录
          </Button>
        </div>
        <p className="hint-block" style={{ margin: '10px 0 0' }}>
          当前数据源为{basename}。{usingCloud ? '正在使用同步副本，清空或恢复后须核对云端版本。' : '数据保存在本机 IndexedDB，可能被浏览器清理。'}<b>建议每周导出一次</b>。
          从 JSON 恢复会<b>整库覆盖</b>。恢复前会尝试交付一份当前台账快照；未交付时需要再次确认。
          仅在文件交给浏览器下载或系统分享后记录备份时间。
          上次备份：
          <b>
            {lastBackupAt
              ? `${new Date(lastBackupAt).toLocaleString('zh-CN', { hour12: false })}（${Math.floor((Date.now() - lastBackupAt) / 86400000)} 天前）`
              : '还没备份过'}
          </b>
        </p>
      </Card>

      <Card data-testid="daily-snapshot-card">
        <div className="sec-head">
          <strong>每日快照</strong>
          <div className="spacer" />
          <Tag size="small" variant="soft">
            {dailySnapshots.length} 份 · 约 {(dailySnapshotBytes(dailySnapshots) / 1024).toFixed(1)} KB
          </Tag>
        </div>
        <p className="hint-block" style={{ margin: '4px 0 8px' }}>
          最近 30 份保存在本机。内容没变就跳过，同一天的改动合并保存。定期保存完整快照，其余日期优先只存变化。恢复时自动还原整份台账。
        </p>
        {dailySnapshotError && <p role="alert">快照暂停更新，{dailySnapshotError}。请先导出完整备份。</p>}
        {dailySnapshots.length === 0 ? (
          <p className="hint-block">还没有每日快照。</p>
        ) : (
          <div className="daily-snapshot-list" data-testid="daily-snapshot-list">
            {dailySnapshots.map((s) => (
              <div className="daily-snapshot-row" data-testid="daily-snapshot-row" data-date={s.date} key={s.date}>
                <div className="daily-snapshot-info">
                  <b>{s.date}</b>
                  <span className="hint-block">{s.recordCount} 条记录 · {s.incremental ? '增量' : '完整'} · {(s.bytes / 1024).toFixed(1)} KB</span>
                  <span className="daily-snapshot-change">{describeDailySnapshotChange(s.change)}</span>
                </div>
                <Button
                  data-action="restore-daily-snapshot"
                  onClick={() => {
                    if (!window.confirm(`恢复 ${s.date} 的每日快照？会整库覆盖当前数据，建议先导出备份。`)) return
                    void withAutoUpdateHold(async () => {
                      try {
                        const snapshot = await readDailySnapshot(s.date)
                        const backup = await backupBeforeRestore({ exportBackup, markBackupDelivered })
                        if (!backup) return
                        await restoreBackup(JSON.stringify(snapshot))
                        await reloadDailySnapshots()
                        notificationOpen({ message: '已恢复到每日快照', description: `${s.date} · ${s.recordCount} 条记录`, type: 'success' })
                      } catch (err) {
                        notificationOpen({ message: '恢复每日快照失败', description: err instanceof Error ? err.message : String(err), type: 'error' })
                      }
                    })
                  }}
                >
                  恢复
                </Button>
              </div>
            ))}
          </div>
        )}
      </Card>

    </div>
  )
}
