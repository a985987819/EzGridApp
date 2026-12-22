import { Tag } from '../ui/kit'
import type { CheckResult } from '../domain/types'
import { CheckList } from './CheckGrid'

function failedChecks(checks: readonly CheckResult[]): CheckResult[] {
  return checks.filter((check) => !check.ok)
}

export function LedgerHealthSummary({ checks }: { checks: readonly CheckResult[] }) {
  const failed = failedChecks(checks)
  const visibleChecks = failed.length > 0 ? failed : [...checks]
  return (
    <details
      className={`ledger-health${failed.length > 0 ? ' is-failed' : ''}`}
      data-testid="ledger-health-summary"
      open={failed.length > 0 ? true : undefined}
    >
      <summary>
        <Tag size="small" variant="soft" color={failed.length > 0 ? 'app-red' : 'app-green'}>
          账本核对：{failed.length > 0 ? `${failed.length} 项不一致` : `${checks.length} 项通过`}
        </Tag>
        <span>{failed.length > 0 ? '查看不一致项' : '查看核对项目'}</span>
      </summary>
      <div className="ledger-health-body">
        {failed.length > 0 && (
          <p className="ledger-health-warning">先核对下列异常，再继续导入、恢复或修改台账。</p>
        )}
        <CheckList checks={visibleChecks} />
      </div>
    </details>
  )
}

export function LedgerHealthAlert({ checks }: { checks: readonly CheckResult[] }) {
  const failed = failedChecks(checks)
  if (failed.length === 0) return null
  return (
    <aside className="ledger-health-alert" role="alert" data-testid="ledger-health-alert">
      <strong>账本核对发现 {failed.length} 项不一致</strong>
      <p>先核对异常来源，再继续导入、恢复或修改台账。</p>
      <details>
        <summary>查看异常</summary>
        <CheckList checks={failed} />
      </details>
    </aside>
  )
}
