/**
 * 统计收益专项：真实 store/IndexedDB、回补完成日、日历/月度一致、来源跳转与备份往返。
 * npm run dev 后：node e2e/statistics.mjs http://127.0.0.1:5184
 */
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join, resolve, sep } from 'node:path'

const BASE = (process.argv[2] ?? 'http://127.0.0.1:5173').replace(/\/+$/, '')
const SKIN = process.env.E2E_SKIN === 'antd' ? 'antd' : 'animal'
const PORT = 9469
const OUT = join(process.cwd(), 'e2e', 'out', 'statistics')
const browserPath = [process.env.CHROME_PATH, 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/usr/bin/google-chrome', '/usr/bin/chromium']
  .find(path => path && existsSync(path))
assert(browserPath, '需要 Chrome/Edge，或设置 CHROME_PATH')
let occupied = false
try { occupied = (await fetch(`http://127.0.0.1:${PORT}/json/version`)).ok } catch { /* unused port */ }
assert(!occupied, `调试端口 ${PORT} 已被占用，请使用独立测试端口`)
mkdirSync(OUT, { recursive: true })
const profile = mkdtempSync(join(tmpdir(), 'grid-statistics-'))
const browser = spawn(browserPath, ['--headless=new', `--remote-debugging-port=${PORT}`,
  `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', '--disable-extensions', 'about:blank'], { stdio: 'ignore' })
const pause = ms => new Promise(resolve => setTimeout(resolve, ms))
const problems = []
let socket, passed = 0
const check = (label, condition, detail) => {
  assert(condition, `${label}${detail ? ': ' + JSON.stringify(detail) : ''}`)
  passed++
  console.log('  PASS ' + label)
}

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
    if (pending.has(message.id)) {
      const request = pending.get(message.id)
      pending.delete(message.id)
      if (message.error) request.reject(new Error(JSON.stringify(message.error)))
      else request.resolve(message.result)
    }
    if (message.method === 'Runtime.exceptionThrown') problems.push(message.params.exceptionDetails.exception?.description ?? message.params.exceptionDetails.text)
    if (message.method === 'Runtime.consoleAPICalled' && message.params.type === 'error') problems.push(message.params.args.map(arg => arg.description ?? arg.value).join(' '))
  })
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const next = ++id
    pending.set(next, { resolve, reject })
    socket.send(JSON.stringify({ id: next, method, params }))
  })
  const run = async expression => {
    const response = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
    if (response.exceptionDetails) throw new Error(JSON.stringify(response.exceptionDetails))
    return response.result.value
  }
  const until = async expression => {
    for (let i = 0; i < 120; i++) { if (await run(expression)) return; await pause(100) }
    throw new Error('等待超时: ' + expression)
  }
  const act = async expression => { const value = await run(`(async()=>{${expression}})()`); await pause(180); return value }
  const click = async selector => {
    assert(await run(`(()=>{const element=document.querySelector(${JSON.stringify(selector)});if(!element)return false;element.scrollIntoView({block:'center'});element.click();return true})()`), '缺少元素 ' + selector)
    await pause(200)
  }
  // V9.72：日历每次挂载都回到东八区今天；历史数据校验前先翻到 2026-10
  const todayShanghaiMonth = new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 7)
  const [todayYear, todayMonthNumber] = todayShanghaiMonth.split('-').map(Number)
  const monthSteps = (todayYear - 2026) * 12 + (todayMonthNumber - 10)
  const goCalendar202610 = async () => {
    if (SKIN !== 'antd') {
      for (let i = 0; i < Math.abs(monthSteps); i++) await click(`[aria-label=${monthSteps > 0 ? '上个月' : '下个月'}]`)
      return
    }
    const selectCalendarPart = async (selector, steps) => {
      if (!steps) return
      const point = JSON.parse(await run(`(() => {
        const element = document.querySelector(${JSON.stringify(selector)})
        element.scrollIntoView({ block: 'center' })
        const rect = element.getBoundingClientRect()
        return JSON.stringify({ x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 })
      })()`))
      await send('Input.dispatchMouseEvent', { type: 'mousePressed', ...point, button: 'left', clickCount: 1 })
      await send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...point, button: 'left', clickCount: 1 })
      await pause(150)
      const key = steps < 0 ? 'ArrowUp' : 'ArrowDown'
      const codes = { ArrowUp: 38, ArrowDown: 40, Enter: 13 }
      const press = async name => {
        const base = { key: name, code: name, windowsVirtualKeyCode: codes[name], nativeVirtualKeyCode: codes[name] }
        await send('Input.dispatchKeyEvent', { type: 'keyDown', ...base })
        await send('Input.dispatchKeyEvent', { type: 'keyUp', ...base })
      }
      for (let i = 0; i < Math.abs(steps); i++) {
        await press(key)
      }
      await press('Enter')
      await pause(300)
    }
    await selectCalendarPart('.ant-picker-calendar-year-select .ant-select-selector', 2026 - todayYear)
    await selectCalendarPart('.ant-picker-calendar-month-select .ant-select-selector', 10 - todayMonthNumber)
  }
  const shot = async name => {
    const result = await send('Page.captureScreenshot', { format: 'png' })
    writeFileSync(join(OUT, `${name}.png`), Buffer.from(result.data, 'base64'))
  }
  await send('Runtime.enable')
  await send('Page.enable')
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true })
  await send('Page.navigate', { url: BASE })
  await until(`!!document.querySelector('[data-nav=stats]')`)
  await run(`(async()=>{
    const main=await(await fetch('/src/main.tsx')).text()
    const React=(await import(main.match(new RegExp('from "([^"]*deps.react[.]js[^"]*)"'))[1])).default
    const {createRoot}=(await import(main.match(new RegExp('from "([^"]*deps.react-dom_client[.]js[^"]*)"'))[1])).default
    const source=await(await fetch('/src/pages/OrdersPage.tsx')).text()
    const storeUrl=source.match(/from "([^"]*store.useApp[^"]*)"/)[1]
    const {AppProvider,useApp}=await import(storeUrl)
    const {UiKitProvider}=await import('/src/ui/kit/index.tsx')
    const {StatsPage}=await import('/src/pages/StatsPage.tsx')
    const {TradesPage}=await import('/src/pages/TradesPage.tsx')
    const {buildTradingStatistics}=await import('/src/domain/statistics.ts')
    const ui=await import('/src/ui/kit/index.tsx')
    if (${JSON.stringify(SKIN)}==='antd') ui.setUiKitSkin('antd')
    document.getElementById('root').style.display='none'
    const mount=document.createElement('div');mount.id='statistics-root';document.body.appendChild(mount)
    function Probe(){
      const app=useApp();window.testApp=app
      const [query,setQuery]=React.useState(null)
      window.showStatistics=()=>setQuery(null)
      window.statistics=()=>buildTradingStatistics(app.ledger,app.records,app.bookingReceipts)
      return app.ready?(query?React.createElement(TradesPage,{urlQuery:query}):React.createElement(StatsPage,{goTrades:next=>{window.lastTradesQuery=next;setQuery(next)}})):null
    }
    createRoot(mount).render(React.createElement(UiKitProvider,null,React.createElement(AppProvider,null,React.createElement(Probe))))
  })()`)
  await until(`window.testApp?.ready&&document.documentElement.dataset.uiSkin==='${SKIN}'&&!!document.querySelector('#statistics-root [data-testid=stats-calendar]')`)
  await act(`await testApp.resetAll();await testApp.addStock({id:'stock:T',name:'T',intervalCents:50,priceLimitType:'main_10',enabled:true,order:-1})`)
  await act(`window.high=await testApp.addManualRecord({kind:'buy',stockName:'T',date:'2026-08-01',price:'10',qty:'500',targetPrice:'12'});
    window.root=await testApp.addManualRecord({kind:'sell',sellFirstMode:'repair',stockName:'T',date:'2026-08-25',price:'7',qty:'500',rebuyPrice:'5'});
    window.normal=await testApp.addManualRecord({kind:'buy',stockName:'T',date:'2026-10-01',price:'6',qty:'100',targetPrice:'6.5'});
    await testApp.recordLotSales([{lotId:'lot:'+normal,qty:100}],100,650,'2026-10-07')`)
  await act(`window.normalSale=testApp.records.find(record=>record.soldLotId==='lot:'+normal).sourceRow`)
  let statistics = await run('statistics()')
  check('正常先买后卖盈利50元进入统计，未回补先卖单不出现', statistics.events.length === 1 && statistics.events[0].kind === 'sale' && statistics.events[0].profitCents === 5000 && statistics.pendingRebuyCount === 1, statistics)
  check('先卖单选择回本链并自动关联完整高位500股', await run(`testApp.ledger.orders.find(order=>order.sourceRow===root)?.strategyMode==='repair'&&testApp.ledger.effectiveHedges.some(link=>link.sellRow===root&&link.items.some(item=>item.row===high&&item.qty===500))`))
  check('高买低卖亏损保留总账和链，不进入日历收益', await run(`testApp.ledger.totals.profitCents===-145000&&testApp.ledger.repairChains.some(chain=>chain.lossCents===-150000)&&document.querySelector('[data-testid=stats-calendar]').textContent.includes('尚未全部回补')&&!document.querySelector('[data-testid=stats-calendar]').textContent.includes('-1,500')`))
  await click('[data-testid=stats-pending-rebuy]')
  await until(`!!document.querySelector('#statistics-root [data-row="'+root+'"]')`)
  check('待回补告警可点击并定位到对应未完成卖出记录', await run(`lastTradesQuery?.stock==='T'&&!!lastTradesQuery?.id&&lastTradesQuery?.showDone===true`))
  await act('showStatistics()')
  await until(`!!document.querySelector('#statistics-root [data-testid=stats-calendar]')`)
  await act(`window.order=testApp.ledger.orders.find(item=>item.sourceRow===root);
    await testApp.recordBuySuggestion([{kind:'order',id:order.id,row:root,qty:200}],200,500,'2026-09-20')`)
  statistics = await run('statistics()')
  check('9月仅买回200股时仍整单不统计，不提前确认400元价差', statistics.events.length === 1 && statistics.monthly.every(month => month.month !== '2026-09') && statistics.pendingRebuyCount === 1, statistics)
  await act(`window.order=testApp.ledger.orders.find(item=>item.sourceRow===root);
    await testApp.recordBuySuggestion([{kind:'order',id:order.id,row:root,qty:300}],300,550,'2026-10-07')`)
  statistics = await run('statistics()')
  const completed = statistics.events.find(event => event.kind === 'rebuy')
  check('200股5元＋300股5.5元全回补，以实际均价5.30确认850元', completed?.date === '2026-10-07' && completed.originalSoldAt === '2026-08-25' && completed.qty === 500 && completed.buyPriceCents === 530 && completed.profitCents === 85000, completed)
  check('全部收益仅在10月完成日归集为900元、2笔600股', statistics.daily.length === 1 && statistics.daily[0].day === '2026-10-07' && statistics.daily[0].sellCount === 2 && statistics.daily[0].sellQty === 600 && statistics.daily[0].profitCents === 90000 && statistics.monthly.length === 1 && statistics.monthly[0].month === '2026-10' && statistics.monthly[0].profitCents === 90000 && statistics.pendingRebuyCount === 0, statistics)
  // V9.72：日历默认回今天；下面的历史数据校验先翻到数据所在月份（2026-10）
  await goCalendar202610()
  check('日历年月累计、月度列表和趋势均显示900元', await run(`document.querySelector('[data-stat-year="2026"]').textContent.includes('900.00')&&document.querySelector('[data-stat-month-total="2026-10"]').textContent.includes('900.00')&&document.querySelector('[data-stat-month="2026-10"]').textContent.includes('900.00')&&document.querySelector('[data-testid=profit-trend] .trend-col').title.includes('900.00')`))
  check('翻月后选中日期同步到目标月首个有数据日',
    await run(`document.querySelector('[data-testid=cal-selected-day]')?.dataset.selectedDay==='2026-10-07'`),
    await run(`document.querySelector('[data-testid=cal-selected-day]')?.dataset.selectedDay`))
  check('总账与网格收益口径常驻说明，避免误读为可相加', await run(`document.querySelector('[data-testid=stats-total-basis]').textContent.includes('真实台账口径')&&document.querySelector('[data-testid=stats-monthly-basis]').textContent.includes('仅统计已实现的网格单收益')`))
  check('原8月卖出日与9月部分回补日不产生统计事件', statistics.events.every(event => event.date !== '2026-08-25' && event.date !== '2026-09-20') && await run(`!document.querySelector('[data-stat-month="2026-08"]')&&!document.querySelector('[data-stat-month="2026-09"]')`))
  await click('[data-testid=stats-calendar] [data-date="2026-10-07"]')
  check('完成日明细分别显示普通卖出与回补完成，不混用方向与成本', await run(`document.querySelector('[data-stat-kind=sale]').textContent.includes('卖出')&&document.querySelector('[data-stat-kind=sale]').textContent.includes('买入成本')&&document.querySelector('[data-stat-kind=rebuy]').textContent.includes('回补完成')&&document.querySelector('[data-stat-kind=rebuy]').textContent.includes('实际买回均价 5.30')&&document.querySelector('[data-stat-kind=rebuy]').textContent.includes('原卖出日 2026-08-25')`))
  check('统计口径默认收起，月度省去卖出额、比例，日明细省去序号', await run(`
    !document.querySelector('[data-testid=stats-basis]').open &&
    !/卖出额|%/.test(document.querySelector('[data-testid=stats-monthly]').innerText) &&
    !/第 [0-9]+ 笔/.test(document.querySelector('[data-testid=cal-day-sells]').innerText)
  `))
  check('日历格显示合计900元与2笔', await run(`document.querySelector('[data-testid=stats-calendar] .cal-day-stat').textContent.includes('+900')&&document.querySelector('[data-testid=stats-calendar] .cal-day-stat').textContent.includes('2笔')`))
  await run(`document.querySelector('[data-testid=stats-calendar]').scrollIntoView({block:'start'})`)
  await pause(350)
  await shot('calendar-completed-390')
  await click('[data-stat-kind=rebuy]')
  await until(`!!document.querySelector('#statistics-root [data-row="'+root+'"]')`)
  check('点击完成日回补记录，跳转真实明细且不以完成日过滤旧卖出行', await run(`!lastTradesQuery.from&&!lastTradesQuery.to&&!!lastTradesQuery.id&&lastTradesQuery.stock==='T'&&!!document.querySelector('#statistics-root [data-row="'+root+'"]')`))
  await act('showStatistics()')
  await until(`!!document.querySelector('#statistics-root [data-testid=stats-calendar]')`)
  await goCalendar202610()
  await click('[data-testid=stats-calendar] [data-date="2026-10-07"]')
  await run(`(()=>{const button=[...document.querySelectorAll('[data-testid=stats-calendar] button')].find(element=>element.textContent.includes('看这天明细'));button.click()})()`)
  await until(`!!document.querySelector('#statistics-root [data-row="'+root+'"]')&&!!document.querySelector('#statistics-root [data-row="'+normalSale+'"]')`)
  check('完成日整体明细同时保留两笔真实来源，已完成订单不被隐藏', await run(`lastTradesQuery.showDone===true&&!lastTradesQuery.from&&!lastTradesQuery.to&&document.querySelectorAll('#statistics-root [data-row]').length===2`))
  await act('showStatistics()')
  await until(`!!document.querySelector('#statistics-root [data-testid=stats-calendar]')`)
  await goCalendar202610()
  await act(`window.fullBackup=await testApp.exportBackup();window.expectedStatistics=JSON.stringify(statistics());await testApp.resetAll();await testApp.restoreBackup(fullBackup)`)
  check('JSON恢复保留实际回补来源、完成日期与900元收益', await run('JSON.stringify(statistics())===expectedStatistics'))
  const workbook = await act(`const {exportLedgerWorkbook,parseLedgerWorkbook}=await import('/src/io/ledgerWorkbook.ts');
    const result=await parseLedgerWorkbook(await exportLedgerWorkbook(JSON.parse(fullBackup)));
    await testApp.resetAll();await testApp.restoreBackup(JSON.stringify(result.snapshot));
    return {differences:result.differences}`)
  check('完整Excel恢复后统计一致且无核对差异', await run('JSON.stringify(statistics())===expectedStatistics') && workbook.differences.length === 0, workbook)
  await act(`const last=testApp.executions.find(execution=>execution.sellExecId==='sell:'+root&&execution.priceCents===550);await testApp.removeRebuy(last.id)`)
  statistics = await run('statistics()')
  check('撤销最后300股后回补收益整笔消失，仍只统计普通盈利50元', statistics.events.length === 1 && statistics.events[0].profitCents === 5000 && statistics.pendingRebuyCount === 1 && await run(`document.querySelector('[data-stat-month-total="2026-10"]').textContent.includes('50.00')`), statistics)
  await act('await testApp.restoreBackup(fullBackup)')
  await send('Emulation.setDeviceMetricsOverride', { width: 320, height: 740, deviceScaleFactor: 1, mobile: true })
  await click('[data-testid=stats-calendar] [data-date="2026-10-07"]')
  check('320px日历及完成记录不横向溢出', await run('document.documentElement.scrollWidth<=innerWidth'))
  await run(`document.querySelector('[data-testid=stats-calendar]').scrollIntoView({block:'start'})`)
  await pause(350)
  await shot('calendar-completed-320')
  check('总账和回本链仍保留原高位亏损，不重复加统计价差', await run(`testApp.ledger.totals.profitCents===-145000&&testApp.ledger.repairChains.some(chain=>chain.lossCents===-150000&&chain.profitCents===0)&&testApp.ledger.checks.every(check=>check.ok)`))
  // V9.77：底仓做T买回多少就计多少做T价差，并入卖出日实现盈利；日历格另标回补次数
  await act(`await testApp.resetAll();window.baseRoot=await testApp.addManualRecord({kind:'sell',sellFirstMode:'repair',stockName:'T',date:'2026-10-20',price:'10',qty:'1000'})`)
  await act(`window.plain=await testApp.addManualRecord({kind:'buy',stockName:'T',date:'2026-10-18',price:'6',qty:'100',targetPrice:'6.5'});
    await testApp.recordLotSales([{lotId:'lot:'+plain,qty:100}],100,650,'2026-10-21')`)
  await act(`await testApp.recordRebuy(testApp.ledger.orders.find(o=>o.sourceRow===baseRoot),400,500,0)`)
  await act(`await testApp.setSellGridMode(baseRoot,'baseT')`)
  statistics = await run('statistics()')
  const partialEvent = statistics.events.find(event => event.kind === 'baseT')
  check('底仓做T部分回补即按卖出日统计已买回份额的做T价差', partialEvent?.date === '2026-10-20' && partialEvent?.qty === 400 && partialEvent?.profitCents === 200000 && statistics.pendingRebuyCount === 0, JSON.stringify(partialEvent))
  // V9.80：格子第三行改为当日卖出已回补得到的做T盈利（金额格式与常规订单一致）
  await click('[data-testid=stats-calendar] [data-date="2026-10-20"]')
  check('部分回补时日历格展示合并盈利与已包含的做T盈利', await run(`document.querySelector('[data-testid=stats-calendar] [data-testid="cal-base-t"]')?.textContent==='含T +2000'&&document.querySelector('[data-testid=stats-calendar] .cal-day-stat .amt')?.textContent==='+2000'`))
  check('部分回补在主行列明本次回补 400 股', await run(`document.querySelector('[data-stat-kind=baseT] .t1')?.textContent.includes('× 400')`))
  await act(`await testApp.recordRebuy(testApp.ledger.orders.find(o=>o.sourceRow===baseRoot),600,500,0)`)
  statistics = await run('statistics()')
  const baseEvent = statistics.events.find(event => event.kind === 'baseT')
  const baseEvents = statistics.events.filter(event => event.kind === 'baseT')
  const baseRootId = await run('baseRoot')
  check('底仓做T每笔回补各算一笔价差并计入卖出日', baseEvents.length === 2 && baseEvents.every(event => event.date === '2026-10-20' && event.buyPriceCents === 500 && event.sourceRows[0] === baseRootId) && baseEvents[0].qty === 400 && baseEvents[0].profitCents === 200000 && baseEvents[1].qty === 600 && baseEvents[1].profitCents === 300000, JSON.stringify(baseEvents))
  check('底仓做T全部回补后不再进入未回补暂缓计数', statistics.pendingRebuyCount === 0)
  await act('showStatistics()')
  await until(`!!document.querySelector('#statistics-root [data-testid=stats-calendar]')`)
  await click('[data-testid=stats-calendar] [data-date="2026-10-20"]')
  check('全部回补后日历格展示两笔做T盈利合计并标明已含在总额中', await run(`document.querySelector('[data-testid=stats-calendar] [data-testid="cal-base-t"]')?.textContent==='含T +5000'&&document.querySelector('[data-testid=stats-calendar] .cal-day-stat .amt')?.textContent==='+5000'`))
  const calendarLayout = await run(`(() => {
    const rows = [...document.querySelectorAll('[data-testid="stats-calendar"] .cal-day-stat')].map(stat => {
      const bar = stat.closest('[class*="animal-event-"]') ?? stat.closest('.ant-picker-calendar-date-content')
      const rect = element => element.getBoundingClientRect()
      const parts = [...stat.children].map(element => ({
        className: element.className,
        top: rect(element).top,
        bottom: rect(element).bottom,
        height: rect(element).height,
      }))
      return {
        order: [...stat.children].map(element => element.className),
        parts,
        fullyVisible: Boolean(bar) && parts.every(part =>
          part.height > 0 && part.top >= rect(bar).top && part.bottom <= rect(bar).bottom),
      }
    })
    return JSON.stringify(rows)
  })()`)
  const calendarRows = JSON.parse(calendarLayout)
  check('日历格统一累计金额在上、笔数在下且各行完整可见', calendarRows.length >= 2 &&
    calendarRows.some(row => row.order.length === 2) && calendarRows.some(row => row.order.length === 3) && calendarRows.every(row =>
    row.order[0] === 'amt' && row.order[1] === 'q' &&
    row.parts.every((part, index) => index === 0 || part.top >= row.parts[index - 1].bottom) &&
    row.fullyVisible
  ), calendarLayout)
  check('做T第三行标明已包含在上方累计金额中', await run(`document.querySelector('[data-testid=stats-calendar] [data-testid="cal-base-t"]')?.textContent.startsWith('含T ')&&document.querySelector('[data-testid=stats-calendar] [data-testid="cal-base-t"]')?.title.includes('已包含在上方累计金额中')&&!document.querySelector('[data-testid=stats-basis]').open&&document.querySelector('[data-testid=stats-basis]').textContent.includes('已经包含在最上方总额中')`))
  check('日历明细显示逐笔底仓做T记录与做T买回均价', await run(`document.querySelectorAll('[data-stat-kind=baseT]').length===2&&document.querySelector('[data-stat-kind=baseT]').textContent.includes('底仓做T')&&document.querySelector('[data-stat-kind=baseT]').textContent.includes('做T买回均价 5.00')&&!document.querySelector('[data-stat-kind=baseT]').textContent.includes('卖出金额')`))
  await click('[data-stat-kind=baseT]')
  await until(`!!document.querySelector('#statistics-root [data-row="'+baseRoot+'"]')`)
  check('点击底仓做T明细按来源ID定位这笔先卖后买', await run(`!lastTradesQuery.from&&!lastTradesQuery.to&&!!lastTradesQuery.id&&lastTradesQuery.stock==='T'&&!!document.querySelector('#statistics-root [data-row="'+baseRoot+'"]')`))
  await act('showStatistics()')
  await until(`!!document.querySelector('#statistics-root [data-testid=stats-calendar]')`)
  check('统计日历默认定位东八区当月', await run(`!!document.querySelector('[data-stat-month-total="${new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 7)}"]')`))
  // V9.110：统计页「回本链浮亏」入口跳转 → 按笔显示先卖后买相关回本链浮亏
  await act('await testApp.restoreBackup(fullBackup);showStatistics()')
  await until(`!!document.querySelector('#statistics-root [data-testid=chain-loss-entry]')`)
  check('统计页有回本链浮亏入口', await run(`document.querySelector('[data-testid=chain-loss-entry]').textContent.includes('回本链浮亏')&&document.querySelector('[data-testid=chain-loss-entry]').textContent.includes('1 笔')`))
  await click('[data-testid=chain-loss-open]')
  await until(`!!document.querySelector('#statistics-root [data-testid=chain-loss-page]')`)
  check('回本链浮亏按每笔显示先卖后买相关浮亏', await run(`document.querySelectorAll('[data-testid=chain-loss-row]').length===1&&document.querySelector('[data-testid=chain-loss-row]').textContent.includes('T 7.00 × 500')&&document.querySelector('[data-testid=chain-loss-row]').textContent.includes('-1,500.00')`))
  await click('[data-testid=chain-loss-row]')
  await until(`!!document.querySelector('#statistics-root [data-row]')`)
  check('点击回本链浮亏行跳到对应明细', await run(`lastTradesQuery.stock==='T'&&lastTradesQuery.price===700&&lastTradesQuery.showDone===true`))
  await act('showStatistics()')
  await until(`!!document.querySelector('#statistics-root [data-testid=stats-calendar]')`)
  // 按上海当前年份生成超半年记录，跨年后仍核对默认展开规则。
  await act(`
    for (const year of [${todayYear}, ${todayYear - 1}]) for (let i = 1; i <= 7; i++) {
      const month = year + '-0' + i
      const row = await testApp.addManualRecord({kind:'buy',stockName:'T',date:month+'-01',price:'6',qty:'100',targetPrice:'6.5'})
      await testApp.recordLotSales([{lotId:'lot:'+row,qty:100}],100,650,month+'-07')
    }
  `)
  check('按年倒序，只展开当年的全部月份，年内最新月在前', await run(`(() => {
    const groups = [...document.querySelectorAll('[data-month-year]')]
    const months = [...document.querySelectorAll('[data-stat-month]')].filter(row => row.checkVisibility()).map(row => row.dataset.statMonth)
    const expected = statistics().monthly.filter(m => m.month.startsWith('${todayYear}-')).map(m => m.month).reverse()
    return expected.length >= 7 && JSON.stringify(months) === JSON.stringify(expected)
      && groups.every((g,i) => g.open === (g.dataset.monthYear === '${todayYear}') && (!i || groups[i-1].dataset.monthYear > g.dataset.monthYear))
      && !document.querySelector('[data-month-year] details')
  })()`))
  await click(`[data-month-year="${todayYear - 1}"] summary`)
  check('展开往年可核对全部月份，当年保持展开', await run(`(() => {
    const row = document.querySelector('[data-stat-month="${todayYear - 1}-01"]')
    return document.querySelector('[data-month-year="${todayYear}"]').open && row.checkVisibility() && row.innerText.includes('+¥50.00')
  })()`))
  await click(`[data-stat-month="${todayYear - 1}-01"]`)
  check('点击早期月份进入当月明细', await run(`lastTradesQuery.from==='${todayYear - 1}-01-01' && lastTradesQuery.to==='${todayYear - 1}-01-31' && lastTradesQuery.showDone===true`))
  check('页面无运行时错误和React警告', problems.length === 0, problems)
  console.log(`\nSTATISTICS E2E PASS (${passed})`)
} finally {
  socket?.close()
  browser.kill()
  await pause(250)
  const resolved = resolve(profile)
  if (resolved.startsWith(resolve(tmpdir()) + sep) && basename(resolved).startsWith('grid-statistics-')) {
    try { rmSync(resolved, { recursive: true, force: true }) } catch { /* browser may still release files */ }
  }
}
