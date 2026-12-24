import assert from 'node:assert/strict'
import { openBrowser } from './lib/browser.mjs'

const base = (process.argv[2] ?? 'http://127.0.0.1:5173').replace(/\/+$/, '')
const browser = await openBrowser({ name: 'grid-chain-conversion' })
let passed = 0
const check = (label, condition, detail) => {
  assert(condition, `${label}${detail ? `: ${detail}` : ''}`)
  passed++
  console.log(`  PASS ${label}`)
}

try {
  const { send, evaluate, until } = browser
  const run = code => evaluate(`(async () => { ${code} })()`)
  const click = async selector => {
    await until(`document.querySelector(${JSON.stringify(selector)}) !== null`)
    await run(`document.querySelector(${JSON.stringify(selector)}).click()`)
  }
  const rejected = code => run(`try { ${code}; return false } catch (error) { return error.message }`)
  const mountProbe = async () => {
    await run(`
      const main = await (await fetch('/src/main.tsx')).text()
      const reactUrl = main.match(/from "([^"]*deps.react[.]js[^"]*)"/)[1]
      const clientUrl = main.match(/from "([^"]*deps.react-dom_client[.]js[^"]*)"/)[1]
      const React = (await import(reactUrl)).default
      const { createRoot } = (await import(clientUrl)).default
      const { AppProvider, useApp } = await import('/src/store/useApp.tsx')
      const root = document.body.appendChild(document.createElement('div'))
      function Probe() { window.conversionApp = useApp(); return null }
      createRoot(root).render(React.createElement(AppProvider, null, React.createElement(Probe)))
    `)
    await until('window.conversionApp?.ready')
  }
  await send('Page.enable')
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true })
  await send('Page.navigate', { url: `${base}/#/trades` })
  await until('document.querySelector("button[data-nav=trades]")')
  await mountProbe()

  const saleRow = await run(`
    const app = window.conversionApp
    await app.addManualRecord({ kind: 'buy', stockName: '柳工', date: '2026-01-01', price: '15', qty: '1300', targetPrice: '16' })
    return await app.addManualRecord({ kind: 'sell', sellFirstMode: 'repair', stockName: '柳工', date: '2026-01-05', price: '13', qty: '1100', rebuyPrice: '12' })
  `)
  const order = `window.conversionApp.ledger.orders.find(order => order.sourceRow === ${saleRow})`
  await until(`${order}?.remainingQty === 1100`)
  await run(`await window.conversionApp.recordRebuy(${order}, 600, 1200, 0, undefined, undefined, undefined, '2026-01-08')`)
  await until(`${order}?.remainingQty === 500`)
  await click(`[data-row="${saleRow}"]`)
  await until(`document.querySelector('[data-testid="chain-conversion-unavailable"]')?.textContent.includes('还差 500 股')`)
  check('只买回600股时提示还差500股', !(await evaluate(`document.querySelector('[data-action="chain-conversion-preview"]') !== null`)))
  await run(`await window.conversionApp.recordRebuy(${order}, 500, 900, 0, undefined, undefined, undefined, '2026-01-11')`)
  const before = await run(`window.beforeConversion = JSON.parse(await window.conversionApp.exportBackup()); return window.beforeConversion.records`)
  await click('[data-action="chain-conversion-preview"]')
  await until(`document.querySelectorAll('[data-testid="chain-conversion-pair"]').length === 2`)
  const preview = await evaluate(`document.querySelector('[data-testid="chain-conversion-detail"]').innerText`)
  check('手机抽屉打开确认预览，展示两笔真实买回日期和原目标价', ['2026-01-05', '2026-01-08', '2026-01-11', '16.00'].every(value => preview.includes(value)))
  await run(`window.expectedConversion = [...window.conversionApp.ledger.chainConversionPreviews.values()].find(value => value.conversion).conversion`)
  await click('[data-action="chain-conversion-confirm"]')
  await until(`document.querySelector('[data-testid="chain-converted"]') && window.conversionApp.ledger.chainConversions.length === 1`)
  check('完成展示为底仓做T，移出回本链并锁定成交来源', await evaluate(`!document.querySelector('[data-testid="chain-section"]') && !!document.querySelector('[data-testid="chain-conversion-locked"]') && window.conversionApp.ledger.repairChains.length === 0`))
  const result = await run(`
    const app = window.conversionApp
    const ledger = app.ledger
    const statistics = (await import('/src/domain/statistics.ts')).buildTradingStatistics(ledger, app.records)
    window.afterConversion = JSON.parse(await app.exportBackup())
    return { targets: ledger.targets.map(target => [target.priceCents, target.qty]), records: window.afterConversion.records,
      totals: ledger.totals, orders: ledger.orders, checks: ledger.checks, events: statistics.events,
      audits: window.afterConversion.auditLogs.filter(audit => audit.entityId === window.expectedConversion.id) }
  `)
  assert.deepEqual(result.records, before)
  check('真实成交保持原样，原始亏损留在总账，待卖恢复1300股', result.totals.profitCents === -220_000 &&
    result.totals.targetQty === 1300 && result.targets.every(([price]) => price === 1600) && result.orders.length === 0 && result.checks.every(check => check.ok))
  check('卖出日统计两段做T价差，共2600元，只有一条转换审计', result.events.length === 2 &&
    result.events.every(event => event.kind === 'baseT' && event.date === '2026-01-05') &&
    result.events.reduce((sum, event) => sum + event.profitCents, 0) === 260_000 && result.audits.length === 1)
  check('拦截重复转换、来源删除与成交编辑',
    (await rejected('await conversionApp.convertChainToBaseT(expectedConversion)')).includes('已转为') &&
    (await rejected(`await conversionApp.softDelete(${saleRow})`)).includes('历史成交已锁定') &&
    (await rejected(`await conversionApp.editRebuy(afterConversion.rebuyExecutions[0].id, { qty: 600, priceCents: 1200, dateIso: '2026-01-10' })`)).includes('历史成交已锁定'))

  await until(`(async()=>{const m=await import('/src/store/dailySnapshot.ts');const [row]=await m.listDailySnapshots();return row && (await m.readDailySnapshot(row.date)).chainConversions?.length===1})()`)
  const restored = await run(`
    const app = window.conversionApp
    const { listDailySnapshots, readDailySnapshot } = await import('/src/store/dailySnapshot.ts')
    const { exportLedgerWorkbook, parseLedgerWorkbook } = await import('/src/io/ledgerWorkbook.ts')
    const convertedSnapshot = await readDailySnapshot((await listDailySnapshots())[0].date)
    const data = window.afterConversion
    const xlsx = await parseLedgerWorkbook(await exportLedgerWorkbook(data))
    const canonical = value => JSON.stringify(value, (_, item) => item && typeof item === 'object' && !Array.isArray(item) ?
      Object.fromEntries(Object.entries(item).sort(([a], [b]) => a.localeCompare(b))) : item)
    const sameConversion = exported => canonical(exported.chainConversions) === canonical(data.chainConversions)
    await app.restoreBackup(JSON.stringify(window.beforeConversion))
    const noConversion = JSON.parse(await app.exportBackup()).chainConversions.length === 0
    await app.restoreBackup(JSON.stringify(data))
    const json = sameConversion(JSON.parse(await app.exportBackup()))
    await app.restoreBackup(JSON.stringify(xlsx.snapshot))
    const excel = sameConversion(JSON.parse(await app.exportBackup()))
    await app.restoreBackup(JSON.stringify(convertedSnapshot))
    const daily = sameConversion(JSON.parse(await app.exportBackup()))
    return { noConversion, json, excel, daily, differences: xlsx.differences }
  `)
  check('转换前备份、JSON、完整台账 Excel 和每日快照可实际恢复', restored.noConversion && restored.json && restored.excel && restored.daily && restored.differences.length === 0)
  await send('Page.reload')
  await until(`document.querySelector('[data-action="hide-done"][aria-pressed="true"]')?.textContent.includes('1')`)
  check('已转换的完成行默认收起', await evaluate(`!document.querySelector('.trade-item[data-row="${saleRow}"]')`))
  await click('[data-action="hide-done"]')
  await until(`document.querySelector('.trade-item[data-row="${saleRow}"]')`)
  const convertedDisplay = await evaluate(`(() => {
    const row = document.querySelector('.trade-item[data-row="${saleRow}"]')
    const profit = row?.querySelector('.profit')
    const total = document.querySelector('[data-testid="trades-profit-total"]')
    return {
      rows: [...document.querySelectorAll('.trade-item')].map(item => ({
        row: item.dataset.row,
        kind: item.dataset.kind,
        profit: item.querySelector('.profit')?.textContent?.trim(),
        basis: item.querySelector('.profit')?.dataset.profitBasis,
      })),
      rowProfit: profit?.textContent?.trim(),
      basis: profit?.dataset.profitBasis,
      total: total?.textContent?.replace(/\\s+/g, ' ').trim(),
    }
  })()`)
  check('转换行显示转换价差，底部累计等于当前可见两行之和',
    convertedDisplay.rowProfit === '+¥2,600.00' && convertedDisplay.basis === 'converted' &&
    convertedDisplay.rows.some(item => item.row === String(saleRow) && item.profit === '+¥2,600.00' && item.basis === 'converted') &&
    convertedDisplay.rows.some(item => item.profit === '¥-2,200.00') &&
    convertedDisplay.total?.includes('累计盈利 ¥400.00'), JSON.stringify(convertedDisplay))
  await click(`[data-row="${saleRow}"]`)
  await until(`document.querySelector('[data-testid="chain-converted"]')`)
  check('刷新后保留转换结果与完成徽标', await evaluate(`document.querySelector('[data-row="${saleRow}"] [data-testid="trade-done"]') !== null`))
  const convertedDrawer = await evaluate(`(() => {
    const basis = document.querySelector('[data-testid="trade-profit-basis"]')
    const groups = [...document.querySelectorAll('[data-testid="trade-data-group"]')]
      .map(group => group.innerText.replace(/\\s+/g, ''))
    return { basis: basis?.dataset.profitBasis, text: basis?.textContent, groups }
  })()`)
  check('转换详情标明累计盈利口径，成交组与行累计同为2600元',
    convertedDrawer.basis === 'converted' && convertedDrawer.text?.includes('回本链转入价差') &&
    convertedDrawer.groups.length === 1 && convertedDrawer.groups[0].includes('累计盈利+¥2,600.00'), JSON.stringify(convertedDrawer))
  await mountProbe()
  const followUp = await run(`
    const app = window.conversionApp
    const target = app.ledger.targets.find(target => target.strategyMode === 'baseT' && target.qty === 500)
    const receipt = await app.recordLotSales([{ lotId: target.lotId, targetId: target.id, qty: 300 }], 300, 1600, '2026-01-15')
    const { readLedgerInputs } = await import('/src/store/readSnapshot.ts')
    const { buildLedger } = await import('/src/domain/ledger.ts')
    const { prepareBackup } = await import('/src/domain/backup.ts')
    const input = await readLedgerInputs()
    const derived = buildLedger(input.records, input.stocks, input.options)
    return { profit: derived.sells.find(sale => sale.sourceRow === receipt.recordRows[0]).profitCents,
      qty: derived.targets.find(item => item.id === target.id).qty, clean: derived.checks.every(check => check.ok),
      chains: derived.repairChains.length, conversions: prepareBackup(JSON.parse(await app.exportBackup())).chainConversions.length }
  `)
  check('恢复档可以继续记卖出，按真实买回成本盈利，备份保留后续卖出来源', followUp.profit === 210_000 && followUp.qty === 200 && followUp.clean && followUp.chains === 0 && followUp.conversions === 1)
  console.log(`CHAIN CONVERSION E2E PASS (${passed})`)
} finally {
  await browser.close()
}
