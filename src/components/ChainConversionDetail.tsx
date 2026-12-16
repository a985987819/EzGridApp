import type { ChainToBaseTConversion } from '../domain/types'
import { price, qty, signedMoney } from '../ui/format'

export function ChainConversionDetail({ conversion, rowLabel }: {
  conversion: Omit<ChainToBaseTConversion, 'at'>
  rowLabel: (row: number) => string
}) {
  const completedOn = conversion.buySlices.reduce((last, buy) => buy.date > last ? buy.date : last, '')
  return (
    <div className="stack tight" data-testid="chain-conversion-detail">
      <p className="tiny" style={{ margin: 0 }}>
        {qty(conversion.qty)} 股 · {conversion.pairs.length} 笔配对 · 价差 <strong>{signedMoney(conversion.profitCents)}</strong> · 买齐于 {completedOn}
      </p>
      <ul className="stack tight" style={{ margin: 0, paddingInlineStart: 18 }}>
        {conversion.pairs.map((pair, index) => {
          const sale = conversion.sellSlices[pair.sellIdx]
          const buy = conversion.buySlices[pair.buyIdx]
          return (
            <li key={index} className="tiny" data-testid="chain-conversion-pair">
              <div>{sale.date} 卖 {price(sale.priceCents)}（{rowLabel(sale.sourceRow)}） → {buy.date} 买 {price(buy.priceCents)}（{rowLabel(buy.sourceRow)}）</div>
              <div>{qty(pair.qty)} 股 · 价差 {signedMoney(pair.profitCents)} · 恢复待卖价 {price(sale.targetPriceCents)}{sale.targetDerived ? '（按原底仓成本和间隔推导）' : ''}</div>
            </li>
          )
        })}
      </ul>
    </div>
  )
}
