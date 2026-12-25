/** 使用独立浏览器资料和本地虚构记录，覆盖新增、定目标、确认、撤销和旧链。 */
import assert from 'node:assert/strict'
import { openBrowser } from './lib/browser.mjs'

const base = new URL(process.argv[2] || 'http://127.0.0.1:5173')
assert(['localhost','127.0.0.1'].includes(base.hostname), '只允许本地测试服务')
const browser = await openBrowser({ name:'grid-step-t', timeout:9000 })
let passed = 0
const { evaluate, send, until } = browser
const js = body => evaluate('(async () => { ' + body + ' })()')
const pause = ms => new Promise(resolve => setTimeout(resolve,ms))
const el = selector => 'document.querySelector(' + JSON.stringify(selector) + ')'
const click = async selector => {
  await until(el(selector) + ' && !' + el(selector) + '.disabled')
  await evaluate(el(selector) + '.click()')
  await pause(110)
}
const input = async (field, value) => {
  const selector = 'input[data-field="'+field+'"]'
  await until(el(selector))
  await js('const input = '+el(selector)+'; Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(input,'+JSON.stringify(value)+'); input.dispatchEvent(new Event("input", { bubbles:true })); input.dispatchEvent(new Event("change", { bubbles:true }))')
  await pause(55)
}
const check = async (label, expression) => {
  const result = await evaluate(expression)
  assert(result, label + '  ' + JSON.stringify(result))
  console.log(' PASS '+label)
  passed++
}
const resize = width => send('Emulation.setDeviceMetricsOverride', { width, height:844, deviceScaleFactor:1, mobile:width < 600 })
const probe = async () => {
  await until('document.querySelector("button[data-nav=trades]")')
  await js(`
    const main = await (await fetch('/src/main.tsx')).text()
    const React = (await import(main.match(/from "([^"]*deps.react[.]js[^"]*)"/)[1])).default
    const { createRoot } = (await import(main.match(/from "([^"]*deps.react-dom_client[.]js[^"]*)"/)[1])).default
    const { AppProvider, useApp } = await import('/src/store/useApp.tsx')
    const node = document.body.appendChild(document.createElement('div'))
    function Probe() { window.testApp = useApp(); return null }
    createRoot(node).render(React.createElement(AppProvider, null, React.createElement(Probe)))
    window.order = () => testApp.ledger.orders.find(o => o.sourceRow === 100000)
    window.targets = () => testApp.ledger.buySplits.filter(t => t.qty && t.sourceRow === 100000)
    window.remaining = () => document.querySelector('input[data-field="target-buy-qty"]')?.placeholder
    window.field = key => document.querySelector('input[data-field="' + key + '"]')?.value
  `)
  await until('window.testApp?.ready')
}
const row = '.trade-item[data-row="100000"]'
const open = async () => { await click(row); await until(el('[data-testid=buy-split-section]')); await pause(360) }
const saveTarget = '[data-action=save-buy-target]'
const deal = '[data-action=split-exec]'
const markChild = price => '.rebuy-target[data-price="' + price + '"] [data-action=complete-step-child]'
const editChild = price => '.rebuy-target[data-price="' + price + '"] [data-action=edit-step-child]'
const finishedCount = `[...document.querySelectorAll('[data-base-t-child] .t2')].filter(el => el.textContent.includes('子单已完成')).length`
const done = '[data-testid=base-t-done-hint]'
const close = '.trades-edit-drawer [aria-label="关闭"]'
const errors = []
browser.onEvent(event => {
  if (event.method === 'Runtime.exceptionThrown') errors.push(event.params.exceptionDetails.exception?.description)
})
try {
  await send('Page.enable')
  await send('Runtime.enable')
  await resize(390)
  await send('Page.navigate', { url:base.origin + '/#/trades' })
  await probe()
  await click('[data-action=new-trade]')
  await click('button.kind-sell')
  await check('新增先卖单默认碎步T，三种模式同时可选', `document.querySelector('[data-testid=new-sell-mode] .sell-mode-switch').dataset.mode === 'stepT' && [...document.querySelectorAll('[data-testid=new-sell-mode] button')].map(b=>b.textContent).join() === '回本链,底仓做T,碎步T'`)
  await input('date','2026-12-24')
  await input('price','8.08')
  await input('qty','2000')
  await click('[data-action=save-new-trade]')
  await until('order()?.strategyMode === "stepT"')
  await open()
  await click('[data-action=open-buy-split]')
  await check('8.08 × 2,000 默认目标为7.51 × 2,000', `field('target-buy-price') === '7.51' && remaining() === '2000'`)
  for (const width of [320,390,1280]) {
    await resize(width)
    await pause(200)
    await check(width + 'px 两个按钮可见且并排显示，模式和价量输入没有水平裁切', `(() => {
      const split = document.querySelector('[data-action=save-buy-target]')
      const deal = document.querySelector('[data-action=split-exec]')
      split.scrollIntoView({block:'center',behavior:'instant'})
      const a = split.getBoundingClientRect(), b = deal.getBoundingClientRect()
      const sections = [...document.querySelectorAll('.trades-edit-drawer .sell-mode-switch, .rebuy-target-inputs, .rebuy-actions, .rebuy-targets')]
      return split.contains(document.elementFromPoint(a.left+a.width/2,a.top+a.height/2)) && a.width > 0 && b.width > 0 && a.left >= 0 && b.right <= innerWidth && Math.abs(a.top-b.top)<3 &&
        sections.length >= 4 && sections.every(section => section.scrollWidth <= section.clientWidth + 1) &&
        document.documentElement.scrollWidth <= innerWidth && split.textContent.trim() === '拆分' && deal.textContent.trim() === '成交'
    })()`)
  }
  await resize(390)
  await input('target-buy-price','7.81')
  await input('target-buy-qty','800')
  await check('买入金额自动更新', "field('target-buy-total')==='6248.00'")
  await input('target-buy-total','6248.01')
  await click(saveTarget)
  await check('金额不能整分分摊时不写计划', 'testApp.buyTargets.length===0')
  await input('target-buy-total','6248')
  await click(saveTarget)
  await until("remaining() === '1200'")
  await check('规划800股后自动带出1200股，无选档操作', `field('target-buy-qty') === '' && !!document.querySelector('[data-testid=buy-split-section] [data-testid=split-row]') && !!${el(editChild(781))} && !!${el(markChild(781))} && !document.querySelector('[data-action=select-buy-target]')`)
  await input('target-buy-price','7.41')
  await input('target-buy-qty','1201')
  await click(saveTarget)
  await check('剩余1200股时拒绝1201股，保留原计划', `testApp.buyTargets.length===1 && !!document.querySelector('[data-testid=split-row] [role=alert]')`)
  await input('target-buy-qty','700')
  await click(saveTarget)
  await until("remaining() === '500'")
  await check('再规划700股后剩500股，两档均可编辑和完成', `!!${el(editChild(741))} && !!${el(markChild(741))} && !!${el(editChild(781))} && !!${el(markChild(781))}`)
  await input('target-buy-price','7.31')
  await click(saveTarget)
  await until("!document.querySelector('[data-field=target-buy-qty]')")
  await check('2000股规划完成后隐藏输入框，仍待买回2000股', `!field('target-buy-price') && targets().length===3 && order().remainingQty===2000 && !testApp.executions.length && !!${el(markChild(731))}`)
  await click(editChild(781))
  await input('target-buy-price','7.80')
  await input('target-buy-qty','600')
  await click(saveTarget)
  await click('[data-action=open-buy-split]')
  await until("remaining() === '200'")
  await check('子单缩量释放200股，其他两档保持独立', `targets().some(t=>t.priceCents===780 && t.qty===600) && targets().some(t=>t.priceCents===741 && t.qty===700) && targets().some(t=>t.priceCents===731 && t.qty===500)`)
  await click('[data-action=cancel-split]')
  await click(editChild(780))
  await input('target-buy-qty','800')
  await input('target-buy-date','2026-12-23')
  await click(deal)
  await until("!!document.querySelector('[data-testid=split-row] [role=alert]')")
  await check('扩大后成交日期无效，原600股计划完整保留', 'targets().some(t=>t.priceCents===780 && t.qty===600) && !testApp.executions.length')
  await input('target-buy-date','2026-12-24')
  await click(deal)
  await until('order().remainingQty===1200')
  await check('直接完成800股使用未规划的200股，其他两档不变', 'testApp.executions[0].qty===800 && targets().length===2 && testApp.ledger.checks.every(c=>c.ok)')
  await click('[data-action=rebuy-exec-remove]')
  await click('[data-action=rebuy-exec-delete-confirm]')
  await until('order().remainingQty===2000 && targets().some(t=>t.priceCents===780 && t.qty===800)')
  await until("!document.querySelector('[data-field=target-buy-qty]')")
  for (const price of [780,741,731]) {
    await click(editChild(price))
    await click('[data-action=reset-buy-target]')
  }
  await click('[data-action=open-buy-split]')
  await until("remaining() === '2000'")
  await input('target-buy-price','7.91')
  await input('target-buy-qty','2001')
  await click(saveTarget)
  await check('超出卖出量被拦截，未改目标', `testApp.buyTargets.length === 0 && !!document.querySelector('[data-testid=split-row] [role=alert]')`)
  await input('target-buy-qty','2000')
  await click(saveTarget)
  await until('targets()[0]?.priceCents === 791')
  await check('拆分只改计划，保留原卖价，无新买入、库存或完成标记', `testApp.records[0].targetPriceCents === 808 && testApp.bookingReceipts.filter(r=>!r.voidedAt).length === 1 &&
    !testApp.executions.length && !testApp.ledger.lots.length && !document.querySelector('[data-testid=trade-done]') && !document.querySelector('[data-action=base-t-child-save]') &&
    document.querySelector('.trade-item .order-chip.buy')?.textContent.includes('7.91 × 2,000')`)
  await click(close)
  await pause(330)
  await send('Page.reload', { ignoreCache:true })
  await pause(500)
  await probe()
  await until('targets()[0]?.priceCents === 791')
  await check('刷新后保留碎步T与尚未成交的目标', 'order().strategyMode === "stepT" && order().remainingQty === 2000 && !testApp.executions.length')
  await js(`await testApp.addManualRecord({ kind:'buy', stockName:'柳工', date:'2026-12-23', price:'7.71', qty:'100', targetPrice:'8.28' })`)
  await click('button[data-nav=orders]')
  await until(el('[data-testid=must-buy-card] .pending-buy[data-price="791"]'))
  await check('挂单显示7.91目标，不被7.71最低持仓成本隐藏，未重复显示额外金额进度', `(() => {
    const pending = document.querySelector('[data-testid=must-buy-card] .pending-buy[data-price="791"]')
    return pending.querySelector('details')?.textContent.includes('碎步T') && pending.textContent.includes('7.91 × 2,000') &&
      ![...document.querySelectorAll('.pending-buy,.pending-sell')].some(r => /预计卖出|预计所需|累计尚欠|本次计划|批次累计/.test(r.textContent))
  })()`)
  await click('button[data-nav=trades]')
  await open()
  await click(editChild(791))
  await check('编辑预填目标价和份数，不记成交', `field('target-buy-price') === '7.91' && field('target-buy-qty') === '2000' && !testApp.executions.length`)
  await evaluate(`[...document.querySelectorAll('.rebuy-actions button')].find(b=>b.textContent.trim()==='取消').click()`)
  await until(el(markChild(791)))
  await check('取消不写入流水', 'testApp.executions.length === 0 && order().remainingQty === 2000')
  await click(editChild(791))
  await input('target-buy-price','')
  await click(deal)
  await check('清空实际买入价后不会按原价误记成交', 'testApp.executions.length === 0 && !!'+el(deal))
  await input('target-buy-price','7.915')
  await click(deal)
  await check('实际成交价超出两位小数时不自动舍入入账', 'testApp.executions.length === 0 && !!'+el(deal))
  await input('target-buy-price','7.91')
  await input('target-buy-date','2026-12-23')
  await click(deal)
  await check('拒绝早于卖出日的成交', 'testApp.executions.length === 0 && !!'+el(deal))
  await input('target-buy-date','2026-12-24')
  await js('window.staleTarget=targets()[0]; await testApp.saveRebuyTarget(staleTarget, {priceCents:792,qty:2000})')
  await until('targets()[0]?.priceCents === 792')
  assert(await js('try { await testApp.recordRebuy(order(),2000,791,0,undefined,staleTarget); return false } catch (e) { return e.message.includes("待买目标已变化") }'))
  await check('外部修改目标后旧档成交被拦截', 'testApp.executions.length === 0')
  if (await evaluate(el(editChild(792))+' !== null')) await click(editChild(792))
  await input('target-buy-price','7.91')
  await click(saveTarget)
  await until('targets()[0]?.priceCents === 791')
  await click(markChild(791))
  await until(el(done))
  await until('order().remainingQty === 0')
  await check('一键完成按当日价量直接记账，显示碎步T已完成，实际盈利340元只计算一次', el(done)+`.textContent.includes('碎步T已完成') && document.querySelector('[data-testid=base-t-summary]')?.textContent.includes('+¥340.00') &&
    testApp.executions.length === 1 && testApp.executions[0].priceCents === 791 && testApp.executions[0].qty === 2000 &&
    new Date(testApp.executions[0].at).toDateString() === new Date().toDateString() && !document.querySelector('[data-action=base-t-child-save],[data-action=split-exec]') && testApp.ledger.checks.every(c=>c.ok)`)
  await click('[data-action=rebuy-exec-remove]')
  await click('[data-action=rebuy-exec-delete-confirm]')
  await until('testApp.executions.length === 0 && order().remainingQty === 2000')
  await click(editChild(791))
  await check('撤销真实成交后，原7.91 × 2,000目标恢复，完成标记消失', `field('target-buy-price') === '7.91' && field('target-buy-qty') === '2000' && !document.querySelector('[data-testid=base-t-done-hint]')`)
  await input('target-buy-qty','1600')
  await click(saveTarget)
  await click('[data-action=open-buy-split]')
  await until("remaining() === '400'")
  await input('target-buy-price','7.85')
  await input('target-buy-qty','400')
  await click(saveTarget)
  await until('targets().length === 2')
  await resize(320)
  await pause(200)
  await check('拆成两档后分别提供标记完成，320px 无裁切，仍欠全部 2,000 股', `(() => {
    const actions = [...document.querySelectorAll('[data-action=complete-step-child]')]
    return actions.length === 2 && actions.every(button => {
      const rect = button.getBoundingClientRect()
      return !button.disabled && button.textContent.trim() === '完成' && rect.width > 0 && rect.left >= 0 && rect.right <= innerWidth
    }) && order().remainingQty === 2000 && !testApp.executions.length && !document.querySelector('[data-testid=base-t-children-section]')
  })()`)
  await resize(390)
  await click(editChild(785))
  await check('编辑低价档，预填该档价格和数量', `field('target-buy-price') === '7.85' && field('target-buy-qty') === '400'`)
  await input('target-buy-price','7.84')
  await input('target-buy-qty','100')
  await input('target-buy-date','2026-12-24')
  await click(deal)
  await until('order().remainingQty === 1900')
  await check('低价档买回100股只标已成交，按真实价格计24元，两档均未完成', `targets().some(t=>t.priceCents===785 && t.qty===300) && targets().some(t=>t.priceCents===791 && t.qty===1600) &&
    document.querySelector('[data-base-t-child] .t2').textContent.includes('已成交') && ${finishedCount} === 0 &&
    document.querySelector('[data-testid=base-t-summary]').textContent.includes('+¥24.00') && !document.querySelector('[data-testid=base-t-done-hint]')`)
  await click(close)
  await pause(400)
  await js(`
    await testApp.addManualRecord({ kind:'buy', stockName:'柳工', price:'10', qty:'2000', date:'2026-12-22', targetPrice:'10.57' })
    window.oldRow = await testApp.addManualRecord({ kind:'sell', sellFirstMode:'repair', stockName:'柳工', price:'8.08', qty:'2000', date:'2026-12-23', rebuyPrice:'7.51' })
  `)
  await until('testApp.ledger.effectiveHedges.some(h=>h.sellRow===oldRow)')
  const previouslyLinkedRow = await evaluate('oldRow')
  const previouslyLinkedSelector = '.trade-item[data-row="'+previouslyLinkedRow+'"]'
  await click(previouslyLinkedSelector)
  await until(el('[data-testid=sell-mode-switch]'))
  await check('原回本链默认保留原模式，仍可单独拆分', el('[data-testid=sell-mode-switch]')+'.dataset.mode === "repair" && !!'+el('[data-action=open-buy-split]'))
  await js('window.confirm = message => { window.warning = message; return false }')
  await click('[data-testid=sell-mode-switch] [data-mode=stepT]')
  await check('取消切换时旧链及关联保持原样', 'window.warning.includes("回本链") && testApp.ledger.orders.find(o=>o.sourceRow===oldRow)?.strategyMode === "repair"')
  await js('window.confirm = () => true')
  await click('[data-testid=sell-mode-switch] [data-mode=stepT]')
  await until(el('[data-testid=sell-mode-switch]')+'.dataset.mode === "stepT"')
  await check('旧单切碎步T保留原卖价并解除高位关联，恢复目标取本次卖价', `testApp.records.find(r=>r.sourceRow===oldRow).targetPriceCents === 808 &&
    testApp.extraTargets.some(t=>t.id==='grid-mode:'+oldRow && t.lotId==='lot:'+oldRow && t.strategy.variant==='stepT' && t.strategy.nextSellPriceCents===808) &&
    !testApp.ledger.effectiveHedges.some(h=>h.sellRow===oldRow) && !testApp.hedges.some(h=>h.sellRow===oldRow) &&
    order().remainingQty===1900 && testApp.executions.length===1 && testApp.ledger.checks.every(c=>c.ok)`)
  await click(close)
  await pause(350)
  await until('document.querySelectorAll("[data-testid=sell-mode-switch]").length === 0')
  await open()
  await until(el(markChild(785)))
  await click(markChild(785))
  await until('order().remainingQty === 1600 && ' + finishedCount + ' === 1')
  await check('第二次买齐低价档，仅这一档完成，另一档和父单仍待买', `targets().length === 1 && targets()[0].priceCents === 791 && targets()[0].qty === 1600 &&
    testApp.executions.length === 2 && new Set(testApp.executions.map(e=>e.buyTargetId)).size === 1 &&
    [...document.querySelectorAll('[data-base-t-child]')].some(e => e.textContent.includes('7.85 × 300') && e.textContent.includes('子单已完成')) &&
    !${el(markChild(785))} && !!${el(markChild(791))} && !${el(done)} && !${el(row+' [data-testid=trade-done]')}`)
  await send('Page.reload', { ignoreCache:true })
  await pause(500)
  await probe()
  await open()
  await check('刷新后仍有一个已完成子单，未完成子单为7.91 × 1,600', `${finishedCount} === 1 && order().remainingQty === 1600 &&
    !field('target-buy-price') && !!${el(markChild(791))} && targets()[0].qty === 1600 && testApp.executions.length === 2 && !${el(done)}`)
  await click(markChild(791))
  await until('order().remainingQty === 0 && ' + el(done))
  await check('两档三次成交才完成整笔，按实际差价合计365元', `${finishedCount} === 2 && testApp.executions.length === 3 && !targets().length &&
    !document.querySelector('[data-action=complete-step-child]') && ${el(done)}.textContent.includes('碎步T已完成') &&
    document.querySelector('[data-testid=base-t-summary]').textContent.includes('+¥365.00') && testApp.ledger.checks.every(c=>c.ok)`)
  await click(close)
  await until('document.querySelectorAll("[data-testid=sell-mode-switch]").length === 0')
  await click(previouslyLinkedSelector)
  await click('[data-action=open-buy-split]')
  await until(`field('target-buy-price') === '7.51' && remaining() === '2000'`)
  await js(`
    window.repricedOrder = () => testApp.ledger.orders.find(o => o.sourceRow === ${previouslyLinkedRow})
    window.repricedFills = () => testApp.executions.filter(e => e.orderId === repricedOrder().id)
  `)
  await input('target-buy-price','7.86')
  await input('target-buy-qty','100')
  await input('target-buy-date','2026-12-24')
  await click(deal)
  await until(`repricedOrder().remainingQty === 1900 && remaining() === '1900'`)
  const partialFill = `repricedFills().length === 1 && repricedFills()[0].buyTargetId === 'default:' + repricedOrder().id &&
    repricedFills()[0].qty === 100 && repricedFills()[0].priceCents === 786 && repricedOrder().remainingQty === 1900 &&
    document.querySelector('[data-base-t-child] .t2')?.textContent.includes('已成交') && ${finishedCount} === 0 && !${el(done)} &&
    !${el(previouslyLinkedSelector+' [data-testid=trade-done]')} && document.querySelector('[data-testid=base-t-summary]')?.textContent.includes('+¥22.00')`
  await check('已解绑卖单默认档确认100股，盈利22元，子单和父单均未完成', partialFill)
  await input('target-buy-price','7.90')
  await click(saveTarget)
  await until(`testApp.ledger.buySplits.some(t => t.sourceRow === ${previouslyLinkedRow} && t.priceCents === 790 && t.qty === 1900)`)
  await check('默认档余量全部改价后，原100股仍只标已成交，盈利和待回补量不变', `${partialFill} &&
    testApp.ledger.buySplits.filter(t => t.sourceRow === ${previouslyLinkedRow} && t.qty > 0).length === 1 && testApp.ledger.checks.every(c=>c.ok)`)
  await click(close)
  await until('document.querySelectorAll("[data-testid=sell-mode-switch]").length === 0')
  await js('await testApp.resetAll()')
  const caseRows = await js(`
    const baseTHighRow = await testApp.addManualRecord({kind:'buy',stockName:'柳工',price:'10',qty:'200',date:'2026-12-22',targetPrice:'10.57'})
    const baseTRow = await testApp.addManualRecord({kind:'sell',sellFirstMode:'repair',stockName:'柳工',price:'8.08',qty:'200',date:'2026-12-23',rebuyPrice:'7.51'})
    const highRow1 = await testApp.addManualRecord({kind:'buy',stockName:'柳工',price:'11',qty:'150',date:'2026-12-21',targetPrice:'11.57'})
    const highRow2 = await testApp.addManualRecord({kind:'buy',stockName:'柳工',price:'12',qty:'150',date:'2026-12-21',targetPrice:'12.57'})
    const chainRow = await testApp.addManualRecord({kind:'sell',sellFirstMode:'repair',stockName:'柳工',price:'8.10',qty:'300',date:'2026-12-24',rebuyPrice:'7.53'})
    await testApp.setHedgeLink(baseTRow, [{row:baseTHighRow,qty:200}])
    await testApp.setHedgeLink(chainRow, [{row:highRow1,qty:150},{row:highRow2,qty:150}])
    return {baseTRow,baseTHighRow,chainRow,highRow1,highRow2}
  `)
  const probeChain = () => js(`
    Object.assign(window, ${JSON.stringify(caseRows)})
    window.chainOrder = () => testApp.ledger.orders.find(o=>o.sourceRow===chainRow)
    window.chainHedge = () => testApp.ledger.effectiveHedges.find(h=>h.sellRow===chainRow)
    window.highLotsHave = qty => [highRow1,highRow2].every(row => testApp.ledger.lots.find(lot=>lot.id==='lot:'+row)?.remainingQty===qty)
    window.baseHedgeKept = () => testApp.ledger.effectiveHedges.some(h=>h.sellRow===baseTRow && h.items.length===1 && h.items[0].row===baseTHighRow && h.items[0].qty===200)
  `)
  await probeChain()
  await until('baseHedgeKept() && chainHedge()?.items.length === 2 && highLotsHave(0)')
  await click('.trade-item[data-row="'+await evaluate('baseTRow')+'"]')
  await until(el('[data-testid=sell-mode-switch]'))
  await js('window.confirm = () => true')
  await click('[data-testid=sell-mode-switch] [data-mode=baseT]')
  await until(el('[data-testid=sell-mode-switch]')+'.dataset.mode === "baseT"')
  await check('单批完整关联切底仓做T保留原高位 lotId 与下一轮售价', `testApp.extraTargets.some(t=>t.id==='grid-mode:'+baseTRow && t.lotId==='lot:'+baseTHighRow && !t.strategy.variant && t.strategy.nextSellPriceCents===1057) &&
    baseHedgeKept() &&
    testApp.records.find(r=>r.sourceRow===baseTRow).targetPriceCents===808 && testApp.ledger.checks.every(c=>c.ok)`)
  await click(close)
  await pause(350)
  await until('document.querySelectorAll("[data-testid=sell-mode-switch]").length === 0')
  await click('.trade-item[data-row="'+await evaluate('chainRow')+'"]')
  await until(el('[data-testid=sell-mode-switch]'))
  await click('[data-action=open-buy-split]')
  await input('target-buy-price','7.84')
  await input('target-buy-qty','100')
  await click(saveTarget)
  await until(el(editChild(784)))
  await check('回本链已规划档可编辑和直接完成，尚未成交', '!!' + el(markChild(784)) + ' && !testApp.executions.length && chainOrder().remainingQty===300')
  await click('[data-action=cancel-split]')
  await click(markChild(784))
  await until('chainOrder().remainingQty===200 && testApp.executions.length===1')
  await click('[data-action=open-buy-split]')
  await input('target-buy-price','7.91')
  await click(saveTarget)
  await until('testApp.buyTargets.some(t=>t.priceCents===791 && t.qty===200) && chainHedge()?.items.length===2')
  await until(el('[data-testid=sell-mode-switch]'))
  await js('window.confirm = message => { window.warning = message; return false }')
  await click('[data-testid=sell-mode-switch] [data-mode=stepT]')
  await check('关联两批高位时取消切换确认，旧链与两批关联保持原样', `window.warning.includes('解除') && window.warning.includes('回本链') && chainOrder().strategyMode==='repair' &&
    chainHedge().items.length===2 && !testApp.extraTargets.some(t=>t.strategy?.sellRow===chainRow)`)
  await js('window.confirm = () => true')
  const detachOnly = `[...document.querySelectorAll('[data-testid=sell-mode-switch] button')].map(b=>b.textContent).join() === '回本链,解绑转碎步T'`
  const refusesBaseT = row => js(`try { await testApp.setSellGridMode(${row}, 'baseT'); return false } catch (e) { return e.message.includes('需要完整关联一个批次') }`)
  assert(await refusesBaseT('chainRow'), '多批高位不允许绕过界面强行切入底仓做T')
  await check('多批关联只提供回本链和解绑转碎步T，避免选中无效模式', `${detachOnly} && chainOrder()?.strategyMode === 'repair' && chainHedge()?.items.length === 2 &&
    chainOrder().remainingQty === 200 && !testApp.extraTargets.some(t => t.strategy?.sellRow === chainRow) &&
    ${el('[data-testid=sell-mode-switch]')}.dataset.mode === 'repair' && !${el('[data-testid=sell-mode-switch] [data-mode=stepT]')}.disabled`)
  await click('[data-testid=sell-mode-switch] [data-mode=stepT]')
  await until(el('[data-testid=sell-mode-switch]')+'.dataset.mode === "stepT"')
  await check('确认后切碎步T解除全部高位关联，恢复两批可卖量且另笔底仓关联保留', `chainOrder().strategyMode==='stepT' && !chainHedge() &&
    !testApp.hedges.some(h=>h.sellRow===chainRow) && highLotsHave(150) && baseHedgeKept()`)
  await check('切换只改模式，不删改原卖价金额、回补成交、回执与买回目标', `testApp.records.find(r=>r.sourceRow===chainRow).targetPriceCents===810 &&
    testApp.records.find(r=>r.sourceRow===chainRow).soldQty===300 && testApp.bookingReceipts.some(r=>r.recordRows.includes(chainRow) && r.qty===300 && r.priceCents===810) &&
    testApp.extraTargets.some(t=>t.id==='grid-mode:'+chainRow && t.lotId==='lot:'+chainRow && t.strategy.variant==='stepT' && t.strategy.nextSellPriceCents===810) &&
    testApp.executions.length===1 && testApp.executions[0].sellExecId==='sell:'+chainRow && testApp.executions[0].qty===100 && testApp.executions[0].priceCents===784 &&
    chainOrder().remainingQty===200 && testApp.buyTargets.some(t=>t.sellRow===chainRow && t.priceCents===791 && t.qty===200) && testApp.ledger.checks.every(c=>c.ok)`)
  await click(close)
  await pause(350)
  await send('Page.reload', { ignoreCache:true })
  await pause(500)
  await probe()
  await probeChain()
  await until('chainOrder()?.strategyMode === "stepT"')
  await check('刷新后仍是碎步T，不会自动重新挂回两批高位', `chainOrder().strategyMode==='stepT' && !chainHedge() &&
    highLotsHave(150) && baseHedgeKept() && testApp.ledger.buySplits.some(split=>split.sourceRow===chainRow && split.priceCents===791 && split.qty===200) && testApp.ledger.checks.every(c=>c.ok)`)
  await js(`
    window.manualAnchor = await testApp.addManualRecord({kind:'sell',sellFirstMode:'repair',stockName:'柳工',price:'8.20',qty:'100',date:'2026-12-24',rebuyPrice:'7.63'})
    window.manualMember = await testApp.addManualRecord({kind:'buy',stockName:'柳工',price:'6',qty:'100',date:'2026-12-24',targetPrice:'8.20'})
    await testApp.setChainMembers(manualAnchor, [manualMember])
  `)
  await until('testApp.chainLinks.some(l => l.anchorRow === manualAnchor && l.memberRows.includes(manualMember))')
  await click('.trade-item[data-row="'+await evaluate('manualAnchor')+'"]')
  await until(el('[data-testid=sell-mode-switch]'))
  await js('window.confirm = () => true')
  await click('[data-testid=sell-mode-switch] [data-mode=stepT]')
  await until(el('[data-testid=sell-mode-switch]')+'.dataset.mode === "stepT"')
  await check('链锚点切碎步T后人工链归属消失，锚点与成员原交易完好', `!testApp.chainLinks.some(l => l.anchorRow === manualAnchor || l.memberRows.includes(manualAnchor)) &&
    testApp.records.find(r=>r.sourceRow===manualAnchor).targetPriceCents===820 && testApp.records.find(r=>r.sourceRow===manualMember).buyPriceCents===600 &&
    testApp.extraTargets.some(t=>t.id==='grid-mode:'+manualAnchor && t.lotId==='lot:'+manualAnchor && t.strategy.variant==='stepT') &&
    !testApp.ledger.effectiveHedges.some(h=>h.sellRow===manualAnchor) && baseHedgeKept() && !chainHedge() && testApp.ledger.checks.every(c=>c.ok)`)
  await click(close)
  await pause(350)
  await until('document.querySelectorAll("[data-testid=sell-mode-switch]").length === 0')
  await js(`
    window.baseOrder = () => testApp.ledger.orders.find(o=>o.sourceRow===baseTRow)
    window.baseMarker = () => testApp.extraTargets.find(t=>t.id==='grid-mode:'+baseTRow)
    await testApp.recordRebuy(baseOrder(),50,784,0,undefined,undefined,undefined,'2026-12-24')
  `)
  await until('baseOrder()?.remainingQty === 150 && baseHedgeKept()')
  for (const from of ['baseT', 'stepT']) {
    if (from === 'stepT') {
      // 旧版从底仓切碎步T时只改了模式，仍通过 lotId 占用原高位。
      await js(`
        const backup = JSON.parse(await testApp.exportBackup())
        const marker = backup.extraTargets.find(t=>t.id==='grid-mode:'+baseTRow)
        marker.lotId = 'lot:'+baseTHighRow
        marker.strategy.nextSellPriceCents = 1057
        await testApp.restoreBackup(JSON.stringify(backup))
      `)
      await until('baseHedgeKept() && baseOrder()?.strategyMode === "stepT"')
    }
    const action = '[data-testid=sell-mode-switch] [data-mode=stepT]'
    const label = from === 'baseT' ? '解绑转碎步T' : '碎步T解绑'
    await click('.trade-item[data-row="'+caseRows.baseTRow+'"]')
    await until(el(action)+'?.textContent === '+JSON.stringify(label))
    await js('window.confirm = message => { window.warning = message; return false }')
    await click(action)
    await check(label + '取消后保留原高位及待买150股', `window.warning.includes('解除') && baseHedgeKept() &&
      baseOrder().strategyMode === '${from}' && baseOrder().remainingQty === 150 && baseMarker().lotId === 'lot:'+baseTHighRow`)
    await js('window.confirm = () => true')
    await click(action)
    await until('baseMarker()?.lotId === "lot:"+baseTRow && '+el(action)+'?.textContent === "碎步T"')
    await check(label + '确认后释放原高位200股，已买50股只计算一次', `baseOrder().strategyMode === 'stepT' && baseOrder().remainingQty === 150 &&
      !testApp.ledger.effectiveHedges.some(h=>h.sellRow===baseTRow) && baseMarker().strategy.nextSellPriceCents === 808 &&
      testApp.ledger.lots.find(lot=>lot.id==='lot:'+baseTHighRow)?.remainingQty === 200 &&
      testApp.executions.filter(e=>e.sellExecId==='sell:'+baseTRow).length === 1 &&
      testApp.executions.some(e=>e.sellExecId==='sell:'+baseTRow && e.qty===50 && e.priceCents===784) && testApp.ledger.checks.every(c=>c.ok)`)
    await click(close)
    await pause(350)
    await until('document.querySelectorAll("[data-testid=sell-mode-switch]").length === 0')
  }
  await js(`
    window.memberAnchor = await testApp.addManualRecord({kind:'sell',sellFirstMode:'repair',stockName:'三一重工',price:'16',qty:'100',date:'2026-12-24',rebuyPrice:'14.93'})
    window.partialHigh = await testApp.addManualRecord({kind:'buy',stockName:'三一重工',price:'12.75',qty:'75',date:'2026-12-22'})
    window.partialMember = await testApp.addManualRecord({kind:'sell',sellFirstMode:'repair',stockName:'三一重工',price:'9.30',qty:'150',date:'2026-12-24',rebuyPrice:'8.23'}, {anchorRow:memberAnchor})
    window.keptMember = await testApp.addManualRecord({kind:'buy',stockName:'三一重工',price:'6.40',qty:'50',date:'2026-12-24'}, {anchorRow:memberAnchor})
    await testApp.setHedgeLink(partialMember, [{row:partialHigh,qty:75}])
    window.memberLink = () => testApp.chainLinks.find(l => l.anchorRow === memberAnchor)
    window.memberChain = () => testApp.ledger.repairChains.find(c => c.anchorRow === memberAnchor)
    window.partialHedge = () => testApp.ledger.effectiveHedges.find(h => h.sellRow === partialMember)
    window.partialLot = () => testApp.ledger.lots.find(l => l.id === 'lot:'+partialHigh)
    window.partialOrder = () => testApp.ledger.orders.find(o => o.sourceRow === partialMember)
  `)
  await until('partialHedge()?.items[0].qty === 75 && memberLink()?.memberRows.length === 2')
  await check('切换前只挂高位75股，150股卖单和另一买入均在原链成员中', `partialHedge().items.length === 1 && partialHedge().items[0].row === partialHigh &&
    partialLot().remainingQty === 0 && partialOrder().remainingQty === 150 && memberLink().memberRows.includes(partialMember) && memberLink().memberRows.includes(keptMember) && memberChain()?.holdingQty === 50`)
  await click('.trade-item[data-row="'+await evaluate('partialMember')+'"]')
  await until(el('[data-testid=sell-mode-switch]'))
  assert(await refusesBaseT('partialMember'), '部分高位不允许绕过界面强行切入底仓做T')
  await check('部分关联直接提供解绑转碎步T，确认前保留高位75股和原链成员', `${detachOnly} && partialOrder().strategyMode === 'repair' && partialHedge()?.items[0].qty === 75 &&
    memberLink().memberRows.includes(partialMember) && !testApp.extraTargets.some(t => t.strategy?.sellRow === partialMember) &&
    ${el('[data-testid=sell-mode-switch]')}.dataset.mode === 'repair'`)
  await click('[data-testid=sell-mode-switch] [data-mode=stepT]')
  await until('partialOrder()?.strategyMode === "stepT" && '+el('[data-testid=sell-mode-switch]')+'.dataset.mode === "stepT"')
  await check('部分高位关联的卖单可切为碎步T，释放75股但仍待买150股', `!partialHedge() && !testApp.hedges.some(h => h.sellRow === partialMember) && partialLot().remainingQty === 75 &&
    partialOrder().remainingQty === 150 && testApp.ledger.buySplits.some(s => s.sourceRow === partialMember && s.priceCents === 823 && s.qty === 150)`)
  await check('切换链成员只移除本笔归属，保留锚点和另一成员的50股', `!testApp.chainLinks.some(l => l.memberRows.includes(partialMember)) &&
    memberLink()?.memberRows.length === 1 && memberLink().memberRows[0] === keptMember && memberChain()?.holdingQty === 50 && testApp.ledger.checks.every(c => c.ok)`)
  await click(close)
  await pause(350)
  await until('document.querySelectorAll("[data-testid=sell-mode-switch]").length === 0')
  await js(`
    window.coveredHigh = await testApp.addManualRecord({kind:'buy',stockName:'奥佳华',price:'13.20',qty:'150',date:'2026-12-22'})
    window.coveredRow = await testApp.addManualRecord({kind:'sell',sellFirstMode:'repair',stockName:'奥佳华',price:'9.20',qty:'150',date:'2026-12-23',rebuyPrice:'8.83'})
    await testApp.setHedgeLink(coveredRow, [{row:coveredHigh,qty:150}])
    window.coveredBuy = await testApp.addManualRecord({kind:'buy',stockName:'奥佳华',price:'8.83',qty:'40',date:'2026-12-24'})
    window.coveredSell = () => testApp.ledger.sells.find(s => s.id === 'sell:'+coveredRow)
    window.coveredOrder = () => testApp.ledger.orders.find(o => o.sourceRow === coveredRow)
    window.coveredState = () => JSON.stringify({ records:testApp.records, hedges:testApp.hedges, chainLinks:testApp.chainLinks,
      targets:testApp.extraTargets, buyTargets:testApp.buyTargets, executions:testApp.executions, receipts:testApp.bookingReceipts, history:testApp.historyOf(coveredRow) })
  `)
  await until('coveredSell()?.actualRebuyQty === 40 && coveredOrder()?.remainingQty === 110')
  await check('链中独立买入抵扣40股，未登记成可单独配对的回补成交', `coveredSell().ownLotCoverQty === 0 &&
    coveredSell().actualRebuyFills.some(f => f.sourceLotId === 'lot:'+coveredBuy && f.qty === 40) && !testApp.executions.some(e => e.sellExecId === coveredSell().id)`)
  const coveredBefore = await evaluate('coveredState()')
  await click('.trade-item[data-row="'+await evaluate('coveredRow')+'"]')
  await until(el('[data-testid=sell-mode-switch]'))
  await click('[data-testid=sell-mode-switch] [data-mode=stepT]')
  await until('document.body.textContent.includes("这笔已有回本链的其他买入抵扣")')
  await check('无法单独切换时提示原因，原成交、挂钩、目标及待买110股均保留', `coveredState() === ${JSON.stringify(coveredBefore)} && coveredOrder().strategyMode === 'repair' &&
    coveredOrder().remainingQty === 110 && testApp.ledger.effectiveHedges.some(h => h.sellRow === coveredRow && h.items[0].row === coveredHigh && h.items[0].qty === 150) &&
    testApp.ledger.checks.every(c => c.ok) && ${el('[data-testid=sell-mode-switch]')}.dataset.mode === 'repair'`)
  await click(close)
  await pause(350)
  await until('document.querySelectorAll("[data-testid=sell-mode-switch]").length === 0')
  await js(`
    const { isoToSerial } = await import('/src/domain/edit.ts')
    const backup = JSON.parse(await testApp.exportBackup())
    const stock = backup.stocks.find(s => s.name === '安道麦')
    stock.intervalCents = 17
    window.sameRow = Math.max(...backup.records.map(r => r.sourceRow)) + 1
    backup.records.push({ sourceRow:sameRow, stockName:stock.name, buyDateSerial:isoToSerial('2026-12-24'), buyPriceCents:770, buyQtyRaw:1000,
      qtyNeedsDerive:false, targetPriceCents:808, targetNeedsDerive:false, soldQty:2000, sellDateSerial:isoToSerial('2026-12-23'),
      earlyBuyPriceCents:null, rawProfitCents:null, importKey:'legacy:same-row-partial', origin:'excel', batchId:null })
    await testApp.restoreBackup(JSON.stringify(backup))
    window.sameRecord = () => testApp.records.find(r => r.sourceRow === sameRow)
    window.sameSell = () => testApp.ledger.sells.find(s => s.id === 'sell:'+sameRow)
    window.sameTarget = () => testApp.ledger.buySplits.find(s => s.sourceRow === sameRow && s.qty > 0)
  `)
  await until('sameSell()?.ownLotCoverQty === 1000 && sameTarget()?.priceCents === 770 && sameTarget().qty === 1000')
  const sameRecordBefore = await evaluate('JSON.stringify(sameRecord())')
  await click('.trade-item[data-row="'+await evaluate('sameRow')+'"]')
  await until(el('[data-testid=sell-mode-switch]')+'.dataset.mode === "repair"')
  await click('[data-testid=sell-mode-switch] [data-mode=stepT]')
  await until(el('[data-testid=sell-mode-switch]')+'.dataset.mode === "stepT" && sameTarget()?.strategyMode === "stepT"')
  await click('[data-action=open-buy-split]')
  await check('同行已买回1000股且P为空，切换保留原记录与7.70元的剩余1000股目标', `JSON.stringify(sameRecord()) === ${JSON.stringify(sameRecordBefore)} &&
    sameRecord().earlyBuyPriceCents === null && sameSell().actualRebuyQty === 1000 && sameTarget().priceCents === 770 && sameTarget().qty === 1000 &&
    testApp.extraTargets.some(t => t.id === 'grid-mode:'+sameRow && t.strategy.rebuyPriceCents === 770 && t.strategy.nextSellPriceCents === 808) &&
    field('target-buy-price') === '7.70' && remaining() === '1000' && testApp.ledger.checks.every(c => c.ok)`)
  await click('[data-action=cancel-split]')
  await click(close)
  await pause(350)
  await until('document.querySelectorAll("[data-testid=sell-mode-switch]").length === 0')
  await js(`
    window.releasedHigh = await testApp.addManualRecord({kind:'buy',stockName:'安道麦',price:'12',qty:'100',date:'2026-12-22',targetPrice:'12.37'})
    window.releaseSell = await testApp.addManualRecord({kind:'sell',sellFirstMode:'repair',stockName:'安道麦',price:'9.40',qty:'100',date:'2026-12-23',rebuyPrice:'9.23'})
    window.otherSell = await testApp.addManualRecord({kind:'sell',sellFirstMode:'repair',stockName:'安道麦',price:'9.15',qty:'200',date:'2026-12-24',rebuyPrice:'8.98'})
    window.effectiveHedge = row => testApp.ledger.effectiveHedges.find(h => h.sellRow === row && h.items.length > 0)
    window.otherOrder = () => testApp.ledger.orders.find(o => o.sourceRow === otherSell)
    window.otherMismatch = () => testApp.ledger.anomalies.some(a => a.sourceRow === otherSell && a.kind === 'hedgeMismatch')
  `)
  await until('effectiveHedge(releaseSell)?.items[0].row === releasedHigh && otherOrder()?.remainingQty === 200')
  assert(await evaluate(`effectiveHedge(releaseSell).items[0].qty === 100 && !testApp.hedges.some(h => h.sellRow === releaseSell || h.sellRow === otherSell) &&
    !effectiveHedge(otherSell) && !otherMismatch()`), '切换前首笔自动独占高位100股，另一笔欠200股且从未挂钩')
  await click('.trade-item[data-row="'+await evaluate('releaseSell')+'"]')
  await until(el('[data-testid=sell-mode-switch]')+'.dataset.mode === "repair"')
  await click('[data-testid=sell-mode-switch] [data-mode=stepT]')
  await until(el('[data-testid=sell-mode-switch]')+'.dataset.mode === "stepT" && testApp.ledger.orders.find(o => o.sourceRow === releaseSell)?.strategyMode === "stepT"')
  await check('切换后释放的高位100股可卖，另一旧单仍欠200股，无自动挂钩或挂钩异常', `!effectiveHedge(releaseSell) && !effectiveHedge(otherSell) &&
    otherOrder().strategyMode === 'repair' && otherOrder().remainingQty === 200 && !otherMismatch() &&
    testApp.ledger.targets.some(t => t.lotId === 'lot:'+releasedHigh && t.priceCents === 1237 && t.qty === 100) && testApp.ledger.checks.every(c => c.ok)`)
  await click(close)
  await pause(350)
  await js(`
    window.trashRow = await testApp.addManualRecord({kind:'sell',stockName:'柳工',price:'8.85',qty:'55',date:'2026-12-24'})
    window.trashTarget = () => testApp.ledger.buySplits.find(s => s.sourceRow === trashRow)
  `)
  await until('trashTarget()?.qty === 55')
  await js('await testApp.saveRebuyTarget(trashTarget(),{priceCents:870,qty:55}); await testApp.softDelete(trashRow)')
  await until('!trashTarget()')
  await check('删除尚未成交的碎步T后不产生待买单', 'testApp.records.some(r=>r.sourceRow===trashRow && r.deletedAt) && !testApp.ledger.orders.some(o=>o.sourceRow===trashRow)')
  await js('await testApp.restore(trashRow)')
  await until('trashTarget()?.qty === 55')
  await check('恢复后保留碎步T及原目标，不自动建回本链', 'trashTarget().strategyMode==="stepT" && trashTarget().priceCents===870 && !testApp.ledger.effectiveHedges.some(h=>h.sellRow===trashRow) && testApp.ledger.checks.every(c=>c.ok)')
  // 普通买入的卖出目标同样区分计划与实际成交，按目标 ID 冲减。
  await js(`
    window.lotRow = await testApp.addManualRecord({kind:'buy',stockName:'柳工',price:'6.10',qty:'250',date:'2026-12-20',targetPrice:'6.67'})
    window.lot = () => testApp.ledger.lots.find(l=>l.id==='lot:'+lotRow)
    window.saleTargets = () => testApp.ledger.targets.filter(t=>t.lotId===lot().id)
    window.lotSales = () => testApp.records.filter(r=>r.soldLotId===lot().id && !r.deletedAt)
  `)
  await until('lot()?.remainingQty === 250')
  await resize(320)
  const sellRow = '.trade-item[data-row="'+await evaluate('lotRow')+'"]'
  await click(sellRow)
  await click('[data-action=open-sell-split]')
  await until(el('[data-action=sell-split-exec]'))
  await pause(400)
  await check('普通买单在320px下拆分和成交并排', `(() => {
    const a = document.querySelector('[data-action=save-sell-target]').getBoundingClientRect()
    const b = document.querySelector('[data-action=sell-split-exec]').getBoundingClientRect()
    return a.width > 0 && b.width > 0 && a.left >= 0 && b.right <= innerWidth && Math.abs(a.top-b.top)<3
  })()`)
  await input('target-sell-price','6.35')
  await input('target-sell-qty','100')
  await input('target-sell-total','635')
  await check('卖出金额反算单价', "field('target-sell-price')==='6.35'")
  await click('[data-action=save-sell-target]')
  await until('saleTargets().length===2')
  await check('卖出拆分后保留100与150两档，未减少持仓', 'lotSales().length===0 && lot().remainingQty===250 && saleTargets().some(t=>t.priceCents===635 && t.qty===100) && saleTargets().some(t=>t.priceCents===667 && t.qty===150)')
  await check('卖出拆单自动新增空白行，剩余150股', "field('target-sell-qty')==='' && document.querySelector('[data-field=target-sell-qty]').placeholder==='150'")
  await click('[data-action=cancel-split]')
  await click('[data-action=edit-sell-target]')
  await check('编辑手动卖出档，直接预填本档价量', "field('target-sell-price')==='6.35' && field('target-sell-qty')==='100'")
  await input('target-sell-qty','101')
  await click('[data-action=sell-split-exec]')
  await check('超过目标档的份数不记成交', 'lotSales().length===0 && lot().remainingQty===250')
  await input('target-sell-qty','40')
  await input('target-sell-price','6.36')
  await input('tradeDate','2026-12-24')
  await click('[data-action=sell-split-exec]')
  await until('lot().remainingQty===210')
  await check('卖出40只冲减所选目标，其他档不变，批次仍未完成', `lotSales().length===1 && lotSales()[0].targetPriceCents===636 && lotSales()[0].sellDateSerial === (Date.UTC(2026,11,24)-Date.UTC(1899,11,30))/86400000 &&
    saleTargets().some(t=>t.id===lotSales()[0].soldTargetId && t.priceCents===635 && t.qty===60) && saleTargets().some(t=>t.priceCents===667 && t.qty===150) &&
    !document.querySelector('`+sellRow+` [data-testid=trade-done]')`)
  await click('[data-action=edit-sell-target]')
  await input('target-sell-price','6.38')
  await click('[data-action=save-sell-target]')
  await until('saleTargets().some(t=>t.priceCents===638 && t.qty===60)')
  await check('部分成交后修改余档不改变已成交记录', 'lotSales().length===1 && lotSales()[0].targetPriceCents===636 && lot().remainingQty===210')
  await click('[data-action=sell-target-exec]')
  await until('lot().remainingQty===150')
  await check('直接完成按修改后价格卖出，只剩自动档', 'lotSales().some(r=>r.targetPriceCents===638 && r.soldQty===60) && !field("tradePrice") && saleTargets().length===1 && saleTargets()[0].autoGenerated && saleTargets()[0].qty===150')
  await click('[data-action=complete-sell-default]')
  await until('lot().remainingQty===0')
  await check('三笔卖完后才完成批次，持仓与挂单一致', 'lotSales().length===3 && lot().soldQty===250 && !saleTargets().length && testApp.ledger.checks.every(c=>c.ok) && !!'+el(sellRow+' [data-testid=trade-done]'))
  assert.deepEqual(errors,[])
  console.log('STEP T E2E PASS ('+passed+')')
} catch (error) {
  console.error(await evaluate('document.body.innerText.slice(-1100)').catch(() => '页面无法读取'))
  throw error
} finally {
  await browser.close()
}
