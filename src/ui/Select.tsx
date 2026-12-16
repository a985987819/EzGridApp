import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react'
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
  const [active, setActive] = useState(0)
  const wrapRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)

  const selectedIndex = options.findIndex((o) => o.key === value)
  const selected = selectedIndex < 0 ? undefined : options[selectedIndex]

  useLayoutEffect(() => {
    const trigger = triggerRef.current
    const panel = panelRef.current
    if (!open || !trigger || !panel) return
    let frame = 0
    let previous = ''
    const update = () => {
      const rect = trigger.getBoundingClientRect()
      const viewport = window.visualViewport
      const x = viewport?.offsetLeft ?? 0
      const y = viewport?.offsetTop ?? 0
      const width = Math.min(viewport?.width ?? Infinity, document.documentElement.clientWidth)
      const height = viewport?.height ?? window.innerHeight
      if (trigger.closest('[inert]') || rect.bottom <= y || rect.top >= y + height) {
        setOpen(false)
        return
      }

      // 宽度先受可视区域约束，再用实际面板尺寸贴边，避免用上一次的宽度计算左边距。
      const geometry = [rect.left, rect.top, rect.width, rect.height, x, y, width, height, panel.offsetWidth, panel.scrollHeight].join('|')
      if (geometry !== previous) {
        previous = geometry
        const maxWidth = Math.max(0, width - EDGE * 2)
        panel.style.minWidth = `${Math.min(rect.width, maxWidth)}px`
        panel.style.maxWidth = `${maxWidth}px`
        const above = rect.top - y - GAP - EDGE
        const below = y + height - rect.bottom - GAP - EDGE
        const needed = Math.min(panel.scrollHeight, height * MAX_VH)
        const up = below < needed && above > below
        panel.style.maxHeight = `${Math.max(0, Math.min(up ? above : below, height * MAX_VH))}px`
        panel.classList.toggle('up', up)
        panel.style.top = `${up ? rect.top - GAP - panel.offsetHeight : rect.bottom + GAP}px`
        panel.style.left = `${Math.max(x + EDGE, Math.min(rect.left, x + width - EDGE - panel.offsetWidth))}px`
        panel.style.visibility = 'visible'
      }
      // 吸顶摘要和抽屉动画可以只移动触发器，不改变尺寸，也不触发滚动事件。
      frame = requestAnimationFrame(update)
    }
    update()
    return () => cancelAnimationFrame(frame)
  }, [open])

  useEffect(() => {
    if (!open) return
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
    const panel = panelRef.current
    const el = panel?.children[active] as HTMLElement | undefined
    if (!panel || !el) return
    const start = el.offsetTop
    const end = start + el.offsetHeight
    if (start < panel.scrollTop) panel.scrollTop = start
    else if (end > panel.scrollTop + panel.clientHeight) panel.scrollTop = end - panel.clientHeight
  }, [open, active])

  function close(focus = false) {
    setOpen(false)
    if (focus) triggerRef.current?.focus({ preventScroll: true })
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
      e.stopPropagation()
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
          className={mini ? 'app-select-panel mini' : 'app-select-panel'}
          role="listbox"
          aria-label={ariaLabel}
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
