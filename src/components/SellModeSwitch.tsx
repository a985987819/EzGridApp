import { GRID_MODE_LABEL, isTMode, type SellFirstMode } from '../domain/gridStrategy'

const modes: SellFirstMode[] = ['repair', 'baseT', 'stepT']

export function SellModeSwitch({ value, row, busy, onChange }: {
  value: SellFirstMode
  row?: number
  busy?: boolean
  onChange: (mode: SellFirstMode) => void
}) {
  return (
    <div className="sell-mode-row" data-testid={row ? 'sell-mode-row' : 'new-sell-mode'}>
      <span className="sell-mode-caption">先卖后买</span>
      <div className="sell-mode-switch" data-mode={value} role="group" aria-label="先卖后买模式"
        id={row ? 'sell-mode-switch-' + row : undefined} data-testid={row ? 'sell-mode-switch' : undefined}>
        <span className="sell-mode-thumb" aria-hidden="true" />
        {modes.map(mode => {
          const locked = !!row && mode === 'repair' && isTMode(value)
          return (
            <button type="button" key={mode} className="sell-mode-option" data-mode={mode}
              id={row ? 'sell-mode-' + mode.toLowerCase() + '-' + row : undefined}
              aria-pressed={value === mode} disabled={busy || locked} data-locked={locked ? '1' : undefined}
              title={locked ? '已选择做T，不能切回回本链' : undefined} onClick={() => onChange(mode)}>
              {mode === 'repair' ? '回本链' : GRID_MODE_LABEL[mode]}
            </button>
          )
        })}
      </div>
    </div>
  )
}
