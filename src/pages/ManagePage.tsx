import { lazy, Suspense, useState } from 'react'
import { Card } from '../ui/kit'
import { ManageImport } from './manage/ManageImport'
import { ManageStocks } from './manage/ManageStocks'
import { ManageBackup } from './manage/ManageBackup'
import { ManageSettings } from './manage/ManageSettings'
import { ManageActivity } from './manage/ManageActivity'
import { ManageUpdates } from './manage/ManageUpdates'
import { ManageMoney } from './manage/ManageMoney'
import { IconBook, IconChart, IconChevron, IconDownload, IconGear, IconGrid, IconUpload, IconRefresh } from '../ui/icons'
import { navigateManage, type ManageQuery, type ManageSection, type TradesQuery } from '../ui/nav'

type Entry = { key: ManageSection; label: string; desc: string; Icon: typeof IconGrid }
type Group = { key: string; label: string; desc: string; Icon: typeof IconGrid; entries: Entry[] }

// V9.115：首页只呈现 5 个「功能组」，旧的 8 个直达入口收进「全部功能入口」，
// 深链与既有直达选择器保持不变，降低首页决策负担而不牺牲可发现性。
const GROUPS: Group[] = [
  {
    key: 'portfolio', label: '股票与资金', desc: '股票设置 · 可用资金 · 值博率', Icon: IconChart,
    entries: [
      { key: 'stocks', label: '股票设置', desc: '网格间隔 · 涨跌幅规则 · 启用开关', Icon: IconGrid },
      { key: 'money', label: '规划用钱', desc: '可用资金 · 温度带 · 可买股数 · 值博率', Icon: IconChart },
    ],
  },
  {
    key: 'ledger', label: '成交流水', desc: '真实买卖 · 来源分配 · 凭据核对', Icon: IconChart,
    entries: [
      { key: 'activity', label: '成交流水', desc: '实际买卖 · 来源分配 · 凭据核对', Icon: IconChart },
    ],
  },
  {
    key: 'assets', label: '资产规划', desc: '资产管理 · 基金自选 · 快照对比', Icon: IconChart,
    entries: [
      { key: 'assets', label: '资产规划', desc: '资产管理 · 基金自选 · 快照对比', Icon: IconChart },
    ],
  },
  {
    key: 'data', label: '数据与备份', desc: '导入台账 · 本地备份与恢复', Icon: IconDownload,
    entries: [
      { key: 'import', label: '导入数据', desc: 'Excel / CSV 批量写入本地台账', Icon: IconUpload },
      { key: 'backup', label: '备份', desc: '完整 Excel / JSON 备份与恢复', Icon: IconDownload },
    ],
  },
  {
    key: 'help', label: '使用指南', desc: '按情况找步骤 · 场景核对', Icon: IconBook,
    entries: [
      { key: 'guide', label: '操作指南', desc: '按情况找步骤 · 场景核对 · 完整文档', Icon: IconBook },
    ],
  },
  {
    key: 'app', label: '应用设置', desc: '界面风格 · 系统字体 · 版本更新', Icon: IconGear,
    entries: [
      { key: 'settings', label: '设置', desc: '界面风格 · 系统字体 · 成交价推定', Icon: IconGear },
      { key: 'updates', label: '版本与更新', desc: '当前与线上版本 · 检查 · 强制更新', Icon: IconRefresh },
    ],
  },
]

const ENTRIES = GROUPS.flatMap((g) => g.entries)

export function ManagePage({ goTrades, query }: { goTrades: (q: TradesQuery) => void; query?: ManageQuery }) {
  // A page retry remounts ManagePage and must also retry a rejected guide import.
  const [ManageGuide] = useState(() => lazy(() => import('./manage/ManageGuide')))
  const [AssetPlannerPage] = useState(() => lazy(() => import('../asset-planner/AssetPlanner').then((m) => ({ default: m.AssetPlanner }))))
  const current = ENTRIES.find((s) => s.key === query?.section)
  const currentGroup = GROUPS.find((g) => g.entries.some((s) => s.key === query?.section))

  if (!current) {
    return (
      <div className="stack">
        <div className="page-title">
          <h2>我的</h2>
          <p>本地台账 · 数据只存这台设备</p>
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
        <details className="manage-all" data-testid="manage-all">
          <summary>全部功能入口 <span>{ENTRIES.length} 项</span></summary>
          <div className="manage-menu" data-testid="manage-menu">
            {ENTRIES.map(({ key, label, desc, Icon }) => (
              <button
                key={key}
                type="button"
                className="manage-item"
                data-manage-entry={key}
                onClick={() => navigateManage({ section: key })}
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
        </details>
        <ManageUpdates compact />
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
      ) : current.key === 'money' ? (
        <ManageMoney />
      ) : current.key === 'guide' ? (
        <Suspense fallback={<div className="empty-box" role="status">正在打开操作指南…</div>}>
          <ManageGuide query={query ?? { section: 'guide' }} />
        </Suspense>
      ) : current.key === 'updates' ? (
        <ManageUpdates />
      ) : current.key === 'activity' ? (
        <ManageActivity goTrades={goTrades} />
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
