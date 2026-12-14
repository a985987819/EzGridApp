import type { ReactNode } from 'react'
import {
  BackTop, Button, Calendar, Card, Collapse, Drawer, Input, Modal, Switch, Tag, notificationOpen,
} from 'animal-island-ui'
import type { UiKit } from './types'

/** 动森风格（默认）：直接转发现有 animal-island-ui 组件，行为与改动前完全一致。 */
function Provider({ children }: { children?: ReactNode }) {
  return <>{children}</>
}

export const animalKit: UiKit = {
  Provider,
  Button,
  Card,
  Tag,
  Input,
  Modal,
  Switch,
  Drawer,
  Collapse,
  Calendar,
  BackTop,
  notify: (config) => notificationOpen(config),
}
