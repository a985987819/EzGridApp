import type * as React from 'react'
import { useEffect } from 'react'
import type { ReactNode } from 'react'
import {
  App as AApp, Button as AButton, Calendar as ACalendar, Card as ACard, Collapse as ACollapse, ConfigProvider,
  Drawer as ADrawer, FloatButton, Input as AInput, Modal as AModal, Switch as ASwitch, Tag as ATag,
  notification as antdNotification,
} from 'antd'
import zhCN from 'antd/locale/zh_CN'
import dayjs from 'dayjs'
import 'dayjs/locale/zh-cn'
import type {
  BackTopProps, ButtonProps, CalendarProps, CardProps, CollapseProps, DrawerProps, InputProps,
  ModalProps, NotificationConfig, SwitchProps, TagProps,
} from 'animal-island-ui'
import type { UiKit } from './types'

/** antd 风格（V9.103）：把动物岛组件的同一份 props 面映射到 antd 5 的组件。 */

dayjs.locale('zh-cn')

type AntdNotification = ReturnType<typeof AApp.useApp>['notification']
let notificationApi: AntdNotification | null = null

/** 在 antd App 上下文里拿 notification 实例，避免静态方法吃不到 ConfigProvider 主题（也会打印 warning）。 */
function NotificationBridge() {
  const { notification } = AApp.useApp()
  useEffect(() => {
    notificationApi = notification
    return () => { notificationApi = null }
  }, [notification])
  return null
}

const THEME = {
  token: {
    colorPrimary: '#1677ff',
    borderRadius: 6,
    fontSize: 14,
    fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, "PingFang SC", "Microsoft YaHei", sans-serif',
  },
}

/** 去掉动物岛专属、antd 不认识的字段（其余 data-/aria-/事件照常透传）。 */
function omitKeys<T extends object, K extends keyof T>(obj: T, keys: K[]): Omit<T, K> {
  const copy = { ...obj }
  for (const key of keys) delete (copy as Partial<T>)[key]
  return copy
}

function Provider({ children }: { children?: ReactNode }) {
  return (
    <ConfigProvider locale={zhCN} theme={THEME}>
      <AApp component={false}>
        <NotificationBridge />
        {children}
      </AApp>
    </ConfigProvider>
  )
}

function Button(props: ButtonProps) {
  const { type, size, danger, ghost, block, loading, disabled, icon, htmlType, children } = props
  const rest = omitKeys(props, ['type', 'size', 'danger', 'ghost', 'block', 'loading', 'disabled', 'icon', 'htmlType', 'children', 'color'])
  return (
    <AButton
      type={type}
      size={size}
      danger={danger}
      ghost={ghost}
      block={block}
      loading={loading}
      disabled={disabled}
      icon={icon}
      htmlType={htmlType}
      {...rest}
    >
      {children}
    </AButton>
  )
}

function Card(props: CardProps) {
  const { children, className, style, hoverable } = props
  const rest = omitKeys(props, ['type', 'color', 'pattern', 'children', 'className', 'style', 'hoverable'])
  return <ACard className={className} style={style} hoverable={hoverable} {...rest}>{children}</ACard>
}

const TAG_COLOR: Record<string, string> = {
  'app-red': 'red',
  'app-green': 'green',
  'app-blue': 'blue',
  'app-teal': 'cyan',
  'app-orange': 'orange',
  'app-yellow': 'gold',
  purple: 'purple',
  'lime-green': 'lime',
  'yellow-green': 'lime',
  brown: 'volcano',
  'warm-peach-pink': 'magenta',
  'app-pink': 'magenta',
  default: 'default',
}

function Tag(props: TagProps) {
  const { children, color, size, className, style, onClick, closable, onClose } = props
  const rest = omitKeys(props, ['variant', 'disabled', 'children', 'color', 'size', 'className', 'style', 'onClick', 'closable', 'onClose'])
  return (
    <ATag
      color={color ? (TAG_COLOR[color] ?? color) : undefined}
      className={className}
      style={size === 'small' ? { fontSize: 12, ...style } : style}
      onClick={onClick}
      closable={closable}
      onClose={onClose}
      {...rest}
    >
      {children}
    </ATag>
  )
}

function Input(props: InputProps) {
  const { onClear, onChange, allowClear } = props
  const rest = omitKeys(props, ['onClear', 'clearAriaLabel', 'shadow', 'onChange', 'allowClear'])
  return (
    <AInput
      allowClear={allowClear}
      onChange={(e) => {
        onChange?.(e)
        if (allowClear && e.target.value === '') onClear?.()
      }}
      {...rest}
    />
  )
}

function Modal(props: ModalProps) {
  const { open, title, width, maskClosable, footer, onClose, onOk, children, className, maskStyle } = props
  const rest = omitKeys(props, ['variant', 'title', 'width', 'maskClosable', 'footer', 'onClose', 'onOk', 'children', 'className', 'maskStyle', 'typeSpeed', 'typewriter', 'open'])
  return (
    <AModal
      open={open}
      title={title}
      width={width}
      maskClosable={maskClosable}
      footer={footer}
      onCancel={onClose}
      onOk={onOk}
      className={className}
      styles={maskStyle ? { mask: maskStyle } : undefined}
      {...rest}
    >
      {children}
    </AModal>
  )
}

function Switch(props: SwitchProps) {
  const { checked, defaultChecked, size, disabled, loading, checkedChildren, unCheckedChildren, onChange, className } = props
  const rest = omitKeys(props, ['checked', 'defaultChecked', 'size', 'disabled', 'loading', 'checkedChildren', 'unCheckedChildren', 'onChange', 'className'])
  return (
    <ASwitch
      checked={checked}
      defaultChecked={defaultChecked}
      size={size === 'default' ? 'default' : size}
      disabled={disabled}
      loading={loading}
      checkedChildren={checkedChildren}
      unCheckedChildren={unCheckedChildren}
      onChange={onChange}
      className={className}
      {...rest}
    />
  )
}

function Drawer(props: DrawerProps) {
  const { open, title, placement, width, height, maskClosable, footer, onClose, children, className, maskStyle } = props
  return (
    <ADrawer
      open={open}
      title={title}
      placement={placement}
      width={width}
      height={height}
      maskClosable={maskClosable}
      footer={footer}
      onClose={onClose}
      className={className}
      styles={maskStyle ? { mask: maskStyle } : undefined}
    >
      {children}
    </ADrawer>
  )
}

function Collapse(props: CollapseProps) {
  const { question, answer, defaultExpanded, className, style } = props
  return (
    <ACollapse
      className={className}
      style={style}
      defaultActiveKey={defaultExpanded ? ['1'] : undefined}
      items={[{ key: '1', label: question, children: answer }]}
    />
  )
}

function Calendar(props: CalendarProps) {
  const { value, defaultValue, panelValue, onChange, onPanelChange, events = [], width, className, style } = props
  const ariaLabel = props['aria-label']
  const valueDay = value ? dayjs(value) : panelValue ? dayjs(panelValue.length === 7 ? `${panelValue}-01` : panelValue) : defaultValue ? dayjs(defaultValue) : undefined
  const byDay = new Map<string, ReactNode[]>()
  for (const event of events) {
    const day = typeof event.start === 'string' ? event.start.slice(0, 10) : event.start.format('YYYY-MM-DD')
    const list = byDay.get(day) ?? []
    list.push(event.title)
    byDay.set(day, list)
  }
  return (
    <div aria-label={ariaLabel} className="antd-calendar-wrap" style={width ? { width } : undefined}>
      <ACalendar
        className={className}
        style={style}
        value={valueDay}
        onChange={(date) => onChange?.(date.format('YYYY-MM-DD'))}
        onPanelChange={(date) => onPanelChange?.(date.format('YYYY-MM'))}
        cellRender={(date, info) => {
          if (info.type !== 'date') return null
          const iso = date.format('YYYY-MM-DD')
          const list = byDay.get(iso)
          if (!list) return <div data-date={iso} />
          return (
            <div data-date={iso} className="antd-cal-day">
              {list.map((title, index) => <div key={index} className="antd-cal-event">{title}</div>)}
            </div>
          )
        }}
      />
    </div>
  )
}

function BackTop(props: BackTopProps) {
  const { visibilityHeight, onClick, className, style } = props
  return (
    <FloatButton.BackTop
      visibilityHeight={visibilityHeight}
      onClick={onClick ? (e) => onClick(e as unknown as React.MouseEvent<HTMLDivElement>) : undefined}
      className={className}
      style={style}
    />
  )
}

function notify(config: NotificationConfig) {
  const target = notificationApi ?? antdNotification
  target.open({
    message: config.message,
    description: config.description,
    type: config.type,
    duration: config.duration,
    key: config.key,
    onClose: config.onClose,
    onClick: config.onClick,
    className: config.className,
    style: config.style,
    // animal-island-ui 的 btn（重试按钮）在 antd 对应 actions 槽位
    actions: config.btn,
  })
}

export const antdKit: UiKit = {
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
  notify,
}
