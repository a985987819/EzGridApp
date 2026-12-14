/**
 * 界面风格切换 E2E（V9.103）：默认动森风格 → 设置里切 antd 风格 → 刷新仍保持 → 切回动森。
 *   node e2e/skin.mjs http://127.0.0.1:5183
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
  session = await openBrowser({ name: 'grid-skin', timeout: 60_000 })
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

  await send('Page.navigate', { url: BASE + '/' })
  await sleep(2500)
  await until(`document.body.innerText.includes('概览')`)

  check('默认是动森风格（data-ui-skin=animal）', await evaluate(`document.documentElement.dataset.uiSkin === 'animal'`))
  check('默认没有 antd 组件', await evaluate(`document.querySelectorAll('.ant-btn').length === 0`))

  await evaluate(`document.querySelector('button[data-nav="manage"]').click()`)
  await sleep(800)
  await evaluate(`document.querySelector('[data-manage-entry="backup"]').click()`)
  await sleep(800)
  check('设置里有界面风格选项', await evaluate(`Boolean(document.querySelector('[data-testid="skin-animal"]')) && Boolean(document.querySelector('[data-testid="skin-antd"]'))`))
  check('当前选中动森风格', await evaluate(`document.querySelector('[data-testid="skin-animal"]').getAttribute('aria-checked') === 'true'`))

  await evaluate(`document.querySelector('[data-testid="skin-antd"]').click()`)
  check('切到 antd 风格', await until(`document.documentElement.dataset.uiSkin === 'antd'`, 20000))
  await sleep(800)
  check('页面出现 antd 按钮', await evaluate(`document.querySelectorAll('.ant-btn').length > 0`))
  check('页面出现 antd 卡片', await evaluate(`document.querySelectorAll('.ant-card').length > 0`))
  check('antd 风格选中态', await evaluate(`document.querySelector('[data-testid="skin-antd"]').getAttribute('aria-checked') === 'true'`))
  check('开关用 antd Switch', await evaluate(`document.querySelectorAll('.ant-switch').length > 0`))

  await send('Page.navigate', { url: BASE + '/' })
  await sleep(2500)
  await until(`document.body.innerText.includes('概览')`)
  check('刷新后仍是 antd 风格', await evaluate(`document.documentElement.dataset.uiSkin === 'antd'`))
  check('刷新后 antd 组件仍在', await evaluate(`document.querySelectorAll('.ant-btn').length > 0`))

  await evaluate(`document.querySelector('button[data-nav="stats"]').click()`)
  await sleep(800)
  check('统计页 antd 日历渲染', await evaluate(`document.querySelectorAll('.ant-picker-calendar').length > 0`))

  await evaluate(`document.querySelector('button[data-nav="trades"]').click()`)
  await sleep(800)
  const opened = await evaluate(`(() => { const b = [...document.querySelectorAll('button')].find(x => x.textContent.trim() === '新增一笔'); if (!b) return false; b.click(); return true })()`)
  await sleep(800)
  check('明细新增弹窗用 antd Modal', opened && await evaluate(`Boolean(document.querySelector('.ant-modal'))`))
  await evaluate(`document.querySelector('.ant-modal-close')?.click()`)
  await sleep(500)

  await evaluate(`document.querySelector('button[data-nav="manage"]').click()`)
  await sleep(800)
  await evaluate(`document.querySelector('[data-manage-entry="backup"]').click()`)
  await sleep(800)
  await evaluate(`document.querySelector('[data-testid="skin-animal"]').click()`)
  check('切回动森风格', await until(`document.documentElement.dataset.uiSkin === 'animal'`, 20000))
  await sleep(500)
  check('切回后没有 antd 组件', await evaluate(`document.querySelectorAll('.ant-btn').length === 0`))

  check('无未捕获异常 / console.error', problems.length === 0, problems.slice(0, 5).join(' | '))
  await session.close()
  console.log(ok ? '\nE2E PASS' : '\nE2E FAIL')
  process.exit(ok ? 0 : 1)
} catch (e) {
  console.error(e)
  try { await session?.close() } catch {}
  process.exit(1)
}
