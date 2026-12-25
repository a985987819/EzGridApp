/**
 * 挂单按股票和有效售价自动汇总，保留每个来源实际贡献的数量。
 * merges 仅兼容旧关联与计划引用；解除手工关联不再取消同价自动汇总。
 */
import type { Lot, LotMergeLink, SellTarget, TradePlan } from './types'

interface SellPlanMember {
  key: string
  qty: number
  availableQty: number
}

/** 挂单页待卖清单的一行：可能是单笔，也可能是合并组里同一价位的几笔 */
export interface TargetRow {
  /** 单笔 = target id；合并 = merge:<组 id>|<目标价>（计划价也挂在这个 ref 上） */
  key: string
  targets: SellTarget[]
  /** 成员批次行号（合并行是全部贡献者；单笔行是 0~1 个） */
  lotRows: number[]
  lotIds: string[]
  priceCents: number
  qty: number
  amountCents: number
  /** 所有改单应用前、各来源当前剩余推荐量及其原目标金额。纯展示。 */
  originalQty?: number
  originalAmountCents?: number
  expectProfitCents: number
  /** 是否真的合并了 ≥2 笔 */
  merged: boolean
  /** 点击 / data-row 用：合并行取最早买入的那笔 */
  anchorRow: number
  /** 合并后取最早的买入日期（YYYY-MM-DD） */
  earliestBuyDate: string | null
  buyPriceCents: number | null
  planPriceCents: number | null
  planQty: number | null
  /** 改单写回原组或逐笔目标。组计划可继续使用当前限量下未显示的来源。 */
  planMembers: SellPlanMember[]
  /**
   * V9.55：这条行**读过哪些计划 refId**（包括改价后继续追的那串 `sell:股票:价`）。
   * 「清除改单」要按这张清单逐个删——行 key 是当前价派生的，改完价就换身份了，
   * 只删当前 key 会删不到任何东西（按钮点了没反应）。
   */
  planRefs: string[]
}

/** 行号 → 合并组：只有「还有 ≥2 笔在卖」的组才返回 */
export function activeMergeGroupOf(
  merges: readonly LotMergeLink[],
  lots: readonly Lot[],
): Map<number, LotMergeLink> {
  const lotByRow = new Map<number, Lot>()
  for (const l of lots) {
    if (l.id !== `lot:${l.sourceRow}`) continue
    if (l.remainingQty <= 0) continue
    lotByRow.set(l.sourceRow, l)
  }
  const byRow = new Map<number, LotMergeLink>()
  for (const m of merges) {
    const members = m.rows
      .map((r) => lotByRow.get(r))
      .filter(
        (l): l is Lot => Boolean(l && l.stockName === m.stockName && l.buyPriceCents === m.priceCents),
      )
    if (members.length < 2) continue
    for (const l of members) byRow.set(l.sourceRow, m)
  }
  return byRow
}

/** 比日期：空值排最后 */
function earlier(a: string | null, b: string | null): string | null {
  if (a === null) return b
  if (b === null) return a
  return a <= b ? a : b
}

export function mergeTargetRows(opts: {
  targets: readonly SellTarget[]
  lots: readonly Lot[]
  merges: readonly LotMergeLink[]
  plans?: readonly TradePlan[]
}): TargetRow[] {
  const { targets, lots, merges, plans = [] } = opts
  const byId = new Map(lots.map((l)=>[l.id,l]))
  const sellPlans = new Map(plans.filter(plan => plan.kind === 'sell').map(plan => [plan.refId, plan]))
  const groups = activeMergeGroupOf(merges,lots)
  const groupBudget = new Map<string, number>()
  const upstreamBudget = new Map<string, number>()
  const ordinaryOriginCounts = new Map<string, number>()
  const buckets = new Map<string, { qty: number; amountCents: number; members: Map<string, SellPlanMember>; planRefs: Set<string>; row?: TargetRow }>()
  const rows: TargetRow[]=[]
  for(const t of targets) {
    const l=byId.get(t.lotId)
    if(!l || l.remainingQty<=0) continue
    const legacy=groups.get(l.sourceRow)
    const ref=legacy ? `${legacy.id}@${t.priceCents}` : t.id
    const autoRef=`sell:${t.stockName}:${t.priceCents}`
    if (!t.strategyMode) ordinaryOriginCounts.set(autoRef, (ordinaryOriginCounts.get(autoRef) ?? 0) + 1)
    const singlePlan = sellPlans.get(t.id)
    const groupPlans: TradePlan[]=[]
    const groupPlan = t.strategyMode ? undefined : sellPlans.get(autoRef) ?? (ref !== t.id ? sellPlans.get(ref) : undefined)
    if(groupPlan)groupPlans.push(groupPlan)
    let p=groupPlan?.priceCents ?? singlePlan?.priceCents ?? t.planPriceCents ?? t.priceCents
    // 计划改价后可能与另一档合并；随后对这档设置的更新计划也必须覆盖所有来源。
    for (let i = 0; !t.strategyMode && i < sellPlans.size; i++) {
      const next = sellPlans.get(`sell:${t.stockName}:${p}`)
      if (!next || groupPlans.includes(next) || next.at < (groupPlans.at(-1)?.at ?? 0)) break
      groupPlans.push(next)
      p=next.priceCents
    }
    const lastGroup = groupPlans.at(-1)
    let q=Math.min(t.qty,singlePlan?.qty ?? t.planQty ?? t.qty)
    // 当前贡献受所有计划限制。可增加量只去掉本次要更新的最后一层限量。
    let availableQty = lastGroup ? q : t.qty
    for (const plan of groupPlans) {
      q = Math.min(q, groupBudget.get(plan.refId) ?? plan.qty)
      if (plan !== lastGroup) availableQty = Math.min(availableQty, upstreamBudget.get(plan.refId) ?? plan.qty)
    }
    for (const plan of groupPlans) {
      groupBudget.set(plan.refId, (groupBudget.get(plan.refId) ?? plan.qty) - q)
      if (plan !== lastGroup) upstreamBudget.set(plan.refId, (upstreamBudget.get(plan.refId) ?? plan.qty) - availableQty)
    }
    // V9.98（用户口径）：底仓做T/低位回本等显式策略档也参与同股同价合并——
    // 只要「应该卖出的卖出价」相同（同股同价 p）就并成一条，来源逐条保留。
    const key=`sell:${t.stockName}:${p}`
    const bucket = buckets.get(key) ?? { qty: 0, amountCents: 0, members: new Map<string, SellPlanMember>(), planRefs: new Set<string>() }
    buckets.set(key, bucket)
    bucket.qty += t.qty
    bucket.amountCents += t.priceCents * t.qty
    if (singlePlan) bucket.planRefs.add(singlePlan.refId)
    for (const plan of groupPlans) bucket.planRefs.add(plan.refId)
    // 更新最后生效的组计划即可改动整组。更早的组计划和逐笔限量仍生效。
    const memberKey = lastGroup?.refId ?? t.id
    const member = bucket.members.get(memberKey) ?? { key: memberKey, qty: 0, availableQty: 0 }
    member.qty += q
    member.availableQty += availableQty
    bucket.members.set(memberKey, member)
    if(q<=0)continue
    const hasPlan=groupPlans.length>0 || Boolean(singlePlan) || t.planPriceCents!=null
    const hit = bucket.row
    if(hit) {
      hit.targets.push({...t,qty:q}); hit.lotIds.push(t.lotId)
      if(!hit.lotRows.includes(l.sourceRow))hit.lotRows.push(l.sourceRow)
      hit.qty+=q;hit.amountCents+=p*q;hit.expectProfitCents+=(p-l.buyPriceCents)*q
      if(l.buyDate && (!hit.earliestBuyDate || l.buyDate<hit.earliestBuyDate || (l.buyDate===hit.earliestBuyDate && l.sourceRow<hit.anchorRow)))hit.anchorRow=l.sourceRow
      hit.earliestBuyDate=earlier(hit.earliestBuyDate,l.buyDate)
      hit.merged=true
      if(hasPlan)hit.planPriceCents=p
      if(hit.buyPriceCents!==l.buyPriceCents)hit.buyPriceCents=null
    } else {
      bucket.row = {key,targets:[{...t,qty:q}],lotRows:[l.sourceRow],lotIds:[l.id],priceCents:p,qty:q,amountCents:p*q,
        expectProfitCents:(p-l.buyPriceCents)*q,merged:false,anchorRow:l.sourceRow,earliestBuyDate:l.buyDate,
        buyPriceCents:l.buyPriceCents,planPriceCents:hasPlan ? p : null,planQty:null,planMembers:[],planRefs:[]}
      rows.push(bucket.row)
    }
  }
  for(const r of rows) {
    const bucket = buckets.get(r.key)!
    r.originalQty = bucket.qty
    r.originalAmountCents = bucket.amountCents
    r.planRefs = [...bucket.planRefs]
    r.planMembers = [...bucket.members.values()].filter(member => member.qty > 0)
    const canUseGroup = r.merged && r.planPriceCents === null && ordinaryOriginCounts.get(r.key) === r.targets.length &&
      r.targets.every(t => !t.strategyMode && t.priceCents === r.priceCents)
    const legacy=groups.get(r.lotRows[0])
    const sameOriginalPrice=r.targets.every((t)=>t.priceCents===r.targets[0].priceCents)
    r.key=r.merged && sameOriginalPrice && legacy && r.lotRows.every((row)=>groups.get(row)?.id===legacy.id)
      ? `${legacy.id}@${r.targets[0].priceCents}` : r.merged ? `sell:${r.targets[0].stockName}:${sameOriginalPrice?r.targets[0].priceCents:r.priceCents}` : r.targets[0].id
    // 首次对未改单的普通同价整组限量，沿用原组身份，免得影响已经拆到其他价格的来源。
    if (canUseGroup) r.planMembers = [{ key: r.key, qty: r.qty, availableQty: r.qty }]
    if(r.planPriceCents!==null)r.planQty=r.qty
  }
  // 同一原价可能被各笔计划拆到多个新价，行身份必须与实际汇总档一一对应。
  const keyCounts=new Map<string,number>()
  for(const r of rows)keyCounts.set(r.key,(keyCounts.get(r.key)??0)+1)
  for(const r of rows)if((keyCounts.get(r.key)??0)>1)r.key=`sell:${r.targets[0].stockName}:${r.priceCents}`
  return rows.sort((a,b)=>a.priceCents-b.priceCents || a.key.localeCompare(b.key))
}
