import { useEffect, useMemo, useState } from 'react'
import { Button, Card, Tag } from '../ui/kit'
import { activeStockNames } from '../domain/stocks'
import { recordNoLabel } from '../domain/recordNo'
import type { StockSummary } from '../domain/types'
import { useApp } from '../store/useApp'
import { saleFacts } from '../domain/booking'
import { marketYearSellCount } from '../domain/overviewMetrics'
import { TreeTrunk } from '../components/TreeTrunk'
import { RepairChainCard } from '../components/RepairChainCard'
import { ValuationSection } from '../components/ValuationBand'
import { ChipDistributionSection } from '../components/ChipDistribution'
import { LedgerHealthAlert, LedgerHealthSummary } from '../components/LedgerHealth'
import { loadValuationData, type ValuationFile } from '../domain/valuation'
import { money, price, qty, signedMoney, tone } from '../ui/format'
import type { TradesQuery } from '../ui/nav'
import { transitionView } from '../ui/transitions'

export function Overview({
  goTrades,
  goManage,
}: {
  goTrades: (q: TradesQuery) => void
  goManage: (section?: 'import' | 'backup') => void
}) {
  const { ledger, records, executions, recordNo, basename, stocks, lastBackupAt, ordersSession, bookingReceipts } = useApp()
  const [active, setActive] = useState('')
  const [openMetric, setOpenMetric] = useState<'target' | 'exposure' | 'net' | null>(null)
  const t = ledger.totals
  const backupDays = lastBackupAt ? Math.floor((Date.now() - lastBackupAt) / 86400000) : null
  const backupStale = backupDays === null || backupDays >= 7
  // 跨数据跳转：待补日期 N 笔 → 明细里只看缺卖出日期的行
  const missingDateCount = ledger.anomalies.filter((a) => a.kind === 'dateMissing').length

  const enabledNames = useMemo(() => activeStockNames(stocks), [stocks])
  // 估值温度带：静态快照懒加载（构建期内联，无运行时网络请求），加载完成前不渲染该卡
  const [valuation, setValuation] = useState<ValuationFile | null>(null)
  useEffect(() => {
    let on = true
    loadValuationData()
      .then((d) => {
        if (on) setValuation(d)
      })
      .catch(() => {})
    return () => {
      on = false
    }
  }, [])
  const withRows = useMemo<StockSummary[]>(() => {
    const byName = new Map(ledger.byStock.map((s) => [s.stockName, s]))
    const out: StockSummary[] = []
    for (const name of enabledNames) {
      const s = byName.get(name)
      if (s && s.rows > 0) out.push(s)
    }
    return out
  }, [ledger.byStock, enabledNames])
  const hasData = records.some((r) => !r.deletedAt)
  if (!hasData) {
    return (
      <Card>
        <div className="empty-box">
          <strong>还没有导入数据</strong>
          去「我的 → 数据与备份 → 导入数据」选择网格记录文件，先看导入预演，再写入本地。
        </div>
        <Button type="primary" block onClick={() => goManage('import')}>
          去导入
        </Button>
      </Card>
    )
  }

  const hiddenCount = ledger.byStock.filter((s) => s.rows > 0 && !enabledNames.includes(s.stockName)).length
  const current = withRows.find((s) => s.stockName === active) ?? withRows[0]
  /** V9.46 当前股票的回本链：只摆还开着的；已结束（含已回本）的折成一行，点进明细看全部 */
  const allChains = current ? ledger.repairChains.filter((c) => c.stockName === current.stockName) : []
  const chainsOfStock = allChains.filter((c) => c.closedByUserAt === null && !c.done)
  const closedChainCount = allChains.length - chainsOfStock.length
  const yearSellCount = current
    ? marketYearSellCount(ledger.sells, bookingReceipts, current.stockName)
    : 0
  // 数轴标记：已确认昨收（挂单页）与理想可卖到的股价（= 最高待卖目标价，V9.29）
  const closeCents = current ? ordersSession.confirmedCents[current.stockName] ?? null : null
  /** 被高位挂住（盈利暂缓）的卖出笔数（V9.33） */
  const holdCount = current
    ? ledger.sells.filter((s) => s.stockName === current.stockName && s.hedgedHold === true).length
    : 0

  return (
    <div className="stack">
      <LedgerHealthAlert checks={ledger.checks} />
      {/* 首屏先给当天可执行的股数，再给收益与目标，避免把预测放在行动数据之前。 */}
      {current && (
        <div className="overview-top">
          <div className="overview-head">
            <div className="stock-tabs">
              {withRows.map((s) => (
                <Tag
                  key={s.stockName}
                  size="medium"
                  variant={current?.stockName === s.stockName ? 'solid' : 'soft'}
                  color={current?.stockName === s.stockName ? 'app-teal' : 'default'}
                  onClick={() => transitionView(() => setActive(s.stockName))}
                >
                  {s.stockName}
                </Tag>
              ))}
            </div>
            <div className="grid-4 metric-strip overview-action-metrics" data-testid="overview-action-metrics">
              <div>
                <div className="k">可卖</div>
                <div className="v">{qty(current.targetQty)} <span className="tiny muted">股</span></div>
                <div className="s">待卖 {money(current.targetAmountCents)}</div>
              </div>
              <div>
                <div className="k">待补</div>
                <div className="v" style={{ color: current.exposureQty ? 'var(--up)' : undefined }}>
                  {qty(current.exposureQty)} <span className="tiny muted">股</span>
                </div>
                <div className="s">{current.exposureQty ? '卖满后的回补缺口' : '当前无缺口'}</div>
              </div>
              <div>
                <div className="k">净持仓</div>
                <div className="v">{qty(current.netQty)} <span className="tiny muted">股</span></div>
                <div className="s">买入 − 卖出</div>
              </div>
              <div>
                <div className="k">已实现盈利</div>
                {/* V9.33：被高位挂住的裸卖盈利暂缓，合计里就没算它们——给一句提示免得以为数据丢了 */}
                <div className={`v long ${tone(current.profitCents)}`}>{signedMoney(current.profitCents)}</div>
                {/* V9.36 实测：这句跟在金额后面会横向顶穿格子、压到隔壁的「理想可卖到」，改成独立一行 */}
                {holdCount > 0 && <div className="tiny muted nowrap">含 {holdCount} 笔暂缓</div>}
              </div>
            </div>
          </div>

          <Card className="tree-full">
            <TreeTrunk
              ledger={ledger}
              stockName={current.stockName}
              closeCents={closeCents}
              idealPriceCents={current.targetMaxPriceCents}
              onPick={({ loCents, hiCents, done }) =>
                goTrades(
                  loCents === hiCents
                    ? { stock: current.stockName, price: loCents, showDone: done === true || undefined }
                    : { stock: current.stockName, priceLo: loCents, priceHi: hiCents, showDone: done === true || undefined },
                )
              }
            />
          </Card>
        </div>
      )}

      <div className="overview-bottom">
      {current && (
        <div className="overview-stock-stats">
          <div className="grid-3 metric-strip overview-plan-metrics" data-testid="overview-plan-metrics">
            <div>
              <div className="k">理想可卖到</div>
              <div className="v">
                {price(current.targetMaxPriceCents)}
                {current.targetMaxPriceCents != null && <span className="tiny muted"> 元</span>}
              </div>
            </div>
            <div>
              <div className="k">理想剩余可赚</div>
              <div className={`v ${tone(current.expectProfitCents)}`}>{signedMoney(current.expectProfitCents)}</div>
            </div>
            <div>
              <div className="k">今年已卖</div>
              <div className="v">
                {yearSellCount} <span className="tiny muted">笔</span>
              </div>
            </div>
          </div>
          <ChipDistributionSection key={current.stockName} stockName={current.stockName} ledger={ledger}
            records={records} realRecords={records} executions={executions} receipts={bookingReceipts}
            intervalCents={stocks.find(stock => stock.name === current.stockName)?.intervalCents} goTrades={goTrades} />
          {/* V9.46 回本链：亏损清仓当场成链，进度只累计归属交易的已实现净盈利 */}
          {(chainsOfStock.length > 0 || closedChainCount > 0) && (
            <div className="stack tight" data-testid="overview-chains">
              {chainsOfStock.map((c) => (
                <RepairChainCard key={c.id} chain={c} ledger={ledger} dense rowLabel={(row) => recordNoLabel(row, recordNo)} />
              ))}
              {closedChainCount > 0 && (
                <p className="tiny muted" style={{ margin: 0 }} data-testid="overview-chains-closed">
                  另有 {closedChainCount} 条已结束的回本链（含已不亏钱），历史留在明细页那笔买入的抽屉里
                </p>
              )}
            </div>
          )}
          {/* 估值温度带（2026-11-03）：股价/PE/PB 近 5 年百分位，纯展示不进台账 */}
          {valuation && <ValuationSection stockName={current.stockName} closeCents={closeCents} data={valuation} />}
        </div>
      )}

      <div className="page-title">
        <h2>全部股票</h2>
        <p>{basename}</p>
      </div>

      <Card>
        <LedgerHealthSummary checks={ledger.checks} />
        <div className="metrics">
          <button
            type="button"
            className={`metric-cell${openMetric === 'target' ? ' on' : ''}`}
            onClick={() => transitionView(() => setOpenMetric(openMetric === 'target' ? null : 'target'))}
            data-metric="target"
            aria-label="可卖批次构成"
          >
            <div className="k">可卖批次</div>
            <div className="v">{qty(t.targetQty)}</div>
            <div className="s">待卖合计</div>
          </button>
          <button
            type="button"
            className={`metric-cell${openMetric === 'exposure' ? ' on' : ''}`}
            onClick={() => transitionView(() => setOpenMetric(openMetric === 'exposure' ? null : 'exposure'))}
            data-metric="exposure"
            aria-label="待回补构成"
          >
            <div className="k">待回补</div>
            <div className="v" style={{ color: t.exposureQty ? 'var(--up)' : undefined }}>{qty(t.exposureQty)}</div>
            <div className="s">{t.rebuyCount} 条待买</div>
          </button>
          <button
            type="button"
            className={`metric-cell${openMetric === 'net' ? ' on' : ''}`}
            onClick={() => transitionView(() => setOpenMetric(openMetric === 'net' ? null : 'net'))}
            data-metric="net"
            aria-label="净持仓构成"
          >
            <div className="k">净持仓</div>
            <div className="v">{qty(t.netQty)}</div>
            <div className="s">买入 − 卖出</div>
          </button>
        </div>
        <p className="tiny muted metrics-hint">点上面三格可以展开构成明细</p>
        <div className="row divider-top" style={{ gap: 6 }}>
          {/* V9.27：盈利数字右侧追加加粗「共计x次」，x 比其它字大 5px（CSS calc(1em+5px)） */}
          <Tag size="small" variant="soft" color="app-blue">
            全部股票已实现 {signedMoney(t.profitCents)}
            <span className="profit-count">
              共计<b>{saleFacts(ledger.sells, bookingReceipts).length}</b>次
            </span>
          </Tag>
          <Tag size="small" variant="soft" color="app-orange">待卖 {money(t.targetAmountCents)}</Tag>
          {t.exposureQty > 0 && (
            <Tag
              size="small"
              variant="soft"
              color="app-red"
              onClick={() => goTrades({ status: ['exposure'] })}
            >
              卖满后 {qty(t.exposureQty)} 股敞口
            </Tag>
          )}
          {missingDateCount > 0 && (
            <Tag
              size="small"
              variant="soft"
              color="app-yellow"
              onClick={() => goTrades({ status: ['sellDateMissing'], showDone: true })}
            >
              待补日期 {missingDateCount} 笔
            </Tag>
          )}
          {backupStale && hasData && (
            <Tag size="small" variant="soft" color="app-yellow" onClick={() => goManage('backup')}>
              {backupDays === null ? '尚未备份 · 去备份' : `${backupDays} 天未备份 · 去备份`}
            </Tag>
          )}
        </div>
      </Card>

      {/* §04：三格指标点开看构成（移动端没有悬停，用点击代替）；key 换目标时重放进场动画 */}
      {openMetric !== null && (
        <Card key={openMetric} className="reveal">
          <div className="sec-head">
            <strong>
              {openMetric === 'target' ? '可卖批次构成' : openMetric === 'exposure' ? '待回补构成' : '净持仓构成'}
            </strong>
            <div className="spacer" />
            <Button size="small" type="text" onClick={() => transitionView(() => setOpenMetric(null), 'back')}>收起</Button>
          </div>

          {openMetric === 'target' &&
            (ledger.lots.filter((l) => l.remainingQty > 0).length === 0 ? (
              <div className="empty-box">没有剩余批次</div>
            ) : (
              <>
                <div className="data-block">
                  {ledger.lots
                    .filter((l) => l.remainingQty > 0)
                    .sort((a, b) => b.buyPriceCents - a.buyPriceCents)
                    .map((l) => (
                      <div key={l.id} className="line">
                        <div className="left">
                          <div className="t1 num">
                            {l.stockName} · 买 {price(l.buyPriceCents)}
                          </div>
                          <div className="t2">{recordNoLabel(l.sourceRow, recordNo)} · 目标 {price(l.targetPriceCents)}</div>
                        </div>
                        <div className="right num" style={{ fontWeight: 600 }}>{qty(l.remainingQty)} 股</div>
                      </div>
                    ))}
                </div>
                <p className="tiny muted" style={{ margin: '8px 0 0' }}>
                  合计 {qty(t.targetQty)} 股 · 这是「理论上能卖出去」的上限，不等于持仓
                </p>
              </>
            ))}

          {openMetric === 'exposure' &&
            (() => {
              // V9.50：按待买展示档列出——卖单拆了几笔买入，这里就显示拆出来的价位
              const exposedOrders = new Set(
                ledger.orders
                  .filter((o) => o.exposure && Math.max(0, o.baseQty - Math.max(0, o.execQty - o.doneRewardQty)) > 0)
                  .map((o) => o.id),
              )
              const exposed = ledger.buySplits.filter((b) => exposedOrders.has(b.orderId) && b.qty > 0)
              if (exposed.length === 0) return <div className="empty-box">没有空头敞口</div>
              return (
                <>
                  <div className="data-block">
                    {exposed.map((b) => (
                      <div key={b.key} className="line" data-exposure={b.key}>
                        <div className="left">
                          <div className="t1 num">{b.stockName} · 回补价 {price(b.priceCents)}</div>
                          <div className="t2">
                            {recordNoLabel(b.sourceRow, recordNo)}
                            {b.split ? ' · 拆档' : ''}
                            {b.executedQty > 0 ? ` · 已回补 ${b.executedQty}` : ''}
                          </div>
                        </div>
                        <div className="right num" style={{ fontWeight: 600, color: 'var(--up)' }}>
                          {qty(b.qty)} 股
                        </div>
                      </div>
                    ))}
                  </div>
                  <p className="tiny muted" style={{ margin: '8px 0 0' }}>
                    合计 {qty(t.exposureQty)} 股 · 这些是已卖出、还没有买入批次覆盖的量（在加空）
                  </p>
                </>
              )
            })()}

          {openMetric === 'net' && (
            <>
              <div className="data-block">
                <div className="line">
                  <div className="left t1">Σ 买入份额（含回补批次）</div>
                  <div className="right num">
                    {qty(t.buyQty)}
                    {t.rebuyExecQty > 0 && (
                      <span className="tiny muted" style={{ marginLeft: 4 }}>其中回补 {qty(t.rebuyExecQty)}</span>
                    )}
                  </div>
                </div>
                <div className="line">
                  <div className="left t1">Σ 卖出量</div>
                  <div className="right num">− {qty(t.sellQty)}</div>
                </div>
                <div className="line">
                  <div className="left t1">净持仓</div>
                  <div className="right num" style={{ fontWeight: 700 }}>{qty(t.netQty)}</div>
                </div>
              </div>
              <p className="tiny muted" style={{ margin: '8px 0 0' }}>
                {qty(t.buyQty)} − {qty(t.sellQty)} = {qty(t.netQty)}
                {' · '}可卖 {qty(t.targetQty)} − 待补 {qty(t.exposureQty)}
                {t.exposureExecBaseQty > 0 ? ` − 空头回补基础股 ${qty(t.exposureExecBaseQty)}` : ''}
                也应等于这个数
              </p>
            </>
          )}
        </Card>
      )}

      </div>

      <p className="tiny muted" style={{ textAlign: 'center', margin: '0 0 4px' }}>
        {hiddenCount > 0 && `已隐藏 ${hiddenCount} 只停用股票（数据仍计入上方合计） · `}
        数据只存在本机浏览器
      </p>
    </div>
  )
}
