import { useEffect } from 'react'
import { Button, Card } from '../../ui/kit'
import { CURRENT_RELEASE, checkLatestVersion, updateToLatest, useAppUpdate } from '../../ui/appUpdate'
import { releaseLabel } from '../../ui/release'

const RESULTS = {
  updated: '更新成功，已核对当前运行版本。',
  refreshed: '刷新完成，运行版本已校验。',
  mismatch: '刷新后仍未切换到目标版本，稍后会自动重试，也可手动更新。',
}

export function ManageUpdates() {
  const update = useAppUpdate()
  const busy = update.phase === 'checking' || update.phase === 'updating'
  const development = update.phase === 'development'
  const available = update.verified && !!update.latest && update.latest.buildId !== CURRENT_RELEASE.buildId
  // 新的检查失败优先显示，不清掉刷新回执（再次成功检查后仍可核对）。
  const result = update.phase === 'current' || (update.phase === 'available' && update.result === 'mismatch') ? update.result : null
  const status = development ? '本地开发版，不能检查线上版本。'
    : result ? RESULTS[result]
      : update.message || '联网检查后才能确认是否最新。'
  useEffect(() => {
    if (!import.meta.env.DEV) void checkLatestVersion()
  }, [])
  return <Card>
    <div className="release-panel" data-testid="app-updates" data-build-id={CURRENT_RELEASE.buildId} data-phase={update.phase}>
      <div className="release-compare">
        <div><span className="release-label">当前运行版本</span><strong data-testid="current-version" title={releaseLabel(CURRENT_RELEASE)}><span>{CURRENT_RELEASE.version}</span><code>{CURRENT_RELEASE.buildId.slice(0, 8)}</code></strong></div>
        <div><span className="release-label">{!update.verified && update.latest ? '上次查到的版本' : '线上版本'}</span><strong data-testid="latest-version" title={update.latest ? releaseLabel(update.latest) : undefined}>{update.latest ? <><span>{update.latest.version}</span><code>{update.latest.buildId.slice(0, 8)}</code></> : '未确认'}</strong></div>
      </div>
      <p className={`release-message${result === 'mismatch' || update.phase === 'error' ? ' is-error' : ''}`} data-testid={result ? 'update-result' : undefined} role="status">{status}</p>
      <div className="release-actions">
        <Button disabled={busy || development} onClick={() => void checkLatestVersion()} data-action="check-version">{update.phase === 'checking' ? '检查中…' : '检查最新版本'}</Button>
        <Button type="primary" data-emphasis="true" disabled={busy || development} onClick={() => void updateToLatest(true)} data-action="apply-update">{update.phase === 'updating' ? '准备中…' : available ? '更新并刷新' : '刷新并校验'}</Button>
      </div>
      {!development && <p className="tiny muted">空闲时自动更新，手动刷新前请先保存。</p>}
    </div>
  </Card>
}
