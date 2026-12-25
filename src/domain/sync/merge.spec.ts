import { describe, expect, it } from 'vitest'
import { buildManualRecord } from '../manual'
import { baseTMarker } from '../gridStrategy'
import type { RawRecord } from '../types'
import { tradeFacts } from '../booking'
import { content, ledgerForSync, type SyncDocument } from './document'
import { buy, change, fixture, id } from './fixture'
import { mergeDocuments, type Choice } from './merge'
import { disambiguate } from './remap'

function choose(base: SyncDocument,a: SyncDocument,b: SyncDocument,value: Choice) {
  const { conflicts } = mergeDocuments(base,a,b)
  return mergeDocuments(base,a,b,new Map(conflicts.map(c=>[c.id,value])))
}
function sale(n: number,qty: number,price: string): RawRecord {
  const v = buildManualRecord({kind:'sell', stockName:'柳工', date:'2026-12-23', price, qty:String(qty), rebuyPrice:'8.10'},n)
  return {...v.record, importKey:id()}
}
function book(d:SyncDocument, price:string, externalRef?:string) {
  return change(d,s=>{
    const v = buy(100002,price)
    s.records.push(v)
    s.bookingReceipts!.push({id:id(),kind:'buy',stockName:v.stockName,qty:100,priceCents:v.buyPriceCents!,at:5,
      date:'2026-12-22',payload:'original',recordRows:[v.sourceRow],executionIds:[], externalRef})
    s.auditLogs.push({id:1,entity:'record',entityId:'record:100002',at:6,field:'新增',oldValue:'',newValue:price,source:'buy'})
  })
}

describe('共同版本三方合并', () => {
  it('改不同记录、增删计划、设置修改都保留，不依赖客户端时间', () => {
    const d = change(fixture(),s=>s.plans.push({id:'plan:target:lot:100001',refId:'target:lot:100001',kind:'sell',priceCents:950,qty:100,at:1}))
    const a = change(d,s=>{s.records[0].buyPriceCents=810; s.records[0].editedAt=900; s.settings.deriveSellPrice=true})
    const b = change(d,s=>{s.records[1].buyPriceCents=875; s.plans=[]})
    const result=mergeDocuments(d,a,b)
    expect(result.conflicts).toHaveLength(0)
    expect(result.blocked).toBeUndefined()
    expect(result.document!.snapshot.records.map(v=>v.buyPriceCents)).toEqual([810,875])
    expect(result.document!.snapshot.plans).toEqual([])
    expect(result.document!.snapshot.settings.deriveSellPrice).toBe(true)
    expect(content(mergeDocuments(d,b,a).document!.snapshot)).toBe(content(result.document!.snapshot))
  })
  it('同一结果只计一次，编辑时刻不能作为覆盖依据', () => {
    const d=fixture()
    const edited=(at:number) => change(d,s=>{s.records[0].buyPriceCents=813;s.records[0].editedAt=at})
    const result=mergeDocuments(d,edited(200),edited(300))
    expect(result.conflicts).toHaveLength(0)
    expect(result.document?.snapshot.records).toHaveLength(2)
    expect(result.document?.snapshot.records[0].buyPriceCents).toBe(813)
  })
  it('行号重用时不能把新交易错接到原来的修改或挂单', () => {
    const d=fixture(), a=change(d,s=>{s.records[0]=buy(100000,'8.15')})
    const b=change(d,s=>{s.records[0].buyPriceCents=815})
    expect(mergeDocuments(d,a,b).conflicts[0].reasons.join()).toContain('复用')
    expect(choose(d,a,b,'local').document?.identities['records:100000']).toBe(a.identities['records:100000'])
    const c=change(d,s=>s.plans.push({id:'plan:target:lot:100000',kind:'sell',refId:'target:lot:100000',priceCents:880,qty:100,at:10}))
    expect(mergeDocuments(d,a,c).document).toBeUndefined()
    expect(choose(d,a,c,'local').document?.snapshot.plans).toHaveLength(0)
    const rekey=change(d,s=>{s.records[0].sourceRow=100002})
    rekey.identities['records:100002']=d.identities['records:100000']
    expect(mergeDocuments(d,rekey,b).blocked).toContain('不同来源')
  })
  it('两端同时删除且删除前有不同修改时仍需核对',()=>{
    const d=fixture(), a=change(d,s=>{s.records[0].deletedAt=3})
    const b=change(d,s=>{s.records[0].deletedAt=6})
    expect(mergeDocuments(d,a,b).conflicts).toHaveLength(0)
    b.snapshot.records[0].buyPriceCents=852
    expect(mergeDocuments(d,a,b).conflicts[0].reasons.join()).toContain('删除前')
  })
  it('同一成交的不同分配不可拼成未经确认的第三种内容',()=>{
    const d=change(fixture(),s=>{
      s.records[1].buyPriceCents=840
      s.bookingReceipts!.push({id:'split',kind:'buy',stockName:'柳工',qty:200,priceCents:840,at:1,date:'2026-12-22',payload:'{}',recordRows:[100000,100001],executionIds:[]})
    })
    const a=change(d,s=>{s.records[0].buyPriceCents=830}), b=change(d,s=>{s.records[1].buyPriceCents=870})
    const result=mergeDocuments(d,a,b)
    expect(result.document).toBeUndefined()
    expect(result.conflicts[0].reasons.join()).toContain('分配')
    expect(choose(d,a,b,'both').document).toBeUndefined()
    expect(choose(d,a,b,'local').document?.snapshot.records.map(v=>v.buyPriceCents)).toEqual([830,840])
    expect(choose(d,a,b,'cloud').document?.snapshot.records.map(v=>v.buyPriceCents)).toEqual([840,870])
  })
  it('同一命令同一分配只入账一次，不能用本机毫秒时间给两笔独立手工成交去重',()=>{
    const d=fixture(), a=book(d,'8.49')
    const b=change(book(d,'8.49'),s=>{
      s.bookingReceipts![0].id=a.snapshot.bookingReceipts![0].id
      s.bookingReceipts![0].at=6
    })
    const result=mergeDocuments(d,a,b)
    expect(result.blocked).toBeUndefined()
    expect(result.conflicts).toHaveLength(0)
    expect(result.document?.snapshot.records).toHaveLength(3)
    expect(result.document?.snapshot.bookingReceipts).toHaveLength(1)
    const manual=()=>change(d,s=>s.records.push({...buy(100002,'8.49'),importKey:'manual:same-time'}))
    expect(mergeDocuments(d,manual(),manual()).conflicts[0].allowBoth).toBe(true)
  })
  it('同笔不同改需逐组确认，保留另一端未冲突记录', () => {
    const d=fixture(), a=change(d,s=>{s.records[0].buyPriceCents=800}), b=change(d,s=>{s.records[0].buyPriceCents=811;s.records[1].buyPriceCents=891})
    const result=mergeDocuments(d,a,b)
    expect(result.document).toBeUndefined()
    expect(result.conflicts).toHaveLength(1)
    expect(result.conflicts[0].allowBoth).toBe(false)
    expect(choose(d,a,b,'both').document).toBeUndefined()
    expect(choose(d,a,b,'local').document!.snapshot.records.map(v=>v.buyPriceCents)).toEqual([800,891])
    expect(choose(d,a,b,'cloud').document!.snapshot.records.map(v=>v.buyPriceCents)).toEqual([811,891])
  })
  it('一端物理删、一端未动可合并，删除与修改冲突', () => {
    const d=fixture(), a=change(d,s=>{s.records.shift()}), b=change(d,s=>{s.records[0].buyPriceCents=855})
    expect(mergeDocuments(d,a,d).document?.snapshot.records).toHaveLength(1)
    expect(mergeDocuments(d,a,b).conflicts[0].reasons.join()).toContain('删除')
    expect(choose(d,a,b,'cloud').document?.snapshot.records).toHaveLength(2)
  })
  it('删除与新增卖出发生冲突，选择分支会连同回执一起处理', () => {
    const d=fixture(), a=change(d,s=>{s.records[0].deletedAt=5})
    const b=change(d,s=>{
      s.records.push({...sale(100002,50,'9.20'),soldLotId:'lot:100000',buyPriceCents:840})
      s.bookingReceipts!.push({id:'s1',kind:'sell',qty:50,stockName:'柳工',priceCents:920,at:1,date:'2026-12-23',payload:'{}',recordRows:[100002],executionIds:[]})
    })
    const c=mergeDocuments(d,a,b).conflicts[0]
    expect(c.reasons.join()).toContain('来源已删除')
    expect(c.cloud).toHaveLength(2)
    const removed=choose(d,a,b,'local').document!.snapshot
    expect(removed.bookingReceipts).toEqual([])
    expect(removed.records).toHaveLength(2)
    expect(removed.records[0].deletedAt).toBe(5)
    const kept=choose(d,a,b,'cloud').document!.snapshot
    expect(kept.bookingReceipts).toHaveLength(1)
    expect(kept.records).toHaveLength(3)
  })
  it('删除与新增挂单计划关联冲突，不能留下悬空计划', () => {
    const d=fixture(), a=change(d,s=>{s.records[0].deletedAt=5})
    const b=change(d,s=>s.plans.push({id:'plan:target:lot:100000',kind:'sell',refId:'target:lot:100000',priceCents:880,qty:100,at:10}))
    expect(mergeDocuments(d,a,b).conflicts).toHaveLength(1)
    expect(choose(d,a,b,'local').document?.snapshot.plans).toHaveLength(0)
  })
  it('两端离线新增的交易和自增审计同号，保留双份记录、凭据、引用与稳定身份', () => {
    const d=fixture(),a=book(d,'9.01'),b=book(d,'9.02')
    const result=mergeDocuments(d,a,b)
    expect(result.blocked).toBeUndefined()
    expect(result.moves).toEqual([{from:100002,to:100003}])
    const merged=result.document!, s=merged.snapshot
    expect(s.records.map(r=>r.buyPriceCents)).toEqual([840,850,902,901])
    expect(merged.identities['records:100003']).toBe(a.identities['records:100002'])
    expect(merged.identities['records:100002']).toBe(b.identities['records:100002'])
    expect(s.auditLogs.map(l=>[l.id,l.entityId])).toEqual([[1,'record:100002'],[2,'record:100003']])
    expect(s.bookingReceipts!.find(c=>c.priceCents===901)!.recordRows).toEqual([100003])
    expect(s.bookingReceipts!.every(c=>c.payload==='original')).toBe(true)
    expect(tradeFacts(s.records,s.rebuyExecutions,s.bookingReceipts)).toHaveLength(4)
    expect(ledgerForSync(s).totals.netQty).toBe(400)
    expect(a.snapshot.records.at(-1)!.sourceRow).toBe(100002)
  })
  it('相同日期价量的独立成交需要确认，可核实为两笔，券商凭据相同则只能选一端', () => {
    const d=fixture(),a=book(d,'9.01'),b=book(d,'9.01')
    expect(mergeDocuments(d,a,b).conflicts[0].allowBoth).toBe(true)
    expect(choose(d,a,b,'both').document?.snapshot.records).toHaveLength(4)
    const chosen=choose(d,a,b,'cloud').document?.snapshot
    expect(chosen?.records).toHaveLength(3)
    expect(chosen?.bookingReceipts).toHaveLength(1)
    const c=book(d,'8.21','broker:001'),e=book(d,'8.22','broker:001')
    expect(mergeDocuments(d,c,e).conflicts[0].allowBoth).toBe(false)
    expect(choose(d,c,e,'both').document).toBeUndefined()
  })
  it('卖出合计超出来源批次，即使选择保留双方也不能提交', () => {
    const d=fixture()
    const sales=(price:string) => change(d,s=>s.records.push({...sale(100002,70,price),soldLotId:'lot:100000',buyPriceCents:840}))
    const result=choose(d,sales('9.05'),sales('9.06'),'both')
    expect(result.document).toBeUndefined()
    expect(result.blocked).toBeTruthy()
  })
  it('回补合计超额时不生成可提交文档', () => {
    const d=change(fixture(),s=>s.records.push(sale(100002,100,'8.60')))
    const rebuy=(priceCents:number) => change(d,s=>s.rebuyExecutions.push({id:id(),orderId:'rb:sell:100002',sellExecId:'sell:100002',stockId:'stock:柳工',stockName:'柳工',qty:80,priceCents,rewardQty:0,groupKeyAtExecution:'柳工',at:Date.now()}))
    const result=choose(d,rebuy(810),rebuy(808),'both')
    expect(result.document).toBeUndefined()
    expect(result.blocked).toBeTruthy()
  })
  it('碎步T一端设目标、另一端成交须核对，保留两端时只计一次真实成交', () => {
    const d = change(fixture(), s => {
      s.records.push(sale(100002,2000,'8.08'))
      s.extraTargets.push(baseTMarker('stepT',100002,808,810,1))
    })
    const target = { id:'buytarget:100002:goal:a', sellRow:100002, priceCents:791, qty:2000, at:2 }
    const a = change(d, s => s.buyTargets.push(target))
    const b = change(d, s => s.rebuyExecutions.push({ id:'exec:remote', orderId:'rb:sell:100002', sellExecId:'sell:100002',
      stockId:'stock:柳工', stockName:'柳工', qty:400, priceCents:789, rewardQty:0, groupKeyAtExecution:'stock:柳工|810',
      buyTargetId:'default:rb:sell:100002', at:Date.UTC(2026,11,24,4) }))
    const pending = mergeDocuments(d,a,b)
    expect(pending.document).toBeUndefined()
    expect(pending.conflicts).toHaveLength(1)
    const both = choose(d,a,b,'both').document!
    expect(both.snapshot.rebuyExecutions).toHaveLength(1)
    expect(ledgerForSync(both.snapshot).buySplits).toMatchObject([{ strategyMode:'stepT', priceCents:791, qty:1600 }])
    const other = change(d, s => s.buyTargets.push({ ...target, id:'buytarget:100002:goal:b', priceCents:785 }))
    expect(choose(d,a,other,'both').document).toBeUndefined()
    expect(choose(d,a,other,'cloud').document?.snapshot.buyTargets).toEqual(other.snapshot.buyTargets)
  })
  it('回本链切碎步T与另一端调整多批挂钩冲突，模式、挂钩、归属和审计必须整组取舍', () => {
    const base = change(fixture(), snapshot => {
      snapshot.records.push(sale(100002,150,'8.20'),buy(100003,'8.17'))
      snapshot.hedges.push({ id:'hedge:100002', sellRow:100002, items:[{ row:100000, qty:100 },{ row:100001, qty:50 }], at:1 })
      snapshot.chainLinks.push({ id:'chainlink:100002', anchorRow:100002, stockName:'柳工', memberRows:[100003], closedAt:null, at:1 })
    })
    const local = change(base, snapshot => {
      snapshot.hedges = []
      snapshot.chainLinks = []
      snapshot.extraTargets.push(baseTMarker('stepT',100002,820,810,2))
      snapshot.auditLogs.push({ id:1, entity:'order', entityId:'grid-mode:100002', field:'先卖后买模式', oldValue:'低位回本', newValue:'碎步T', source:'grid', at:2 })
    })
    const cloud = change(base, snapshot => {
      snapshot.hedges[0].items = [{ row:100000, qty:50 },{ row:100001, qty:100 }]
      snapshot.auditLogs.push({ id:2, entity:'record', entityId:'record:100002', field:'挂钩分配', oldValue:'100/50', newValue:'50/100', source:'hedge', at:3 })
      snapshot.settings.deriveSellPrice = true
    })
    const pending = mergeDocuments(base,local,cloud)
    expect(pending.conflicts).toHaveLength(1)
    expect(pending.conflicts[0].allowBoth).toBe(false)
    expect(choose(base,local,cloud,'both').document).toBeUndefined()
    const step = choose(base,local,cloud,'local').document!.snapshot
    expect(step).toMatchObject({ hedges:[], chainLinks:[], extraTargets:local.snapshot.extraTargets, auditLogs:local.snapshot.auditLogs })
    expect(step.settings.deriveSellPrice).toBe(true)
    expect(ledgerForSync(step).buySplits).toContainEqual(expect.objectContaining({ sourceRow:100002, strategyMode:'stepT', qty:150 }))
    const repair = choose(base,local,cloud,'cloud').document!.snapshot
    expect(content(repair)).toBe(content(cloud.snapshot))
  })
  it('碎步T切换与另一端把该卖单新归为链成员冲突，不能同时保留', () => {
    const base = change(fixture(), snapshot => snapshot.records.push(sale(100002,100,'8.20'),sale(100003,100,'8.30')))
    const local = change(base, snapshot => snapshot.extraTargets.push(baseTMarker('stepT',100003,830,810,2)))
    const cloud = change(base, snapshot => snapshot.chainLinks.push({ id:'chainlink:100002', anchorRow:100002,
      stockName:'柳工', memberRows:[100003], closedAt:null, at:3 }))
    const pending = mergeDocuments(base,local,cloud)
    expect(pending.document).toBeUndefined()
    expect(pending.conflicts).toHaveLength(1)
    expect(pending.conflicts[0].allowBoth).toBe(false)
    expect(content(choose(base,local,cloud,'local').document!.snapshot)).toBe(content(local.snapshot))
    expect(content(choose(base,local,cloud,'cloud').document!.snapshot)).toBe(content(cloud.snapshot))
  })
  it('切换碎步T与重开原链并新增成员冲突，新增成交、回执和链审计一起取舍', () => {
    const base = change(fixture(), snapshot => {
      snapshot.records.push(sale(100002,150,'8.20'),buy(100003,'8.17'))
      snapshot.chainLinks.push({ id:'chainlink:100002', anchorRow:100002, stockName:'柳工', memberRows:[100003], closedAt:1, at:1 })
    })
    const local = change(base, snapshot => {
      snapshot.chainLinks = []
      snapshot.extraTargets.push(baseTMarker('stepT',100002,820,810,2))
    })
    const cloud = change(base, snapshot => {
      snapshot.records.push(buy(100004,'8.11'))
      snapshot.chainLinks[0] = { ...snapshot.chainLinks[0], memberRows:[100003,100004], closedAt:null, at:3 }
      snapshot.bookingReceipts!.push({ id:'new-chain-buy', kind:'buy', stockName:'柳工', qty:100, priceCents:811,
        date:'2026-12-22', at:3, payload:'{}', recordRows:[100004], executionIds:[] })
      snapshot.auditLogs.push(
        { id:1, entity:'chain', entityId:'chainlink:chainlink:100002', field:'重开回本链', source:'chain', oldValue:'已结束', newValue:'进行中', at:2 },
        { id:2, entity:'chain', entityId:'chainlink:100002', field:'新增并归属', source:'booking', oldValue:'', newValue:'record:100004', at:3 },
        { id:3, entity:'record', entityId:'record:100004', field:'新增买入', source:'create', oldValue:'', newValue:'柳工 811', at:3 },
      )
    })
    const pending = mergeDocuments(base,local,cloud)
    expect(pending.conflicts).toHaveLength(1)
    expect(pending.conflicts[0].allowBoth).toBe(false)
    expect(content(choose(base,local,cloud,'local').document!.snapshot)).toBe(content(local.snapshot))
    expect(content(choose(base,local,cloud,'cloud').document!.snapshot)).toBe(content(cloud.snapshot))
  })
  it('同一卖单自动关联多批高位时，切碎步T和整链转底仓做T只能选一端', () => {
    const base = change(fixture(), snapshot => {
      snapshot.records.push(sale(100002,200,'8.20'))
      snapshot.rebuyExecutions.push({ id:'exec:paired', orderId:'rb:sell:100002', sellExecId:'sell:100002', stockId:'stock:柳工',
        stockName:'柳工', qty:200, priceCents:810, rewardQty:0, groupKeyAtExecution:'stock:柳工|810', at:Date.UTC(2026,11,24,4) })
    })
    const preview = ledgerForSync(base.snapshot).chainConversionPreviews.get('chain:100002')
    if (!preview || 'reason' in preview) throw new Error(preview?.reason ?? '缺失回本链')
    expect(preview.conversion.sellSlices).toHaveLength(2)
    const local = change(base, snapshot => snapshot.extraTargets.push(baseTMarker('stepT',100002,820,810,2)))
    const cloud = change(base, snapshot => snapshot.chainConversions!.push({ ...preview.conversion, at:3 }))
    const pending = mergeDocuments(base,local,cloud)
    expect(pending.conflicts).toHaveLength(1)
    expect(pending.conflicts[0].allowBoth).toBe(false)
    expect(content(choose(base,local,cloud,'local').document!.snapshot)).toBe(content(local.snapshot))
    expect(content(choose(base,local,cloud,'cloud').document!.snapshot)).toBe(content(cloud.snapshot))
  })
  it('切换碎步T后保留其他卖单的旧分配，另一端手工挂钩仍独立保留并优先', () => {
    const base = change(fixture(), snapshot => {
      snapshot.records.push(sale(100002,100,'8.20'),sale(100003,100,'8.30'))
    })
    const preserved = { id:'hedge:100003', sellRow:100003, items:[{ row:100000, qty:100 }], at:0 }
    expect(ledgerForSync(base.snapshot).effectiveHedges).toContainEqual(preserved)
    const local = change(base, snapshot => {
      const marker = baseTMarker('stepT',100002,820,810,2)
      marker.strategy!.preservedHedges = [preserved]
      snapshot.extraTargets.push(marker)
    })
    const manual = { ...preserved, items:[{ row:100001, qty:100 }], at:3 }
    const cloud = change(base, snapshot => snapshot.hedges.push(manual))
    const result = mergeDocuments(base,local,cloud)
    expect(result.conflicts).toHaveLength(0)
    expect(result.blocked).toBeUndefined()
    const merged = result.document!.snapshot
    expect(merged.extraTargets[0].strategy?.preservedHedges).toEqual([preserved])
    expect(merged.hedges).toEqual([manual])
    expect(ledgerForSync(merged).effectiveHedges).toEqual([manual])
  })
  it('保留分配的卖出或高位来源在另一端删除须确认，无关设置仍合并', () => {
    const base = change(fixture(), snapshot => {
      snapshot.records.push(sale(100002,100,'8.20'),sale(100003,100,'8.30'))
    })
    const local = change(base, snapshot => {
      const marker = baseTMarker('stepT',100002,820,810,2)
      marker.strategy!.preservedHedges = [{ id:'hedge:100003', sellRow:100003, items:[{ row:100000, qty:100 }], at:0 }]
      snapshot.extraTargets.push(marker)
    })
    for (const removed of [100000,100003]) {
      const cloud = change(base, snapshot => {
        snapshot.records = snapshot.records.filter(row => row.sourceRow !== removed)
        snapshot.settings.deriveSellPrice = true
      })
      const pending = mergeDocuments(base,local,cloud)
      expect(pending.conflicts).toHaveLength(1)
      expect(pending.conflicts[0].allowBoth).toBe(false)
      expect(pending.conflicts[0].cloud.map(row => row.key)).toEqual([
        'records:' + removed,
      ])
      const keep = choose(base,local,cloud,'local').document!.snapshot
      expect(keep.extraTargets).toEqual(local.snapshot.extraTargets)
      expect(keep.records).toEqual(local.snapshot.records)
      expect(keep.settings.deriveSellPrice).toBe(true)
      expect(content(choose(base,local,cloud,'cloud').document!.snapshot)).toBe(content(cloud.snapshot))
    }
  })
  it('碎步T同号新增时保留模式、目标和成交来源的对应关系', () => {
    const d = fixture()
    const a = change(d, s => {
      s.records.push(sale(100002,2000,'8.08'))
      s.extraTargets.push(baseTMarker('stepT',100002,808,810,1))
      s.buyTargets.push({ id:'buytarget:100002:goal:a', sellRow:100002, priceCents:791, qty:2000, at:2 })
      s.rebuyExecutions.push({ id:'exec:local', orderId:'rb:sell:100002', sellExecId:'sell:100002', stockId:'stock:柳工',
        stockName:'柳工', qty:400, priceCents:791, rewardQty:0, groupKeyAtExecution:'stock:柳工|810',
        buyTargetId:'buytarget:100002:goal:a', stepTargetFilled:false, at:Date.UTC(2026,11,24,4) })
    })
    const b = change(d, s => s.records.push(buy(100002,'8.12')))
    const merged = mergeDocuments(d,a,b).document!.snapshot
    expect(merged.extraTargets).toMatchObject([{ id:'grid-mode:100003', lotId:'lot:100003',
      strategy:{ groupId:'grid-mode:100003', sellRow:100003, variant:'stepT' } }])
    expect(merged.rebuyExecutions[0]).toMatchObject({ buyTargetId:'buytarget:100003:goal:a', stepTargetFilled:false })
    expect(ledgerForSync(merged).buySplits).toMatchObject([{ sourceRow:100003, strategyMode:'stepT', qty:1600 }])
  })
  it('撞号迁移时碎步T标记中的旧高位分配随卖单和买入来源移动', () => {
    const base = fixture()
    const local = change(base, snapshot => {
      snapshot.records.push(sale(100002,100,'8.20'),sale(100003,100,'8.30'),buy(100004,'8.60'))
      const marker = baseTMarker('stepT',100002,820,810,2)
      marker.strategy!.preservedHedges = [{ id:'hedge:100003', sellRow:100003, items:[{ row:100004, qty:100 }], at:0 }]
      snapshot.extraTargets.push(marker)
    })
    const cloud = change(base, snapshot => snapshot.records.push(buy(100002,'8.10'),buy(100003,'8.12'),buy(100004,'8.14')))
    const result = mergeDocuments(base,local,cloud)
    expect(result.blocked).toBeUndefined()
    expect(result.conflicts).toHaveLength(0)
    const merged = result.document!.snapshot
    expect(merged.extraTargets).toMatchObject([{
      id:'grid-mode:100005', lotId:'lot:100005', strategy:{ sellRow:100005, preservedHedges:[{
        id:'hedge:100006', sellRow:100006, items:[{ row:100007, qty:100 }],
      }] },
    }])
    expect(ledgerForSync(merged).effectiveHedges).toMatchObject([{ sellRow:100006, items:[{ row:100007, qty:100 }] }])
    expect(result.document?.identities['records:100007']).toBe(local.identities['records:100004'])
  })
  it('换行号后所有拆买、回补、挂钩、计划、合并与回本链引用仍指向原交易', () => {
    const d=fixture()
    const a=change(d,s=>{
      s.records.push(sale(100002,100,'8.80'),buy(100003,'8.40'))
      s.hedges.push({id:'hedge:100002',sellRow:100002,items:[{row:100000,qty:100}],at:1})
      s.merges.push({id:'merge:100000',stockName:'柳工',priceCents:840,rows:[100000,100003],at:1})
      s.chainLinks.push({id:'chainlink:100002',anchorRow:100002,stockName:'柳工',memberRows:[100003],at:1,closedAt:null})
      s.buyTargets.push({id:'buytarget:100002:1',sellRow:100002,priceCents:810,qty:100,at:1})
      s.plans.push({id:'plan:rb:sell:100002#buytarget:100002:1',refId:'rb:sell:100002#buytarget:100002:1',priceCents:820,qty:100,kind:'buy',at:1})
      s.rebuyExecutions.push({id:'exec:original',orderId:'rb:sell:100002',sellExecId:'sell:100002',buyTargetId:'buytarget:100002:1',stockId:'stock:柳工',stockName:'柳工',qty:50,priceCents:818,rewardQty:0,groupKeyAtExecution:'柳工',at:1})
      s.auditLogs.push({id:1,entity:'chain',entityId:'chainlink:100002',field:'新增并归属',oldValue:'',newValue:'record:100003',source:'booking',at:1})
    })
    const b=change(d,s=>s.records.push(buy(100002,'8.12'),buy(100003,'8.11')))
    const s=disambiguate(d,a,b).local.snapshot
    expect(s.merges[0].rows).toEqual([100000,100005])
    expect(s.chainLinks[0]).toMatchObject({anchorRow:100004,id:'chainlink:100004',memberRows:[100005]})
    expect(s.hedges[0].id).toBe('hedge:100004')
    expect(s.plans[0].id).toBe('plan:rb:sell:100004#buytarget:100004:1')
    expect(s.buyTargets[0].id).toBe('buytarget:100004:1')
    expect(s.rebuyExecutions[0]).toMatchObject({id:'exec:original',sellExecId:'sell:100004',orderId:'rb:sell:100004',buyTargetId:'buytarget:100004:1'})
    expect(s.auditLogs[0].entityId).toBe('chainlink:100004')
  })
})
