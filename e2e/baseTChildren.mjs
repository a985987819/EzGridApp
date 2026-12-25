/**
 * 底仓做T子单 UI 回归（m00139 / m00001）：
 * 拆分只保存买入目标，确认成交后生成真实子单→ 子单只在父详情可见、默认已完成
 * → 日历按回补次数与合并盈利显示 → 全部回补父行加 ✅（V9.79 起整行不提供编辑/删除，
 *   但每笔子单可点「修改」改价量日期，日期允许晚于卖出日）。
 *
 *   node e2e/baseTChildren.mjs http://127.0.0.1:5173
 */
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const PORT = 9471
const BASE = (process.argv[2] ?? 'http://127.0.0.1:5173').replace(/\/+$/, '')
mkdirSync(join(process.cwd(), 'e2e', 'out'), { recursive: true })

const CANDIDATES = [
  process.env.CHROME_PATH,
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
].filter(Boolean)
const browserPath = CANDIDATES.find((p) => existsSync(p))
if (!browserPath) {
  console.error('找不到 Chrome/Edge，请设置 CHROME_PATH')
  process.exit(2)
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const profile = mkdtempSync(join(tmpdir(), 'baset-e2e-'))
const browser = spawn(
  browserPath,
  [
    '--headless=new',
    `--remote-debugging-port=${PORT}`,
    `--user-data-dir=${profile}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-gpu',
    '--disable-extensions',
    '--window-size=390,844',
    'about:blank',
  ],
  { stdio: 'ignore' },
)

const problems = []
let ok = true
function check(name, cond, extra = '') {
  if (cond) console.log(`  PASS  ${name}`)
  else {
    ok = false
    console.log(`  FAIL  ${name} ${extra}`)
  }
}

try {
  for (let i = 0; i < 60; i += 1) {
    try {
      const r = await fetch(`http://127.0.0.1:${PORT}/json/version`)
      if (r.ok) break
    } catch { /* keep waiting */ }
    await sleep(250)
  }
  const target = await (await fetch(`http://127.0.0.1:${PORT}/json/new?about:blank`, { method: 'PUT' })).json()
  const socket = new WebSocket(target.webSocketDebuggerUrl)
  let nextId = 1
  const pending = new Map()
  const listeners = new Set()
  socket.addEventListener('message', (e) => {
    const m = JSON.parse(e.data)
    if (m.id && pending.has(m.id)) {
      const { resolve, reject } = pending.get(m.id)
      pending.delete(m.id)
      if (m.error) reject(new Error(JSON.stringify(m.error)))
      else resolve(m.result)
      return
    }
    if (m.method) listeners.forEach((fn) => fn(m))
  })
  await new Promise((res, rej) => {
    socket.addEventListener('open', () => res())
    socket.addEventListener('error', rej)
  })
  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = nextId++
      pending.set(id, { resolve, reject })
      socket.send(JSON.stringify({ id, method, params }))
    })
  const IGNORED = /favicon|net::ERR_|React DevTools|DevTools failed|\[vite\]|WebSocket/i
  listeners.add((m) => {
    if (m.method === 'Runtime.exceptionThrown') {
      problems.push(`exception: ${m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text}`)
    } else if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') {
      const text = m.params.args.map((a) => a.description ?? a.value ?? a.type).join(' ')
      if (!IGNORED.test(text)) problems.push(`console.error: ${text}`)
    }
  })
  await send('Runtime.enable')
  await send('Log.enable')
  await send('Page.enable')
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true })

  const evaluate = async (expression) => {
    const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
    if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails))
    return r.result.value
  }
  const settle = async (budget = 6000) => {
    let prev = -1
    let stable = 0
    const deadline = Date.now() + budget
    while (Date.now() < deadline && stable < 2) {
      await sleep(200)
      const len = await evaluate(`(document.getElementById('test-root')?.innerHTML ?? '').length`)
      stable = len > 0 && len === prev ? stable + 1 : 0
      prev = len
    }
  }
  const click = async (selector) => {
    const v = await evaluate(`(() => { const e = document.querySelector(${JSON.stringify(selector)}); if (!e) return false; e.click(); return true })()`)
    await sleep(250)
    return v
  }
  const setInput = async (selector, value) => {
    const v = await evaluate(`(() => { const e = document.querySelector(${JSON.stringify(selector)}); if (!e) return false; const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; setter.call(e, ${JSON.stringify(value)}); e.dispatchEvent(new Event('input', { bubbles: true })); e.dispatchEvent(new Event('change', { bubbles: true })); return true })()`)
    await sleep(80)
    return v
  }

  await send('Page.navigate', { url: BASE })
  await settle()
  // 挂载真实 TradesPage（复用 gridStrategies 的探针方式，store 是真 IndexedDB）
  await evaluate(`(async () => {
    const main = await (await fetch('/src/main.tsx')).text()
    const React = (await import(main.match(new RegExp('from "([^"]*deps.react[.]js[^"]*)"'))[1])).default
    const { createRoot } = (await import(main.match(new RegExp('from "([^"]*deps.react-dom_client[.]js[^"]*)"'))[1])).default
    const source = await (await fetch('/src/pages/TradesPage.tsx')).text()
    const storeUrl = source.match(new RegExp('from "([^"]*store.useApp[^"]*)"'))[1]
    const { AppProvider, useApp } = await import(storeUrl)
    const { TradesPage } = await import('/src/pages/TradesPage.tsx')
    const { StatsPage } = await import('/src/pages/StatsPage.tsx')
    document.getElementById('root').style.display = 'none'
    const el = document.createElement('div'); el.id = 'test-root'; document.body.appendChild(el)
    function Probe() {
      const a = useApp(); window.testApp = a
      const [page, setPage] = React.useState('trades')
      window.showStats = () => setPage('stats')
      window.showTrades = () => setPage('trades')
      return a.ready ? (page === 'stats' ? React.createElement(StatsPage, { goTrades: () => setPage('trades') }) : React.createElement(TradesPage, { urlQuery: {} })) : null
    }
    createRoot(el).render(React.createElement(AppProvider, null, React.createElement(Probe)))
  })()`)
  await settle()

  // 干净的账本：一只股票 T，间隔 0.57；先卖 1000 @10
  await evaluate(`(async () => {
    await testApp.resetAll()
    await testApp.addStock({ id: 'stock:T', name: 'T', intervalCents: 57, priceLimitType: 'main_10', order: -1, enabled: true })
    window.baseRow = await testApp.addManualRecord({ kind: 'sell', sellFirstMode: 'baseT', stockName: 'T', date: '2026-10-20', price: '10', qty: '1000', rebuyPrice: '9' })
  })()`)
  await sleep(400)

  // 打开父记录详情抽屉
  check('打开底仓做T父记录详情', await click(`.trade-item[data-row="${await evaluate('baseRow')}"]`))
  await click('[data-action=open-buy-split]')
  check('父详情原位显示拆分和成交', await evaluate(`['save-buy-target','split-exec'].every((a,i) => document.querySelector('[data-action="'+a+'"]')?.textContent.trim() === ['拆分','成交'][i])`))
  await setInput('input[data-field="target-buy-qty"]', '400')
  check('拆分保存400股计划', await click('[data-action="save-buy-target"]'))
  check('只拆分不会记成交，尚有两档共1000股待买回', await evaluate(`testApp.executions.length === 0 && testApp.ledger.buySplits.length === 2 && testApp.ledger.orders[0].remainingQty === 1000 && !document.querySelector('[data-action="base-t-child-save"]')`))
  check('已规划档显示编辑和完成，下一档剩600股', await evaluate(`!!document.querySelector('[data-action="complete-step-child"]') && document.querySelector('input[data-field="target-buy-qty"]').placeholder==='600'`))
  await click('[data-action=cancel-split]')
  await click('[data-action="edit-step-child"]')
  check('带入所选档的股数和目标价，日期可改', await evaluate(`(() => {
    const q = document.querySelector('input[data-field="target-buy-qty"]')?.value
    const p = document.querySelector('input[data-field="target-buy-price"]')?.value
    const d = document.querySelector('input[data-field="target-buy-date"]')?.value
    return q === '400' && p === '9.00' && !!d
  })()`))
  await setInput('input[data-field="target-buy-price"]', '9')
  await setInput('input[data-field="target-buy-date"]', '2026-10-22')
  await click('[data-action="split-exec"]')
  await sleep(350)

  let v = await evaluate(`(() => {
    const { baseTRowSummary } = window.__btSummary || {}
    return {
      execs: testApp.executions.filter(e => e.sellExecId === 'sell:' + baseRow).map(e => ({ qty: e.qty, priceCents: e.priceCents, at: e.at })),
      summary: testApp.ledger.sells.find(s => s.sourceRow === baseRow),
      childInList: !!document.querySelector('.trade-item [data-base-t-child]'),
    }
  })()`)
  check('编辑后直接成交一笔400股@9元真实回补（非固定200）', v.execs.length === 1 && v.execs[0].qty === 400 && v.execs[0].priceCents === 900, JSON.stringify(v.execs))
  check('子单日期取所选日期', await evaluate(`new Date(testApp.executions.find(e => e.sellExecId === 'sell:' + baseRow).at).toISOString().slice(0,10) === '2026-10-22'`))
  check('子单不进明细列表，部分回补父行无 ✅', !v.childInList && await evaluate(`
    !!document.querySelector('.trade-item[data-row="' + baseRow + '"]:not([data-done])') &&
    !document.querySelector('.trade-item[data-row="' + baseRow + '"] [data-testid="trade-done"]')`))

  // 父详情子单列表
  const childList = await evaluate(`[...document.querySelectorAll('[data-base-t-child]')].map(el => el.textContent)`)
  check('父详情显示子单（数量/价格/日期/已完成）', childList.length === 1 && childList[0].includes('400') && childList[0].includes('9.00') && childList[0].includes('2026-10-22') && childList[0].includes('已完成'), JSON.stringify(childList))
  const partialDisplay = await evaluate(`(() => {
    const row = document.querySelector('.trade-item[data-row="' + baseRow + '"]')
    const profit = row?.querySelector('.profit')
    const total = document.querySelector('[data-testid="trades-profit-total"]')
    const basis = document.querySelector('[data-testid="trade-profit-basis"]')
    const group = document.querySelector('[data-testid="trade-data-group"]')
    return {
      rowProfit: profit?.textContent?.trim(),
      rowBasis: profit?.dataset.profitBasis,
      total: total?.textContent?.replace(/\\s+/g, ' ').trim(),
      drawerBasis: basis?.dataset.profitBasis,
      drawerText: basis?.textContent,
      group: group?.innerText.replace(/\\s+/g, ''),
    }
  })()`)
  check('底仓做T部分回补时行、合计和成交数据统一显示已回补价差',
    partialDisplay.rowProfit === '+¥400.00' && partialDisplay.rowBasis === 'baseT' &&
    partialDisplay.total?.includes('累计盈利 ¥400.00') && partialDisplay.drawerBasis === 'baseT' &&
    partialDisplay.drawerText?.includes('底仓做T盈利') && partialDisplay.group?.includes('累计盈利+¥400.00'), JSON.stringify(partialDisplay))

  // 日历：按回补笔数显示，逐笔价差
  const goOct = async () => {
    for (let i = 0; i < 14; i += 1) {
      if (await evaluate(`!!document.querySelector('[data-testid="stats-calendar"] [data-date="2026-10-20"]')`)) return true
      await click('[aria-label="上个月"]')
    }
    return false
  }
  await evaluate(`showStats()`)
  await sleep(600)
  await send('Emulation.setDeviceMetricsOverride', { width: 320, height: 740, deviceScaleFactor: 1, mobile: true })
  await sleep(200)
  const octOk = await goOct()
  check('日历翻到2026年10月', octOk)
  await click('[data-testid="stats-calendar"] [data-date="2026-10-20"]')
  const dayCell = await evaluate(`document.querySelector('[data-testid="stats-calendar"] [data-testid="cal-base-t"]')?.textContent ?? ''`)
  check('日历卖出日显示当日做T已回补盈利（金额格式）', dayCell === '含T +400', dayCell)

  // 第二笔：400@9 + 第三笔：200@8 → 卖出日 3 笔；再全回补加 ✅
  await evaluate(`showTrades()`)
  await sleep(400)
  // 父行在抽屉内完成，关闭前显示 ✅，子单仍可修改。
  await click(`.trade-item[data-row="${await evaluate('baseRow')}"]`)
  await click('[data-action=open-buy-split]')
  await setInput('input[data-field="target-buy-qty"]', '400')
  await setInput('input[data-field="target-buy-price"]', '9')
  await setInput('input[data-field="target-buy-date"]', '2026-10-23')
  await click('[data-action="split-exec"]')
  await sleep(300)
  await setInput('input[data-field="target-buy-qty"]', '200')
  await setInput('input[data-field="target-buy-price"]', '8')
  await setInput('input[data-field="target-buy-date"]', '2026-10-24')
  await click('[data-action="split-exec"]')
  await sleep(400)

  check('三笔回补全部入账，数量合计1000', await evaluate(`testApp.executions.filter(e => e.sellExecId === 'sell:' + baseRow).reduce((a, e) => a + e.qty, 0) === 1000`))
  check('父行右侧出现✅', await evaluate(`!!document.querySelector('.trade-item[data-row="' + baseRow + '"] [data-testid="trade-done"]')`))
  check('父详情提示已全部回补、无整行编辑入口，子单各有「修改」', await evaluate(`(() => {
    const hint = document.querySelector('.trades-edit-drawer [data-testid="base-t-done-hint"]')
    const recordEdit = [...document.querySelectorAll('.trades-edit-drawer > .acts button, .trades-edit-drawer .footer button')].find(b => b.textContent.trim() === '编辑')
    const childEdits = document.querySelectorAll('[data-action="base-t-child-edit"]')
    return !!hint && !recordEdit && childEdits.length === 3
  })()`))
  // V9.79：子单可以改（尤其日期），改完父行仍是 ✅，统计日历按新日期重算
  await click('[data-action="base-t-child-edit"]')
  check('点「修改」原位编辑子单并预填价量、金额与日期', await evaluate(`(() => {
    const q = document.querySelector('input[data-field="base-t-child-qty"]')?.value
    const p = document.querySelector('input[data-field="base-t-child-price"]')?.value
    const d = document.querySelector('input[data-field="base-t-child-date"]')?.value
    const total = document.querySelector('[data-base-t-child] [data-testid=rebuy-exec-editor] input[data-field=base-t-child-total]')
    return q === '400' && p === '9.00' && d === '2026-10-22' && total?.value === '3600.00'
  })()`))
  await setInput('input[data-field="base-t-child-total"]', '3600.01')
  await click('[data-action="base-t-child-save"]')
  check('不能整分分摊时保留输入且不修改原成交', await evaluate(`document.querySelector('[data-base-t-child] [role=alert]') &&
    document.querySelector('input[data-field=base-t-child-total]').value === '3600.01' && testApp.executions.length === 3`))
  await setInput('input[data-field="base-t-child-total"]', '3600')
  await setInput('input[data-field="base-t-child-date"]', '2026-10-25')
  await click('[data-action="base-t-child-save"]')
  await sleep(400)
  check('改子单日期生效（买入日期可晚于卖出日）', await evaluate(`(() => {
    // 两笔 400@9 都在（一笔 10-23 新建、一笔由 10-22 改成 10-25），只要有一笔落在 10-25 即生效
    return testApp.executions.some(x => x.sellExecId === 'sell:' + baseRow && x.qty === 400 && x.priceCents === 900
      && new Date(x.at).toISOString().slice(0,10) === '2026-10-25')
  })()`))
  check('父详情子单列表显示3笔且全部已完成', await evaluate(`(() => {
    const rows = [...document.querySelectorAll('[data-base-t-child]')]
    return rows.length === 3 && rows.every(r => r.textContent.includes('已完成') && !/第 [0-9]+ 笔/.test(r.textContent)) &&
      rows.some(r => r.querySelector('.t1')?.textContent.includes('2026-10-25'))
  })()`))

  check('关闭完成父行详情', await click('.trades-edit-drawer [aria-label="关闭"]'))
  await sleep(350)
  check('关闭后完成父行被默认隐藏', await evaluate(`
    !!document.querySelector('#test-root [data-action="hide-done"][aria-pressed="true"]') &&
    !document.querySelector('#test-root .trade-item[data-row="' + baseRow + '"]')`))
  await click('#test-root [data-action="hide-done"]')
  check('取消隐藏后父行重新显示且仅有一个 ✅', await evaluate(`
    document.querySelectorAll('#test-root .trade-item[data-row="' + baseRow + '"][data-done="1"] [data-testid="trade-done"]').length === 1`))

  await evaluate(`showStats()`)
  await sleep(600)
  await goOct()
  await click('[data-testid="stats-calendar"] [data-date="2026-10-20"]')
  const dayText = await evaluate(`document.querySelector('[data-testid="stats-calendar"] [data-testid="cal-base-t"]')?.textContent ?? ''`)
  check('日历卖出日显示三笔做T已回补盈利合计', dayText === '含T +1200', dayText)

  check('无运行时错误', problems.length === 0, problems.join(' | '))
  socket.close()
} finally {
  browser.kill()
  try { rmSync(profile, { recursive: true, force: true }) } catch {}
}
console.log(ok ? '\nBASET E2E PASS' : '\nBASET E2E FAIL')
process.exit(ok ? 0 : 1)
