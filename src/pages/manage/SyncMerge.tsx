import { useMemo, useState } from 'react'
import { ledgerForSync, type SyncDocument } from '../../domain/sync/document'
import { differences, type Change } from '../../domain/sync/diff'
import { mergeDocuments, type Choice } from '../../domain/sync/merge'
import { centsToYuan } from '../../domain/money'
import type { Review } from '../../store/sync/replica'
import { Button } from '../../ui/kit'
import { ChangeValues, describeEntry, SyncDifferences, TradeSummary } from './SyncDifferences'

function Side({ label, list }: { label:string; list:Change[] }) {
  const entries = list.filter(c=>c.table !== 'auditLogs')
  const first = entries[0] ?? list[0]
  if (!first) return null
  return <div className="sync-side">
    <strong>{label} · {describeEntry(first)}{first.action === 'deleted' ? '（删除）' : ''}</strong>
    <TradeSummary item={first.item} />
    {!first.before || !first.after ? <details><summary>查看完整内容</summary><ChangeValues change={first} /></details> : <ChangeValues change={first} />}
    {entries.length > 1 && <SyncDifferences title="关联变动" changes={entries.slice(1)} />}
  </div>
}
export function SyncMerge({ review, busy, submit }: { review: Review; busy:boolean; submit: (d:SyncDocument) => void }) {
  const [choices,setChoices] = useState(new Map<string,Choice>())
  const base = review.state.base!.document
  const cloud = review.cloud!.document
  const result = useMemo(()=>mergeDocuments(base,review.local,cloud,choices),[base,review.local,cloud,choices])
  const merged = result.document
  const totals = merged && ledgerForSync(merged.snapshot).totals
  const remaining = result.conflicts.filter(c=>!choices.has(c.id)).length
  return <div className="stack tight" data-testid="sync-merge">
    {!!result.conflicts.length && <p className="sync-notice">共 {result.conflicts.length} 组冲突，待核对 {remaining} 组。选择仅影响本组及关联数据，其余变动一并保留。</p>}
    {result.conflicts.map((conflict,index)=><fieldset className="stack tight sync-conflict" key={conflict.id}>
      <legend>第 {index+1} 组 · {conflict.reasons.join('，')}</legend>
      <Side label="本机" list={conflict.local} />
      <Side label="云端" list={conflict.cloud} />
      <div className="row">
        {(['local','cloud','both'] as const).map(option=> (option !== 'both' || conflict.allowBoth) && <button
          key={option} type="button" disabled={busy} aria-pressed={choices.get(conflict.id)===option}
          className={`manage-subtab${choices.get(conflict.id)===option?' on':''}`}
          onClick={()=>setChoices(old=>new Map(old).set(conflict.id,option))}>
          {{local:'保留本机',cloud:'保留云端',both:'确认两端都保留'}[option]}
        </button>)}
      </div>
    </fieldset>)}
    {!!result.moves.length && <details>
      <summary>两端新增用了相同行号 · {result.moves.length} 条</summary>
      <small>若保留本机新增项，以下编号及引用将一起调整。</small>
      {result.moves.map(m=><div key={m.from}>本机 #{m.from} → #{m.to}</div>)}
    </details>}
    {result.blocked && <p role="alert" className="sync-notice">合并已停止。{result.blocked}。两端数据仍保留，请核对来源或重新选择。</p>}
    {merged && totals && <>
      <strong>合并后 · 净持仓 {totals.netQty} 股 · 已实现 {centsToYuan(totals.profitCents)} 元</strong>
      <SyncDifferences title="相对云端" changes={differences(cloud,merged)} />
      <Button block type="primary" disabled={busy} onClick={()=>submit(merged)}>确认合并</Button>
    </>}
  </div>
}
