import { useRef, type ReactNode } from 'react'
import { openFilePicker } from './pickFile'
import { withAutoUpdateHold } from './appUpdateSafety'

const xlsx = '.xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/octet-stream'
const formats = {
  json: '.json,application/json,text/json,text/plain,application/octet-stream',
  xlsx,
  ledger: xlsx + ',.xls,.csv,application/vnd.ms-excel,text/csv',
}

/** 让触摸直接命中原生文件控件。只有点击落在外层时才在手势内补调选择器。 */
export function FilePicker({ id, label, format, disabled, onFile, children, className, testId, drop }: {
  id: string
  label: string
  format: keyof typeof formats
  disabled?: boolean
  onFile: (file: File) => void | Promise<void>
  children: ReactNode
  className?: string
  testId?: string
  drop?: boolean
}) {
  const ref = useRef<HTMLInputElement>(null)
  const processFile = (file: File) => withAutoUpdateHold(() => onFile(file))
  return <label htmlFor={id} className={`file-picker ${className ?? 'file-picker-block'}`} data-testid={testId}
    style={{ position: 'relative', cursor: disabled ? 'default' : 'pointer' }}
    onDragOver={drop ? e => e.preventDefault() : undefined}
    onDrop={drop ? e => {
      e.preventDefault()
      const file = e.dataTransfer.files[0]
      if (file && !disabled) void processFile(file)
    } : undefined}
    onClick={e => {
      if (e.target === ref.current) return
      e.preventDefault()
      if (!disabled) openFilePicker(ref.current)
    }}>
    <input id={id} ref={ref} aria-label={label} type="file" disabled={disabled} accept={formats[format]}
      style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', opacity: 0.01,
        zIndex: 1, cursor: 'inherit', margin: 0, padding: 0, pointerEvents: disabled ? 'none' : 'auto' }}
      onChange={e => {
        const control = e.currentTarget
        const file = control.files?.[0]
        if (!file || disabled) return
        // 读取结束再重置，避免文件提供器提前释放句柄，并允许连续选择同一文件。
        void processFile(file).finally(() => { control.value = '' })
      }} />
    {children}
  </label>
}
