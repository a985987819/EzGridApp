import { useState } from 'react'
import { serialToIso } from '../../domain/defaults'
import { centsToYuan } from '../../domain/money'
import { deriveBuyQty } from '../../domain/qty'
import { fieldValue, summarize, type Area, type Change, type Entry, type Item } from '../../domain/sync/diff'
import { Button } from '../../ui/kit'

const areas: Record<Area, string> = {
  records: '交易', stocks: '股票', batches: '导入批次', auditLogs: '操作日志', rebuyExecutions: '回补成交',
  plans: '挂单计划', extraTargets: '拆卖目标', buyTargets: '拆买目标', hedges: '挂钩', merges: '合并',
  chainLinks: '回本链关联', chainConversions: '转底仓做T', bookingReceipts: '成交回执', settings: '核算设置',
}
const fields: Record<string, string> = {
  stockName:'股票', name:'名称', code:'代码', qty:'数量', buyQtyRaw:'买入股数', soldQty:'卖出股数', rewardQty:'奖励股',
  buyPriceCents:'买入价', targetPriceCents:'卖出价', earlyBuyPriceCents:'回补价', intervalCents:'间隔', priceCents:'价格',
  buyDateSerial:'买入日', sellDateSerial:'卖出日', date:'日期', deriveSellPrice:'成交价推定', enabled:'启用',
  deletedAt:'删除时间', voidedAt:'作废时间', reviewedAt:'核对时间', at:'时间', editedAt:'修改时间', sourceRow:'来源行',
  note:'备注', priceLimitType:'涨跌幅规则', order:'排序', rawProfitCents:'原始盈利', sellRow:'卖出行', recordRows:'分配行',
  externalRef:'凭据号', executionIds:'回补分配', kind:'方向', field:'字段', oldValue:'原值', newValue:'新值',
  id:'编号', entityId:'关联编号', importKey:'导入标记', payload:'凭据原文', strategy:'策略', fileName:'文件名',
  soldLotId:'来源批次', nextRoundOfRow:'上一轮卖出行', strategyMode:'策略模式', lotId:'批次编号', refId:'挂单来源',
  qtyNeedsDerive:'按金额推算股数', targetNeedsDerive:'按间隔推算卖价', origin:'录入方式', excelRow:'原始行号',
  soldTargetId:'卖出来源档', batchId:'导入批次', sellExecId:'来源卖出', orderId:'回补单', buyTargetId:'买入来源档',
  rebuyPriceSource:'回补价来源', profitRewardQty:'盈利奖励股数', profitRewardGroupKey:'奖励价组', groupKeyAtExecution:'成交价组',
  stockId:'股票编号', anchorRow:'锚点行号', memberRows:'成员行号', rows:'关联行号', closedAt:'结束时间',
  importedAt:'导入时间', items:'分配明细', chainId:'回本链', sellSlices:'卖出配对', buySlices:'买入配对', hedges:'挂钩分配',
  entity:'对象', source:'来源', customLimitPct:'自定义涨跌幅',
}
const actions = {added:'新增',edited:'修改',deleted:'删除',restored:'恢复'}
export function describeSummary(s: Record<string, number>) {
  const items = Object.entries(actions).filter(([key]) => s[key]).map(([key,label]) => label + ' ' + s[key])
  if (s.audits) items.push('日志 ' + s.audits)
  return items.join(' · ') || (s.records ? `记录 ${s.records} 条` : '无变化')
}
export function describeEntry(e: Pick<Entry,'table'|'item'>) {
  const row = e.item
  const title = areas[e.table]
  if ('sourceRow' in row) return `${row.stockName} · ${title} #${row.sourceRow}`
  if ('name' in row) return `${row.name} · ${title}`
  if ('fileName' in row) return `${title} · ${row.fileName}`
  if ('entityId' in row) return `${title} · ${row.entityId} · ${row.field}`
  if ('stockName' in row) return `${row.stockName} · ${title} ${row.id.slice(-8)}`
  return 'id' in row ? `${title} · ${row.id}` : title
}
export function TradeSummary({ item }: {item:Item}) {
  const line = (side:string,date:string|null,price:number|null,qty:number|null) => <div>
    {date || '日期待核对'} · {side} {qty ?? '—'} 股 · {price === null ? '价格待核对' : centsToYuan(price)+' 元'}
  </div>
  if ('sourceRow' in item) {
    const qty = item.buyQtyRaw ?? (item.qtyNeedsDerive && item.buyPriceCents ? deriveBuyQty(item.buyPriceCents) : null)
    return <>
      {!item.soldLotId && !!qty && line('买入',serialToIso(item.buyDateSerial),item.buyPriceCents,qty)}
      {!!item.soldQty && line('卖出',serialToIso(item.sellDateSerial),item.targetPriceCents,item.soldQty)}
    </>
  }
  if ('orderId' in item) return line('回补',new Date(item.at).toLocaleDateString('sv-SE'),item.priceCents,item.qty)
  if ('recordRows' in item && item.kind !== 'import') return line(item.kind==='buy'?'买入':'卖出',item.date,item.priceCents,item.qty)
  return null
}
function display(field: string, item?: Item) {
  const v = fieldValue(item, field)
  if (v === undefined || v === null || v === '') return '—'
  if (typeof v === 'boolean') return v ? '是' : '否'
  if (typeof v === 'number') {
    if (/Cents$/.test(field)) return centsToYuan(v) + ' 元'
    if (/DateSerial$/.test(field)) return serialToIso(v) ?? '—'
    if (/At$|^at$/.test(field)) return new Date(v).toLocaleString()
  }
  if (field === 'kind') return v === 'buy' ? '买入' : v === 'sell' ? '卖出' : '导入'
  if (field === 'origin') return v === 'manual' ? '手工' : v === 'excel' ? '导入' : String(v)
  return typeof v === 'object' ? JSON.stringify(v) : String(v)
}
export function ChangeValues({ change }: { change: Change }) {
  const { before, after } = change
  return <div className="sync-values">{change.fields.map(key => <div key={key}>
    <span>{fields[key] ?? key} </span>
    {before && display(key, before)}{before && after && ' → '}{after && display(key, after)}
  </div>)}</div>
}
function List({ changes }: { changes: Change[] }) {
  const [limit, setLimit] = useState(16)
  return <>{changes.slice(0,limit).map(c => <details className="sync-entry" key={c.id}>
    <summary>{actions[c.action]} · {describeEntry(c)}</summary>
    <ChangeValues change={c} />
  </details>)}
  {changes.length > limit && <Button block onClick={() => setLimit(n => n + 16)}>继续查看（剩 {changes.length - limit} 项）</Button>}
  </>
}
export function SyncDifferences({ title, changes }: { title: string; changes: Change[] }) {
  const business = changes.filter(d => d.table !== 'auditLogs')
  const logs = changes.filter(d => d.table === 'auditLogs')
  if (!changes.length) return <small>{title} · 无变化</small>
  return <details className="sync-diff">
    <summary>{title} · {describeSummary(summarize(changes))}</summary>
    <List changes={business} />
    {!!logs.length && <details><summary>操作日志 · {logs.length} 条</summary><List changes={logs} /></details>}
  </details>
}
