import type { GroupPool } from '../domain/types'
import type { SellLevelProfit } from '../domain/sellLevelProfit'
import { money, price, qty, signedMoney, tone } from '../ui/format'

/**
 * 明细与挂单共用ledger.groups的同一份可奖励累计，不再另算一遍成交。
 *
 * V9.104（用户口径）：抽屉里改成「右上角按卖出价累计 + 下方逐笔明细」。
 * `detail` 由 `buildSellLevelProfit` 按**同股同卖出价**汇总真实卖出，
 * 逐笔给「买入价 × 数量 + 该笔盈利」；`group` 仍是**买入成本价**价位的
 * 奖励额度池，只用于下面那行「已买奖励占用 / 剩余可用」，两者互不替代。
 */
export function LevelProfit({ priceCents, group, detail }: {
  priceCents: number
  group?: GroupPool
  detail?: SellLevelProfit | null
}) {
  const gross = group?.grossProfitCents ?? 0
  const used = group?.usedProfitCents ?? 0
  const balance = gross - used
  const available = Number.isSafeInteger(balance) ? Math.max(0, balance) : 0
  const rewardQty = Math.floor(available / (priceCents * 100)) * 100
  // 有卖出价明细时，右上角按卖出价累计；没有可算的笔（先卖后买待回补等）才回退到组池口径。
  const items = detail?.items ?? []
  const hasDetail = items.length > 0
  const headCents = hasDetail ? detail!.totalCents : gross
  const headPrice = hasDetail ? detail!.sellPriceCents : priceCents
  return <div className="level-profit" data-testid="level-profit" data-level-price={priceCents} data-gross={gross}
    data-used={used} data-available={available} data-reward-qty={rewardQty}
    data-sell-price={hasDetail ? detail!.sellPriceCents : undefined} data-sell-gross={hasDetail ? detail!.totalCents : undefined}
    data-sell-count={hasDetail ? items.length : undefined}>
    <div>
      <span>当前价位累计盈利 <small>{hasDetail ? `· 卖出价 ${price(headPrice)} 元 · ${items.length} 笔` : `· 买入成本价 ${price(headPrice)} 元`}</small></span>
      <b className={`num ${tone(headCents)}`}>{signedMoney(headCents)}</b>
    </div>
    {hasDetail && (
      <ul className="level-profit-items" data-testid="level-profit-items">
        {items.map((item) => (
          <li key={item.sellId} data-sell-id={item.sellId} data-row={item.sourceRow}>
            <span className="lp-buy">买入 {price(item.buyPriceCents)} × {qty(item.qty)}</span>
            <span className={`lp-profit num ${tone(item.profitCents)}`}>{signedMoney(item.profitCents)}</span>
            <span className="lp-date">{item.soldAt ?? '待补日期'}</span>
          </li>
        ))}
      </ul>
    )}
    {hasDetail && (detail!.pendingCount ?? 0) > 0 && (
      <p className="level-profit-locked">另有 {detail!.pendingCount} 笔还没算出卖价差（先卖后买待回补等），未计入合计。</p>
    )}
    <p>已买奖励占用 {money(used)} · 剩余可用 {money(available)}{rewardQty > 0 ? ` · 可再买 ${qty(rewardQty)} 股` : ' · 暂不足一手'}</p>
    {(group?.chainLockedCents ?? 0) > 0 && <p className="level-profit-locked">回本占用未计入 {money(group!.chainLockedCents!)}</p>}
    {(group?.chainReleasedCents ?? 0) > 0 && <p>含已回本后的净超额 {money(group!.chainReleasedCents!)}</p>}
    {used > Math.max(0, gross) && <p className="level-profit-locked">已买奖励超过当前可计盈利，暂不新增奖励。</p>}
  </div>
}
