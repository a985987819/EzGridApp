import type { ComponentType, ReactNode } from 'react'
import type {
  BackTopProps, ButtonProps, CalendarProps, CardProps, CollapseProps, DrawerProps, InputProps,
  ModalProps, NotificationConfig, SwitchProps, TagProps,
} from 'animal-island-ui'

/**
 * 界面风格（V9.103）：'animal' = 现有的动森风格（animal-island-ui），'antd' = antd 组件版本。
 * 只影响「组件长什么样」，不改任何业务口径。
 */
export type UiSkin = 'animal' | 'antd'

/** 两套实现（animal / antd）必须共同满足的组件表，props 沿用动物岛组件的签名。 */
export type UiKit = {
  Provider: ComponentType<{ children?: ReactNode }>
  Button: ComponentType<ButtonProps>
  Card: ComponentType<CardProps>
  Tag: ComponentType<TagProps>
  Input: ComponentType<InputProps>
  Modal: ComponentType<ModalProps>
  Switch: ComponentType<SwitchProps>
  Drawer: ComponentType<DrawerProps>
  Collapse: ComponentType<CollapseProps>
  Calendar: ComponentType<CalendarProps>
  BackTop: ComponentType<BackTopProps>
  notify: (config: NotificationConfig) => void
}
