import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { openBrowser } from './lib/browser.mjs'

const base = (process.argv[2] ?? 'http://127.0.0.1:5173').replace(/\/+$/, '')
const session = await openBrowser({ name: 'grid-scroll-stability' })
const { send, evaluate, until } = session
const selector = value => `document.querySelector(${JSON.stringify(value)})`
const click = async value => {
  await until(selector(value))
  await evaluate(`${selector(value)}.click()`)
}
const settled = '!document.documentElement.dataset.transition'
const fixture = resolve('tests/fixtures/26年网格记录.xlsx')

try {
  await send('Page.enable')
  await send('DOM.enable')
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true })
  await send('Page.navigate', { url: `${base}/#/manage?section=import` })
  await until(selector('input[type=file]'))
  const { root } = await send('DOM.getDocument', { depth: 0 })
  const { nodeId } = await send('DOM.querySelector', { nodeId: root.nodeId, selector: 'input[type=file]' })
  await send('DOM.setFileInputFiles', { nodeId, files: [fixture] })
  const importButton = `[...document.querySelectorAll('button')].find(b => b.textContent.includes('写入本地') && !b.disabled)`
  await until(importButton)
  await evaluate(`${importButton}.click()`)
  await until(`document.body.innerText.includes('新增 62') || document.body.innerText.includes('已写入')`)

  for (const skin of ['animal', 'antd']) {
    if (skin === 'antd') {
      await evaluate(`location.hash = '#/manage?section=settings'`)
      await click('[data-testid="skin-antd"]')
      await until(`document.documentElement.dataset.uiSkin === 'antd' && ${selector('.ant-btn')}`)
    }
    await click('[data-nav="trades"]')
    await until(`${settled} && document.querySelectorAll('.trade-item').length > 20`)
    await evaluate(`window.scrollTo(0, 1550)`)
    await until(`scrollY > 1000 && ${selector('[data-sticky=trades]')}.dataset.compact === 'true'`)
    await evaluate(`new Promise(resolve => setTimeout(resolve, 320))`)
    const before = await evaluate(`(() => {
      const row = [...document.querySelectorAll('.trade-item')].find(row => {
        const top = row.getBoundingClientRect().top;
        return top >= 48 && top < 260;
      });
      window.anchorRow = row;
      return { y: scrollY, top: row.getBoundingClientRect().top };
    })()`)
    await evaluate('window.anchorRow.click()')
    await until(selector('.trades-edit-drawer [aria-label="关闭"]'))
    await evaluate(`new Promise(resolve => setTimeout(resolve, 420))`)
    const open = await evaluate(`({ y: scrollY, top: anchorRow.getBoundingClientRect().top,
      rootTransform: getComputedStyle(document.getElementById('root')).transform,
      rootOverflow: getComputedStyle(document.getElementById('root')).overflowY,
      rowOpacity: Number(getComputedStyle(anchorRow).opacity) })`)
    assert(Math.abs(open.top - before.top) <= 2 && open.rootTransform === 'none' && open.rootOverflow !== 'hidden' && open.rowOpacity > 0, `${skin} 列表被移动或裁切 ${JSON.stringify({ before, open })}`)
    await send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: 20, y: 45, deltaX: 0, deltaY: 300 })
    await evaluate(`new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))`)
    assert(await evaluate(`Math.abs(scrollY - ${before.y}) <= 2`), `${skin} 遮罩滚动应被拦住`)
    await click('.trades-edit-drawer [aria-label="关闭"]')
    await until(`Math.abs(scrollY - ${before.y}) <= 2`)
    assert(await evaluate(`Math.abs(anchorRow.getBoundingClientRect().top - ${before.top}) <= 2`), `${skin} 关闭后明细行位置`)
    console.log(`PASS ${skin} 抽屉开关保持原背景及滚动位置`)
  }

  await click('[data-nav="orders"]')
  await until(`${settled} && ${selector('.pending-sell.clickable')}`)
  const assertPanelAligned = async trigger => {
    const bounds = await evaluate(`(() => {
      const a = ${selector(trigger)}.getBoundingClientRect();
      const panel = document.querySelector('.app-select-panel');
      const b = panel.getBoundingClientRect();
      return { gap: panel.classList.contains('up') ? a.top - b.bottom : b.top - a.bottom,
        left: b.left, right: b.right, triggerLeft: a.left, width: innerWidth };
    })()`)
    assert(Math.abs(bounds.gap - 6) <= 2 && Math.abs(bounds.left - bounds.triggerLeft) <= 2 && bounds.right <= bounds.width - 7, JSON.stringify(bounds))
  }
  const expanded = '[aria-label="选择股票"]'
  const compact = '[data-testid="orders-compact"]'
  await click(expanded)
  await until(selector('.app-select-option'))
  await evaluate(`new Promise(resolve => setTimeout(resolve, 320))`)
  await assertPanelAligned(expanded)
  await click(expanded)
  await evaluate('window.scrollTo(0, 900)')
  await until(`${selector('[data-sticky=orders]')}.dataset.compact === 'true'`)
  await click(compact)
  await until(selector('.app-select-option'))
  const compactY = await evaluate('scrollY')
  await evaluate(`${selector(compact)}.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true, cancelable: true }))`)
  assert(await evaluate(`scrollY === ${compactY}`), '键盘选项滚动应留在下拉列表内')
  await evaluate(`new Promise(resolve => setTimeout(resolve, 320))`)
  await assertPanelAligned(compact)
  await send('Emulation.setDeviceMetricsOverride', { width: 320, height: 650, deviceScaleFactor: 1, mobile: true })
  await evaluate(`new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))`)
  await assertPanelAligned(compact)
  await click(compact)
  console.log('PASS 挂单下拉跟随完整设置、吸顶摘要和视口缩放')

  const reference = '.pending-sell.clickable .order-details'
  const widths = await evaluate(`(async () => {
    const details = ${selector(reference)}
    const member = details.querySelector('div')
    const full = details.clientWidth
    const sizes = []
    for (const open of [true, false]) {
      details.querySelector('summary').click()
      do {
        if (details.open) sizes.push(member.clientWidth)
        await new Promise(requestAnimationFrame)
      } while (details.hasAttribute('data-opening'))
      if (details.open !== open) throw Error('挂单展开状态异常')
    }
    return { full, sizes }
  })()`)
  assert(widths.sizes.length && widths.sizes.every(width => width === widths.full), JSON.stringify(widths))
  console.log('PASS 320px 展开和收起挂单时，股数所在行始终占满整行')
  await click(`${reference} > summary`)
  await until(`${selector(reference)}.open && !${selector(reference)}.hasAttribute('data-opening')`)
  const jump = async () => {
    const y = await evaluate(`(() => {
      const rows = [...document.querySelectorAll('.pending-sell.clickable')];
      const row = rows[Math.floor(rows.length * .65)];
      row.scrollIntoView({ block: 'center' });
      return scrollY;
    })()`)
    assert(y > 300, `挂单滚动位置不足 ${y}`)
    await evaluate(`(() => {
      const rows = [...document.querySelectorAll('.pending-sell.clickable')];
      rows[Math.floor(rows.length * .65)].querySelector('.left').click();
    })()`)
    await until(`${settled} && location.hash.startsWith('#/trades?') && ${selector('.trade-item')} && scrollY === 0`)
    return y
  }
  let y = await jump()
  await evaluate('history.back()')
  await until(`${settled} && ${selector(reference)}?.open && Math.abs(scrollY - ${y}) <= 2`)
  await evaluate('history.forward()')
  await until(`${settled} && location.hash.startsWith('#/trades?') && ${selector('.trade-item')}`)
  await evaluate('history.back()')
  await until(`${settled} && ${selector(reference)}?.open && Math.abs(scrollY - ${y}) <= 2`)
  y = await jump()
  await click('[data-nav="orders"]')
  await until(`${settled} && ${selector(reference)}?.open && Math.abs(scrollY - ${y}) <= 2`)
  console.log('PASS 挂单跳明细从页首进入，浏览器返回及底部挂单均恢复原滚动位置')
} finally {
  await session.close()
}
