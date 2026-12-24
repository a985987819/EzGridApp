import assert from 'node:assert/strict'
import { openBrowser, pause } from './lib/browser.mjs'
import { gridSyncSite } from './lib/gridSyncSite.mjs'

const site = await gridSyncSite()
const clients = []
async function device(width) {
  const b = await openBrowser({ name:'grid-sync', timeout:30_000 })
  clients.push(b)
  const { send, evaluate, until } = b
  await send('Page.enable')
  await send('Runtime.enable')
  await send('Network.enable')
  await send('Network.setBlockedURLs', {urls:['https://*']})
  await send('Emulation.setDeviceMetricsOverride',{width,height:850,deviceScaleFactor:1,mobile:width<500})
  await send('Page.addScriptToEvaluateOnNewDocument', {source:`
    window.confirm=()=>true
    window.findButton = name=>Array.from(document.querySelectorAll('.sync-page button')).find(b=>b.innerText.trim()===name && !b.disabled)
    window.hasText = text=>document.querySelector('.sync-page')?.innerText.includes(text)
    window.store = async()=> (await import('/src/store/db.ts')).db
    window.replica = async()=>await import('/src/store/sync/replica.ts')
  `})
  await send('Page.navigate', {url:site.url+'/#/manage?section=sync'})
  const wait = async (expr, ms=15000) => {
    try { await until(expr,ms) } catch (error) {
      console.error('浏览器内容', (await evaluate('document.body.innerText')).slice(0,1000))
      throw error
    }
  }
  const text = label => wait(`window.hasText?.(${JSON.stringify(label)})`)
  async function click(name) {
    const btn = `window.findButton?.(${JSON.stringify(name)})`
    await wait(btn)
    await evaluate(`${btn}.click()`)
  }
  async function pair(name) {
    await text('本机台账 · 未启用同步')
    await wait("document.querySelectorAll('.sync-page input').length===2")
    await evaluate(`(()=>{
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
      const inputs=document.querySelectorAll('.sync-page input')
      ;[${JSON.stringify(name)}, '001234567'].forEach((v,i)=>{set.call(inputs[i],v);inputs[i].dispatchEvent(new Event('input',{bubbles:true}))})
    })()`)
  }
  await text('未启用同步')
  const exec = body => evaluate(`(async()=>{const db=await store(); const sync=await replica(); ${body}})()`)
  const add = (price, row=100000) => exec(`
    const {buildManualRecord}=await import('/src/domain/manual.ts')
    const {record,errors}=buildManualRecord({stockName:'柳工',kind:'buy',date:'2026-12-22',qty:'100',price:'${price}'}, ${row})
    if(errors.length)throw new Error(errors.join(','))
    return db.records.add(record)
  `)
  const count = () => exec('return db.records.count()')
  const view = () => exec('return sync.localView()')
  return { ...b, wait, text, click, pair, exec, add, count, view }
}

try {
  const a = await device(1280)
  assert.equal(site.requests.length,0)
  await a.add('8.03')
  await a.pair('电脑')
  await a.evaluate("document.querySelector('.sync-page summary').click()")
  await a.click('获取本机编号')
  await a.wait("document.querySelector('[data-testid=sync-device-id]')")
  const owner=await a.evaluate("document.querySelector('[data-testid=sync-device-id]').innerText")
  await site.permit(owner)
  await a.click('创建同步账本')
  await a.text('待首次核对')
  await a.click('检查差异')
  site.controls.loseNextReceipt = true
  await a.click('首次上传台账')
  await a.text('上次提交尚未确认')
  await a.click('检查差异')
  await a.text('两端数据一致')
  assert.equal((await a.view()).state.base.revision,1)
  console.log('PASS 本机模式零云请求、手动建账、断回执重试仅一版')

  const b = await device(360)
  await b.pair('手机')
  await b.click('加入账本')
  await b.text('申请 10 分钟内有效')
  assert.equal(await b.count(),0)
  await a.click('刷新设备与申请')
  await a.click('批准')
  await a.text('设备权限已更新')
  await b.click('加入账本')
  await b.text('待首次核对')
  await b.click('检查差异')
  await b.click('采用云端版本')
  await b.text('共同版本 V1')
  assert.equal(await b.count(),1)
  assert.equal(await b.evaluate('document.documentElement.scrollWidth<=innerWidth'),true)
  console.log('PASS 电脑审批手机、首次下载、360px 宽度可读')

  const outdated=await b.exec('window.review=await sync.inspect();return window.review.cloud.revision')
  assert.equal(outdated,1)
  await b.add('8.50',100001)
  assert.match(await b.exec('try{await sync.download(window.review)}catch(e){return e.message}'),/发生变化/)
  assert.equal(await b.count(),2)
  await b.click('检查差异')
  await b.click('采用本机整份数据')
  await b.text('共同版本 V2')
  await a.click('检查差异')
  await a.click('采用云端版本')
  await a.text('共同版本 V2')
  assert.equal((await a.exec('return sync.checkpoint()')).records.length,1)
  console.log('PASS 核对中本机写入不会被下载覆盖、反向同步、替换前备份')

  await a.click('检查差异')
  await a.text('两端数据一致')
  await a.evaluate(`Array.from(document.querySelectorAll('.sync-page summary')).find(e=>e.innerText.includes('查看和恢复')).click()`)
  await a.click('读取历史版本')
  await a.wait("document.querySelector('.sync-page select')?.options.length===3")
  await a.evaluate(`(()=>{const s=document.querySelector('.sync-page select');s.value='1';s.dispatchEvent(new Event('change',{bubbles:true}))})()`)
  await a.text('历史 V1')
  await a.text('删除 1')
  assert.equal(await a.count(),2)
  await a.click('恢复为新版本')
  await a.text('共同版本 V3')
  assert.equal(await a.count(),1)
  assert.equal((await a.exec('return sync.checkpoint()')).records.length,2)
  assert.equal((await a.exec(`const {remote}=await import('/src/store/sync/cloud.ts');return (await remote((await sync.localView()).state.binding).read(2)).document.snapshot.records.length`)),2)
  console.log('PASS 历史预览只读，V1 恢复为 V3，V2 完整可读')

  await b.exec('await db.records.update(100001,{buyPriceCents:806})')
  await b.click('检查差异')
  await b.text('两端都已修改')
  await b.text('修改 1')
  await b.text('删除 1')
  assert.equal((await b.view()).snapshot.records[1].buyPriceCents,806)
  assert.equal((await a.view()).snapshot.records.length,1)
  console.log('PASS 同一笔删除和修改并发时保留两个版本')

  await a.click('刷新设备与申请')
  await a.click('撤销授权')
  await a.text('设备权限已更新')
  await b.click('检查差异')
  await b.text('授权已撤销')
  await b.click('切回原本机台账')
  await b.text('未启用同步')
  assert.equal(await b.count(),0)
  await a.click('切回原本机台账')
  await a.text('未启用同步')
  assert.equal(await a.count(),1)
  await pause(100)
  console.log('PASS 撤销后无法读取、原本机台账分别保持原样')
} finally {
  await Promise.all(clients.map(b=>b.close()))
  await site.close()
}
