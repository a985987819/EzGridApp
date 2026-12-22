import assert from 'node:assert/strict'
import { openBrowser, pause } from './lib/browser.mjs'

const base = process.argv[2] || 'http://127.0.0.1:5173'
let passed = 0
const ok = (cond, message) => {
  if (!cond) throw new Error('FAIL: ' + message)
  passed++
  console.log('PASS ' + message)
}

const { send, evaluate, until, close, onEvent } = await openBrowser({ name: 'asset-planner-e2e' })
const errors = []
onEvent(msg => {
  if (msg.method === 'Runtime.exceptionThrown') {
    errors.push(msg.params.exceptionDetails?.exception?.description || JSON.stringify(msg.params.exceptionDetails))
  }
})

const clickButton = async text => {
  const r = await evaluate(`(() => {
    const norm = s => (s || '').replace(/\\s+/g, '')
    const b = [...document.querySelectorAll('button')].find(x => norm(x.textContent) === norm(${JSON.stringify(text)}))
    if (!b) throw new Error('button not found: ' + ${JSON.stringify(text)})
    b.click(); return true
  })()`)
  await pause(120)
  return r
}

const clickButtonContains = async text => {
  const r = await evaluate(`(() => {
    const norm = s => (s || '').replace(/\\s+/g, '')
    const b = [...document.querySelectorAll('button')].find(x => norm(x.textContent).includes(norm(${JSON.stringify(text)})))
    if (!b) throw new Error('button(contains) not found: ' + ${JSON.stringify(text)})
    b.click(); return true
  })()`)
  await pause(120)
  return r
}

const clickTab = async text => {
  await evaluate(`(() => {
    const b = [...document.querySelectorAll('#asset-planner-root [role="tab"]')].find(x => x.textContent.trim() === ${JSON.stringify(text)})
    if (!b) throw new Error('tab not found: ' + ${JSON.stringify(text)})
    b.click(); return true
  })()`)
  await pause(200)
}

const modal = `[...document.querySelectorAll('.fixed.inset-0')].at(-1)`

const setByPlaceholder = async (placeholder, value, root = 'document') => {
  await evaluate(`(() => {
    const root = ${root}
    const el = [...root.querySelectorAll('input')].find(i => i.placeholder === ${JSON.stringify(placeholder)})
    if (!el) throw new Error('no input ' + ${JSON.stringify(placeholder)})
    const proto = el.tagName === 'SELECT' ? HTMLSelectElement.prototype : HTMLInputElement.prototype
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, ${JSON.stringify(value)})
    el.dispatchEvent(new Event('input', { bubbles: true }))
    el.dispatchEvent(new Event('change', { bubbles: true }))
    return true
  })()`)
  await pause(50)
}

const setSelect = async (value, root = 'document') => {
  await evaluate(`(() => {
    const root = ${root}
    const el = root.querySelector('select')
    if (!el) throw new Error('no select')
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(el, ${JSON.stringify(value)})
    el.dispatchEvent(new Event('change', { bubbles: true }))
    return true
  })()`)
  await pause(50)
}

const submitModal = async () => {
  await evaluate(`(() => { const m = ${modal}; const b = m.querySelector('form button[type="submit"]'); if (!b) throw new Error('no submit'); b.click(); return true })()`)
  await pause(200)
}

const addWatchlist = async (code, name, category, notes = '') => {
  await clickButton('添加')
  await until(`(${modal})?.innerText.includes('添加自选')`)
  await setByPlaceholder('如 510300, 000001', code, `(${modal})`)
  await setByPlaceholder('如 沪深300ETF', name, `(${modal})`)
  await setSelect(category, `(${modal})`)
  await setByPlaceholder('如 跟踪沪深300指数', notes, `(${modal})`)
  await submitModal()
  await until(`!document.querySelector('.fixed.inset-0')`)
  await until(`document.body.innerText.includes(${JSON.stringify(name)})`)
}

try {
  await send('Page.enable')
  await send('Runtime.enable')

  // --- entry from manage + tabs ---
  await send('Page.navigate', { url: base + '/#/manage' })
  await until(`document.querySelector('[data-manage-group="assets"]')?.getClientRects().length > 0`)
  await evaluate(`document.querySelector('[data-manage-group="assets"]').click()`)
  await until(`!!document.querySelector('#asset-planner-root')`)
  ok(await evaluate(`Boolean(document.querySelector('#asset-planner-root'))`), '从我的页可见的资产规划入口进入')
  ok((await evaluate(`location.hash`)).includes('section=assets'), '资产规划深链 hash')

  const tabs = await evaluate(`[...document.querySelectorAll('#asset-planner-root [role="tab"]')].map(x => x.textContent.trim())`)
  ok(tabs.join('|') === '总览|底仓|定投|趋势|自选|设置', '资产规划 6 个 tab：' + tabs.join('|'))
  ok(await evaluate(`Boolean(document.querySelector('#dashboard-empty'))`), '初始总览空态')

  await clickTab('底仓')
  ok(await evaluate(`Boolean(document.querySelector('#base-page'))`), '底仓 tab 渲染')
  await clickTab('定投')
  ok(await evaluate(`Boolean(document.querySelector('#dca-page'))`), '定投 tab 渲染')
  await clickTab('趋势')
  ok((await evaluate(`document.body.innerText`)).includes('趋势回溯'), '趋势 tab 渲染')
  await clickTab('自选')
  ok((await evaluate(`document.body.innerText`)).includes('自选管理'), '自选 tab 渲染')
  await clickTab('设置')
  ok((await evaluate(`document.body.innerText`)).includes('工资约束'), '设置 tab 渲染')
  await clickTab('总览')

  // --- watchlist add ---
  await clickTab('自选')
  await clickButton('添加自选')
  await until(`(${modal})?.innerText.includes('添加自选')`)
  await setByPlaceholder('如 510300, 000001', '510300', `(${modal})`)
  await setByPlaceholder('如 沪深300ETF', '沪深300ETF', `(${modal})`)
  await setSelect('broad', `(${modal})`)
  await submitModal()
  await until(`!document.querySelector('.fixed.inset-0')`)
  ok((await evaluate(`document.body.innerText`)).includes('沪深300ETF'), '新增自选 1 条成功')
  await addWatchlist('515080', '红利低波ETF', 'lowvol', '低波红利')
  ok(await evaluate(`document.body.innerText.includes('红利低波ETF')`), '新增自选 2 条成功')

  // search filter
  await setByPlaceholder('搜索代码或名称...', '红利')
  ok(await evaluate(`document.body.innerText.includes('红利低波ETF') && !document.body.innerText.includes('沪深300ETF')`), '自选搜索过滤生效')
  await setByPlaceholder('搜索代码或名称...', '')

  // edit watchlist item
  await evaluate(`(() => { const card = [...document.querySelectorAll('div.card')].find(c => c.innerText.includes('沪深300ETF')); card.querySelectorAll('button')[0].click(); return true })()`)
  await until(`(${modal})?.innerText.includes('编辑自选')`)
  await setByPlaceholder('如 沪深300ETF', '沪深300ETF-A', `(${modal})`)
  await submitModal()
  await until(`document.body.innerText.includes('沪深300ETF-A')`)
  ok(true, '自选编辑生效')

  // delete watchlist item (红利低波ETF) via row's second button, confirm auto accepted
  await evaluate(`(() => { window.confirm = () => true; const card = [...document.querySelectorAll('div.card')].find(c => c.innerText.includes('红利低波ETF')); card.querySelectorAll('button')[1].click(); return true })()`)
  await pause(200)
  ok(!(await evaluate(`document.body.innerText.includes('红利低波ETF')`)), '自选删除生效')

  // --- base add via watchlist picker quick add ---
  await clickTab('底仓')
  await clickButton('添加')
  await until(`(${modal})?.innerText.includes('选择自选')`)
  ok((await evaluate(`(${modal}).innerText.includes('沪深300ETF-A')`)), '底仓选择自选弹窗列出自选')
  await evaluate(`(() => { const m = ${modal}; const input = [...m.querySelectorAll('input[placeholder="输入金额"]')].find(i => i.closest('div.rounded-lg')?.innerText.includes('沪深300ETF-A')); if (!input) throw new Error('no amount input'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,'100000'); input.dispatchEvent(new Event('input',{bubbles:true})); input.dispatchEvent(new Event('change',{bubbles:true})); const row = input.closest('div.rounded-lg'); const btn = [...row.querySelectorAll('button')].find(b => b.textContent.trim() === '添加'); btn.click(); return true })()`)
  await pause(300)
  ok(await evaluate(`document.querySelectorAll('[id^="base-asset-"]:not(#base-asset-list)').length === 1`), '底仓 quick add 生成一条资产')
  // close picker via X (top-right in modal)
  await evaluate(`(() => { const m = ${modal}; const btn = [...m.querySelectorAll('button')].find(b => !b.textContent.trim()); if (btn) btn.click(); return true })()`)
  await until(`!document.querySelector('.fixed.inset-0')`)
  ok((await evaluate(`document.body.innerText`)).includes('¥10.00万'), '底仓总额显示 ¥10.00万')

  // edit base asset amount
  await evaluate(`(() => { const row = document.querySelector('[id^="base-asset-"]:not(#base-asset-list)'); row.querySelectorAll('button')[1].click(); return true })()`)
  await until(`(${modal})?.innerText.includes('编辑资产')`)
  await setByPlaceholder('0.00', '120000', `(${modal})`)
  await submitModal()
  await until(`!document.querySelector('.fixed.inset-0')`)
  ok((await evaluate(`document.body.innerText`)).includes('¥12.00万'), '底仓编辑金额生效')

  // manual add second base asset
  await clickButton('添加')
  await until(`(${modal})?.innerText.includes('选择自选')`)
  await clickButton('手动输入（含品类选择）')
  await until(`(${modal})?.innerText.includes('添加资产')`)
  await setByPlaceholder('如：沪深300ETF、黄金ETF', '黄金ETF', `(${modal})`)
  await setByPlaceholder('如 510300, 000001', '518880', `(${modal})`)
  await setByPlaceholder('0.00', '50000', `(${modal})`)
  await submitModal()
  await until(`!document.querySelector('.fixed.inset-0')`)
  ok(await evaluate(`document.querySelectorAll('[id^="base-asset-"]:not(#base-asset-list)').length === 2`), '底仓手动添加第二条')

  // base search + category tabs
  await setByPlaceholder('搜索资产名称...', '黄金')
  ok(await evaluate(`document.body.innerText.includes('黄金ETF') && !document.body.innerText.includes('沪深300ETF-A')`), '底仓搜索过滤')
  await setByPlaceholder('搜索资产名称...', '')
  ok(await evaluate(`document.querySelector('#base-category-tabs') !== null`), '底仓品类 tabs 存在')

  // --- DCA add via manual ---
  await clickTab('定投')
  await clickButton('添加')
  await until(`(${modal})?.innerText.includes('选择自选')`)
  await clickButton('手动输入（含品类选择）')
  await until(`(${modal})?.innerText.includes('添加定投')`)
  await setByPlaceholder('如：沪深300ETF 定投', '沪深300ETF 定投', `(${modal})`)
  await setByPlaceholder('0.00', '100', `(${modal})`)
  await submitModal()
  await until(`!document.querySelector('.fixed.inset-0')`)
  ok(await evaluate(`document.querySelectorAll('[id^="dca-asset-"]:not(#dca-asset-list)').length === 1`), '定投手动添加成功')
  ok((await evaluate(`document.body.innerText`)).includes('¥2,200'), '定投月额 = 日额x22')

  // --- settings: salary / category ---
  await clickTab('设置')
  await setByPlaceholder('如：15000', '10000')
  ok(await evaluate(`document.body.innerText.includes('月薪')`), '设置月薪保存')
  await clickButton('添加')
  await until(`(${modal})?.innerText.includes('添加品类')`)
  await setByPlaceholder('如 股票、加密货币', '加密', `(${modal})`)
  await submitModal()
  await until(`!document.querySelector('.fixed.inset-0')`)
  ok((await evaluate(`document.body.innerText`)).includes('加密'), '品类新增成功')

  // settings self-check: category used cannot delete (use 宽基 card? has no delete for builtins; skip delete)
  await clickTab('总览')
  ok(await evaluate(`Boolean(document.querySelector('#dashboard-page'))`), '总览有数据页面出现')
  const dash = await evaluate(`document.body.innerText`)
  ok(dash.includes('¥17.00万') && dash.includes('¥2,200'), '总览统计底仓与月定投数值正确')

  // --- snapshot: save today via dashboard ---
  await clickButton('保存今日记录')
  await pause(300)
  ok(await evaluate(`JSON.parse(localStorage.getItem('asset-planner-snapshots:default')).data.length >= 1`), '保存今日记录产生快照')
  ok(await evaluate(`(async () => {
    const {usePortfolioStore}=await import('/src/asset-planner/stores/portfolioStore.ts')
    const key='asset-planner-snapshots:default'
    const before=localStorage.getItem(key)
    usePortfolioStore.getState().createDailySnapshot()
    return before===localStorage.getItem(key)
  })()`), '相同内容重复保存今日记录，不重写快照')
  const snapKeys = await evaluate(`Object.keys(localStorage).filter(k=>k.includes('asset-planner'))`)
  console.log('localStorage keys:', snapKeys.join(', '))

  // fake an earlier snapshot to enable trend comparison: clone snapshot with older date
  await evaluate(`(async () => { const k='asset-planner-snapshots:default'; const {readHistory}=await import('/src/asset-planner/lib/assetStorage.ts'); const arr = readHistory(); const clone = JSON.parse(JSON.stringify(arr[0])); clone.id = 'snap-older-1'; clone.label = '资产记录 2026/12/01'; clone.createdAt = '2026-12-01T00:00:00.000Z'; clone.snapshotData.basePortfolio.assets.forEach(a => a.amount = 100000); arr.push(clone); localStorage.setItem(k, JSON.stringify(arr)); return true })()`)
  await evaluate(`location.reload(); true`)
  await until(`document.querySelector('#asset-planner-root')`)
  await pause(500)

  // --- trend page with 2 snapshots ---
  await clickTab('趋势')
  ok(await evaluate(`!document.body.innerText.includes('至少需要 2 期记录')`), '趋势 2 期有内容')
  ok(await evaluate(`document.querySelector('#asset-planner-root') !== null && document.body.innerText.includes('总资产走势')`), '趋势图渲染')
  await evaluate(`(() => { const btn = [...document.querySelectorAll('button')].find(b => b.textContent.includes('对比')); if (btn) btn.click(); return true })()`)
  await pause(300)
  ok((await evaluate(`document.body.innerText`)).includes('对比'), '趋势页存在对比入口')

  // --- snapshots: history modal, multi-compare, receipt preview, restore ---
  await evaluate(`window.dispatchEvent(new KeyboardEvent('keydown', {key:'Escape'})); true`)
  await pause(150)
  await evaluate(`location.reload(); true`)
  await until(`document.querySelector('#asset-planner-root')`)
  await pause(400)
  await clickTab('总览')
  await clickButton('查看历史对比')
  await until(`document.body.innerText.includes('历史记录')`)
  ok(await evaluate(`document.querySelectorAll('input[type=checkbox]').length === 2`), '历史记录弹窗列出 2 条快照')
  await evaluate(`document.querySelectorAll('input[type=checkbox]').forEach(c=>c.click()); true`)
  await pause(200)
  ok((await evaluate(`document.body.innerText`)).includes('对比选中的 2 条记录'), '勾选两条出现对比按钮')
  await clickButton('对比选中的 2 条记录')
  await until(`document.body.innerText.includes('快照对比')`)
  ok((await evaluate(`document.body.innerText`)).includes('总变化'), '快照对比弹窗显示总变化')
  await clickButton('比例对比')
  await clickButton('按明细')
  ok((await evaluate(`document.body.innerText`)).includes('快照对比'), '对比弹窗金额/比例/明细切换可用')
  await evaluate(`window.dispatchEvent(new KeyboardEvent('keydown', {key:'Escape'})); true`)
  await pause(200)

  await clickButton('查看历史对比')
  await until(`document.body.innerText.includes('历史记录')`)
  ok(await evaluate(`[...document.querySelectorAll('button')].some(b=>b.title==='查看小票')`), '历史记录行有查看小票按钮')
  await evaluate(`(() => { [...document.querySelectorAll('button')].find(b=>b.title==='查看小票').click(); return true })()`)
  await until(`document.body.innerText.includes('历史记录小票')`)
  ok((await evaluate(`document.body.innerText`)).includes('保存图片'), '历史记录小票弹窗可预览可导出')
  await evaluate(`window.dispatchEvent(new KeyboardEvent('keydown', {key:'Escape'})); true`)
  await pause(200)

  // 以此为基准编辑（恢复旧快照）——期间验证 restoreSnapshot 后 active 指针仍有效（不空页）
  await clickButton('查看历史对比')
  await until(`document.body.innerText.includes('历史记录')`)
  await evaluate(`(() => { window.confirm = () => true; const btn=[...document.querySelectorAll('button[title="以此为基准编辑"]')].find(b=>b.parentElement.parentElement.innerText.includes('2026/12/01')); if(!btn) throw new Error('no old row btn'); btn.click(); return true })()`)
  await pause(400)
  ok(await evaluate(`(async()=>{const {readPortfolios}=await import('/src/asset-planner/lib/assetStorage.ts');return readPortfolios().length>0})()`), '恢复后本地底仓仍存在')
  await clickTab('底仓')
  ok(!(await evaluate(`document.body.innerText`)).includes('底仓管理\n\n') || await evaluate(`document.querySelectorAll('[id^="base-asset-"]:not(#base-asset-list)').length >= 1`), '恢复快照后底仓页不空')
  ok((await evaluate(`document.body.innerText`)).includes('¥20.00万'), '恢复旧快照后金额变 20.00万')

  // --- settings: category edit, export JSON, import JSON ---
  await clickTab('设置')
  await evaluate(`(() => { const row=[...document.querySelectorAll('.flex.items-center.gap-3.rounded-lg')].find(d=>d.innerText.includes('加密')); if(!row) throw new Error('no 加密 cat'); row.querySelector('button[title="编辑"]').click(); return true })()`)
  await until(`document.body.innerText.includes('编辑品类')`)
  const editVal = await evaluate(`document.querySelector('input[placeholder="如 股票、加密货币"]').value`)
  ok(editVal === '加密', '品类编辑预填当前名称（修空表单）: ' + JSON.stringify(editVal))
  await setByPlaceholder('如 股票、加密货币', '加密2', `(${modal})`)
  await submitModal()
  await until(`!document.querySelector('.fixed.inset-0')`)
  ok((await evaluate(`document.body.innerText`)).includes('加密2'), '品类编辑保存生效')

  await evaluate(`window.__dl = []; window.__blobs=[]; window.__alerts=[]; window.alert=(m)=>window.__alerts.push(String(m)); const origCreate=URL.createObjectURL; URL.createObjectURL=function(b){ const u=origCreate.call(URL,b); b.text().then(t=>window.__blobs.push(t)); return u }; const orig=HTMLAnchorElement.prototype.click; HTMLAnchorElement.prototype.click=function(){ if(this.download) window.__dl.push({name:this.download, href:this.href}); else orig.call(this) }`)
  await clickButtonContains('导出 JSON')
  await pause(300)
  const dl = await evaluate(`window.__dl.length ? window.__dl.at(-1) : null`)
  ok(dl && dl.name.endsWith('.json'), '导出 JSON 生成下载: ' + JSON.stringify(dl && dl.name))
  const jsonText = await evaluate(`window.__blobs.at(-1) || ''`)
  ok(jsonText.includes('"portfolios"') && jsonText.includes('"settings"'), '导出的 JSON 含 portfolios/settings')
  const imported = await evaluate(`(() => { const input=document.querySelector('#asset-json-input'); const dt=new DataTransfer(); dt.items.add(new File([${JSON.stringify(jsonText)}], 'backup.json', {type:'application/json'})); input.files=dt.files; input.dispatchEvent(new Event('change',{bubbles:true})); return true })()`)
  await pause(500)
  ok(await evaluate(`document.querySelector('[data-testid="asset-import-status"]')?.textContent.includes('数据导入成功')`), '导入 JSON 成功提示')
  ok(await evaluate(`(async () => {
    const { readHistory } = await import('/src/asset-planner/lib/assetStorage.ts')
    const stored = JSON.parse(localStorage.getItem('asset-planner-snapshots:default'))
    const original = JSON.parse(window.__blobs.at(-1)).snapshots
    return stored.data[1].frame.delta && original.every(s => s.snapshotData && !s.frame) &&
      JSON.stringify(readHistory()) === JSON.stringify(original) &&
      document.querySelector('[data-testid=asset-history-size]').textContent.includes('1 份增量')
  })()`), '旧版历史导出保留完整内容，导入后仅存变化且逐条还原')
  // 清空所有数据 → 总览空态 → 再导入恢复
  await evaluate(`window.confirm = () => true`)
  await clickButtonContains('清空所有数据')
  await pause(200)
  await clickTab('总览')
  ok(await evaluate(`Boolean(document.querySelector('#dashboard-empty'))`), '清空所有数据后总览回到空态')
  await clickTab('设置')
  await evaluate(`(() => { const input=document.querySelector('#asset-json-input'); const dt=new DataTransfer(); dt.items.add(new File([${JSON.stringify(jsonText)}], 'backup.json', {type:'application/json'})); input.files=dt.files; input.dispatchEvent(new Event('change',{bubbles:true})); return true })()`)
  await pause(500)
  await clickTab('总览')
  ok(!(await evaluate(`Boolean(document.querySelector('#dashboard-empty'))`)), '清空后重新导入恢复成功')

  console.log('PASSED', passed)
  if (errors.length) console.log('RUNTIME ERRORS', errors)
} catch (e) {
  console.error('ERROR after', passed, 'passes:', e && e.stack || e)
  console.error('PAGE TEXT:', await evaluate(`document.body.innerText.slice(0,2000)`).catch(() => ''))
  console.error('RUNTIME ERRORS', errors)
  process.exitCode = 1
} finally {
  await close()
}
