import { GRID_MODE_LABEL, isTMode, type SellFirstMode } from '../domain/gridStrategy'

const allModes: SellFirstMode[] = ['repair', 'baseT', 'stepT']
const detachModes: SellFirstMode[] = ['repair', 'stepT']

export function SellModeSwitch({ value, row, busy, linked, hideBaseT, onChange }: {
  value: SellFirstMode
  row?: number
  busy?: boolean
  linked?: boolean
  hideBaseT?: boolean
  onChange: (mode: SellFirstMode) => void
}) {
  const modes = hideBaseT ? detachModes : allModes
  return (
    <div className="sell-mode-row" data-testid={row ? 'sell-mode-row' : 'new-sell-mode'}>
      {!linked && <span className="sell-mode-caption">先卖后买</span>}
      <div className="sell-mode-switch" data-mode={value} role="group" aria-label="先卖后买模式"
        id={row ? 'sell-mode-switch-' + row : undefined} data-testid={row ? 'sell-mode-switch' : undefined} data-options={modes.length}>
        <span className="sell-mode-thumb" aria-hidden="true" />
        {modes.map(mode => {
          const locked = !!row && mode === 'repair' && isTMode(value)
          return (
            <button type="button" key={mode} className="sell-mode-option" data-mode={mode}
              id={row ? 'sell-mode-' + mode.toLowerCase() + '-' + row : undefined}
              aria-pressed={value === mode} disabled={busy || locked} data-locked={locked ? '1' : undefined}
              title={locked ? '已选择做T，不能切回回本链' : undefined} onClick={() => onChange(mode)}>
              {mode === 'repair' ? '回本链' : mode === 'stepT' && linked
                ? value === 'stepT' ? '碎步T解绑' : '解绑转碎步T'
                : GRID_MODE_LABEL[mode]}
            </button>
          )
        })}
      </div>
    </div>
  )
}
