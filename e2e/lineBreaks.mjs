/**
 * V9.122 换行回归：空间足够的结构应同一行，不够才自然折行（不出现强制换行）。
 *
 *   node e2e/lineBreaks.mjs http://127.0.0.1:5173
 */
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { openBrowser, pause } from './lib/browser.mjs'

const BASE = (process.argv[2] ?? 'http://127.0.0.1:5173').replace(/\/+$/, '')
let passed = 0
const check = (label, cond, detail) => {
  assert(cond, `${label}${detail ? ': ' + JSON.stringify(detail) : ''}`)
  passed++
  console.log('  PASS ' + label)
}

const session = await openBrowser({ name: 'grid-line-breaks', timeout: 60_000 })
try {
  const { send, evaluate, until } = session
  await send('Runtime.enable'); await send('Page.enable'); await send('DOM.enable')
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true })
  await send('Page.navigate', { url: BASE + '/' })
  await until(`document.readyState === 'complete' && document.body.innerText.length > 20`)
  await evaluate(`document.querySelector('button[data-nav="manage"]').click()`)
  await until(`!!document.querySelector('[data-manage-group="data"]')`)
  await evaluate(`document.querySelector('[data-manage-group="data"]').click()`)
  await until(`!!document.querySelector('#import-file-input')`)
  const { root } = await send('DOM.getDocument', { depth: 0 })
  const { nodeId } = await send('DOM.querySelector', { nodeId: root.nodeId, selector: 'input[type=file]' })
  await send('DOM.setFileInputFiles', { nodeId, files: [join(process.cwd(), 'tests', 'fixtures', '26年网格记录.xlsx')] })
  await pause(3000)
  await evaluate(`[...document.querySelectorAll('button')].find(x=>x.textContent.includes('写入本地'))?.click()`); await pause(2500)
  await evaluate(`location.hash = '#/trades'`); await pause(900)
  // 最长的成交路径在已完成行里，展开后覆盖原有的长短两类样例。
  const toggleVisible = `(() => {
    const button = document.querySelector('[data-action="hide-done"][aria-pressed="true"]')
    const rect = button?.getBoundingClientRect()
    return rect && rect.left >= 0 && rect.right <= innerWidth && rect.width > 0
  })()`
  check('390px 默认收起已完成，开关无需横滑即可看到', await evaluate(toggleVisible))
  await evaluate(`document.querySelector('[data-action="hide-done"]').click()`)
  await until(`document.querySelectorAll('.trade-item').length === 62 && !!document.querySelector('.trade-item [data-testid="trade-done"]')`)
  const paths = JSON.parse(await evaluate(`JSON.stringify([...document.querySelectorAll('.trade-item')].slice(0,30).map(el=>{const p=el.querySelector('.path'); if(!p) return null; const f=p.querySelector('.path-fact'), t=p.querySelector('.path-target'); const r=p.getBoundingClientRect(); return {text:p.innerText, h:Math.round(r.height), w:Math.round(r.width), same: f&&t ? Math.abs(f.getBoundingClientRect().top-t.getBoundingClientRect().top) < 4 : null, flex:getComputedStyle(p).flexDirection}}))`))
  const withPath = paths.filter(Boolean)
  const oneLine = withPath.filter(x => x.h <= 24)
  check('390px 明细卡：多数事实/目标行空间足够时同一行（path 高度一行）', oneLine.length >= withPath.length - 2 && oneLine.some(x => x.same === true && x.text.includes('买入') && x.text.includes('→ 计划卖')), { total: withPath.length, oneLine: oneLine.length, sample: oneLine.find(x => x.same === true) })
  check('390px 明细卡：路径容器是自然折行（flex row + wrap），不是列向强制分行', withPath.every(x => x.flex === 'row') && withPath.some(x => x.h > 24), { flex: [...new Set(withPath.map(x => x.flex))], tall: withPath.filter(x => x.h > 24).map(x => x.h) })
  check('390px 明细页无横向溢出', await evaluate(`document.documentElement.scrollWidth === document.documentElement.clientWidth`) === true)
  await evaluate(`location.hash = '#/orders'`); await pause(900)
  const heads = JSON.parse(await evaluate(`JSON.stringify([...document.querySelectorAll('.sec-head')].map(h=>{const s=h.querySelector('strong'), sub=h.querySelector('.sec-sub'); if(!s||!sub) return null; return {text:h.innerText, gap:Math.round(sub.getBoundingClientRect().top-s.getBoundingClientRect().top)}}))`)).filter(Boolean)
  check('390px 挂单页区块：副标题与标题同一行（不再 flex-basis:100% 强换）', heads.length >= 1 && heads.every(x => Math.abs(x.gap) < 8), heads)
  await evaluate(`location.hash = '#/trades'`); await pause(700)
  await evaluate(`document.querySelector('.trade-item')?.click()`); await pause(800)
  const dg = JSON.parse(await evaluate(`(()=>{const g=document.querySelector('[data-testid=trade-data-group]');if(!g)return 'null';const rg=document.createRange();rg.selectNodeContents(g);const tops=[...rg.getClientRects()].map(r=>Math.round(r.top));return JSON.stringify({text:g.innerText,spread:Math.max(...tops)-Math.min(...tops),h:Math.round(g.getBoundingClientRect().height)})})()`))
  check('390px 抽屉成交数据：四段（买/卖/盈利/日期）同一行，不再被拆成四行', dg && dg.text.includes('累计盈利') && dg.text.includes('｜') && dg.h <= 30 && dg.spread <= 8, dg)
  await evaluate(`document.querySelector('[aria-label="关闭"]')?.click()`); await pause(300)
  await send('Emulation.setDeviceMetricsOverride', { width: 320, height: 844, deviceScaleFactor: 2, mobile: true })
  await evaluate(`location.reload()`); await pause(1200)
  await evaluate(`location.hash = '#/orders'`); await pause(800)
  check('320px 挂单页无横向溢出（副标题空间不足时自然折行）', await evaluate(`document.documentElement.scrollWidth === document.documentElement.clientWidth`) === true)
  await evaluate(`location.hash = '#/trades'`); await pause(800)
  check('320px 默认收起已完成，开关无需横滑即可看到', await evaluate(toggleVisible))
  await evaluate(`document.querySelector('[data-action="hide-done"]').click()`)
  await until(`document.querySelectorAll('.trade-item').length === 62`)
  check('320px 所有完成行的 ✅ 与盈亏都能完整显示', await evaluate(`(() => {
    const marks = [...document.querySelectorAll('.trade-item [data-testid="trade-done"]')]
    return marks.length === 29 && marks.every(el => {
      const mark = el.getBoundingClientRect()
      const profit = el.nextElementSibling.getBoundingClientRect()
      const name = el.closest('.head').querySelector('.name').getBoundingClientRect()
      return mark.width > 0 && mark.right <= profit.left && profit.right <= innerWidth &&
        Math.abs(name.top - profit.top) < 4 && Math.abs(mark.top + mark.height / 2 - profit.top - profit.height / 2) < 2
    })
  })()`))
  const narrow = JSON.parse(await evaluate(`JSON.stringify({overflow:document.documentElement.scrollWidth===document.documentElement.clientWidth,paths:[...document.querySelectorAll('.trade-item')].slice(0,12).map(el=>Math.round(el.querySelector('.path').getBoundingClientRect().height))})`))
  check('320px 明细页无横向溢出；放不下的 path 自然折两行', narrow.overflow === true && narrow.paths.some(h => h > 24) && Math.max(...narrow.paths) <= 48, narrow)
  console.log('LINE BREAKS E2E PASS (' + passed + ')')
} finally {
  await session.close()
}
