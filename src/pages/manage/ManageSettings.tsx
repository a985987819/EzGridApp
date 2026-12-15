import { Button, Card, Switch } from '../../ui/kit'
import { useApp } from '../../store/useApp'

/** V9.111：应用级设置，V9.103 起散在「备份」页的开关迁到独立「设置」入口。 */
export function ManageSettings() {
  const { deriveSellPrice, setDeriveSellPrice, systemFont, setSystemFont, uiSkin, setUiSkin } = useApp()

  return (
    <div className="stack" data-testid="manage-settings">
      <Card>
        <div className="row">
          <div style={{ flex: 1 }}>
            <strong style={{ fontSize: 14 }}>已成交行的成交价推定</strong>
            <p className="hint-block" style={{ margin: '4px 0 0' }}>
              关闭时，缺实际售价的已成交记录显示「待补价格」。开启后，按买入价＋股票间隔推定。
              推定价用于核算参考，请优先补录实际成交价。
            </p>
          </div>
          <Switch checked={deriveSellPrice} onChange={setDeriveSellPrice} aria-label="成交价推定" />
        </div>
      </Card>

      <Card>
        <div className="row">
          <div style={{ flex: 1 }}>
            <strong style={{ fontSize: 14 }}>使用系统字体</strong>
            <p className="hint-block" style={{ margin: '4px 0 0' }}>
              应用使用按界面和指南用字裁剪的中文字体。打开后改用本机系统字体，文字风格随设备变化。
              离线资源仍会缓存应用字体，此开关用于选择阅读效果。
            </p>
          </div>
          <Switch checked={systemFont} onChange={(v) => void setSystemFont(v)} aria-label="使用系统字体" />
        </div>
      </Card>

      <Card data-testid="skin-settings">
        <strong style={{ fontSize: 14 }}>界面风格</strong>
        <p className="hint-block" style={{ margin: '4px 0 8px' }}>
          默认沿用现有的动森风格（animal-island-ui）。切到 antd 风格后，按钮、卡片、弹窗、日历等组件改用 antd 组件版本；业务口径、数据与备份结构都不变。
        </p>
        <div className="skin-options" role="radiogroup" aria-label="界面风格">
          <Button
            role="radio"
            aria-checked={uiSkin === 'animal'}
            type={uiSkin === 'animal' ? 'primary' : 'default'}
            data-testid="skin-animal"
            onClick={() => void setUiSkin('animal')}
          >
            动森风格
          </Button>
          <Button
            role="radio"
            aria-checked={uiSkin === 'antd'}
            type={uiSkin === 'antd' ? 'primary' : 'default'}
            data-testid="skin-antd"
            onClick={() => void setUiSkin('antd')}
          >
            antd 风格
          </Button>
        </div>
      </Card>
    </div>
  )
}
