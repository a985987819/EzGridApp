import { useSyncExternalStore } from 'react'
import { Button, Modal } from './kit'
import { dismissPendingShare, getPendingShare, openSystemShare, subscribePendingShare } from './saveFileShare'

const INSTRUCTIONS = {
  ready: '打开系统分享，选择「存储到文件」。',
  sharing: '请在系统面板选择「存储到文件」。',
  cancelled: '已取消系统分享。可用同一个文件重试，或关闭面板。',
  gesture: '系统分享没有打开。请再点一次「打开系统分享」。',
  failed: '系统没有接收文件。可以重试，或关闭面板。',
  unsupported: '当前主屏应用不支持分享这个文件。可改在 Safari 导出；请先核对 Safari 中是否是同一份本地台账。',
}

export function SaveFilePanel() {
  const task = useSyncExternalStore(subscribePendingShare, getPendingShare)
  const sharing = task?.phase === 'sharing'
  return <Modal open={task !== null} title="保存导出文件" onClose={dismissPendingShare} maskClosable={false}
    width={420} className="save-file-modal" footer={task && <div className="row save-file-actions">
      <Button size="small" disabled={sharing} data-action="close-file-save" onClick={dismissPendingShare}>关闭</Button>
      {task.share && <Button size="small" type="primary" disabled={sharing} data-action="share-file" onClick={openSystemShare}>
        {sharing ? '等待系统分享…' : '打开系统分享'}
      </Button>}
    </div>}>
    {task && <div className="stack tight save-file-content" data-testid="save-file-panel" data-phase={task.phase}>
      <strong>{task.fileName}</strong>
      <p className="tiny muted" role="status">{INSTRUCTIONS[task.phase]}</p>
    </div>}
  </Modal>
}
