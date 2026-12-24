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
        bold: profit && Number(getComputedStyle(profit).fontWeight) >= 700,
        amount: row.querySelector('[data-testid$="-expected-amount"]')?.textContent.trim(),
        progress: row.querySelector('[data-testid$="-progress"]')?.textContent.trim(),
        change: row.querySelector('[data-testid$="-plan-change"]')?.textContent.trim(),
        summary: row.querySelector('summary')?.textContent,
      }
    }
  })()`)
  await until(`window.testApp?.ready`)
  const reset = async () => act(`await testApp.resetAll();await testApp.addStock({id:'stock:T',name:'T',intervalCents:50,priceLimitType:'main_10',enabled:true,order:-1});testApp.patchOrdersSession({stockName:'T',closes:{T:'6'},confirmedCents:{T:600},overrides:{T:{down:400,up:900}}})`)
  await reset()
  await act(`window.buyRoot=await testApp.addManualRecord({kind:'sell',sellFirstMode:'repair',stockName:'T',date:'2026-10-21',price:'7',qty:'500',rebuyPrice:'5'});window.sellLot=await testApp.addManualRecord({kind:'buy',stockName:'T',date:'2026-10-20',price:'6',qty:'500',targetPrice:'7'})`)
  const buySelector = '[data-testid=buy-suggestion][data-price="500"]'
  let value = await run(`readOrder(${JSON.stringify(buySelector)})`)
  check('买单主行只保留当前价量，不重复显示预计所需和回补进度',
    value?.main === '买 5.00 × 500' && value.amount === undefined && value.progress === undefined && value.summary === '1 笔明细', value)
  value = await run(`readOrder('#original-orders-test .pending-sell[data-row="'+sellLot+'"]')`)
  check('卖单主行只显示价量和加粗预期盈利', value?.main === '卖 7.00 × 500' && value.bold && value.amount === undefined && value.progress === undefined && !/预计卖出|本次计划|批次累计/.test(value.text) && value.profit.includes('+¥500.00'), value)
  check('三组卡头直接显示预计合计金额', await run(`
    document.querySelector('[data-testid=sell-total]')?.textContent.trim() === '预计卖出总额 ¥3,500.00' &&
    document.querySelector('[data-testid=must-buy-total]')?.textContent.trim() === '预计所需资金 ¥2,500.00'
  `))
  check('买入资格、成本限制和筛除数量常驻显示', await run(`
    (() => {
      const text = document.querySelector('[data-testid=buy-guidance]')?.innerText ?? ''
      return text.includes('普通网格买价 4.00～5.99 元') && text.includes('最低持仓成本 6.00 元') && text.includes('本组当前可选 1 档')
    })()
  `))
  await act(`window.originalRecords=JSON.stringify(testApp.records);await testApp.savePlans('buy',[{key:currentBuys().find(row=>row.sources.some(source=>source.row===buyRoot)).key,priceCents:480,qty:200}]);await testApp.savePlans('sell',[{key:currentSells().find(row=>row.lotRows.includes(sellLot)).key,priceCents:720,qty:200}])`)
  value = await run(`readOrder('[data-testid=buy-suggestion][data-price="480"]')`)
  check('买单显示改单后的价量和完整前后对比，不另列预计所需', value?.main === '买 4.80 × 200' && value.text.includes('已改单') && value.amount === undefined && value.progress === undefined && value.change === '改单前 原均价 5.00 × 500 股 / ¥2,500.00 → 现 4.80 × 200 股 / ¥960.00', value)
  value = await run(`readOrder('#original-orders-test .pending-sell[data-row="'+sellLot+'"]')`)
  check('卖单改价减量后保留当前盈利和改单前后对照', value?.main === '卖 7.20 × 200' && value.profit.includes('+¥240.00') && value.amount === undefined && value.progress === undefined && value.change === '改单前 原均价 7.00 × 500 股 / ¥3,500.00 → 现 7.20 × 200 股 / ¥1,440.00', value)
  check('原始交易记录未改', await run('JSON.stringify(testApp.records)===originalRecords'))
  await run(`Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async text=>{window.copiedOrders=text}}});window.csvBlobs=[];URL.createObjectURL=blob=>{csvBlobs.push(blob);return 'blob:order-original-test'};HTMLAnchorElement.prototype.click=function(){}`)
  await run(`(()=>{const buttons=[...document.querySelectorAll('#original-orders-test button')];buttons.find(button=>button.textContent.trim()==='复制').click();buttons.find(button=>button.textContent.trim()==='CSV').click()})()`)
  await pause(200)
  const output = await run(`(async()=>({copy:copiedOrders,csv:await csvBlobs.at(-1).text()}))()`)
  check('复制和CSV继续使用改单后的实际挂单价量，没有混入原推荐', output.copy.includes('4.80 × 200') && output.copy.includes('7.20 × 200') && output.csv.includes('4.80,200,960.00') && output.csv.includes('7.20,200,1440.00') && !output.csv.includes('原推荐'), output)
  await click('[data-testid=buy-suggestion][data-price="480"] [data-action=suggestion-buy]')
  check('买入成交弹窗默认仍采用改单后4.80与200股', await run(`document.querySelector('[data-field=tradeQty]')?.placeholder==='200'&&document.querySelector('[data-field=tradePrice]')?.placeholder==='4.80'||document.querySelector('[data-field=execQty]')?.placeholder==='200'&&document.querySelector('[data-field=execPrice]')?.placeholder==='4.80'`))
  await run(`(()=>{const modal=document.querySelector('[role=dialog]');[...modal.querySelectorAll('button')].find(button=>button.textContent.trim()==='取消').click()})()`);await pause(250)
  await act(`await testApp.recordLotSales([{lotId:'lot:'+sellLot,qty:100}],100,720,'2026-10-22')`)
  value = await run(`readOrder('#original-orders-test .pending-sell[data-row="'+sellLot+'"]')`)
  check('部分卖出100后保留实际计划量，隐藏逐笔进度', value?.main === '卖 7.20 × 200' && value.progress === undefined && value.amount === undefined && !/剩余|批次累计/.test(value.text), value)
  await act(`const order=testApp.ledger.orders.find(row=>row.sourceRow===buyRoot);await testApp.recordBuySuggestion([{kind:'order',id:order.id,row:buyRoot,qty:100}],100,480,'2026-10-23')`)
  // 新增4.80实际库存后，同价推荐被既有最低成本规则过滤；再明确调低未成交计划以核对剩余参考。
  await act(`await testApp.savePlans('buy',[{key:currentBuys().find(row=>row.sources.some(source=>source.row===buyRoot)).key,priceCents:470,qty:200}])`)
  value = await run(`readOrder('[data-testid=buy-suggestion][data-price="470"]')`)
  check('部分回补后只保留调整计划的前后对照，不重复显示累计进度', value?.main === '买 4.70 × 200' && value.amount === undefined && value.progress === undefined && value.change.includes('→ 现 4.70 × 200 股'), value)
  await shotRow('original-buy-390', '[data-testid=buy-suggestion][data-price="470"]')
  await reset()
  await act(`window.rootA=await testApp.addManualRecord({kind:'sell',sellFirstMode:'repair',stockName:'T',date:'2026-10-21',price:'7',qty:'500',rebuyPrice:'5'});window.rootB=await testApp.addManualRecord({kind:'sell',sellFirstMode:'repair',stockName:'T',date:'2026-10-22',price:'7.1',qty:'300',rebuyPrice:'5.5'})`)
  check('应该买入按价格降序', await run(`[...document.querySelectorAll('#original-orders-test [data-testid=must-buy-card] .pending-buy')].map(el=>el.dataset.price).join() === '550,500'`))
  await act(`await testApp.savePlans('buy',currentBuys().map(row=>({key:row.key,priceCents:480,qty:row.sources.some(source=>source.row===rootA)?200:100})))`)
  value = await run(`readOrder('[data-testid=buy-suggestion][data-price="480"]')`)
  check('不同原价买单撞价合并后显示当前合计和原均价参考', value?.main === '买 4.80 × 300' && value.summary === '2 笔明细' && value.amount === undefined && value.progress === undefined && value.change.includes('原均价 5.19 × 800 股 / ¥4,150.00') && value.change.includes('现 4.80 × 300 股 / ¥1,440.00'), value)
  await click('[data-testid=buy-suggestion][data-price="480"] summary')
  check('买单展开后可从两笔来源分别跳转', await run(`document.querySelectorAll('[data-price="480"] details[open] button:enabled').length===2`))
  await reset()
  await act(`window.sellA=await testApp.addManualRecord({kind:'buy',stockName:'T',date:'2026-10-20',price:'6',qty:'500',targetPrice:'7'});window.sellB=await testApp.addManualRecord({kind:'buy',stockName:'T',date:'2026-10-21',price:'6.1',qty:'300',targetPrice:'7.5'})`)
  check('应该卖出按价格升序', await run(`[...document.querySelectorAll('#original-orders-test .pending-sell')].map(el=>el.dataset.price).join() === '700,750'`))
  await act(`await testApp.savePlans('sell',currentSells().map(row=>({key:row.key,priceCents:720,qty:row.lotRows.includes(sellA)?200:100})))`)
  value = await run(`readOrder('#original-orders-test .pending-sell[data-merge-group]')`)
  check('不同成本卖单合并后按贡献数量合计预期盈利', value?.main === '卖 7.20 × 300' && value.summary === '2 笔明细' && value.profit.includes('+¥350.00'), value)
  await click('.pending-sell[data-merge-group] summary')
  check('合并卖单展开后保留两笔成本和数量', await run(`(() => {
    const d = document.querySelector('[data-testid=sell-merge-members][open]')
    return d?.innerText.includes('买入 6.00 · 200 股') && d.innerText.includes('买入 6.10 · 100 股')
  })()`))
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
  check('区间外筛除档数直接显示在买入组', await run(`document.querySelector('[data-testid=buy-guidance]')?.innerText.includes('本组已筛除 1 档（不低于成本 0 档 · 区间外 1 档）')`))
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
  check('无浏览器运行时错误或React警告', problems.length === 0, problems)
  console.log(`\nORDER ORIGINAL E2E PASS (${passed})`)
} finally {
  socket?.close();browser.kill();await pause(250)
  const resolved = resolve(profile)
  if (resolved.startsWith(resolve(tmpdir()) + sep) && basename(resolved).startsWith('grid-order-original-')) {
    try { rmSync(resolved, { recursive: true, force: true }) } catch { /* browser release pending */ }
  }
}
