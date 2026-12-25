/** Builds two real production releases and switches the server while old tabs stay open.
 * node e2e/updates.mjs  (does not use or modify a user's browser or ledger)
 */
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { resolve, join, extname } from 'node:path'
import { launchBrowser, pause } from './lib/browser.mjs'

const ROOT = process.cwd(), OUT = process.env.EZGRID_UPDATES_TEST_OUT ?? join(ROOT, 'e2e/out/updates'), RELEASES = process.env.EZGRID_UPDATES_TEST_RELEASES ?? join(ROOT, '.tmp/update-releases')
const builds = { a: 'a100000000000001', b: 'b200000000000002' }
mkdirSync(OUT, { recursive: true })
mkdirSync(RELEASES, { recursive: true })
for (const release of ['a', 'b']) {
  const log = spawnSync(process.execPath, ['node_modules/vite/bin/vite.js', 'build', '--outDir', join(RELEASES, release)], {
    cwd: ROOT, env: {
      ...process.env, GITHUB_PAGES: 'true', EZGRID_BUILD_ID: builds[release],
      VITE_GRID_SUPABASE_URL: '', VITE_GRID_SUPABASE_PUBLISHABLE_KEY: '',
    }, encoding: 'utf8', timeout: 90_000,
  })
  writeFileSync(join(OUT, `build-${release}.log`), (log.stdout ?? '') + (log.stderr ?? ''))
  assert.equal(log.status, 0, `生产包${release}构建失败：${log.stderr}`)
}
let version = 'a', versionFailure = false, manifestOverride = null, entryGate = null
const requests = []
const server = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost')
  requests.push(url.pathname + url.search)
  if (url.pathname === '/unrelated/sw.js') { res.setHeader('Content-Type', 'application/javascript'); res.end('self.addEventListener("install",()=>self.skipWaiting());'); return }
  if (!url.pathname.startsWith('/EzGridApp/')) { res.writeHead(404).end(); return }
  let name = decodeURIComponent(url.pathname.slice('/EzGridApp/'.length)) || 'index.html'
  if (name.includes('..')) { res.writeHead(400).end(); return }
  if (name === 'index.html' && url.searchParams.has('_ezupdate') && entryGate) await entryGate.promise
  if (name === 'version.json' && versionFailure) { res.writeHead(503).end('not ready'); return }
  if (name === 'version.json' && manifestOverride) { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(manifestOverride)); return }
  const file = resolve(RELEASES, version, name)
  if (!existsSync(file)) { res.writeHead(404).end(); return }
  const types = { '.js': 'application/javascript', '.html': 'text/html', '.json': 'application/json', '.css': 'text/css', '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml' }
  res.setHeader('Content-Type', types[extname(file)] ?? 'application/octet-stream')
  // The app normally refreshes stock quotes at startup. Keep this test on the loopback server.
  if (name === 'index.html') res.setHeader('Content-Security-Policy', "connect-src 'self'")
  res.setHeader('Cache-Control', 'public,max-age=3600')
  res.end(readFileSync(file))
})
const browser = await launchBrowser({ name: 'grid-updates' })
const sockets = [], problems = []
let passed = 0
const check = (name, value, detail) => { assert(value, name + (detail ? ': ' + JSON.stringify(detail) : '')); passed++; console.log('  PASS ' + name) }
try {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const BASE = `http://127.0.0.1:${server.address().port}/EzGridApp/`
  const page = async url => {
    const target = await (await fetch(`http://127.0.0.1:${browser.port}/json/new?${encodeURIComponent(url)}`, { method: 'PUT' })).json()
    const socket = new WebSocket(target.webSocketDebuggerUrl); sockets.push(socket)
    await new Promise(resolve => socket.addEventListener('open', resolve))
    let id = 0; const pending = new Map()
    socket.addEventListener('message', ({ data }) => {
      const m = JSON.parse(data)
      if (pending.has(m.id)) { const p = pending.get(m.id); pending.delete(m.id); m.error ? p.reject(Error(JSON.stringify(m.error))) : p.resolve(m.result) }
      if (m.method === 'Runtime.exceptionThrown') problems.push(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text)
    })
    const send = (method, params = {}) => new Promise((resolve, reject) => { const key = ++id; pending.set(key, { resolve, reject }); socket.send(JSON.stringify({ id: key, method, params })) })
    const run = async expression => { const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }); if (r.exceptionDetails) throw Error(JSON.stringify(r.exceptionDetails)); return r.result.value }
    const until = async (expression, timeout = 15_000) => {
      const deadline = Date.now() + timeout
      while (Date.now() < deadline) {
        try { if (await run(`(async()=>Boolean(await (${expression})))()`)) return } catch { /* navigation */ }
        await pause(100)
      }
      console.log(await run(`({ url: location.href, visibility: document.visibilityState, build: document.querySelector('meta[name=ezgrid-build]')?.content, text: document.body.innerText.slice(0, 1000) })`))
      console.log(requests.slice(-12))
      throw Error('等待超时: ' + expression)
    }
    const click = async selector => {
      await until(`document.querySelector(${JSON.stringify(selector)})?.disabled === false`)
      await run(`document.querySelector(${JSON.stringify(selector)}).click()`)
      await pause(100)
    }
    const fillAndBlur = async (selector, text) => {
      const input = `document.querySelector(${JSON.stringify(selector)})`
      await until(input)
      await run(`${input}.focus(); ${input}.select()`)
      await send('Input.insertText', { text })
      await run(`${input}.blur()`)
      await until(`${input}.value === ${JSON.stringify(text)} && document.activeElement !== ${input}`)
    }
    await send('Runtime.enable'); await send('Page.enable'); await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true })
    return { send, run, until, click, fillAndBlur }
  }
  const running = release => `document.querySelector('meta[name=ezgrid-build]')?.content === '${builds[release]}' && !!document.querySelector('.app-nav')`
  const versionChecks = () => requests.filter(url => url.includes('/version.json?check='))
  versionFailure = true
  const p = await page(BASE + '?ref=ledger#/trades?showDone=1')
  await p.until(`${running('a')} && navigator.serviceWorker.controller && document.querySelector('[data-action=new-trade]')`)
  await p.until(`performance.getEntriesByType('resource').some(entry=>entry.name.includes('/version.json?check='))`)
  check('直接打开明细即联网核对版本，无需进入设置', versionChecks().length > 0 && await p.run(`!document.querySelector('[data-testid=app-updates]')`))
  check('首次访问版本接口返回 503 时仍会安装离线缓存', await p.run(`!localStorage.getItem('ezgrid-release:/EzGridApp/') && !!navigator.serviceWorker.controller`))
  await p.send('Network.enable')
  await p.send('Network.emulateNetworkConditions', { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 })
  await p.run('window.coldStart = true')
  await p.send('Page.reload')
  await p.until(`!window.coldStart && ${running('a')} && document.querySelector('[data-action=new-trade]')`)
  check('首次版本检查失败后仍能离线重新打开明细', await p.run(`!navigator.onLine && location.hash==='#/trades?showDone=1'`))
  versionFailure = false
  await p.send('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 })
  await p.until(`JSON.parse(localStorage.getItem('ezgrid-release:/EzGridApp/'))?.release?.buildId === '${builds.a}'`)
  const idle = await page(BASE + '#/manage?section=updates')
  await idle.until(`document.querySelector('[data-testid=app-updates]')?.dataset.phase==='current'`)
  const appVersion = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).version
  check('运行版本和线上版本均与应用版本一致', await idle.run(`
    document.querySelector('[data-testid=current-version] span')?.textContent === ${JSON.stringify(appVersion)} &&
    document.querySelector('[data-testid=latest-version] span')?.textContent === ${JSON.stringify(appVersion)}
  `))
  check('A版显示固定当前版本并联网确认最新', await idle.run(`document.querySelector('[data-testid=app-updates]').dataset.buildId==='a100000000000001'&&document.querySelector('[data-testid=latest-version] code')?.textContent==='a1000000'&&document.querySelector('.release-message').textContent.includes('当前运行版本与线上发布一致')`))
  await idle.click('[data-testid=manage-back]')
  await idle.until(`document.querySelector('[data-manage-group=help]')`)
  await p.run(`(async()=>{const r=await navigator.serviceWorker.register('/unrelated/sw.js',{scope:'/unrelated/'});await new Promise(resolve=>{if(r.active)return resolve();r.installing.addEventListener('statechange',()=>{if(r.active)resolve()})});localStorage.setItem('ledger-preference-sentinel','keep');await new Promise((resolve,reject)=>{const request=indexedDB.open('grid-trading');request.onsuccess=()=>{const db=request.result;const tx=db.transaction(['meta','records'],'readwrite');tx.objectStore('meta').put({key:'update-sentinel',value:'saved-ledger'});tx.objectStore('records').add({sourceRow:42,stockName:'柳工',buyDateSerial:46000,buyPriceCents:500,buyQtyRaw:300,qtyNeedsDerive:false,targetPriceCents:700,targetNeedsDerive:false,soldQty:null,sellDateSerial:null,earlyBuyPriceCents:null,rawProfitCents:null,importKey:'update-preserved-trade'});tx.oncomplete=()=>{db.close();resolve()};tx.onerror=reject}})})()`)
  const money = await page(BASE + '#/manage?section=money')
  await money.send('Page.bringToFront')
  const closePrice = '[data-money-stock="柳工"] input'
  const confirmClose = '[data-action=money-confirm-close][data-stock="柳工"]'
  await money.fillAndBlur(closePrice, '7.91')
  await money.until(`document.querySelector('${confirmClose}')?.disabled === false`)
  const editor = await page(BASE + '#/trades')
  await editor.send('Page.bringToFront')
  await editor.click('[data-action=new-trade]')
  await editor.fillAndBlur('.booking-modal input[data-field=price]', '8.08')
  await editor.fillAndBlur('.booking-modal input[data-field=qty]', '2000')
  const draftIntact = `${running('a')} && document.querySelector('.booking-modal input[data-field=price]')?.value==='8.08' && document.querySelector('.booking-modal input[data-field=qty]')?.value==='2000'`
  await p.until('document.hidden')
  const countChecks = `performance.getEntriesByType('resource').filter(entry=>entry.name.includes('/version.json?check=')).length`
  const idleChecks = await idle.run(countChecks)
  await idle.send('Page.bringToFront')
  await editor.until('document.hidden')
  await idle.until(`${countChecks} > ${idleChecks}`)
  const checksBeforeRelease = versionChecks().length
  version = 'b'
  await editor.send('Page.bringToFront')
  await editor.until(`navigator.serviceWorker.getRegistration().then(reg => reg?.waiting?.scriptURL.includes('build=${builds.b}'))`, 55_000)
  await pause(2500)
  check('编辑时先下载资源，等空闲才允许本页发起接管', await editor.run(`${draftIntact} && navigator.serviceWorker.controller.scriptURL.includes('build=${builds.a}')`))
  await p.send('Page.bringToFront')
  await p.until(`${running('b')} && document.querySelector('[data-action=new-trade]')`, 55_000)
  check('明细回到前台自动核对并切换到 B 版', versionChecks().length > checksBeforeRelease && await p.run(`!document.hidden && !!navigator.serviceWorker.controller`))
  check('更新保留明细筛选和原查询参数，清理临时更新参数', await p.run(`location.hash==='#/trades?showDone=1' && location.search==='?ref=ledger'`))
  check('version.json 检查附独立查询参数绕过固定 URL 缓存', new Set(versionChecks()).size >= 2)
  check('其他标签的成交编辑没有跟着刷新', await editor.run(`document.hidden && ${draftIntact}`))
  await editor.send('Page.bringToFront')
  // Allow more than the quiet period. A blur or a pause in typing must not discard a draft.
  await pause(4500)
  check('回到前台并暂停输入仍保留交易价量', await editor.run(`!document.hidden && ${draftIntact}`))
  await editor.click('[data-action=save-new-trade] + button')
  await editor.until(`${running('b')} && document.querySelector('[data-action=new-trade]')`)
  check('关闭录入弹窗后无需其他操作自动更新，未提交的记录没有写入', await editor.run(`location.hash==='#/trades' && document.querySelectorAll('.trade-item[data-row]').length===1`))
  await money.send('Page.bringToFront')
  await pause(4500)
  check('非弹窗的昨收草稿失焦后也保留', await money.run(`${running('a')} && document.querySelector('${closePrice}')?.value==='7.91' && !document.querySelector('${confirmClose}').disabled`))
  await money.click(confirmClose)
  await money.until(`${running('b')} && document.querySelector('${confirmClose}')?.disabled`)
  check('确认昨收后自动升级并保留已保存价格', await money.run(`document.querySelector('${closePrice}').value==='7.91' && document.querySelector('[data-money-stock="柳工"] [data-money-price-source]').textContent.includes('昨收')`))
  check('空闲的后台标签同样不会被强制刷新', await idle.run(`document.hidden && ${running('a')}`))
  await idle.click('[data-manage-group=help]')
  await idle.until(`!!document.querySelector('[data-testid=manage-guide]')`)
  check('旧页面切入尚未打开过的指南仍可加载，不因更新丢资源', await idle.run(running('a')))
  await idle.send('Page.bringToFront')
  await idle.until(`${running('b')} && document.querySelector('[data-testid=manage-guide]')`)
  check('后台旧页回到前台后也自动启用新版', await idle.run(`location.hash.includes('section=guide')`))
  await p.send('Page.bringToFront')
  await p.run(`location.hash='#/manage?section=updates'`)
  await p.until(`document.querySelector('[data-testid=app-updates]')?.dataset.phase==='current'`)
  check('自动更新后可在版本面板核对成功回执', await p.run(`document.querySelector('[data-testid=update-result]')?.textContent.includes('更新成功')`))
  check('已保存台账与偏好保留', await p.run(`(async()=>{const value=await new Promise(resolve=>{const r=indexedDB.open('grid-trading');r.onsuccess=()=>{const db=r.result;const q=db.transaction('meta').objectStore('meta').get('update-sentinel');q.onsuccess=()=>{db.close();resolve(q.result?.value)}}});return value==='saved-ledger'&&localStorage.getItem('ledger-preference-sentinel')==='keep'})()`))
  check('真实交易记录经过更新仍有原身份和300股库存', await p.run(`(async()=>new Promise(resolve=>{const r=indexedDB.open('grid-trading');r.onsuccess=()=>{const db=r.result;const q=db.transaction('records').objectStore('records').get(42);q.onsuccess=()=>{const row=q.result;db.close();resolve(row?.importKey==='update-preserved-trade'&&row.buyQtyRaw===300&&row.buyPriceCents===500)}}}))()`))
  check('同源其他应用的Service Worker保持注册', await p.run(`navigator.serviceWorker.getRegistration('/unrelated/').then(r=>!!r)`))
  await p.click('[data-action=apply-update]'); await p.until(`document.querySelector('[data-testid=update-result]')?.textContent.includes('刷新完成')`, 55_000)
  check('已经最新时强制刷新也有明确完成回执', await p.run(`document.querySelector('[data-testid=app-updates]').dataset.buildId==='b200000000000002'`))
  // 手动检查期间也能继续使用底部导航。模拟入口文件迟到，用户已跳回明细录入。
  const beforeManual = requests.length
  entryGate = Promise.withResolvers()
  try {
    await p.click('[data-action=apply-update]')
    await p.run(`window.manualPending=true; location.hash='#/trades'`)
    await p.click('[data-action=new-trade]')
    await p.fillAndBlur('.booking-modal input[data-field=qty]', '1800')
  } finally {
    entryGate.resolve()
    entryGate = null
  }
  await pause(3500)
  check('手动刷新下载期间打开新录入，失焦后仍保留草稿', requests.slice(beforeManual).some(url => url.includes('/sw.js?build=') && url.includes('&force=')) &&
    await p.run(`window.manualPending && document.querySelector('.booking-modal input[data-field=qty]')?.value==='1800'`))
  await p.click('[data-action=save-new-trade] + button')
  await p.until(`!window.manualPending && ${running('b')} && document.querySelector('[data-action=new-trade]')`, 55_000)
  check('关闭录入后完成手动刷新，保留新页面且没有写入草稿', await p.run(`location.hash==='#/trades' && document.querySelectorAll('.trade-item[data-row]').length===1`))
  await p.run(`location.hash='#/manage?section=updates'`)
  await p.until(`document.querySelector('[data-testid=update-result]')?.textContent.includes('刷新完成')`)
  manifestOverride = { ...JSON.parse(readFileSync(join(RELEASES, 'b/version.json'), 'utf8')), buildId: 'c300000000000003' }
  await p.run(`sessionStorage.setItem('ezgrid-update:/EzGridApp/',JSON.stringify({from:'a100000000000001',target:'c300000000000003',at:Date.now()}))`)
  await p.send('Page.reload'); await p.until(`document.querySelector('[data-testid=update-result]')?.textContent.includes('仍未切换到目标版本')`)
  check('刷新实际未达到目标版本时明确提示，不假报成功', await p.run(`document.querySelector('[data-testid=update-result]')?.textContent.includes('仍未切换到目标版本')`))
  await p.run(`window.keptAfterMismatch = true; window.dispatchEvent(new Event('online'))`)
  await pause(4500)
  check('回执不符时不会对同一目标反复自动更新，仍可手动重试', await p.run(`window.keptAfterMismatch && ${running('b')} &&
    document.querySelector('[data-testid=latest-version] code')?.textContent==='c3000000' &&
    document.querySelector('[data-testid=update-result]')?.textContent.includes('仍未切换到目标版本') &&
    !document.querySelector('[data-action=apply-update]').disabled`) && !requests.some(url => url.includes('build=c300000000000003')))
  await p.click('[data-action=apply-update]'); await p.until(`document.querySelector('[data-testid=app-updates]')?.dataset.phase==='error'`, 55_000)
  check('版本号先发布但对应资源尚未发布时不假报更新成功', await p.run(`document.querySelector('[data-testid=app-updates]').dataset.buildId==='b200000000000002'&&document.body.innerText.includes('更新未完成')&&!document.querySelector('[data-testid=update-result]')`))
  manifestOverride = null
  versionFailure = true
  await p.click('[data-action=check-version]'); await p.until(`document.querySelector('[data-testid=app-updates]')?.dataset.phase==='error'`)
  check('版本服务失败明确未知，不能用历史缓存冒充最新', await p.run(`document.querySelector('.release-message').textContent.includes('503')&&document.querySelector('.release-message').textContent.includes('无法确认')&&document.body.innerText.includes('上次查到的版本')`))
  await p.send('Network.enable'); await p.send('Network.emulateNetworkConditions', { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 })
  await p.click('[data-action=apply-update]'); await p.until(`document.querySelector('[data-testid=app-updates]')?.dataset.phase==='error'`)
  check('离线强制更新不刷新、不假报成功', await p.run(`document.querySelector('[data-testid=app-updates]').dataset.buildId==='b200000000000002'&&document.body.innerText.includes('更新未完成')`))
  await p.run('window.beforeOfflineReload = true')
  await p.send('Page.reload'); await p.until(`!window.beforeOfflineReload && document.querySelector('[data-testid=app-updates]')?.dataset.phase==='error'`)
  check('离线重开应用仍可用且不会声称最新', await p.run(`document.body.innerText.includes('无法确认')&&document.body.innerText.includes('上次查到的版本')`))
  versionFailure = false
  version = 'a'
  await p.send('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 })
  await p.until(`${running('a')} && document.querySelector('[data-testid=app-updates]')?.dataset.phase==='current'`, 55_000)
  check('恢复联网自动更新，回滚发布也按实际构建号切换', await p.run(`document.querySelector('[data-testid=update-result]')?.textContent.includes('更新成功')`))
  check('自动回滚保留管理页深链并清理临时参数', await p.run(`location.hash==='#/manage?section=updates' && location.search==='?ref=ledger'`))
  await p.send('Emulation.setDeviceMetricsOverride', { width: 320, height: 740, deviceScaleFactor: 1, mobile: true })
  check('320px版本比较与更新按钮无横向溢出', await p.run('document.documentElement.scrollWidth<=innerWidth'))
  const shot = await p.send('Page.captureScreenshot', { format: 'png' }); writeFileSync(join(OUT, 'updates-320.png'), Buffer.from(shot.data, 'base64'))
  // 模拟分批发布。新脚本地址第一次仍返回 A，浏览器缓存了这次注册。
  await p.run(`navigator.serviceWorker.register('/EzGridApp/sw.js?build=${builds.b}', { scope:'/EzGridApp/', updateViaCache:'none' }).then(() => true)`)
  await p.until(`navigator.serviceWorker.getRegistration().then(reg => reg?.waiting?.scriptURL.includes('build=${builds.b}'))`)
  const beforeRetry = requests.length
  version = 'b'
  const launch = await page(BASE + '#/trades')
  await launch.until(running('a'))
  await launch.until(`${running('b')} && document.querySelector('.trade-item[data-row="42"]')`, 55_000)
  check('新地址曾返回旧脚本，资源到齐后自动重新检查并启用', requests.slice(beforeRetry).some(path => path.endsWith(`/sw.js?build=${builds.b}`)))
  check('从离线缓存启动时自动获取新版，完成后仍能查看原交易', await launch.run(`location.hash==='#/trades' && !location.search.includes('_ezupdate')`))
  check('没有运行时异常', problems.length === 0, problems)
  console.log(`\nUPDATES E2E PASS (${passed})`)
} finally {
  sockets.forEach(socket => socket.close())
  server.close()
  await browser.close()
}
