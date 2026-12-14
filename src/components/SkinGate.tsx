import { useEffect } from 'react'
import type { ReactNode } from 'react'
import { useApp } from '../store/useApp'
import { setUiKitSkin, UiKitProvider, useUiKitLoaded } from '../ui/kit'

/**
 * 界面风格闸门（V9.103）：设置里的 uiSkin 决定用哪套组件。
 * antd 组件是单独 chunk，加载完之前先占位，避免先闪一下动物岛组件。
 */
export function SkinGate({ children }: { children: ReactNode }) {
  const { uiSkin } = useApp()
  const loaded = useUiKitLoaded(uiSkin)
  useEffect(() => {
    setUiKitSkin(uiSkin)
  }, [uiSkin])
  if (!loaded) return <div className="empty-box">正在加载界面风格…</div>
  return <UiKitProvider>{children}</UiKitProvider>
}
