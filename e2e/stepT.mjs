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
    window.field = key => document.querySelector('input[data-field="' + key + '"]')?.value
  `)
  await until('window.testApp?.ready')
}
const row = '.trade-item[data-row="100000"]'
const open = async () => { await click(row); await until(el('[data-testid=buy-split-section]')); await pause(360) }
const saveTarget = '[data-action=save-buy-target]'
const confirm = '[data-action=base-t-child-save]'
const deal = '[data-action=split-exec]'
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
  await check('8.08 × 2,000 默认目标为7.51 × 2,000', `field('target-buy-price') === '7.51' && field('target-buy-qty') === '2000'`)
  for (const width of [320,390,1280]) {
    await resize(width)
    await pause(200)
    await check(width + 'px 两个按钮可见且并排显示，模式和价量输入没有水平裁切', `(() => {
      const split = document.querySelector('[data-action=save-buy-target]')
      const deal = document.querySelector('[data-action=split-exec]')
      const a = split.getBoundingClientRect(), b = deal.getBoundingClientRect()
      const sections = [...document.querySelectorAll('.trades-edit-drawer .sell-mode-switch, .rebuy-target-inputs, .rebuy-actions, .rebuy-targets')]
      return a.width > 0 && b.width > 0 && a.left >= 0 && b.right <= innerWidth && Math.abs(a.top-b.top)<3 &&
        sections.length >= 4 && sections.every(section => section.scrollWidth <= section.clientWidth + 1) &&
        document.documentElement.scrollWidth <= innerWidth && split.textContent.trim() === '拆分' && deal.textContent.trim() === '成交'
    })()`)
  }
  await resize(390)
  await input('target-buy-price','7.91')
  await input('target-buy-qty','2001')
  await click(saveTarget)
  await check('超出卖出量被拦截，未改目标', `testApp.buyTargets.length === 0 && !!document.querySelector('.rebuy-targets [role=alert]')`)
  await input('target-buy-qty','2000')
  await click(saveTarget)
  await until('targets()[0]?.priceCents === 791')
  await check('拆分只改计划，保留原卖价，无新买入、库存或完成标记', `testApp.records[0].targetPriceCents === 808 && testApp.bookingReceipts.length === 1 &&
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
    return pending.textContent.includes('碎步T') && pending.textContent.includes('7.91 × 2,000') &&
      ![...document.querySelectorAll('.pending-buy,.pending-sell')].some(r => /预计卖出|预计所需|累计尚欠|本次计划|批次累计/.test(r.textContent))
  })()`)
  await click('button[data-nav=trades]')
  await open()
  await click(deal)
  await check('成交预填目标价和份数，点击取消仍未成交', `field('base-t-child-price') === '7.91' && field('base-t-child-qty') === '2000' && !testApp.executions.length`)
  await evaluate(el(confirm)+'.parentElement.querySelector("button:not([data-action])").click()')
  await pause(400)
  await check('取消不写入流水', 'testApp.executions.length === 0 && order().remainingQty === 2000')
  await click(deal)
  await input('base-t-child-price','')
  await click(confirm)
  await check('清空实际买入价后不会按原价误记成交', 'testApp.executions.length === 0 && !!'+el(confirm))
  await input('base-t-child-price','7.915')
  await click(confirm)
  await check('实际成交价超出两位小数时不自动舍入入账', 'testApp.executions.length === 0 && !!'+el(confirm))
  await input('base-t-child-price','7.91')
  await input('base-t-child-date','2026-12-23')
  await click(confirm)
  await check('拒绝早于卖出日的成交', 'testApp.executions.length === 0 && !!'+el(confirm))
  await input('base-t-child-date','2026-12-24')
  await js('await testApp.saveRebuyTarget(targets()[0], {priceCents:792,qty:2000})')
  await until('targets()[0]?.priceCents === 792')
  await click(confirm)
  await check('打开成交弹窗后目标被修改时拦截旧档成交', 'testApp.executions.length === 0 && !!'+el(confirm))
  await evaluate(el(confirm)+'.parentElement.querySelector("button:not([data-action])").click()')
  await pause(400)
  await input('target-buy-price','7.91')
  await click(saveTarget)
  await until('targets()[0]?.priceCents === 791')
  await click(deal)
  await input('base-t-child-date','2026-12-24')
  await click(confirm)
  await until(el(done))
  await until('order().remainingQty === 0')
  await check('确认后显示碎步T已完成，实际盈利340元只计算一次', el(done)+`.textContent.includes('碎步T已完成') && document.querySelector('[data-testid=base-t-summary]')?.textContent.includes('+¥340.00') &&
    testApp.executions.length === 1 && !document.querySelector('[data-action=split-exec]') && testApp.ledger.checks.every(c=>c.ok)`)
  await click('[data-action=rebuy-exec-remove]')
  await click('[data-action=rebuy-exec-delete-confirm]')
  await until('testApp.executions.length === 0 && order().remainingQty === 2000')
  await check('撤销真实成交后，原7.91 × 2,000目标恢复，完成标记消失', `field('target-buy-price') === '7.91' && field('target-buy-qty') === '2000' && !document.querySelector('[data-testid=base-t-done-hint]')`)
  await input('target-buy-price','7.85')
  await input('target-buy-qty','400')
  await click(saveTarget)
  await until('targets().length === 2')
  await click(deal)
  await check('拆出低价小档后自动选中新档，成交不误用最高价', `field('base-t-child-price') === '7.85' && field('base-t-child-qty') === '400'`)
  await input('base-t-child-price','7.84')
  await input('base-t-child-qty','100')
  await input('base-t-child-date','2026-12-24')
  await click(confirm)
  await until('order().remainingQty === 1900')
  await check('实际买回100股后保留两档，按真实价格计24元，尚未完成', `targets().some(t=>t.priceCents===785 && t.qty===300) && targets().some(t=>t.priceCents===791 && t.qty===1600) &&
    document.querySelector('[data-testid=base-t-summary]').textContent.includes('+¥24.00') && !document.querySelector('[data-testid=base-t-done-hint]')`)
  await click(close)
  await pause(400)
  await js(`
    await testApp.addManualRecord({ kind:'buy', stockName:'柳工', price:'10', qty:'2000', date:'2026-12-22', targetPrice:'10.57' })
    window.oldRow = await testApp.addManualRecord({ kind:'sell', sellFirstMode:'repair', stockName:'柳工', price:'8.08', qty:'2000', date:'2026-12-23', rebuyPrice:'7.51' })
  `)
  await until('testApp.ledger.effectiveHedges.some(h=>h.sellRow===oldRow)')
  await click('.trade-item[data-row="'+await evaluate('oldRow')+'"]')
  await until(el('[data-testid=sell-mode-switch]'))
  await check('原回本链默认保留原模式，仍可单独拆分', el('[data-testid=sell-mode-switch]')+'.dataset.mode === "repair" && !!'+el(saveTarget))
  await js('window.confirm = message => { window.warning = message; return false }')
  await click('[data-testid=sell-mode-switch] [data-mode=stepT]')
  await check('取消切换时旧链及关联保持原样', 'window.warning.includes("回本链") && testApp.ledger.orders.find(o=>o.sourceRow===oldRow)?.strategyMode === "repair"')
  await js('window.confirm = () => true')
  await click('[data-testid=sell-mode-switch] [data-mode=stepT]')
  await until(el('[data-testid=sell-mode-switch]')+'.dataset.mode === "stepT"')
  await check('确认后仅切换所选单，保留原卖价、原关联批次和此前其他成交', `testApp.records.find(r=>r.sourceRow===oldRow).targetPriceCents === 808 &&
    testApp.extraTargets.some(t=>t.id==='grid-mode:'+oldRow && t.lotId==='lot:100002' && t.strategy.nextSellPriceCents===1057) &&
    order().remainingQty===1900 && testApp.executions.length===1 && testApp.ledger.checks.every(c=>c.ok)`)
  await click(close)
  await pause(350)
  await js(`
    await testApp.addManualRecord({kind:'buy',stockName:'柳工',price:'11',qty:'150',date:'2026-12-21',targetPrice:'11.57'})
    await testApp.addManualRecord({kind:'buy',stockName:'柳工',price:'12',qty:'150',date:'2026-12-21',targetPrice:'12.57'})
    window.chainRow = await testApp.addManualRecord({kind:'sell',sellFirstMode:'repair',stockName:'柳工',price:'8.10',qty:'300',date:'2026-12-24',rebuyPrice:'7.53'})
    window.chainOrder = () => testApp.ledger.orders.find(o=>o.sourceRow===chainRow)
    window.chainHedge = () => testApp.ledger.effectiveHedges.find(h=>h.sellRow===chainRow)
  `)
  await until('chainHedge()?.items.length === 2')
  await click('.trade-item[data-row="'+await evaluate('chainRow')+'"]')
  await until(el('[data-testid=sell-mode-switch]'))
  await click('[data-testid=sell-mode-switch] [data-mode=stepT]')
  await check('关联多批高位时拒绝单笔切模式，两个来源都保留', 'chainOrder().strategyMode==="repair" && chainHedge().items.length===2 && !testApp.extraTargets.some(t=>t.strategy?.sellRow===chainRow)')
  await input('target-buy-price','7.87')
  await click(saveTarget)
  await until('testApp.buyTargets.some(t=>t.sellRow===chainRow && t.priceCents===787 && t.qty===300)')
  await check('不切换旧回本链也能按目标价拆分，不计入真实买回', 'chainOrder().remainingQty === 300 && chainHedge().items.length===2 && testApp.executions.length===1')
  await click(deal)
  await check('原回本链成交也按所选档自动带入价量',     `field('split-exec-price') === '7.87' && field('split-exec-qty') === '300'`)
  await input('split-exec-date','2026-12-24')
  await input('split-exec-qty','70')
  await input('split-exec-price','7.86')
  await click('[data-action=split-exec-save]')
  await until('chainOrder()?.remainingQty === 230')
  await check('旧回本链只冲减70股，剩余230股保留7.87，不改变回本模式', `chainOrder().strategyMode==='repair' && field('target-buy-qty')==='230' && field('target-buy-price')==='7.87' && chainHedge().items.length===2 && testApp.executions.some(e=>e.orderId===chainOrder().id && e.qty===70 && e.priceCents===786)`)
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
  await until(el('[data-action=sell-split-exec]'))
  await pause(400)
  await check('普通买单在320px下拆分和成交并排', `(() => {
    const a = document.querySelector('[data-action=save-sell-target]').getBoundingClientRect()
    const b = document.querySelector('[data-action=sell-split-exec]').getBoundingClientRect()
    return a.width > 0 && b.width > 0 && a.left >= 0 && b.right <= innerWidth && Math.abs(a.top-b.top)<3
  })()`)
  await input('target-sell-price','6.35')
  await input('target-sell-qty','100')
  await click('[data-action=save-sell-target]')
  await until('saleTargets().length===2')
  await check('卖出拆分后保留100与150两档，未减少持仓', 'lotSales().length===0 && lot().remainingQty===250 && saleTargets().some(t=>t.priceCents===635 && t.qty===100) && saleTargets().some(t=>t.priceCents===667 && t.qty===150)')
  await click('[data-action=sell-target-exec]')
  await check('选中手动卖出档，成交弹窗预填本档价量', `field('tradePrice')==='6.35' && field('tradeQty')==='100'`)
  await input('tradeQty','101')
  await click('[data-action=trade-save]')
  await check('超过目标档的份数不记成交', 'lotSales().length===0 && lot().remainingQty===250')
  await input('tradeQty','40')
  await input('tradePrice','6.36')
  await input('tradeDate','2026-12-24')
  await click('[data-action=trade-save]')
  await until('lot().remainingQty===210')
  await check('卖出40只冲减所选目标，其他档不变，批次仍未完成', `lotSales().length===1 && lotSales()[0].targetPriceCents===636 &&
    saleTargets().some(t=>t.id===lotSales()[0].soldTargetId && t.priceCents===635 && t.qty===60) && saleTargets().some(t=>t.priceCents===667 && t.qty===150) &&
    !document.querySelector('`+sellRow+` [data-testid=trade-done]')`)
  await click('[data-action=sell-target-exec]')
  await input('tradeDate','2026-12-24')
  await click('[data-action=trade-save]')
  await until('lot().remainingQty===150')
  await check('手动档成交完只剩自动档', 'saleTargets().length===1 && saleTargets()[0].autoGenerated && saleTargets()[0].qty===150')
  await click('[data-action=sell-split-exec]')
  await input('tradeDate','2026-12-24')
  await click('[data-action=trade-save]')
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
