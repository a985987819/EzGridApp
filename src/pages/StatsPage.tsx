import { useMemo, useState } from 'react'
import { Button, Calendar, Card, Tag } from '../ui/kit'
import { useApp } from '../store/useApp'
import { activeStocks } from '../domain/stocks'
import { buildGridStats } from '../domain/gridStats'
import { money, price, qty, signedMoney, tone } from '../ui/format'
import { monthRange, type TradesQuery } from '../ui/nav'
import { buildNanoIdIndex } from '../ui/nanoid'
import { buildTradingStatistics, type StatisticsEvent, type TradingStatistics } from '../domain/statistics'
import { buildChainLossRows, type ChainLossRow } from '../domain/chainLoss'
import type { RawRecord } from '../domain/types'

/** 回补完成日可能不同于原卖出日，按实际来源跳转，不能再用卖出日期筛掉它。 */
function eventQuery(events: readonly StatisticsEvent[], rowToId: ReadonlyMap<number, string>): TradesQuery {
  const ids = [...new Set(events.flatMap(event => event.sourceRows).flatMap(row => rowToId.has(row) ? [rowToId.get(row)!] : []))]
  const names = new Set(events.map(event => event.stockName))
  return { id: ids.join(','), ...(names.size === 1 ? { stock: events[0].stockName } : {}), showDone: true }
}

/** 告警只带来源行；按来源生成与日历明细相同的定位条件。 */
function sourceRowsQuery(
  rows: readonly number[],
  records: readonly Pick<RawRecord, 'sourceRow' | 'stockName'>[],
  rowToId: ReadonlyMap<number, string>,
): TradesQuery {
  const rowSet = new Set(rows)
  const ids = [...rowSet].flatMap(row => rowToId.has(row) ? [rowToId.get(row)!] : [])
  const names = new Set(records.filter(record => rowSet.has(record.sourceRow)).map(record => record.stockName))
  return { id: ids.join(','), ...(names.size === 1 ? { stock: [...names][0] } : {}), showDone: true }
}

export function StatsPage({ goTrades }: { goTrades: (q: TradesQuery) => void }) {
  const { ledger, records, stocks, bookingReceipts } = useApp()
  const [chainLossOpen, setChainLossOpen] = useState(false)
  const statistics = useMemo(() => buildTradingStatistics(ledger, records, bookingReceipts), [ledger, records, bookingReceipts])
  const nano = useMemo(() => buildNanoIdIndex(records), [records])
  const t = ledger.totals
  const active = useMemo(() => activeStocks(stocks), [stocks])
  const enabledNames = new Set(active.map((s) => s.name))
  const enabledIds = useMemo(() => new Set(active.map((s) => s.id)), [active])
  const byStock = ledger.byStock.filter((s) => enabledNames.has(s.stockName))
  const groups = ledger.groups.filter((g) => enabledIds.has(g.stockId))
  const hiddenCount = ledger.byStock.length - byStock.length
  const stockNameOf = (id: string) => stocks.find((s) => s.id === id)?.name ?? ''
  /**
   * V9.61 网格进行度：完成轮次 / 高成交点位 / 平均持仓——纯派生（domain/gridStats）。
   * 盈利口径是「批次自身的卖出盈利」，不含裸卖与挂钩暂记，别和上面的实现盈利总账对数。
   */
  const grid = useMemo(() => {
    const enabledLotIds = new Set(
      ledger.lots.filter((l) => enabledIds.has(l.stockId)).map((l) => l.id),
    )
    return buildGridStats(
      ledger.lots.filter((l) => enabledLotIds.has(l.id)),
      ledger.sells.filter((s) => s.lotId !== null && enabledLotIds.has(s.lotId)),
    )
  }, [ledger.lots, ledger.sells, enabledIds])
  const chainLossRows = useMemo(() => buildChainLossRows(ledger), [ledger])
  const chainLossTotal = chainLossRows.reduce((sum, row) => sum + row.lossCents, 0)
  if (chainLossOpen) return <ChainLossView rows={chainLossRows} total={chainLossTotal} goTrades={goTrades} onBack={() => setChainLossOpen(false)} />

  const topCount = grid.levels.slice(0, 3).filter(l => l.doneCount > 0).length
  const levelRow = (l: typeof grid.levels[number]) => (
    <div
      key={`${l.stockName}|${l.priceCents}`}
      className="line clickable hot-row"
      onClick={() => goTrades({ stock: l.stockName, price: l.priceCents, showDone: true })}
    >
      <div className="left stat-label">
        <span className="t1 num">{l.stockName} {price(l.priceCents)}</span>
        <span className="t2">{l.doneCount ? `完成 ${l.doneCount} 轮` : `在手 ${l.activeCount} 批`}</span>
      </div>
      <strong className={`num ${tone(l.profitCents)}`}>{signedMoney(l.profitCents)}</strong>
    </div>
  )

  const monthRow = (m: TradingStatistics['monthly'][number]) => (
    <div
      key={m.month}
      data-stat-month={m.month}
      className="line clickable"
      onClick={() => {
        // 跨月回补和缺日期的记录须按真实来源定位。
        const bySource = m.dateMissing || statistics.events.some(event => event.kind === 'rebuy' && event.date?.startsWith(m.month))
        goTrades(bySource
          ? eventQuery(statistics.events.filter(event => (event.date?.slice(0, 7) ?? '未填日期') === m.month), nano.rowToId)
          : { ...monthRange(m.month), showDone: true })
      }}
    >
      <div className="left stat-label">
        <span className="t1">{m.month}</span>
        <span className="t2">{m.sellCount} 笔</span>
      </div>
      <strong className={`num ${tone(m.profitCents)}`}>{signedMoney(m.profitCents)}</strong>
    </div>
  )
  const datedMonths = statistics.monthly.filter(m => !m.dateMissing)
  const currentYear = shanghaiTodayIso().slice(0, 4)
  const monthsByYear = new Map<string, typeof datedMonths>()
  for (const month of [...datedMonths].reverse()) {
    const year = month.month.slice(0, 4)
    const group = monthsByYear.get(year) ?? []
    group.push(month)
    monthsByYear.set(year, group)
  }
  return (
    <div className="stack stats-page">
      <div className="page-title">
        <h2>统计</h2>
      </div>
      <CalendarCard goTrades={goTrades} statistics={statistics} records={records} rowToId={nano.rowToId} />

      <Card data-testid="stats-totals">
        <div className="sec-head">
          <strong>总账实现盈亏</strong>
          <div className="spacer" />
          <strong className={`num ${tone(t.profitCents)}`}>{signedMoney(t.profitCents)}</strong>
        </div>
        <p className="tiny muted stat-scope" data-testid="stats-total-basis">
          真实台账口径，含高位了结等亏损，未扣费用；与网格收益口径不同，不能直接相加。
        </p>
        {hiddenCount > 0 && <p className="tiny muted">合计含 {hiddenCount} 只停用股票</p>}
        {byStock.length > 0 && (
          <div className="data-block">
            {byStock.map(s => (
              <div key={s.stockName} className="line clickable" onClick={() => goTrades({ stock: s.stockName })}>
                <div className="left stat-label">
                  <span className="t1">{s.stockName}</span>
                  <span className="t2 num">净持仓 {qty(s.netQty)} 股</span>
                  {s.exposureQty > 0 && <span className="tiny up">敞口 {qty(s.exposureQty)} 股</span>}
                </div>
                <strong className={`num ${tone(s.profitCents)}`}>{signedMoney(s.profitCents)}</strong>
              </div>
            ))}
          </div>
        )}
      </Card>

      <Card data-testid="chain-loss-entry">
        <p className="tiny muted stat-scope">此项按回本链单独计算，不另加到上方总账实现盈亏。</p>
        <button type="button" className="line stat-link" data-testid="chain-loss-open" onClick={() => setChainLossOpen(true)}>
          <span className="left stat-label">
            <span className="t1">回本链浮亏</span>
            <span className="t2">{chainLossRows.length} 笔</span>
          </span>
          <strong className={`num ${tone(chainLossTotal)}`}>{signedMoney(chainLossTotal)}</strong>
          <span aria-hidden>›</span>
        </button>
      </Card>

      <Card data-testid="stats-monthly">
        <div className="sec-head">
          <strong>月度网格收益</strong>
        </div>
        <p className="tiny muted stat-scope" data-testid="stats-monthly-basis">
          仅统计已实现的网格单收益，不含高位了结亏损；与总账实现盈亏口径不同。
        </p>
        {statistics.monthly.length === 0 ? (
          <div className="empty-box">尚无盈利卖出或已完成回补</div>
        ) : (
          <div className="data-block">
            {[...monthsByYear].map(([year, months]) => (
              <details key={year} className="stats-more stats-year" data-month-year={year} open={year === currentYear}>
                <summary><strong>{year} 年</strong> <span className="tiny muted">{months.length} 个月</span></summary>
                {months.map(monthRow)}
              </details>
            ))}
            {statistics.monthly.filter(m => m.dateMissing).map(monthRow)}
          </div>
        )}
      </Card>

      {datedMonths.length > 0 && <TrendCard monthly={datedMonths} />}

      <Card data-testid="grid-progress">
        <div className="sec-head">
          <strong>网格进行度</strong>
        </div>
        <p className="tiny muted stat-scope">
          只统计买入批次卖光后的轮次；每轮均盈只计批次自身盈利，不含裸卖和回本链。
        </p>
        <div className="grid-4 metric-strip two-col">
          <div>
            <div className="k">完成轮次</div>
            <div className="v">{grid.doneRounds}</div>
          </div>
          <div>
            <div className="k">进行中批次</div>
            <div className="v">{grid.activeRounds}</div>
          </div>
          <div>
            <div className="k">每轮均盈</div>
            <div className={`v money ${tone(grid.avgProfitCents ?? 0)}`}>
              {grid.avgProfitCents === null ? '—' : signedMoney(grid.avgProfitCents)}
            </div>
          </div>
          <div>
            <div className="k">平均持仓</div>
            <div className="v">{grid.avgHoldingDays === null ? '—' : `${grid.avgHoldingDays} 天`}</div>
          </div>
        </div>
      </Card>

      {grid.levels.length > 0 && (
        <Card data-testid="hot-levels">
          <div className="sec-head">
            <strong>高成交点位</strong>
            <span className="sec-sub">按完成轮次</span>
          </div>
          <div className="data-block">
            {grid.levels.slice(0, topCount).map(levelRow)}
            {grid.levels.length > topCount && (
              <details className="stats-more">
                <summary>{topCount ? '其余' : '在手'} {grid.levels.length - topCount} 个价位</summary>
                {grid.levels.slice(topCount).map(levelRow)}
              </details>
            )}
          </div>
        </Card>
      )}

      {groups.length > 0 && (
        <Card>
          <details className="stats-more" data-testid="stats-groups">
            <summary>回补组池 · {groups.length} 组</summary>
            <div className="data-block">
              {groups.map(g => {
                const stock = stockNameOf(g.stockId)
                return (
                  <div
                    key={g.groupKey}
                    className="line clickable"
                    onClick={() => goTrades({ stock, price: g.rebuyPriceCents, showDone: true })}
                  >
                    <span className="left t1 num">{stock} {price(g.rebuyPriceCents)}</span>
                    <span className="num">可动用 {money(g.availableCents)}</span>
                  </div>
                )
              })}
            </div>
          </details>
        </Card>
      )}
    </div>
  )
}

/** V9.61 近 12 个月盈利趋势：一格一个月，条高 = |盈利| 占最大值比例，红盈绿亏 */
function TrendCard({ monthly }: { monthly: { month: string; profitCents: number; sellCount: number }[] }) {
  const recent = monthly.slice(-12)
  const maxAbs = Math.max(1, ...recent.map((m) => Math.abs(m.profitCents)))
  return (
    <Card data-testid="profit-trend">
      <div className="sec-head">
        <strong>网格收益趋势</strong>
        <span className="sec-sub">最近 {recent.length} 个成交月</span>
      </div>
      <p className="tiny muted stat-scope">仅统计已实现的网格单收益，不含高位了结亏损。</p>
      <div className="trend-chart">
        {recent.map((m) => (
          <div key={m.month} className="trend-col" title={`${m.month} · ${signedMoney(m.profitCents)} · ${m.sellCount} 笔`}>
            <div className="trend-plot">
              <div
                className={`trend-bar ${tone(m.profitCents)}`}
                style={{ height: `${Math.max(3, Math.round((Math.abs(m.profitCents) / maxAbs) * 100))}%` }}
              />
            </div>
            <div className="trend-month num">{m.month.slice(5)}</div>
            <div className={`trend-value num ${tone(m.profitCents)}`}>{compactYuan(m.profitCents)}</div>
          </div>
        ))}
      </div>
    </Card>
  )
}

/** 日历格用的紧凑盈利：+196 / -120（元，四舍五入到整数） */
function compactYuan(cents: number): string {
  const yuan = Math.round(Math.abs(cents) / 100)
  return `${cents >= 0 ? '+' : '-'}${yuan}`
}

function price2(cents: number | null): string {
  return cents === null ? '—' : (cents / 100).toFixed(2)
}

/** 东八区（Asia/Shanghai）的今天：设备时区不是北京时间时也能精准定位日历。 */
function shanghaiTodayIso(): string {
  return new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10)
}

/** 网格收益日历：普通盈利按卖出日，先卖后买价差按全回补完成日；底仓做T按卖出日计入已回补份额。 */
function CalendarCard({ goTrades, statistics, records, rowToId }: {
  goTrades: (q: TradesQuery) => void
  statistics: TradingStatistics
  records: readonly RawRecord[]
  rowToId: ReadonlyMap<number, string>
}) {
  // V9.72：按东八区定位「今天」；每次打开统计页都回到今天所在月份，
  // 不再沿用上一次翻到的月份（原 localStorage 记忆会让日历停在旧月份）。
  const todayIso = shanghaiTodayIso()
  const todayMonth = todayIso.slice(0, 7)
  const [panel, setPanel] = useState(todayMonth)
  const [selected, setSelected] = useState(todayIso)

  // 年 / 月累计盈利跟随日历面板（V9.10）：翻月 / 翻年就重算，不再钉死今天。
  // 与日历和月度列表共用同一收益视图，未知确认日期不进累计。
  const panelYear = panel.slice(0, 4)
  const yearProfit = useMemo(
    () => statistics.monthly.filter((m) => m.month.startsWith(panelYear)).reduce((a, m) => a + m.profitCents, 0),
    [statistics.monthly, panelYear],
  )
  const monthProfit = useMemo(
    () => statistics.monthly.find((m) => m.month === panel)?.profitCents ?? 0,
    [statistics.monthly, panel],
  )
  const selectPanel = (nextPanel: string) => {
    setPanel(nextPanel)
    const firstDay = statistics.daily.find(bucket => !bucket.dateMissing && bucket.day.startsWith(`${nextPanel}-`))?.day
    const nextSelected = firstDay ?? `${nextPanel}-01`
    setSelected(nextSelected)
    window.setTimeout(() => setSelected(nextSelected), 0)
  }

  // 按天聚合：一个格子统一「上当日总盈利 / 下成交笔数」（V9.7 修正口径）
  const events = useMemo(() => {
    return statistics.daily.filter(b => !b.dateMissing).map(b => ({
      start: b.day,
      color: b.profitCents >= 0 ? ('coral' as const) : ('green' as const),
      title: (
        <span
          className="cal-day-stat"
          data-base-t-count={b.baseTRebuyCount || undefined}
          title={`当日网格收益 ${signedMoney(b.profitCents)} · ${b.sellQty} 股${b.baseTRebuyCount > 0
            ? `；其中底仓做T 回补 ${b.baseTRebuyCount} 次 · 当日做T盈利 ${signedMoney(b.baseTProfitCents)}`
            : ''}`}
        >
          <span className="amt">{compactYuan(b.profitCents)}</span>
          <span className="q">{b.sellCount}笔</span>
          {b.baseTRebuyCount > 0 && (
            /* V9.80：格子第三行由「回补 N 次」改为当日卖出已回补得到的做T盈利，金额格式与常规已完成订单一致 */
            <span
              className="bt num"
              data-testid="cal-base-t"
              title={`底仓做T ${compactYuan(b.baseTProfitCents)} 元，已包含在上方累计金额中`}
              aria-label={`其中底仓做T ${compactYuan(b.baseTProfitCents)} 元，已包含在上方累计金额中`}
            >
              含T {compactYuan(b.baseTProfitCents)}
            </span>
          )}
        </span>
      ),
    }))
  }, [statistics.daily])

  const daySells = statistics.events.filter(event => event.date === selected)
  const missingEvents = statistics.events.filter(event => event.date === null)
  const missing = missingEvents.length

  return (
    <Card data-testid="stats-calendar">
      <div className="sec-head">
        <strong>网格收益日历</strong>
        <div className="spacer" />
        {missing > 0 && (
          <Tag size="small" variant="soft" color="app-yellow" onClick={() => goTrades(eventQuery(missingEvents, rowToId))}>
            {missing} 笔缺日期
          </Tag>
        )}
      </div>
      {(statistics.pendingRebuyCount > 0 || statistics.unpricedCount > 0) && (
        <div className="stat-warnings">
          {statistics.pendingRebuyCount > 0 && (
            <button
              type="button"
              className="stat-warning"
              data-testid="stats-pending-rebuy"
              onClick={() => goTrades(sourceRowsQuery(statistics.pendingRebuyRows, records, rowToId))}
            >
              {statistics.pendingRebuyCount} 笔尚未全部回补
            </button>
          )}
          {statistics.unpricedCount > 0 && (
            <button
              type="button"
              className="stat-warning"
              data-testid="stats-unpriced"
              onClick={() => goTrades(sourceRowsQuery(statistics.unpricedRows, records, rowToId))}
            >
              {statistics.unpricedCount} 笔待核对成交价
            </button>
          )}
        </div>
      )}
      {/* 年 / 月累计盈利随面板翻动（V9.10）：看的哪个月就算哪个月 */}
      <div className="grid-4 metric-strip two-col" style={{ marginBottom: 8 }}>
        <div>
          <div className="k">{panelYear} 年累计</div>
          <div data-stat-year={panelYear} className={`v ${tone(yearProfit)}`}>{signedMoney(yearProfit)}</div>
        </div>
        <div>
          <div className="k">{Number(panel.slice(5))} 月累计</div>
          <div data-stat-month-total={panel} className={`v ${tone(monthProfit)}`}>{signedMoney(monthProfit)}</div>
        </div>
      </div>
      <Calendar
        className="stats-calendar-widget"
        value={selected}
        onChange={setSelected}
        panelValue={panel}
        onPanelChange={selectPanel}
        events={events}
        showEventTime={false}
        aria-label="成交日历"
      />
      <div className="divider-top">
        <div className="row">
          <span className="tiny muted" data-testid="cal-selected-day" data-selected-day={selected}>
            {selected} · {daySells.length ? `${daySells.length} 笔` : '无成交'}
          </span>
          <div className="spacer" />
          {daySells.length > 0 && (
            <Button size="small" type="text" onClick={() => goTrades(daySells.some(event => event.kind === 'rebuy' || event.kind === 'baseT')
              ? eventQuery(daySells, rowToId) : { from: selected, to: selected, showDone: true })}>
              看这天明细
            </Button>
          )}
        </div>
        {daySells.length > 0 && (
          <div className="data-block" data-testid="cal-day-sells">
            {daySells.map((s) => (
              <div
                key={s.id}
                data-stat-kind={s.kind}
                data-stat-rows={s.sourceRows.join(',')}
                className="line clickable"
                onClick={() => goTrades(eventQuery([s], rowToId))}
              >
                <div className="left">
                  <div className="t1" style={{ fontSize: 13 }}>
                    <span className={`side-chip ${s.kind === 'rebuy' ? 'buy' : 'sell'}`}>{s.kind === 'rebuy' ? '回补完成' : s.kind === 'baseT' ? '底仓做T' : '卖出'}</span>
                    {s.stockName} · {price2(s.sellPriceCents)} × {s.qty}
                  </div>
                  <div className="t2">
                    {s.kind === 'rebuy' ? '实际买回均价' : s.kind === 'baseT' ? '做T买回均价' : '买入成本'} {price2(s.buyPriceCents)}
                    {s.kind === 'rebuy' && ` · 原卖出日 ${s.originalSoldAt ?? '待补日期'}`}
                  </div>
                </div>
                <strong className={`num ${tone(s.profitCents)}`}>{signedMoney(s.profitCents)}</strong>
              </div>
            ))}
          </div>
        )}
      </div>
      <details className="stats-more tiny muted" data-testid="stats-basis">
        <summary>统计口径</summary>
        <p>网格收益只计先买后卖的盈利，先卖后买在全部回补日计入价差。底仓做T按卖出日计入已买回部分；日历第三行标注的“含T”金额已经包含在最上方总额中。缺日期的记录不计入年月累计。</p>
        <p>总账含高位了结的盈亏，未扣费用。买入批次卖光算一轮，每轮均盈和点位收益只计批次自身盈利。</p>
      </details>
    </Card>
  )
}

/** V9.110 回本链浮亏：统计页入口的二级页——先卖后买相关回本链，按卖出价逐笔列浮亏。 */
function ChainLossView({ rows, total, goTrades, onBack }: { rows: ChainLossRow[]; total: number; goTrades: (q: TradesQuery) => void; onBack: () => void }) {
  return (
    <div className="stack" data-testid="chain-loss-page">
      <div className="page-title">
        <div className="row">
          <Button size="small" onClick={onBack} data-testid="chain-loss-back">← 返回统计</Button>
          <h2>回本链浮亏</h2>
        </div>
      </div>
      <Card data-testid="chain-loss-list">
        <div className="sec-head">
          <strong>按卖出逐笔计算</strong>
          <div className="spacer" />
          <span className="sec-sub">{rows.length} 笔 · 合计 {signedMoney(total)}</span>
        </div>
        {rows.length === 0 ? (
          <div className="empty-box">没有先卖后买相关的回本链浮亏</div>
        ) : (
          <div className="data-block">
            {rows.map((r) => (
              <div
                key={`${r.chainId}:${r.sourceRow}`}
                className="line clickable"
                data-testid="chain-loss-row"
                data-chain={r.chainId}
                data-loss-cents={r.lossCents}
                onClick={() => goTrades({ stock: r.stockName, ...(r.sellPriceCents !== null ? { price: r.sellPriceCents } : {}), showDone: true })}
              >
                <div className="left">
                  <div className="t1 num">
                    {r.stockName} {price(r.sellPriceCents)} × {qty(r.qty)}
                  </div>
                  <div className="t2 num">
                    {r.soldAt ?? '待补日期'} · 高位成本 {price(r.anchorCostCents)}
                    {r.unlinkedQty > 0 ? ` · 待关联高位成本 ${qty(r.unlinkedQty)} 股` : ` · 已回本 ${Math.round(r.covered * 100)}%`}
                  </div>
                </div>
                <div className="right num">
                  <div className={tone(r.lossCents)} style={{ fontWeight: 700 }}>
                    {r.unlinkedQty > 0 ? '待关联' : signedMoney(r.lossCents)}
                  </div>
                  <div className="tiny muted">还差 {money(r.gapCents)}</div>
                </div>
              </div>
            ))}
          </div>
        )}
      </Card>
    </div>
  )
}
