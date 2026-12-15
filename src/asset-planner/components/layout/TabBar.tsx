// ============================================================
// 资产规划 TabBar 导航 — 5 标签移动端友好（嵌入 EzGridApp 内使用）
// ============================================================

import { LayoutDashboard, PiggyBank, TrendingUp, LineChart, Settings, Star } from 'lucide-react'

export type AssetTab = 'dashboard' | 'base' | 'dca' | 'trend' | 'watchlist' | 'settings'

const tabs: { key: AssetTab; label: string; icon: typeof LayoutDashboard }[] = [
  { key: 'dashboard', label: '总览', icon: LayoutDashboard },
  { key: 'base', label: '底仓', icon: PiggyBank },
  { key: 'dca', label: '定投', icon: TrendingUp },
  { key: 'trend', label: '趋势', icon: LineChart },
  { key: 'watchlist', label: '自选', icon: Star },
  { key: 'settings', label: '设置', icon: Settings },
]

export default function TabBar({ tab, onChange }: { tab: AssetTab; onChange: (tab: AssetTab) => void }) {
  return (
    <nav
      className="asset-tabbar grid grid-cols-6 gap-1 rounded-xl border border-gray-200 bg-white p-1"
      aria-label="资产规划导航"
      role="tablist"
    >
      {tabs.map(({ key, label, icon: Icon }) => {
        const active = tab === key
        return (
          <button
            key={key}
            type="button"
            role="tab"
            aria-selected={active}
            onClick={() => onChange(key)}
            className={`flex flex-col items-center gap-0.5 rounded-lg px-1 py-1.5 text-xs transition-colors ${
              active ? 'bg-blue-50 font-medium text-blue-600' : 'text-gray-400 hover:text-gray-600'
            }`}
          >
            <Icon size={18} />
            <span className="text-[10px]">{label}</span>
          </button>
        )
      })}
    </nav>
  )
}
