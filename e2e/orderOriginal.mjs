/** 挂单精简展示与改单回归：真实 store/IndexedDB 与 OrdersPage；node e2e/orderOriginal.mjs http://127.0.0.1:5184 */
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join, resolve, sep } from 'node:path'

const BASE = (process.argv[2] ?? 'http://127.0.0.1:5173').replace(/\/+$/, '')
const PORT = 9471
const OUT = process.env.GRID_E2E_OUTPUT || join(process.cwd(), 'e2e', 'out', 'order-original')
const executable = [process.env.CHROME_PATH, 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/usr/bin/google-chrome', '/usr/bin/chromium']
  .find(path => path && existsSync(path))
assert(executable, '需要 Chrome/Edge，或设置 CHROME_PATH')
let occupied = false
try { occupied = (await fetch(`http://127.0.0.1:${PORT}/json/version`)).ok } catch { /* unused port */ }
assert(!occupied, `调试端口 ${PORT} 已占用`)
mkdirSync(OUT, { recursive: true })
const profile = mkdtempSync(join(tmpdir(), 'grid-order-original-'))
const browser = spawn(executable, ['--headless=new', `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`,
  '--no-first-run', '--no-default-browser-check', '--disable-extensions', 'about:blank'], { stdio: 'ignore' })
const pause = ms => new Promise(resolve => setTimeout(resolve, ms))
const problems = []
let socket, passed = 0
const check = (label, condition, detail) => { assert(condition, `${label}${detail ? ': ' + JSON.stringify(detail) : ''}`); passed++; console.log('  PASS ' + label) }
try {
  for (let i = 0; i < 80; i++) {
    try { if ((await fetch(`http://127.0.0.1:${PORT}/json/version`)).ok) break } catch { /* starting */ }
    await pause(150)
  }
  const target = await (await fetch(`http://127.0.0.1:${PORT}/json/new?about:blank`, { method: 'PUT' })).json()
  socket = new WebSocket(target.webSocketDebuggerUrl)
  await new Promise((resolve, reject) => { socket.addEventListener('open', resolve); socket.addEventListener('error', reject) })
  let id = 0
  const pending = new Map()
  socket.addEventListener('message', ({ data }) => {
    const message = JSON.parse(data)
    if (pending.has(message.id)) { const request = pending.get(message.id); pending.delete(message.id); if (message.error) request.reject(new Error(JSON.stringify(message.error))); else request.resolve(message.result) }
    if (message.method === 'Runtime.exceptionThrown') problems.push(message.params.exceptionDetails.exception?.description ?? message.params.exceptionDetails.text)
    if (message.method === 'Runtime.consoleAPICalled' && message.params.type === 'error') problems.push(message.params.args.map(arg => arg.description ?? arg.value).join(' '))
  })
  const send = (method, params = {}) => new Promise((resolve, reject) => { const next = ++id; pending.set(next, { resolve, reject }); socket.send(JSON.stringify({ id: next, method, params })) })
  const run = async expression => { const response = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }); if (response.exceptionDetails) throw new Error(JSON.stringify(response.exceptionDetails)); return response.result.value }
  const until = async expression => { for (let i = 0; i < 100; i++) { if (await run(expression)) return; await pause(100) } throw new Error('等待超时: ' + expression) }
  const act = async expression => { const value = await run(`(async()=>{${expression}})()`); await pause(200); return value }
  const click = async selector => { assert(await run(`(()=>{const e=document.querySelector(${JSON.stringify(selector)});if(!e)return false;e.scrollIntoView({block:'center'});e.click();return true})()`), '缺少 ' + selector); await pause(200) }
  const shot = async name => { const result = await send('Page.captureScreenshot', { format: 'png' }); writeFileSync(join(OUT, name + '.png'), Buffer.from(result.data, 'base64')) }
  const shotRow = async (name, selector) => {
    await run(`document.querySelector(${JSON.stringify(selector)}).scrollIntoView({block:'end'})`)
    await pause(450)
    await run(`(()=>{const r=document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();window.scrollBy(0,r.top-Math.max(420,innerHeight-r.height-16))})()`)
    await pause(250)
    const clip = await run(`(()=>{const r=document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();return {x:Math.max(0,r.left),y:r.top+scrollY,width:r.width,height:r.height,scale:1}})()`)
    const result = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true, clip })
    writeFileSync(join(OUT, name + '.png'), Buffer.from(result.data, 'base64'))
  }
  await send('Runtime.enable'); await send('Page.enable')
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true })
  await send('Page.navigate', { url: BASE }); await until(`!!document.querySelector('[data-nav=orders]')`)
  await run(`(async()=>{
    const main=await(await fetch('/src/main.tsx')).text()
    const React=(await import(main.match(new RegExp('from "([^"]*deps.react[.]js[^"]*)"'))[1])).default
    const {createRoot}=(await import(main.match(new RegExp('from "([^"]*deps.react-dom_client[.]js[^"]*)"'))[1])).default
    const source=await(await fetch('/src/pages/OrdersPage.tsx')).text(),storeUrl=source.match(/from "([^"]*store.useApp[^"]*)"/)[1]
    const {AppProvider,useApp}=await import(storeUrl),{OrdersPage}=await import('/src/pages/OrdersPage.tsx')
    const {mergeTargetRows}=await import('/src/domain/merge.ts')
    const {buildBuySuggestions,consumedNextRounds}=await import('/src/domain/suggestions.ts')
    const {buildNextRoundBuyRows}=await import('/src/domain/buyBoard.ts')
    document.getElementById('root').style.display='none';const el=document.createElement('div');el.id='original-orders-test';document.body.appendChild(el)
    function Probe(){const a=useApp();window.testApp=a;window.currentBuys=()=>buildBuySuggestions(a.ledger.buySplits,buildNextRoundBuyRows({...a.ledger,merges:a.merges,consumed:consumedNextRounds(a.records)}),a.plans);window.currentSells=()=>mergeTargetRows({...a.ledger,merges:a.merges,plans:a.plans});return a.ready?React.createElement(OrdersPage,{goTrades:()=>{}}):null}
    createRoot(el).render(React.createElement(AppProvider,null,React.createElement(Probe)))
    window.readOrder = selector => {
      const row = document.querySelector(selector)
      if (!row) return null
      const profit = row.querySelector('.order-profit')
      return {
        main: row.querySelector('.t1')?.textContent.trim(),
        text: row.innerText,
        profit: profit?.textContent,
        amount: row.querySelector('[data-testid$="-expected-amount"]')?.textContent.trim(),
        progress: row.querySelector('[data-testid$="-progress"]')?.textContent.trim(),
        change: row.querySelector('[data-testid$="-plan-change"]')?.textContent.trim(),
        summary: row.querySelector('summary')?.textContent,
      }
    }
  })()`)
  await until(`window.testApp?.ready`)
  const reset = async () => act(`await testApp.resetAll();await testApp.addStock({id:'stock:T',name:'T',intervalCents:50,priceLimitType:'main_10',enabled:true,order:-1});testApp.patchOrdersSession({stockName:'T',closes:{T:'6'},confirmedCents:{T:600},overrides:{T:{down:400,up:900}}})`)
  const editSell = async (price, qty, row = '.pending-sell[data-merge-group]') => {
    await click('#original-orders-test ' + row + ' [data-action=sell-plan]')
    await act(`for (const [field, value] of Object.entries(${JSON.stringify({ planPrice: price, planQty: qty })})) {
      const input = document.querySelector('input[data-field=' + field + ']')
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, value)
      input.dispatchEvent(new Event('input', { bubbles:true }))
    }`)
    await click('.order-inline-editor button[data-emphasis=true]')
  }
  const clearMergedSell = async () => {
    await click('#original-orders-test .pending-sell[data-merge-group] [data-action=sell-plan]')
    await click('[data-action=clear-order-plan]')
  }
  await reset()
  await act(`window.buyRoot=await testApp.addManualRecord({kind:'sell',sellFirstMode:'repair',stockName:'T',date:'2026-10-21',price:'7',qty:'500',rebuyPrice:'5'});window.sellLot=await testApp.addManualRecord({kind:'buy',stockName:'T',date:'2026-10-20',price:'6',qty:'500',targetPrice:'7'})`)
  const buySelector = '[data-testid=buy-suggestion][data-price="500"]'
  let value = await run(`readOrder(${JSON.stringify(buySelector)})`)
  check('买单主行只保留当前价量，不重复显示预计所需和回补进度',
    value?.main === '买 5.00 × 500' && value.amount === undefined && value.progress === undefined && value.summary === '1 笔明细', value)
  value = await run(`readOrder('#original-orders-test .pending-sell[data-row="'+sellLot+'"]')`)
  check('卖单主行只显示价量，预期盈利留在点开明细中', value?.main === '卖 7.00 × 500' && value.amount === undefined && value.progress === undefined && !/预期|预计卖出|本次计划|批次累计/.test(value.text) && value.profit.includes('+¥500.00'), value)
  check('买卖标题保留档数和股数，移除预计金额', await run(`
    ['should-sell-card', 'must-buy-card'].every(id => {
      const header = document.querySelector('[data-testid=' + id + '] .order-heading')
      return header?.textContent.includes('档') && header.textContent.includes('股') && !header.textContent.includes('预计')
    })
  `))
  check('买入组不再常驻显示网格说明', await run(`!document.querySelector('[data-testid=buy-guidance]')`))
  await act(`window.originalRecords=JSON.stringify(testApp.records);await testApp.savePlans('buy',[{key:currentBuys().find(row=>row.sources.some(source=>source.row===buyRoot)).key,priceCents:480,qty:200}]);await testApp.savePlans('sell',[{key:currentSells().find(row=>row.lotRows.includes(sellLot)).key,priceCents:720,qty:200}])`)
  value = await run(`readOrder('[data-testid=buy-suggestion][data-price="480"]')`)
  check('买单显示改单后的价量，不含已改单标记与改单前对照', value?.main === '买 4.80 × 200' && value.amount === undefined && value.progress === undefined && value.change === undefined && !/已改单|改单前|预计所需|本次计划/.test(value.text), value)
  value = await run(`readOrder('#original-orders-test .pending-sell[data-row="'+sellLot+'"]')`)
  check('卖单改价减量后主行只显示当前价量，点开可查对应预期盈利', value?.main === '卖 7.20 × 200' && value.profit.includes('+¥240.00') && value.amount === undefined && value.progress === undefined && value.change === undefined && !/预期|已改单|改单前|预计卖出|本次计划|批次累计/.test(value.text), value)
  await click('[data-testid=buy-suggestion][data-price="480"] [data-action=suggestion-plan]')
  check('行内改单只保留当前价量输入且不显示改单前对照', await run(`(() => {
    const dialog = document.querySelector('.order-inline-editor')
    const text = dialog?.innerText ?? ''
    return !document.querySelector('[role=dialog]') && dialog?.closest('[data-testid=buy-suggestion]') && dialog?.querySelector('input[data-field=planPrice]')?.value === '4.80'
      && dialog?.querySelector('input[data-field=planQty]')?.value === '200'
      && !!dialog?.querySelector('[data-action=clear-order-plan]')
      && !text.includes('改单前') && !text.includes('原价')
  })()`))
  await run(`(()=>{const dialog=document.querySelector('.order-inline-editor');[...dialog.querySelectorAll('button')].find(button=>button.textContent.trim()==='取消').click()})()`)
  await pause(250)
  check('原始交易记录未改', await run('JSON.stringify(testApp.records)===originalRecords'))
  await run(`Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async text=>{window.copiedOrders=text}}});window.csvBlobs=[];URL.createObjectURL=blob=>{csvBlobs.push(blob);return 'blob:order-original-test'};HTMLAnchorElement.prototype.click=function(){}`)
  await run(`(()=>{const buttons=[...document.querySelectorAll('#original-orders-test button')];buttons.find(button=>button.textContent.trim()==='复制').click();buttons.find(button=>button.textContent.trim()==='CSV').click()})()`)
  await pause(200)
  const output = await run(`(async()=>({copy:copiedOrders,csv:await csvBlobs.at(-1).text()}))()`)
  check('复制和CSV继续使用改单后的实际挂单价量，没有混入原推荐', output.copy.includes('4.80 × 200') && output.copy.includes('7.20 × 200') && output.csv.includes('4.80,200,960.00') && output.csv.includes('7.20,200,1440.00') && !output.csv.includes('原推荐'), output)
  await click('[data-testid=buy-suggestion][data-price="480"] [data-action=suggestion-buy]')
  check('买入行内成交表单默认仍采用改单后4.80与200股', await run(`document.querySelector('[data-field=tradeQty]')?.placeholder==='200'&&document.querySelector('[data-field=tradePrice]')?.placeholder==='4.80'||document.querySelector('[data-field=execQty]')?.placeholder==='200'&&document.querySelector('[data-field=execPrice]')?.placeholder==='4.80'`))
  await run(`(()=>{const modal=document.querySelector('.order-inline-editor');[...modal.querySelectorAll('button')].find(button=>button.textContent.trim()==='取消').click()})()`);await pause(250)
  await act(`await testApp.recordLotSales([{lotId:'lot:'+sellLot,qty:100}],100,720,'2026-10-22')`)
  value = await run(`readOrder('#original-orders-test .pending-sell[data-row="'+sellLot+'"]')`)
  check('部分卖出100后保留实际计划量，隐藏逐笔进度', value?.main === '卖 7.20 × 200' && value.progress === undefined && value.amount === undefined && !/剩余|批次累计/.test(value.text), value)
  await act(`const order=testApp.ledger.orders.find(row=>row.sourceRow===buyRoot);await testApp.recordBuySuggestion([{kind:'order',id:order.id,row:buyRoot,qty:100}],100,480,'2026-10-23')`)
  // 新增4.80实际库存后，同价推荐被既有最低成本规则过滤；再明确调低未成交计划以核对剩余参考。
  await act(`await testApp.savePlans('buy',[{key:currentBuys().find(row=>row.sources.some(source=>source.row===buyRoot)).key,priceCents:470,qty:200}])`)
  value = await run(`readOrder('[data-testid=buy-suggestion][data-price="470"]')`)
  check('部分回补后只显示调整后的当前价量，不重复显示累计进度', value?.main === '买 4.70 × 200' && value.amount === undefined && value.progress === undefined && value.change === undefined && !/改单前|预计所需|累计尚欠/.test(value.text), value)
  await shotRow('original-buy-390', '[data-testid=buy-suggestion][data-price="470"]')
  await reset()
  await act(`window.rootA=await testApp.addManualRecord({kind:'sell',sellFirstMode:'repair',stockName:'T',date:'2026-10-21',price:'7',qty:'500',rebuyPrice:'5'});window.rootB=await testApp.addManualRecord({kind:'sell',sellFirstMode:'repair',stockName:'T',date:'2026-10-22',price:'7.1',qty:'300',rebuyPrice:'5.5'})`)
  check('应该买入按价格降序', await run(`[...document.querySelectorAll('#original-orders-test [data-testid=must-buy-card] .pending-buy')].map(el=>el.dataset.price).join() === '550,500'`))
  await act(`await testApp.savePlans('buy',currentBuys().map(row=>({key:row.key,priceCents:480,qty:row.sources.some(source=>source.row===rootA)?200:100})))`)
  value = await run(`readOrder('[data-testid=buy-suggestion][data-price="480"]')`)
  check('不同原价买单撞价合并后显示当前合计，不含原均价参考', value?.main === '买 4.80 × 300' && value.summary === '2 笔明细' && value.amount === undefined && value.progress === undefined && value.change === undefined && !/改单前|原均价/.test(value.text), value)
  await click('[data-testid=buy-suggestion][data-price="480"] summary')
  check('买单展开后可从两笔来源分别跳转', await run(`document.querySelectorAll('[data-price="480"] details[open] button:enabled').length===2`))
  await reset()
  await act(`window.sellA=await testApp.addManualRecord({kind:'buy',stockName:'T',date:'2026-10-20',price:'6',qty:'500',targetPrice:'7'});window.sellB=await testApp.addManualRecord({kind:'buy',stockName:'T',date:'2026-10-21',price:'6.1',qty:'300',targetPrice:'7.5'})`)
  check('应该卖出按价格升序', await run(`[...document.querySelectorAll('#original-orders-test .pending-sell')].map(el=>el.dataset.price).join() === '700,750'`))
  await act(`await testApp.savePlans('sell',currentSells().map(row=>({key:row.key,priceCents:720,qty:row.lotRows.includes(sellA)?200:100})))`)
  value = await run(`readOrder('#original-orders-test .pending-sell[data-merge-group]')`)
  check('不同成本卖单合并后按贡献数量合计预期盈利', value?.main === '卖 7.20 × 300' && value.summary === '2 笔明细' && value.profit.includes('+¥350.00'), value)
  await click('#original-orders-test .pending-sell[data-merge-group] .order-details > summary')
  await until(`!!document.querySelector('#original-orders-test [data-testid=sell-merge-members][open]')`)
  check('合并卖单展开后保留两笔成本和数量', await run(`(() => {
    const d = document.querySelector('#original-orders-test [data-testid=sell-merge-members][open]')
    return d?.innerText.includes('买入 6.00 · 200 股') && d.innerText.includes('买入 6.10 · 100 股')
  })()`), await run(`document.querySelector('#original-orders-test [data-testid=sell-merge-members]')?.innerText`))
  await editSell('7.25', '300')
  check('不同原价的合并卖单再次改单仍保留两笔来源和各自数量', await run(`currentSells().length===1 && currentSells()[0].priceCents===725 && currentSells()[0].targets.map(target=>target.qty).join()==='200,100'`))
  await clearMergedSell()
  check('清除后恢复两档原卖价和数量', await run(`!testApp.plans.length && currentSells().map(row=>[row.priceCents,row.qty]).join()==='700,500,750,300'`))
  await reset()
  await act(`await testApp.addManualRecord({kind:'buy',stockName:'T',date:'2026-10-20',price:'6',qty:'500',targetPrice:'7'});await testApp.addManualRecord({kind:'buy',stockName:'T',date:'2026-10-21',price:'6.1',qty:'300',targetPrice:'7'});await testApp.addManualRecord({kind:'buy',stockName:'T',date:'2026-10-22',price:'6.2',qty:'100',targetPrice:'7.8'})`)
  await editSell('7.20', '200')
  check('同价合并卖单限量后只有一笔贡献，未影响其他档', await run(`currentSells().map(row=>[row.priceCents,row.qty,row.targets.length]).join()==='720,200,1,780,100,1'`))
  await editSell('7.25', '350', '.pending-sell[data-price="720"]')
  check('再次改单仍限量原组，不会从旧价释放另一笔', await run(`currentSells().map(row=>[row.priceCents,row.qty,row.targets.length]).join()==='725,350,1,780,100,1'`))
  await editSell('7.30', '600', '.pending-sell[data-price="725"]')
  check('同一合并档可以恢复更多组内数量，无需清除改单', await run(`currentSells().map(row=>[row.priceCents,row.qty,row.targets.length]).join()==='730,600,2,780,100,1'`))
  await clearMergedSell()
  check('清除同价组计划恢复800股，其他100股保持原价', await run(`!testApp.plans.length && currentSells().map(row=>[row.priceCents,row.qty]).join()==='700,800,780,100'`))
  await reset()
  await act(`
    window.ordinaryA=await testApp.addManualRecord({kind:'buy',stockName:'T',date:'2026-10-19',price:'6',qty:'500',targetPrice:'7'})
    window.ordinaryB=await testApp.addManualRecord({kind:'buy',stockName:'T',date:'2026-10-20',price:'6.1',qty:'500',targetPrice:'7'})
    await testApp.addManualRecord({kind:'sell',sellFirstMode:'stepT',stockName:'T',date:'2026-10-21',price:'7.50',qty:'100',rebuyPrice:'6'})
  `)
  await act(`await testApp.recordRebuy(testApp.ledger.orders[0],100,600,0,undefined,undefined,undefined,'2026-10-22')`)
  await editSell('7.50', '300')
  await editSell('7.60', '400')
  check('组限量与碎步T撞价后再次改单，原组保持300股且另一来源仍未出现在挂单', await run(`
    currentSells().length === 1 && currentSells()[0].priceCents === 760 && currentSells()[0].qty === 400 &&
    currentSells()[0].targets.some(target=>target.lotId==='lot:'+ordinaryA && target.qty===300) &&
    currentSells()[0].targets.some(target=>target.strategyMode==='stepT' && target.qty===100) &&
    testApp.plans.some(plan=>plan.refId==='sell:T:700' && plan.qty===300)
  `))
  await clearMergedSell()
  check('清除撞价行改单后，两笔普通目标和碎步T分别恢复原价格和数量', await run(`
    !testApp.plans.length && currentSells().map(row=>[row.priceCents,row.qty]).join()==='700,1000,750,100'
  `))
  await act(`await testApp.savePlans('sell', [
    { key:'target:lot:'+ordinaryA, priceCents:700, qty:100 },
    { key:'target:lot:'+ordinaryB, priceCents:700, qty:200 },
    { key:'sell:T:700', priceCents:740, qty:300 },
  ])`)
  await editSell('7.45', '300')
  check('普通组仅改价时保留原逐笔份额，依次使用100股和200股', await run(`
    currentSells().map(row=>[row.priceCents,row.qty]).join()==='745,300,750,100' &&
    currentSells()[0].targets.map(target=>[target.lotId,target.qty]).join()===['lot:'+ordinaryA,100,'lot:'+ordinaryB,200].join() &&
    testApp.plans.length===3
  `))
  await clearMergedSell()
  check('清除组计划同时清除该组逐笔限量', await run(`!testApp.plans.length && currentSells().map(row=>[row.priceCents,row.qty]).join()==='700,1000,750,100'`))
  await reset()
  await act(`await testApp.addManualRecord({kind:'sell',sellFirstMode:'stepT',stockName:'T',date:'2026-10-21',price:'8.08',qty:'200',rebuyPrice:'7.91'})`)
  await act(`await testApp.recordRebuy(testApp.ledger.orders[0],100,791,0,undefined,undefined,undefined,'2026-10-22')`)
  await act(`await testApp.recordRebuy(testApp.ledger.orders[0],100,790,0,undefined,undefined,undefined,'2026-10-23')`)
  await editSell('8.09', '150')
  check('碎步T两笔回补的合并卖单按来源改单，保持原始目标和成交不变', await run(`
    readOrder('#original-orders-test .pending-sell[data-merge-group]')?.main === '卖 8.09 × 150' &&
    testApp.plans.length === 2 && testApp.plans.every(plan=>plan.refId.startsWith('target:lot:exec:') && plan.qty===75) &&
    testApp.ledger.targets.every(target=>target.priceCents===808 && target.qty===100) && testApp.bookingReceipts.length===3`))
  await editSell('8.10', '175')
  check('再次改单可在库存内增加合并股数', await run(`readOrder('#original-orders-test .pending-sell[data-merge-group]')?.main === '卖 8.10 × 175'`))
  await clearMergedSell()
  check('清除碎步T合并改单后恢复两笔回补的原目标', await run(`!testApp.plans.length && readOrder('#original-orders-test .pending-sell[data-merge-group]')?.main === '卖 8.08 × 200'`))
  await editSell('8.11', '150')
  await click('#original-orders-test .pending-sell[data-merge-group] [data-action=sell-execution]')
  check('合并卖单成交默认带入最新价量', await run(`document.querySelector('[data-field=tradePrice]').placeholder==='8.11' && document.querySelector('[data-field=tradeQty]').placeholder==='150'`))
  await click('[data-action=trade-save]')
  await until('testApp.bookingReceipts.length===4')
  check('确认成交按两笔回补各卖75股，保存一张150股回执并通过账务核对', await run(`
    testApp.records.filter(row=>row.soldLotId && row.soldQty===75 && row.targetPriceCents===811).length===2 &&
    testApp.bookingReceipts.some(receipt=>receipt.kind==='sell' && receipt.priceCents===811 && receipt.qty===150 && receipt.recordRows.length===2) &&
    testApp.ledger.checks.every(check=>check.ok)`))
  await reset()
  await act(`window.splitRoot=await testApp.addManualRecord({kind:'sell',sellFirstMode:'repair',stockName:'T',date:'2026-10-21',price:'7',qty:'500',rebuyPrice:'5'});await testApp.addBuyTarget(splitRoot,450,200)`)
  await act(`await testApp.savePlans('buy',currentBuys().map(row=>({key:row.key,priceCents:440,qty:100})))`)
  value = await run(`readOrder('[data-testid=buy-suggestion][data-price="440"]')`)
  check('同一母单拆档撞价显示合计量，筛选仍指向一笔', value?.main === '买 4.40 × 200' && value.summary === '1 笔明细', value)
  await reset()
  await act(`window.outRoot=await testApp.addManualRecord({kind:'sell',sellFirstMode:'repair',stockName:'T',date:'2026-10-21',price:'7',qty:'500',rebuyPrice:'5'});testApp.patchOrdersSession({stockName:'T',closes:{T:'6'},confirmedCents:{T:600},overrides:{T:{down:600,up:800}}})`)
  await run(`document.querySelector('[data-testid=must-out]').open=true`)
  value = await run(`readOrder('[data-testid=must-out] [data-testid=buy-suggestion]')`)
  check('区间外买档同样隐藏重复的预计金额和进度', value?.main === '买 5.00 × 500' && value.amount === undefined && value.progress === undefined, value)
  check('区间外仍可展开，买入组没有额外说明栏', await run(`!!document.querySelector('[data-testid=must-out] summary') && !document.querySelector('[data-testid=buy-guidance]')`))
  await send('Emulation.setDeviceMetricsOverride', { width: 320, height: 740, deviceScaleFactor: 1, mobile: true })
  await pause(250)
  check('320px明细入口和按钮同行且无横向溢出', await run(`(() => {
    const row = document.querySelector('[data-testid=must-out] .pending-buy')
    const summary = row.querySelector('summary').getBoundingClientRect()
    const actions = row.querySelector('.acts').getBoundingClientRect()
    return summary.height <= 34 && summary.right <= actions.left && Math.abs(summary.top-actions.top) < 3 &&
      row.scrollWidth <= row.clientWidth && document.documentElement.scrollWidth <= innerWidth
  })()`))
  await shot('orders-320')
  await reset()
  await act(`await testApp.addManualRecord({kind:'sell',sellFirstMode:'baseT',stockName:'T',date:'2026-10-21',price:'7',qty:'100',rebuyPrice:'6'})`)
  await act(`await testApp.recordRebuy(testApp.ledger.orders[0],100,600,0,undefined,undefined,undefined,'2026-10-22')`)
  check('已完成底仓做T保留真实成交及再卖目标，锦上添花不再列历史买卖明细', await run(`
    testApp.executions.length === 1 && testApp.ledger.orders[0].remainingQty === 0 &&
    document.querySelector('#original-orders-test .pending-sell')?.textContent.includes('卖 7.00 × 100') &&
    !document.querySelector('[data-testid=bonus-card] details details') && !document.querySelector('[data-testid=bonus-card]').textContent.includes('已完成底仓做T')
  `))
  await act(`const buys=[]
    for(const qty of [100,200]) {
      const row=await testApp.addManualRecord({kind:'buy',stockName:'T',date:'2026-10-23',price:'5.5',qty:String(qty),targetPrice:'6'})
      buys.push({lotId:'lot:'+row,qty})
    }
    await testApp.recordLotSales(buys,300,600,'2026-10-24')`)
  await run("document.querySelector('[data-testid=bonus-section] > summary').click()")
  check('320px 锦上添花同价两笔合并只显示买价与总股数，来源仍可筛选，操作不越界', await run(`(() => {
    const card = document.querySelector('[data-testid=bonus-card]')
    const rows = card.querySelectorAll('.pending-buy')
    return rows.length === 1 && rows[0].querySelector('.t1')?.textContent === '买 5.50 × 300'
      && card.querySelector('.sec-sub')?.textContent === '300 股' && !card.querySelector('details details, .order-head-total')
      && rows[0].querySelector('[data-action=view-sources]')?.dataset.sourceCount === '2'
      && rows[0].scrollWidth <= rows[0].clientWidth && document.documentElement.scrollWidth <= innerWidth
  })()`), await run(`document.querySelector('[data-testid=bonus-card]').innerText`))
  check('无浏览器运行时错误或React警告', problems.length === 0, problems)
  console.log(`\nORDER ORIGINAL E2E PASS (${passed})`)
} finally {
  socket?.close();browser.kill();await pause(250)
  const resolved = resolve(profile)
  if (resolved.startsWith(resolve(tmpdir()) + sep) && basename(resolved).startsWith('grid-order-original-')) {
    try { rmSync(resolved, { recursive: true, force: true }) } catch { /* browser release pending */ }
  }
}
