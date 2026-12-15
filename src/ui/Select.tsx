import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react'
import { createPortal } from 'react-dom'

/**
 * 页内下拉选择器。
 *
 * 组件库的 Select 把面板横向浮在触发框右侧（空间不够翻到左侧），手机上一整行宽时
 * 两边都会出屏。这里改成：面板在触发框正下方展开，左右夹进视口，下方空间不够
 * 向上翻转，面板自己滚。面板通过 portal 挂到 body 并用 fixed 定位，避免在弹窗的
 * overflow:hidden / clip-path 容器内被裁掉；同时保留原来的 DOM 选择器入口。
 */

export interface SelectOption {
  key: string
  label: string
}

export interface SelectProps {
  options: SelectOption[]
  value: string
  onChange: (key: string) => void
  placeholder?: string
  disabled?: boolean
  /** 嵌在标题/图例条里的小尺寸 */
  mini?: boolean
  className?: string
  /** 自定义触发框内容（挂单页收起摘要条整行就是触发器）；给了就不再画默认文案和箭头 */
  triggerContent?: ReactNode
  /** 触发框附加类名 */
  triggerClassName?: string
  /** 触发框上的 data-testid（挂单页收起摘要条要能被 e2e 点到） */
  triggerTestId?: string
  'aria-label'?: string
}

/** 面板与触发框的间距 */
const GAP = 6
/** 面板与视口边缘的最小留白 */
const EDGE = 8
/** 面板最多占屏高比例 */
const MAX_VH = 0.5
/** 下方不足这个高度就考虑向上翻转 */
const MIN_BELOW = 220
type Position = { top: number; left: number; maxHeight: number; width: number; up: boolean }

export function Select({
  options,
  value,
  onChange,
  placeholder = '请选择',
  disabled = false,
  mini = false,
  className,
  triggerContent,
  triggerClassName,
  triggerTestId,
  'aria-label': ariaLabel,
}: SelectProps) {
  const [open, setOpen] = useState(false)
  const [pos, setPos] = useState<Position | null>(null)
  const [active, setActive] = useState(0)
  const wrapRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)

  const selectedIndex = options.findIndex((o) => o.key === value)
  const selected = selectedIndex < 0 ? undefined : options[selectedIndex]

  // 展开时量一次：朝上还是朝下、可用高度、左右位置；滚动/缩放时重新量。
  const measure = useCallback(() => {
    const t = triggerRef.current
    const p = panelRef.current
    if (!t || !p) return
    const r = t.getBoundingClientRect()
    const vw = window.innerWidth
    const vh = window.innerHeight
    const below = vh - r.bottom - GAP - EDGE
    const above = r.top - GAP - EDGE
    const need = p.scrollHeight
    const useUp = below < Math.min(need, MIN_BELOW) && above > below
    const maxHeight = Math.round(Math.max(96, Math.min(useUp ? above : below, vh * MAX_VH)))
    const top = useUp
      ? Math.max(EDGE, r.top - maxHeight - GAP)
      : Math.min(vh - EDGE - maxHeight, r.bottom + GAP)
    const pw = p.offsetWidth
    let left = r.left
    if (left + pw > vw - EDGE) left = vw - EDGE - pw
    if (left < EDGE) left = EDGE
    setPos({ top: Math.round(top), left: Math.round(left), maxHeight, width: Math.round(r.width), up: useUp })
  }, [])

  useLayoutEffect(() => {
    if (!open) return
    measure()
  }, [open, options.length, selectedIndex, measure])

  useEffect(() => {
    if (!open) return
    const remeasure = () => measure()
    window.addEventListener('scroll', remeasure, true)
    window.addEventListener('resize', remeasure)
    return () => {
      window.removeEventListener('scroll', remeasure, true)
      window.removeEventListener('resize', remeasure)
    }
  }, [open, measure])

  useEffect(() => {
    if (!open) {
      setPos(null)
      return
    }
    setActive(Math.max(0, selectedIndex))
  }, [open, options.length, selectedIndex])

  useEffect(() => {
    if (!open) return
    const onDown = (e: PointerEvent) => {
      const target = e.target as Node
      if (!wrapRef.current?.contains(target) && !panelRef.current?.contains(target)) setOpen(false)
    }
    document.addEventListener('pointerdown', onDown)
    return () => document.removeEventListener('pointerdown', onDown)
  }, [open])

  // 高亮项滚进可视区（键盘操作）
  useEffect(() => {
    if (!open) return
    const el = panelRef.current?.children[active] as HTMLElement | undefined
    el?.scrollIntoView({ block: 'nearest' })
  }, [open, active])

  function close(focus = false) {
    setOpen(false)
    if (focus) triggerRef.current?.focus()
  }

  function pick(key: string) {
    onChange(key)
    close(true)
  }

  function move(delta: number) {
    if (options.length === 0) return
    setActive((i) => (i + delta + options.length) % options.length)
  }

  function onKeyDown(e: ReactKeyboardEvent) {
    if (disabled) return
    if (!open) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'Enter' || e.key === ' ') {
        e.preventDefault()
        setOpen(true)
      } else if (e.key === 'Escape') {
        close()
      }
      return
    }
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      move(1)
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      move(-1)
    } else if (e.key === 'Home') {
      e.preventDefault()
      setActive(0)
    } else if (e.key === 'End') {
      e.preventDefault()
      setActive(Math.max(0, options.length - 1))
    } else if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault()
      const opt = options[active]
      if (opt) pick(opt.key)
    } else if (e.key === 'Escape') {
      e.preventDefault()
      close(true)
    } else if (e.key === 'Tab') {
      close()
    }
  }

  // 本组件常被放进 <label>（如「新增一笔」弹窗的股票选择）。点击 trigger/选项会冒泡到
  // label 触发它的隐式激活（再向内部控件补发一次 click），在移动端表现为「关闭后又自己
  // 打开」。根节点统一 preventDefault 取消该默认激活；自身 onClick 已先执行，不受影响。
  return (
    <div
      ref={wrapRef}
      className={['app-select', mini ? 'mini' : '', open ? 'open' : '', disabled ? 'disabled' : '', className ?? '']
        .filter(Boolean)
        .join(' ')}
      onKeyDown={onKeyDown}
      onClick={(e) => e.preventDefault()}
    >
      <button
        ref={triggerRef}
        type="button"
        className={['app-select-trigger', triggerClassName ?? ''].filter(Boolean).join(' ')}
        role="combobox"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={ariaLabel}
        data-testid={triggerTestId}
        disabled={disabled}
        onClick={() => !disabled && setOpen((v) => !v)}
      >
        {triggerContent ?? (
          <>
            {selected ? (
              <span className="app-select-val">{selected.label}</span>
            ) : (
              <span className="app-select-ph">{placeholder}</span>
            )}
            <svg className="app-select-arrow" width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true">
              <path d="M3 4.5L6 7.5L9 4.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </>
        )}
      </button>

      {open && createPortal(
        <div
          ref={panelRef}
          className={`app-select-panel${pos?.up ? ' up' : ''}`}
          role="listbox"
          aria-label={ariaLabel}
          style={{
            position: 'fixed',
            top: pos?.top ?? 0,
            bottom: 'auto',
            left: pos?.left ?? 0,
            minWidth: pos?.width,
            zIndex: 1100,
            maxHeight: pos?.maxHeight,
            visibility: pos ? undefined : 'hidden',
          }}
        >
          {options.length === 0 ? (
            <div className="app-select-empty" role="option" aria-disabled="true" aria-selected="false">
              暂无选项
            </div>
          ) : (
            options.map((o, i) => (
              <button
                type="button"
                key={o.key}
                role="option"
                aria-selected={o.key === value}
                className={`app-select-option${i === active ? ' active' : ''}${o.key === value ? ' selected' : ''}`}
                onPointerEnter={() => setActive(i)}
                onClick={() => pick(o.key)}
              >
                <span className="app-select-dot" aria-hidden="true" />
                <span className="app-select-label">{o.label}</span>
              </button>
            ))
          )}
        </div>
      , document.body)}
    </div>
  )
}
