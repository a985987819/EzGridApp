/**
 * 每日快照 E2E（V9.108）：首份基线 → 改数据后当天快照更新并标变动 → 刷新仍在 → 同日再改只更新同一份。
 *   node e2e/dailySnapshot.mjs http://127.0.0.1:5183
 */
import { openBrowser, pause } from './lib/browser.mjs'

const BASE = (process.argv[2] ?? 'http://127.0.0.1:5173').replace(/\/+$/, '')
const sleep = pause

let ok = true
function check(name, cond, extra = '') {
  if (cond) console.log(`  PASS  ${name}`)
  else { ok = false; console.log(`  FAIL  ${name} ${extra}`) }
}

let session
try {
  session = await openBrowser({ name: 'grid-daily-snapshot', timeout: 60_000 })
  const send = session.send
  const problems = []
  session.onEvent((m) => {
    if (m.method === 'Runtime.exceptionThrown') problems.push('exception: ' + (m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text))
    if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') problems.push('console.error: ' + m.params.args.map(a => a.description ?? a.value ?? a.type).join(' '))
  })
  await send('Runtime.enable'); await send('Log.enable'); await send('Page.enable')
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true })

  const evaluate = async (expression) => {
    const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
    if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails) + '\n' + problems.join('\n'))
    return r.result.value
  }
  const until = async (expression, ms = 15000) => {
    const end = Date.now() + ms
    while (Date.now() < end) {
      if (await evaluate(expression)) return true
      await sleep(100)
    }
    return false
  }
  const openBackup = async () => {
    await evaluate(`document.querySelector('button[data-nav="manage"]').click()`)
    await until(`!!document.querySelector('[data-manage-group="data"]')`)
    await evaluate(`document.querySelector('[data-manage-group="data"]').click()`)
    await until(`!!document.querySelector('[data-manage-entry="backup"]')`)
    await evaluate(`document.querySelector('[data-manage-entry="backup"]').click()`)
    await until(`!!document.querySelector('[data-testid="daily-snapshot-card"]')`)
  }

  await send('Page.navigate', { url: BASE + '/' })
  await sleep(2500)
  await until(`document.body.innerText.includes('概览')`)
  await openBackup()
  check('数据与备份 → 备份页有「每日快照」卡', await evaluate(`Boolean(document.querySelector('[data-testid="daily-snapshot-card"]'))`))
  check('首次进入有 1 份基线快照', await until(`document.querySelectorAll('[data-testid="daily-snapshot-row"]').length === 1`, 8000))
  const first = await evaluate(`document.querySelector('[data-testid="daily-snapshot-row"]')?.innerText ?? ''`)
  check('基线显示首份快照与 0 条记录', first.includes('首份快照') && first.includes('0 条记录'), JSON.stringify(first))

  const rec = { sourceRow: 990001, stockName: '三一重工', buyDateSerial: 46000, buyPriceCents: 1000, buyQtyRaw: 100, qtyNeedsDerive: false, targetPriceCents: 1100, targetNeedsDerive: false, soldQty: 0, sellDateSerial: null, earlyBuyPriceCents: null, rawProfitCents: null, importKey: 'e2e-snapshot-1', origin: 'manual' }
  await evaluate(`new Promise((res, rej) => { const rq = indexedDB.open('grid-trading'); rq.onerror = () => rej(rq.error); rq.onsuccess = () => { const db = rq.result; const tx = db.transaction('records', 'readwrite'); tx.objectStore('records').put(${JSON.stringify(rec)}); tx.oncomplete = () => { db.close(); res(true) }; tx.onerror = () => rej(tx.error) } })`)
  // 外部直写 IndexedDB 不会触发 Dexie liveQuery；派发 visibilitychange 走回前台重新检查的同一路径
  await evaluate(`document.dispatchEvent(new Event('visibilitychange'))`)
  check('新增一条后当天快照更新并标「新增 1 条」', await until(`(document.querySelector('[data-testid="daily-snapshot-row"]')?.innerText ?? '').includes('新增 1 条')`, 8000))
  check('当天仍只有 1 份快照（不新增记录）', await evaluate(`document.querySelectorAll('[data-testid="daily-snapshot-row"]').length === 1`))

  await send('Page.navigate', { url: BASE + '/' })
  await sleep(2500)
  await until(`document.body.innerText.includes('概览')`)
  await openBackup()
  check('刷新后快照仍在（1 份 · 新增 1 条）', await until(`(document.querySelector('[data-testid="daily-snapshot-row"]')?.innerText ?? '').includes('新增 1 条') && document.querySelectorAll('[data-testid="daily-snapshot-row"]').length === 1`, 8000))

  const patched = { ...rec, buyPriceCents: 1001 }
  await evaluate(`new Promise((res, rej) => { const rq = indexedDB.open('grid-trading'); rq.onerror = () => rej(rq.error); rq.onsuccess = () => { const db = rq.result; const tx = db.transaction('records', 'readwrite'); tx.objectStore('records').put(${JSON.stringify(patched)}); tx.oncomplete = () => { db.close(); res(true) }; tx.onerror = () => rej(tx.error) } })`)
  await evaluate(`document.dispatchEvent(new Event('visibilitychange'))`)
  check('修改同一条改为「修改 1 条」', await until(`(document.querySelector('[data-testid="daily-snapshot-row"]')?.innerText ?? '').includes('修改 1 条')`, 8000))
  // 在独立浏览器的 IndexedDB 中模拟 35 次跨日保存，覆盖多次基线替换与并发写入。
  const history = await evaluate(`(async () => {
    const { db } = await import('/src/store/db.ts')
    const { syncDailySnapshot, readDailySnapshot, listDailySnapshots } = await import('/src/store/dailySnapshot.ts')
    const start = new Date((await listDailySnapshots())[0].date + 'T04:00:00Z').getTime()
    const day = i => new Date(start + i * 86400000)
    const noChange = await syncDailySnapshot(day(1))
    const prices = new Map()
    let concurrent = false
    for (let i=1; i<=35; i++) {
      const price = 1001+i
      await db.records.update(990001, { buyPriceCents: price })
      if (i===1) {
        const results = await Promise.all([syncDailySnapshot(day(i)), syncDailySnapshot(day(i))])
        concurrent = results.map(r => r.kind).sort().join() === 'created,unchanged'
      } else await syncDailySnapshot(day(i))
      prices.set(day(i).toISOString().slice(0,10), price)
    }
    const list = await listDailySnapshots()
    const values = await Promise.all(list.map(async row =>
      (await readDailySnapshot(row.date)).records[0].buyPriceCents === prices.get(row.date)))
    return {
      concurrent, skipped: noChange.kind === 'unchanged', count: list.length,
      incremental: list.filter(r => r.incremental).length, correct: values.every(Boolean),
      oldest: !list.at(-1).incremental && list.at(-1).date === day(6).toISOString().slice(0,10),
    }
  })()`)
  check('跨日无改动不写入，并发保存同一天只新增一份', history.skipped && history.concurrent)
  check('跨日保存 35 次只保留最近 30 份，并保留可独立读取的最早基线', history.count === 30 && history.oldest)
  check('逐日还原全部记录，增量与完整快照中的成交价均正确', history.correct && history.incremental > 20)
  check('没有页面异常', problems.length === 0, problems.join(' | '))
} catch (err) {
  ok = false
  console.log('  FAIL  ' + (err?.stack ?? err))
} finally {
  if (session) await session.close?.()
  console.log(ok ? '\nDONE dailySnapshot PASS' : '\nDONE dailySnapshot FAIL')
  process.exit(ok ? 0 : 1)
}
