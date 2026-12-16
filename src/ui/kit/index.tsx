import { useSyncExternalStore } from 'react'
import type { ReactNode } from 'react'
import type {
  BackTopProps, ButtonProps, CalendarProps, CardProps, CollapseProps, DrawerProps, InputProps,
  ModalProps, NotificationConfig, SwitchProps, TagProps,
} from 'animal-island-ui'
import { animalKit } from './animal'
import { useScrollHold } from '../scrollHold'
import type { UiKit, UiSkin } from './types'

export type { UiSkin } from './types'

/**
 * 界面风格注册表（V9.103）：
 * - 默认（'animal'）直接是 animal-island-ui，行为与改动前一致；
 * - 'antd' 的实现单独成 chunk，只在用户切到 antd 风格时才动态 import（不拖累默认首屏）。
 * 组件读取 activeKit 的引用 → useSyncExternalStore 触发重渲染。
 */
let activeKit: UiKit = animalKit
let activeSkin: UiSkin = 'animal'
let wantedSkin: UiSkin = 'animal'
let antdKit: UiKit | null = null
let loading = false
const listeners = new Set<() => void>()

function emit() {
  for (const listener of listeners) listener()
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

function applySkinAttr(skin: UiSkin) {
  if (typeof document !== 'undefined') document.documentElement.dataset.uiSkin = skin
}

/** 切到指定皮肤（可反复调用；antd 实现加载完成后自动生效）。 */
export function setUiKitSkin(skin: UiSkin): void {
  wantedSkin = skin
  if (skin === activeSkin) return
  if (skin === 'animal') {
    activeSkin = 'animal'
    activeKit = animalKit
    applySkinAttr(activeSkin)
    emit()
    return
  }
  if (antdKit) {
    activeSkin = 'antd'
    activeKit = antdKit
    applySkinAttr(activeSkin)
    emit()
    return
  }
  if (loading) return
  loading = true
  void import('./antd')
    .then((m) => {
      antdKit = m.antdKit
      loading = false
      if (wantedSkin === 'antd') {
        activeSkin = 'antd'
        activeKit = antdKit
        applySkinAttr(activeSkin)
        emit()
      }
    })
    .catch(() => {
      loading = false
    })
}

export function useUiKit(): UiKit {
  return useSyncExternalStore(subscribe, () => activeKit)
}

/** 目标皮肤的组件是否已就绪（antd 需等动态 chunk 到位）。 */
export function useUiKitLoaded(skin: UiSkin): boolean {
  return useSyncExternalStore(subscribe, () => activeSkin === skin)
}

export function UiKitProvider({ children }: { children?: ReactNode }) {
  const Provider = useUiKit().Provider
  return <Provider>{children}</Provider>
}

export function Button(props: ButtonProps) {
  const Component = useUiKit().Button
  return <Component {...props} />
}

export function Card(props: CardProps) {
  const Component = useUiKit().Card
  return <Component {...props} />
}

export function Tag(props: TagProps) {
  const Component = useUiKit().Tag
  return <Component {...props} />
}

export function Input(props: InputProps) {
  const Component = useUiKit().Input
  return <Component {...props} />
}

export function Modal(props: ModalProps) {
  const Component = useUiKit().Modal
  useScrollHold(props.open)
  return <Component {...props} />
}

export function Switch(props: SwitchProps) {
  const Component = useUiKit().Switch
  return <Component {...props} />
}

export function Drawer(props: DrawerProps) {
  const Component = useUiKit().Drawer
  useScrollHold(props.open)
  return <Component pushBackground={false} {...props} />
}

export function Collapse(props: CollapseProps) {
  const Component = useUiKit().Collapse
  return <Component {...props} />
}

export function Calendar(props: CalendarProps) {
  const Component = useUiKit().Calendar
  return <Component {...props} />
}

export function BackTop(props: BackTopProps) {
  const Component = useUiKit().BackTop
  return <Component {...props} />
}

/** 通知浮层：走当前皮肤的 notify 实现（antd → notification.open）。 */
export function notificationOpen(config: NotificationConfig): void {
  activeKit.notify(config)
}

if (typeof document !== 'undefined') document.documentElement.dataset.uiSkin = activeSkin
