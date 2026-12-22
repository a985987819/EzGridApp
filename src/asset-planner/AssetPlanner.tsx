// ============================================================
// 资产规划入口 — 从「我的」页面的资产规划入口进入
// 页面内部用本地 tab 状态切换（原项目 HashRouter 的等价替换）
// ============================================================

import { useEffect, useState } from 'react'
import { replaceManageRoute } from '../ui/nav'
import { initSync } from './lib/sync'
import { mergeDuplicateCategories } from './lib/dataDocument'
import { migrateLegacyData } from './lib/dataMigration'
import { usePortfolioStore } from './stores/portfolioStore'
import { useSettingsStore } from './stores/settingsStore'
import TabBar, { type AssetTab } from './components/layout/TabBar'
import DashboardPage from './pages/DashboardPage'
import BasePage from './pages/BasePage'
import DCAPage from './pages/DCAPage'
import TrendPage from './pages/TrendPage'
import SettingsPage from './pages/SettingsPage'
import WatchlistPage from './pages/WatchlistPage'
import './index.css'

const ASSET_TABS: readonly AssetTab[] = ['dashboard', 'base', 'dca', 'trend', 'watchlist', 'settings']

function initialAssetTab(): AssetTab {
  const hash = window.location.hash || ''
  const value = new URLSearchParams(hash.split('?')[1] ?? '').get('assetTab')?.trim() as AssetTab | null
  return value && ASSET_TABS.includes(value) ? value : 'dashboard'
}

export function AssetPlanner() {
  const [tab, setTabState] = useState<AssetTab>(initialAssetTab)
  const [migrationError, setMigrationError] = useState(false)
  const setTab = (next: AssetTab) => {
    setTabState(next)
    replaceManageRoute({ section: 'assets', assetTab: next })
  }

  useEffect(() => {
    // 先归并品类脏数据，再迁移旧全局数据到当前身份命名空间，最后启动同步，
    // 避免迁移完成前把空文档推上云端
    let cancelled = false
    let cleanup: (() => void) | null = null
    ;(async () => {
      try {
        mergeDuplicateCategories()
        await migrateLegacyData()
      } catch {
        if (!cancelled) setMigrationError(true)
        return
      }
      if (!cancelled) cleanup = initSync()
    })()
    return () => {
      cancelled = true
      cleanup?.()
    }
  }, [])

  // 多标签页：别的 tab 改了资产规划数据后，本 tab 从 localStorage 重载，
  // 避免用旧 state 再写回覆盖对方。
  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (!e.key || !e.key.startsWith('asset-planner-')) return
      usePortfolioStore.getState().reloadFromStorage()
      useSettingsStore.getState().reloadFromStorage()
    }
    window.addEventListener('storage', onStorage)
    return () => window.removeEventListener('storage', onStorage)
  }, [])

  return (
    <div id="asset-planner-root" className="asset-planner">
      <div className="mx-auto max-w-lg min-h-screen bg-gray-50 px-4 pt-3">
        {migrationError && <p role="alert" className="text-sm text-red-600">
          旧版资产数据未能迁移，原数据已保留，云同步已暂停。请检查网络与存储空间后重新打开资产规划。
        </p>}
        {tab === 'dashboard' && <DashboardPage />}
        {tab === 'base' && <BasePage />}
        {tab === 'dca' && <DCAPage />}
        {tab === 'trend' && <TrendPage />}
        {tab === 'watchlist' && <WatchlistPage />}
        {tab === 'settings' && <SettingsPage onOpenWatchlist={() => setTab('watchlist')} />}
        <div className="pt-4 pb-4">
          <TabBar tab={tab} onChange={setTab} />
        </div>
      </div>
    </div>
  )
}
