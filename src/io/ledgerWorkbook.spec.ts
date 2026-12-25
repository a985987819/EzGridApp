import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { DEFAULT_STOCKS } from '../domain/defaults'
import { buildManualRecord } from '../domain/manual'
import { baseTMarker } from '../domain/gridStrategy'
import { prepareBackup } from '../domain/backup'
import { buildLedger } from '../domain/ledger'
import { snapshotViews, type LedgerSnapshot } from '../domain/ledgerSnapshot'
import { buildNanoIdIndex } from '../ui/nanoid'
import { exportLedgerWorkbook, parseLedgerWorkbook } from './ledgerWorkbook'
import { buildTemplateWorkbook, loadXlsx, parseCsvText, parseWorkbook } from './parseWorkbook'

const csv = await parseCsvText(readFileSync('tests/fixtures/26年网格记录-交易记录.csv', 'utf8'))
const base = (): LedgerSnapshot => ({
  schemaVersion: 11, exportedAt: '2026-10-27T12:00:00.000Z', settings: { deriveSellPrice: false },
  records: structuredClone(csv.records).map((r) => ({ ...r, batchId: 'batch:1000' })),
  stocks: structuredClone(DEFAULT_STOCKS), batches: [{ id: 'batch:1000', fileName: '原台账.csv', sheetName: 'Sheet1', importedAt: 1000, recordCount: 62, addedCount: 62 }],
  auditLogs: [], rebuyExecutions: [], hedges: [], chainLinks: [], merges: [], plans: [], extraTargets: [], buyTargets: [],
})
const parse = async (s: LedgerSnapshot) => (await parseLedgerWorkbook(await exportLedgerWorkbook(s)))!
async function edit(editWorkbook: (wb: import('xlsx').WorkBook, X: Awaited<ReturnType<typeof loadXlsx>>) => void, s = base()) {
  const X = await loadXlsx()
  const wb = X.read(await exportLedgerWorkbook(s), { type: 'array' })
  editWorkbook(wb, X)
  return new Uint8Array(X.write(wb, { type: 'array', bookType: 'xlsx' }))
}

describe('完整台账 Excel 往返', () => {
  it('碎步T、未买回目标、已成交来源在完整Excel恢复后仍独立', async () => {
    const { record } = buildManualRecord({ kind:'sell', stockName:'柳工', date:'2026-12-23', price:'8.08', qty:'2000', rebuyPrice:'7.51' },100000)
    const target = { id:'buytarget:100000:goal:a', sellRow:100000, priceCents:791, qty:2000, at:2 }
    const book = prepareBackup({ records:[record], extraTargets:[baseTMarker('stepT',100000,808,751,1)], buyTargets:[target],
      rebuyExecutions:[{ id:'exec:a', orderId:'rb:sell:100000', sellExecId:'sell:100000', stockId:'stock:柳工', stockName:'柳工',
        qty:400, priceCents:789, rewardQty:0, groupKeyAtExecution:'stock:柳工|751', buyTargetId:target.id, at:Date.UTC(2026,11,24,4) }] })
    const { snapshot } = await parse(book)
    expect(snapshot.extraTargets).toEqual(book.extraTargets)
    expect(snapshot.buyTargets).toEqual(book.buyTargets)
    const ledger = buildLedger(snapshot.records, snapshot.stocks, { ...snapshot, executions:snapshot.rebuyExecutions })
    expect(ledger.buySplits).toMatchObject([{ strategyMode:'stepT', qty:1600, priceCents:791, executedQty:400 }])
  })
  it('碎步T子单的完成标记在 JSON 和完整 Excel 往返，兼容缺列的历史文件', async () => {
    const { record } = buildManualRecord({ kind: 'sell', stockName: '柳工', date: '2026-12-23', price: '8.08', qty: '2000', rebuyPrice: '7.51' }, 100000)
    const target = { id: 'buytarget:100000:goal:a', sellRow: 100000, priceCents: 791, qty: 2000, at: 2 }
    const execution = { orderId: 'rb:sell:100000', sellExecId: 'sell:100000', stockId: 'stock:柳工', stockName: '柳工',
      priceCents: 789, rewardQty: 0, groupKeyAtExecution: 'stock:柳工|751', buyTargetId: target.id, at: Date.UTC(2026, 11, 24, 4) }
    const first = { ...execution, id: 'exec:a', qty: 400 }
    const last = { ...execution, id: 'exec:b', qty: 1600, at: execution.at + 1 }
    const book = prepareBackup({ records: [record], extraTargets: [baseTMarker('stepT', 100000, 808, 751, 1)], buyTargets: [target],
      rebuyExecutions: [{ ...first, stepTargetFilled: false }, { ...last, stepTargetFilled: true }] })
    expect(prepareBackup(JSON.parse(JSON.stringify(book))).rebuyExecutions).toEqual(book.rebuyExecutions)
    expect((await parse(book)).snapshot.rebuyExecutions).toEqual(book.rebuyExecutions)
    for (const stepTargetFilled of [null, 1, 'false']) {
      expect(() => prepareBackup({ ...book, rebuyExecutions: [{ ...first, stepTargetFilled }] })).toThrow('stepTargetFilled')
    }
    const modify = (remove: boolean) => edit((wb, X) => {
      const rows = X.utils.sheet_to_json<unknown[]>(wb.Sheets['回补成交'], { header: 1, raw: true, defval: null })
      const column = rows[0].indexOf('碎步T子单已完成')
      expect(column).toBeGreaterThan(0)
      if (remove) wb.Sheets['回补成交'] = X.utils.aoa_to_sheet(rows.map(row => row.filter((_, i) => i !== column)))
      else wb.Sheets['回补成交'][X.utils.encode_cell({ r: 1, c: column })] = { t: 'n', v: 1 }
    }, book)
    expect((await parseLedgerWorkbook(await modify(true)))!.snapshot.rebuyExecutions).toEqual([first, last])
    await expect(parseLedgerWorkbook(await modify(false))).rejects.toThrow('碎步T子单已完成')
  })
  it('完整Excel恢复碎步T保留的高位分配，其他卖单仍关联原批次', async () => {
    const stockName = '柳工'
    const high = buildManualRecord({ kind: 'buy', stockName, date: '2026-12-21', price: '12', qty: '100' }, 100000).record
    const low = buildManualRecord({ kind: 'buy', stockName, date: '2026-12-21', price: '11', qty: '100' }, 100001).record
    const switched = buildManualRecord({ kind: 'sell', stockName, date: '2026-12-22', price: '8.20', qty: '100', rebuyPrice: '7.63' }, 100002).record
    const kept = buildManualRecord({ kind: 'sell', stockName, date: '2026-12-23', price: '8.30', qty: '100', rebuyPrice: '7.73' }, 100003).record
    const records = [high, low, switched, kept]
    const preserved = { id: 'hedge:100003', sellRow: kept.sourceRow, items: [{ row: low.sourceRow, qty: 100 }], at: 0 }
    const marker = baseTMarker('stepT', switched.sourceRow, 820, 763, 1)
    marker.strategy!.preservedHedges = [preserved]
    const book = prepareBackup({ records, extraTargets: [marker] })

    expect(buildLedger(records, book.stocks).effectiveHedges).toContainEqual(preserved)
    expect(buildLedger(records, book.stocks, { extraTargets: [baseTMarker('stepT', switched.sourceRow, 820, 763, 1)] }).effectiveHedges)
      .toEqual([{ ...preserved, items: [{ row: high.sourceRow, qty: 100 }] }])

    const { snapshot, differences } = await parse(book)
    expect(snapshot.extraTargets).toEqual([marker])
    expect(snapshot.hedges).toEqual([])
    expect(differences).toEqual([])
    const ledger = buildLedger(snapshot.records, snapshot.stocks, { extraTargets: snapshot.extraTargets, hedges: snapshot.hedges })
    expect(ledger.effectiveHedges).toEqual([preserved])
    expect(ledger.targets).toMatchObject([{ lotId: 'lot:100000', priceCents: 1257, qty: 100 }])
    expect(ledger.orders).toMatchObject([
      { sourceRow: switched.sourceRow, strategyMode: 'stepT', remainingQty: 100 },
      { sourceRow: kept.sourceRow, strategyMode: 'repair', remainingQty: 100 },
    ])
  })
  it('导出标识计算口径3，同时继续读取口径2的历史文件', async () => {
    const X = await loadXlsx()
    const workbook = X.read(await exportLedgerWorkbook(base()), { type: 'array' })
    expect(workbook.Sheets['台账说明'].B4.v).toBe(3)
    const old = await edit(wb => { wb.Sheets['台账说明'].B4 = { t: 'n', v: 2 } })
    expect((await parseLedgerWorkbook(old))!.snapshot).toEqual(base())
  })
  it('结构14保留下一轮盈利奖励实际份额与永久价组，重新计算不重复发奖励', async () => {
    const s = base()
    s.schemaVersion = 14
    s.bookingReceipts = []
    const parent = s.records[0]
    s.records.push({ ...parent, sourceRow: 100000, importKey: 'manual:reward:1793000000000', origin: 'manual', batchId: null,
      buyPriceCents: 500, buyQtyRaw: 700, soldQty: null, sellDateSerial: null, targetPriceCents: 600,
      nextRoundOfRow: parent.sourceRow, profitRewardQty: 200, profitRewardGroupKey: `stock:${parent.stockName}|500` })
    const parsed = await parse(s)
    expect(parsed.snapshot).toEqual(s)
    expect(parsed.differences).toEqual([])
    expect(parsed.snapshot.records.at(-1)).toMatchObject({ buyQtyRaw: 700, profitRewardQty: 200, profitRewardGroupKey: `stock:${parent.stockName}|500` })
  })
  it('旧结构可缺奖励列，结构14缺奖励列拒绝静默丢失归属', async () => {
    const removeRewardColumns = (wb: import('xlsx').WorkBook, X: Awaited<ReturnType<typeof loadXlsx>>) => {
      const rows = X.utils.sheet_to_json<unknown[]>(wb.Sheets['交易数据'], { header: 1, raw: true, defval: null })
      const removed = rows[0].flatMap((value, index) => ['盈利奖励股数', '盈利奖励原价组'].includes(String(value)) ? [index] : [])
      wb.Sheets['交易数据'] = X.utils.aoa_to_sheet(rows.map(row => row.filter((_, index) => !removed.includes(index))))
    }
    expect((await parseLedgerWorkbook(await edit(removeRewardColumns)))!.snapshot).toEqual(base())
    const s = base(); s.schemaVersion = 14; s.bookingReceipts = []
    await expect(parseLedgerWorkbook(await edit(removeRewardColumns, s))).rejects.toThrow('盈利奖励')
  })
  it('手改奖励为半手或跨股票价组时完整台账拒绝恢复', async () => {
    const s = base(); s.schemaVersion = 14; s.bookingReceipts = []
    const parent = s.records[0]
    s.records.push({ ...parent, sourceRow: 100000, importKey: 'manual:reward:1793000000000', origin: 'manual', batchId: null,
      buyPriceCents: 500, buyQtyRaw: 600, soldQty: null, sellDateSerial: null, targetPriceCents: 600,
      nextRoundOfRow: parent.sourceRow, profitRewardQty: 100, profitRewardGroupKey: `stock:${parent.stockName}|500` })
    const corrupt = (column: string, value: unknown) => edit((wb, X) => {
      const rows = X.utils.sheet_to_json<unknown[]>(wb.Sheets['交易数据'], { header: 1, raw: true })
      const col = rows[0].indexOf(column)
      const row = rows.findIndex(values => values[1] === 100000)
      wb.Sheets['交易数据'][X.utils.encode_cell({ r: row, c: col })] = { t: typeof value === 'number' ? 'n' : 's', v: value }
    }, s)
    await expect(parseLedgerWorkbook(await corrupt('盈利奖励股数', 50))).rejects.toThrow('奖励')
    await expect(parseLedgerWorkbook(await corrupt('盈利奖励原价组', 'stock:其他股票|500'))).rejects.toThrow('奖励')
  })
  it('同行已回补的做T来源保持实际记录，恢复高位目标而不重复创建成交', async () => {
    const s=base();s.schemaVersion=13;s.bookingReceipts=[]
    s.extraTargets=[{id:'grid-mode:40',lotId:'lot:29',qty:0,priceCents:2078,at:0,strategy:{mode:'baseT',groupId:'grid-mode:40',sellRow:40,rebuyPriceCents:1951,nextSellPriceCents:2198}}]
    const p=await parse(s)
    expect(p.snapshot).toEqual(s)
    expect(p.differences).toEqual([])
    expect(p.snapshot.rebuyExecutions).toEqual([])
    expect(p.views['核对_待卖'].find(t=>t.lotId==='lot:40')).toMatchObject({priceCents:2198,qty:300,strategyMode:'baseT'})
    expect(p.views['核对_回本链'].some(c=>c.anchorRow===40)).toBe(false)
  })
  it('结构13保留独立拆档策略、模式和原始记录，支持已重新拆完的零余额历史档', async () => {
    const s=base();s.schemaVersion=13;s.bookingReceipts=[]
    s.extraTargets=[{id:'grid:g:0',lotId:'lot:7',qty:0,priceCents:700,at:1,strategy:{mode:'baseT',groupId:'g',rebuyPriceCents:500,nextSellPriceCents:1200,inputSignature:'test'}}]
    const p=await parse(s)
    expect(p.snapshot).toEqual(s)
    expect(p.differences).toEqual([])
  })
  it('旧Excel缺少策略列仍可读取，新结构缺列则拒绝静默丢失模式', async () => {
    const removeColumn = (wb: import('xlsx').WorkBook, X: Awaited<ReturnType<typeof loadXlsx>>) => {
      const rows=X.utils.sheet_to_json<unknown[]>(wb.Sheets['买单拆卖'],{header:1,raw:true})
      const index=rows[0].indexOf('拆档策略（JSON）')
      wb.Sheets['买单拆卖']=X.utils.aoa_to_sheet(rows.map(row=>row.filter((_,i)=>i!==index)))
    }
    const s=base()
    expect((await parseLedgerWorkbook(await edit(removeColumn,s)))!.snapshot).toEqual(s)
    s.schemaVersion=13;s.bookingReceipts=[]
    await expect(parseLedgerWorkbook(await edit(removeColumn,s))).rejects.toThrow('拆档策略')
  })
  it('结构12保留成交回执、来源凭据、核对与撤销状态', async () => {
    const s = base()
    s.schemaVersion = 12
    s.bookingReceipts = [{ id: 'booking:test', payload: '{}', kind: 'buy', stockName: s.records[0].stockName, qty: 100, priceCents: 500, date: '2026-10-28', at: 1, reviewedAt: 2, voidedAt: 3, externalRef: 'broker/day/fill', recordRows: [s.records[0].sourceRow], executionIds: [] }]
    expect((await parse(s)).snapshot).toEqual(s)
  })
  it('真实 62 行重建六条先卖后买链，自动关联不变成人工关联', async () => {
    const s = base()
    const p = await parse(s)
    expect(p.snapshot).toEqual(s)
    expect(p.differences).toEqual([])
    expect(p.snapshot.hedges).toEqual([])
    expect(p.views['核对_高位关联'].filter((r) => r.来源 === '自动')).toHaveLength(6)
    expect(p.views['核对_回本链'].filter((r) => [40, 57, 60, 61, 62, 63].includes(Number(r.anchorRow))).reduce((a, c) => a + Number(c.lossCents), 0)).toBe(-517600)
    expect(p.views['核对_待买'].filter((o) => o.sellFirst && Number(o.remainingQty) > 0).map((o) => [o.sourceRow, o.remainingQty, o.rebuyPriceCents])).toEqual([[60, 500, 801]])
    expect(buildNanoIdIndex(p.snapshot.records).rowToId).toEqual(buildNanoIdIndex(s.records).rowToId)
  })

  it('保留空人工覆盖、拆高位分配、结束链、成员、拆档、计划、奖励、虚拟批次卖出与历史', async () => {
    const s = base()
    s.settings.deriveSellPrice = true
    s.hedges = [
      { id: 'hedge:60', sellRow: 60, items: [{ row: 7, qty: 200 }, { row: 8, qty: 300 }], at: 100 },
      { id: 'hedge:63', sellRow: 63, items: [], at: 101 },
    ]
    s.chainLinks = [{ id: 'chainlink:60', anchorRow: 60, stockName: '柳工', memberRows: [8, 9], closedAt: 1793000000000, at: 200 }]
    s.merges = [{ id: 'merge:7', stockName: '柳工', priceCents: 1071, rows: [7, 8], at: 300 }]
    s.plans = [{ id: 'plan:buy:stock:柳工:801', kind: 'buy', refId: 'buy:stock:柳工:801', qty: 100, priceCents: 800, at: 400 }]
    s.extraTargets = [{ id: 'extra:7', lotId: 'lot:7', qty: 100, priceCents: 1200, at: 500 }]
    s.buyTargets = [{ id: 'buytarget:60:600', sellRow: 60, qty: 200, priceCents: 801, at: 600 }]
    s.rebuyExecutions = [{ id: 'exec:测试', orderId: 'rb:sell:60', sellExecId: 'sell:60', stockId: 'stock:柳工', stockName: '柳工', qty: 200, rewardQty: 100, priceCents: 801, groupKeyAtExecution: 'stock:柳工|801', at: 1793000000000, note: '部分回补' }]
    s.rebuyExecutions[0].buyTargetId = 'buytarget:60:600'
    s.records.push({ ...s.records[0], sourceRow: 100000, importKey: 'manual:test:999999', origin: 'manual', deletedAt: null, batchId: null, soldLotId: 'lot:exec:exec:测试', buyPriceCents: null, buyQtyRaw: null, buyDateSerial: null, qtyNeedsDerive: false, targetPriceCents: 850, soldQty: 50, stockName: '柳工' })
    s.records[1].deletedAt = 900
    s.records[s.records.length - 1].soldTargetId = 'target:deleted-history'
    s.stocks[0].note = '〈null〉'
    s.stocks[1].note = ''
    s.auditLogs = [{ id: 800, entity: 'chain', entityId: 'chainlink:60', field: 'members', oldValue: '', newValue: '8,9', at: 700, source: '人工编辑' }]
    const p = await parse(s)
    expect(p.snapshot).toEqual(s)
    expect(p.differences).toEqual([])
    expect(p.views).toEqual(snapshotViews(s))
    expect(p.views['核对_批次'].some((r) => r.id === 'lot:exec:exec:测试')).toBe(true)
  })

  it('重排所有数据行、列、工作表后仍保持身份、原始顺序与各项结果', async () => {
    const s = base()
    const data = await edit((wb, X) => {
      wb.SheetNames.reverse()
      for (const name of wb.SheetNames.filter((n) => n !== '台账说明')) {
        const [header, ...rows] = X.utils.sheet_to_json<unknown[]>(wb.Sheets[name], { header: 1, defval: null })
        wb.Sheets[name] = X.utils.aoa_to_sheet([header, ...rows.reverse()].map((r) => r.reverse()))
      }
    }, s)
    const p = (await parseLedgerWorkbook(data))!
    expect(p.snapshot).toEqual(s)
    expect(p.differences).toEqual([])
  })

  it('编辑交易或手动关联后重新计算，展示差异且保留可恢复数据', async () => {
    const data = await edit((wb, X) => {
      const ws = wb.Sheets['交易数据']
      const rows = X.utils.sheet_to_json<unknown[]>(ws, { header: 1 })
      const col = rows[0].indexOf('回补价（分）')
      const row = rows.findIndex((r) => r[1] === 60)
      ws[X.utils.encode_cell({ r: row, c: col })] = { t: 'n', v: 800 }
    })
    const p = (await parseLedgerWorkbook(data))!
    expect(p.snapshot.records.find((r) => r.sourceRow === 60)?.earlyBuyPriceCents).toBe(800)
    expect(p.differences.map((d) => d.sheet)).toContain('核对_待买')
  })

  it('无交易的完整台账也能恢复；旧模板和 CSV 路径不变', async () => {
    const s = base(); s.records = []; s.batches = []
    expect((await parse(s)).differences).toEqual([])
    expect(await parseLedgerWorkbook(await buildTemplateWorkbook())).toBeNull()
    expect((await parseWorkbook(await buildTemplateWorkbook())).sheetName).toBe('交易记录')
    await expect(parseWorkbook(await exportLedgerWorkbook(base()))).rejects.toThrow('完整台账')
  })

  it('原始 XLSX 的未缓存公式标记在完整格式中按原始状态保留', async () => {
    const s = base()
    s.records = (await parseWorkbook(readFileSync('tests/fixtures/26年网格记录.xlsx'))).records
    expect(s.records.some((r) => r.targetNeedsDerive || r.qtyNeedsDerive)).toBe(true)
    const p = await parse(s)
    expect(p.snapshot).toEqual(s)
    expect(p.differences).toEqual([])
  })
  it('兼容计算口径1缺少来源档列的旧完整文件', async () => {
    const data = await edit((wb, X) => {
      wb.Sheets['台账说明'].B4 = { t: 'n', v: 1 }
      for (const [name, label] of [['交易数据', '卖出来源档ID'], ['回补成交', '买入来源档ID']]) {
        const rows = X.utils.sheet_to_json<unknown[]>(wb.Sheets[name], { header: 1, defval: null })
        const col = rows[0].indexOf(label)
        wb.Sheets[name] = X.utils.aoa_to_sheet(rows.map((r) => r.filter((_, i) => i !== col)))
      }
    })
    expect((await parseLedgerWorkbook(data))!.snapshot).toEqual(base())
  })
})

describe('坏工作簿在写库前整包拒绝', () => {
  it.each([
    ['重复记录ID', (wb: import('xlsx').WorkBook) => { wb.Sheets['交易数据'].B3 = { t: 'n', v: 2 } }, /交易数据.*ID.*重复/],
    ['非整数股数', (wb: import('xlsx').WorkBook) => { wb.Sheets['交易数据'].I2 = { t: 'n', v: 1.5 } }, /交易数据.*买入股数/],
    ['公式', (wb: import('xlsx').WorkBook) => { wb.Sheets['交易数据'].H2 = { t: 'n', v: 1, f: '1+0' } }, /交易数据.*H2.*公式/],
    ['缺表', (wb: import('xlsx').WorkBook) => { delete wb.Sheets['人工高位关联'] }, /人工高位关联.*缺失/],
    ['丢失说明', (wb: import('xlsx').WorkBook) => { delete wb.Sheets['台账说明'] }, /台账说明.*缺失/],
    ['未来版本', (wb: import('xlsx').WorkBook) => { wb.Sheets['台账说明'].B3 = { t: 'n', v: 999 } }, /不支持/],
  ] as const)('%s', async (_name, change, error) => {
    await expect(parseLedgerWorkbook(await edit(change))).rejects.toThrow(error)
  })

  it('悬空挂钩指出具体表与关联ID', async () => {
    const s = base()
    s.hedges = [{ id: 'hedge:60', sellRow: 60, items: [{ row: 999, qty: 500 }], at: 1 }]
    await expect(parse(s)).rejects.toThrow(/人工高位关联.*hedge:60.*999/)
  })

  it('虚拟批次引用也检查存在，父关联删掉不能留下子项', async () => {
    const s = base()
    s.extraTargets = [{ id: 'x', lotId: 'lot:exec:missing', priceCents: 500, qty: 100, at: 1 }]
    await expect(parse(s)).rejects.toThrow(/买单拆卖.*missing/)
    s.extraTargets = []
    s.hedges = [{ id: 'hedge:60', sellRow: 60, items: [{ row: 7, qty: 500 }], at: 1 }]
    const data = await edit((wb) => { wb.Sheets['人工高位关联']['!ref'] = 'A1:D1' }, s)
    await expect(parseLedgerWorkbook(data)).rejects.toThrow(/人工高位分配.*不存在/)
  })

  it('循环批次、悬空录入批次和多链重复成员均拒绝', async () => {
    let s = base()
    s.records[0].soldLotId = 'lot:3'
    s.records[1].soldLotId = 'lot:2'
    await expect(parse(s)).rejects.toThrow(/交易数据.*循环/)
    s = base(); s.batches = []
    await expect(parse(s)).rejects.toThrow(/交易数据.*导入批次/)
    s = base()
    s.chainLinks = [60, 61].map((anchorRow) => ({ id: `chainlink:${anchorRow}`, anchorRow, stockName: '柳工', memberRows: [8], closedAt: null, at: 1 }))
    await expect(parse(s)).rejects.toThrow(/人工回本链.*重复归属/)
  })
})
