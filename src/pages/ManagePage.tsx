import { lazy, Suspense, useState } from 'react'
import { Card } from '../ui/kit'
import { ManageImport } from './manage/ManageImport'
import { ManageStocks } from './manage/ManageStocks'
import { ManageBackup } from './manage/ManageBackup'
import { usingCloud } from '../store/sync/replica'
import { ManageSettings } from './manage/ManageSettings'
import { ManageUpdates } from './manage/ManageUpdates'
import { ManageMoney } from './manage/ManageMoney'
import { IconBook, IconChart, IconChevron, IconDownload, IconGear } from '../ui/icons'
import { navigateManage, type ManageQuery, type ManageSection, type TradesQuery } from '../ui/nav'

type Entry = { key: ManageSection; label: string }
type Group = { key: string; label: string; desc: string; Icon: typeof IconChart; entries: [Entry, ...Entry[]] }

const GROUPS: Group[] = [
  {
    key: 'portfolio', label: '股票与资金', desc: '股票设置 · 可用资金 · 值博率', Icon: IconChart,
    entries: [{ key: 'stocks', label: '股票设置' }, { key: 'money', label: '规划用钱' }],
  },
  {
    key: 'assets', label: '资产规划', desc: '资产管理 · 基金自选 · 快照对比', Icon: IconChart,
    entries: [{ key: 'assets', label: '资产规划' }],
  },
  {
    key: 'data', label: '数据与备份', desc: '导入数据 · 本地备份 · 云同步', Icon: IconDownload,
    entries: [{ key: 'import', label: '导入数据' }, { key: 'backup', label: '备份' }, { key: 'sync', label: '云同步' }],
  },
  {
    key: 'help', label: '使用指南', desc: '操作指南 · 完整文档 · 项目更新说明', Icon: IconBook,
    entries: [{ key: 'guide', label: '操作指南' }],
  },
  {
    key: 'app', label: '应用设置', desc: '界面风格 · 系统字体 · 版本更新', Icon: IconGear,
    entries: [{ key: 'settings', label: '设置' }, { key: 'updates', label: '版本与更新' }],
  },
]

const ENTRIES = GROUPS.flatMap((g) => g.entries)

export function ManagePage({ goTrades, query }: { goTrades: (q: TradesQuery) => void; query?: ManageQuery }) {
  // A page retry remounts ManagePage and must also retry a rejected guide import.
  const [ManageGuide] = useState(() => lazy(() => import('./manage/ManageGuide')))
  const [ManageSync] = useState(() => lazy(() => import('./manage/ManageSync')))
  const [AssetPlannerPage] = useState(() => lazy(() => import('../asset-planner/AssetPlanner').then((m) => ({ default: m.AssetPlanner }))))
  const current = ENTRIES.find((s) => s.key === query?.section)
  const currentGroup = GROUPS.find((g) => g.entries.some((s) => s.key === query?.section))

  if (!current) {
    return (
      <div className="stack">
        <div className="page-title">
          <h2>我的</h2>
          <p>{usingCloud ? '同步台账 · 在云同步中核对版本' : '本地台账 · 数据只存这台设备'}</p>
        </div>
        <Card>
          <div className="manage-groups" data-testid="manage-groups">
            {GROUPS.map(({ key, label, desc, Icon, entries }) => (
              <button
                key={key}
                type="button"
                className="manage-group"
                data-manage-group={key}
                onClick={() => navigateManage({ section: entries[0].key })}
              >
                <span className="manage-ico"><Icon /></span>
                <span className="manage-main">
                  <span className="manage-label">{label}</span>
                  <span className="manage-desc">{desc}</span>
                </span>
                <IconChevron width={16} height={16} className="manage-arrow" />
              </button>
            ))}
          </div>
        </Card>
      </div>
    )
  }

  return (
    <div className="stack">
      <div className="manage-bar">
        <button
          type="button"
          className="manage-back"
          data-testid="manage-back"
          onClick={() => navigateManage()}
        >
          <IconChevron width={14} height={14} style={{ transform: 'rotate(180deg)' }} />
          我的
        </button>
        <strong>{current.label}</strong>
      </div>
      {currentGroup && currentGroup.entries.length > 1 && (
        <div className="manage-subtabs" data-testid="manage-subtabs">
          {currentGroup.entries.map((entry) => (
            <button
              key={entry.key}
              type="button"
              data-manage-entry={entry.key}
              className={`manage-subtab${entry.key === current.key ? ' on' : ''}`}
              aria-current={entry.key === current.key ? 'page' : undefined}
              onClick={() => navigateManage({ section: entry.key })}
            >
              {entry.label}
            </button>
          ))}
        </div>
      )}
      {current.key === 'assets' ? (
        <Suspense fallback={<div className="empty-box" role="status">正在打开资产规划…</div>}>
          <AssetPlannerPage />
        </Suspense>
      ) : current.key === 'sync' ? (
        <Suspense fallback={<div className="empty-box" role="status">正在打开云同步…</div>}>
          <ManageSync />
        </Suspense>
      ) : current.key === 'money' ? (
        <ManageMoney />
      ) : current.key === 'guide' ? (
        <Suspense fallback={<div className="empty-box" role="status">正在打开操作指南…</div>}>
          <ManageGuide query={query ?? { section: 'guide' }} />
        </Suspense>
      ) : current.key === 'updates' ? (
        <ManageUpdates />
      ) : current.key === 'stocks' ? (
        <ManageStocks />
      ) : current.key === 'settings' ? (
        <ManageSettings />
      ) : current.key === 'import' ? (
        <ManageImport goTrades={goTrades} />
      ) : (
        <ManageBackup />
      )}
    </div>
  )
}
