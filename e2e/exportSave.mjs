/**
 * PWA 文件往返：主屏独立模式下验证原生文件控件、读取兜底和系统分享面板。
 * 模拟 iPhone UA + navigator.standalone=true + navigator.share 桩，验证保存通道选择。
 *
 *   node e2e/exportSave.mjs http://127.0.0.1:5173
 */
import assert from 'node:assert/strict'
import { openBrowser } from './lib/browser.mjs'

const BASE = (process.argv[2] ?? 'http://127.0.0.1:5173').replace(/\/+$/, '')
let passed = 0
const check = (label, cond, detail) => {
  assert(cond, `${label}${detail ? ': ' + JSON.stringify(detail) : ''}`)
  passed++
  console.log('  PASS ' + label)
}

const session = await openBrowser({ name: 'grid-export-save', timeout: 60_000 })
try {
  const { send, evaluate, until } = session
  await send('Runtime.enable')
  await send('Page.enable')
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true })
  await send('Emulation.setUserAgentOverride', {
    userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1',
    platform: 'iPhone',
  })
  await send('Page.addScriptToEvaluateOnNewDocument', {
    source: `(() => {
      Object.defineProperty(Navigator.prototype, 'standalone', { get: () => true, configurable: true });
      window.__shared = [];
      window.__canShare = true;
      window.__cancel = null;
      Object.defineProperty(Navigator.prototype, 'canShare', { value: (d) => window.__canShare && !!d && !!d.files && d.files.length > 0, configurable: true });
      Object.defineProperty(Navigator.prototype, 'share', { value: async (d) => {
        if (window.__cancel) throw Object.assign(new Error('cancel'), { name: window.__cancel });
        window.__lastFile = d.files[0];
        window.__shared.push({ title: d.title, files: await Promise.all(d.files.map(async f => { const b = new Uint8Array(await f.arrayBuffer()); return { name: f.name, type: f.type, size: f.size, text: (f.type.startsWith('text/') || f.type.includes('json')) ? await f.text() : undefined, bytes: Array.from(b.slice(0, 4)) } })) });
      }, configurable: true });
    })()`,
  })
  await send('Page.navigate', { url: BASE })
  await until(`document.readyState === 'complete' && document.body.innerText.length > 20`)
  const flags = await evaluate(`(async()=>{const m=await import('/src/ui/saveFile.ts');window.__sf=m;return {ios:m.isIosDevice(),standalone:m.isStandalonePwa(),iso:m.isIosStandalonePwa()}})()`)
  check('模拟环境被判定为 iOS 独立 PWA', flags.ios && flags.standalone && flags.iso, flags)
  let out = await evaluate(`window.__sf.saveText('导出测试.json', '{"a":1}', 'application/json')`)
  check('iOS 独立 PWA：JSON 走 navigator.share 并得到 shared', out === 'shared', out)
  let shared = await evaluate(`window.__shared`)
  check('系统分享拿到 File（文件名/类型/内容）', shared.length === 1 && shared[0].files[0].name === '导出测试.json' && shared[0].files[0].type === 'application/json' && shared[0].files[0].text === '{"a":1}', shared)
  out = await evaluate(`window.__sf.saveText('导出测试.csv', 'a,b', 'text/csv;charset=utf-8')`)
  shared = await evaluate(`window.__shared`)
  const csvBytes = shared.length === 2 ? shared[1].files[0].bytes : []
  check('iOS 独立 PWA：CSV 也走系统分享且保留 BOM 文本', out === 'shared' && shared.length === 2 && shared[1].files[0].name === '导出测试.csv' && csvBytes[0] === 0xEF && csvBytes[1] === 0xBB && csvBytes[2] === 0xBF, shared[1])
  out = await evaluate(`(window.__canShare = false, window.__sf.saveText('x.json', '{}', 'application/json'))`)
  check('canShare 为 false 时返回 unsupported', out === 'unsupported', out)
  out = await evaluate(`(window.__canShare = true, window.__cancel = 'AbortError', window.__sf.saveText('x.json', '{}', 'application/json'))`)
  check('用户取消系统分享返回 cancelled', out === 'cancelled', out)
  out = await evaluate(`(window.__cancel = 'NotAllowedError', window.__sf.saveText('x.json', '{}', 'application/json'))`)
  check('分享手势失效返回 gesture', out === 'gesture', out)
  out = await evaluate(`(window.__cancel = null, window.__sf.saveText('x.json', '{}', 'application/json'))`)
  check('可再次分享成功', out === 'shared', out)

  // —— UI 级：真的点页面导出按钮（V9.121 起），不靠直接调 saveText 的单元断言 ——
  const shareButton = '[data-action="share-file"]'
  const sharePrepared = async () => {
    await until(`document.querySelector('${shareButton}:not(:disabled)')`)
    await evaluate(`document.querySelector('${shareButton}').click()`)
    await until(`window.__shared.length === 1 && !document.querySelector('[data-testid="save-file-panel"]')`)
  }
  await evaluate(`location.hash = '#/manage?section=backup'`)
  await until(`Boolean(document.querySelector('[data-action="export-ledger"]'))`)
  await evaluate(`window.__shared = []`)
  await evaluate(`document.querySelector('[data-action="export-ledger"]').click()`)
  await until(`document.querySelector('[data-testid="save-file-panel"]')?.dataset.phase === 'ready'`)
  check('完整 Excel 已准备好，系统分享等待用户点击', await evaluate(`window.__shared.length === 0`))
  await evaluate(`window.__cancel = 'AbortError'; document.querySelector('${shareButton}').click()`)
  await until(`document.querySelector('[data-testid="save-file-panel"]')?.dataset.phase === 'cancelled'`)
  check('取消系统分享保留文件供重试', await evaluate(`window.__shared.length === 0 && !!document.querySelector('${shareButton}')`))
  await evaluate(`window.__cancel = null`)
  await sharePrepared()
  const xlsxFile = await evaluate(`window.__shared[0].files[0]`)
  check('备份页点「导出完整台账 Excel」→ navigator.share 收到 .xlsx File', Boolean(xlsxFile) && xlsxFile.name.endsWith('.xlsx') && xlsxFile.size > 1000 && xlsxFile.type === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' && xlsxFile.bytes.join(',') === '80,75,3,4', xlsxFile)
  await evaluate(`window.__shared = []`)
  const jsonClicked = await evaluate(`(() => { const b = [...document.querySelectorAll('button')].find(x => x.textContent.includes('导出全量 JSON')); if (!b) return false; b.click(); return true })()`)
  check('备份页找到并点击「导出全量 JSON」', jsonClicked === true)
  await sharePrepared()
  const jsonFile = await evaluate(`window.__shared[0].files[0]`)
  let jsonParsed = null
  try { jsonParsed = JSON.parse(jsonFile.text) } catch {}
  check('备份页「导出全量 JSON」→ navigator.share 收到可解析的 JSON File', Boolean(jsonFile) && jsonFile.name.startsWith('grid-backup-') && jsonFile.name.endsWith('.json') && jsonFile.type === 'application/json;charset=utf-8' && jsonFile.size > 100 && typeof jsonParsed?.schemaVersion === 'number', { name: jsonFile?.name, type: jsonFile?.type, size: jsonFile?.size })

  await evaluate(`location.hash = '#/trades'`)
  await until(`document.querySelector('[data-action="toggle-trade-export"]')?.checkVisibility()`)
  await evaluate(`document.querySelector('[data-action="toggle-trade-export"]').click()`)
  await until(`document.querySelector('[data-action="export-full-ledger"]')?.checkVisibility()`)
  await evaluate(`window.__shared = []`)
  await evaluate(`document.querySelector('[data-action="export-full-ledger"]').click()`)
  await sharePrepared()
  const tradesFull = await evaluate(`window.__shared[0].files[0]`)
  check('明细页点「完整台账 Excel（可恢复）」→ navigator.share 收到 .xlsx File', Boolean(tradesFull) && tradesFull.name.startsWith('网格完整台账-') && tradesFull.name.endsWith('.xlsx') && tradesFull.bytes.join(',') === '80,75,3,4', tradesFull)
  await evaluate(`window.__shared = []`)
  await evaluate(`document.querySelector('[data-action="export-excel"]').click()`)
  await sharePrepared()
  const tradesXlsx = await evaluate(`window.__shared[0].files[0]`)
  check('明细页点「明细 Excel（查看）」→ navigator.share 收到 .xlsx File', Boolean(tradesXlsx) && tradesXlsx.name.startsWith('交易明细-') && tradesXlsx.name.endsWith('.xlsx') && tradesXlsx.bytes.join(',') === '80,75,3,4', tradesXlsx)
  await evaluate(`window.__shared = []`)
  const csvClicked = await evaluate(`(() => { const b = [...document.querySelectorAll('button')].find(x => x.textContent.includes('明细 CSV（查看）')); if (!b) return false; b.click(); return true })()`)
  check('明细页找到并点击「明细 CSV（查看）」', csvClicked === true)
  await sharePrepared()
  const tradesCsv = await evaluate(`window.__shared[0].files[0]`)
  check('明细页「明细 CSV（查看）」→ navigator.share 收到带 BOM 的 CSV File', Boolean(tradesCsv) && tradesCsv.name === '交易明细.csv' && tradesCsv.bytes[0] === 0xEF && tradesCsv.bytes[1] === 0xBB && tradesCsv.bytes[2] === 0xBF && (tradesCsv.text ?? '').includes('序号'), { name: tradesCsv?.name, size: tradesCsv?.size, bytes: tradesCsv?.bytes })
  const hit = async id => {
    // 连续导出后系统分享提示可能暂时盖住按钮，等提示消失再验证实际点击位置。
    await until(`(() => {
      const el=document.getElementById('${id}')
      if (!el?.checkVisibility()) return false
      el.scrollIntoView({block:'center',behavior:'instant'})
      const r=el.getBoundingClientRect()
      return r.width>36 && r.height>20 && document.elementFromPoint(r.left+r.width/2,r.top+r.height/2)===el
    })()`)
    return evaluate(`(() => {
      const el=document.getElementById('${id}')
      return !el.disabled && Number(getComputedStyle(el).opacity)>0 && el.accept.includes('application/octet-stream')
    })()`)
  }
  const choose = async (id, source, beforeFinish) => {
    // 系统分享交付后还需写入备份时间，等页面重新允许选择文件。
    await until(`document.getElementById('${id}')?.disabled === false`)
    await evaluate(`(() => {
      const el=document.getElementById('${id}'),dt=new DataTransfer()
      dt.items.add(${source})
      el.files=dt.files
      el.dispatchEvent(new Event('change',{bubbles:true}))
    })()`)
    await beforeFinish?.()
    await until(`!document.getElementById('${id}').value && !document.getElementById('${id}').disabled`)
  }
  await evaluate(`localStorage.setItem('asset-planner-settings:default', JSON.stringify({
    monthlySalary:12345, watchlist:[{id:'fund',code:'000001',name:'自选示例',categoryId:'bond',notes:'测试'}]
  }))`)
  await send('Page.navigate', {url: BASE + '/?asset-import-test#/manage?section=assets&assetTab=settings'})
  await until(`!!document.querySelector('#asset-json-input')`)
  check('主屏模式下手指直接点到资产 JSON 文件控件', await hit('asset-json-input'))
  const salary = `document.querySelector('#asset-planner-root input[type=number]')`
  await evaluate(`window.confirm=()=>true; window.__setSalary=value=>{
    const el=${salary}
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(el,String(value))
    el.dispatchEvent(new Event('input',{bubbles:true}))
  }; window.__shared=[]; document.querySelector('[data-action=export-assets-json]').click()`)
  await sharePrepared()
  check('分享的资产 JSON 含完整设置和自选',await evaluate(`(() => {
    const {settings}=JSON.parse(__shared[0].files[0].text)
    return __lastFile.name.endsWith('.json') && settings.monthlySalary===12345 && settings.watchlist[0].code==='000001'
  })()`))
  await evaluate(`__setSalary(5); window.__assetFile=new File(['\\uFEFF',__lastFile], 'backup.json',{type:'application/octet-stream'}); __assetFile.text=()=>Promise.reject(new Error('fallback'))`)
  await until(`${salary}.value==='5'`)
  await choose('asset-json-input','__assetFile')
  check('带 BOM 的二进制类型 JSON 可回读，文件接口失败时自动回退',await evaluate(`${salary}.value==='12345' && document.querySelector('[data-testid="asset-import-status"]').innerText.includes('导入成功')`))
  await evaluate(`__setSalary(6); window.confirm=()=>false`)
  await choose('asset-json-input','__assetFile')
  check('取消导入不会覆盖原值',await evaluate(`${salary}.value==='6'`))
  await evaluate('window.confirm=()=>true')
  await choose('asset-json-input','__assetFile')
  check('连续选择同一文件仍可恢复',await evaluate(`${salary}.value==='12345'`))
  await choose('asset-json-input',`new File(['{"portfolios":[null]}'],'bad.json')`)
  check('拒绝损坏文件，保留原值并显示错误', await evaluate(`${salary}.value==='12345' && !!document.querySelector('[data-testid="asset-import-status"][role=alert]')`))
  await evaluate('location.reload()')
  await until(`!!document.querySelector('#asset-json-input')`)
  check('刷新后资产导入结果仍在', await evaluate(`document.querySelector('#asset-planner-root input[type=number]').value==='12345'`))
  await evaluate(`window.alert=m=>window.__notice=m;[...document.querySelectorAll('#asset-planner-root [role=tab]')].find(b=>b.innerText.trim()==='自选').click()`)
  await until(`!!document.querySelector('#watchlist-file-input')`)
  check('主屏模式自选 Excel 入口可点击',await hit('watchlist-file-input'))
  await evaluate(`[...document.querySelectorAll('#asset-planner-root button')].find(b=>b.innerText.trim()==='导出').click()`)
  await sharePrepared()
  check('自选导出交付 Excel 文件',await evaluate(`__lastFile.name.endsWith('.xlsx') && __lastFile.size>1000`))
  await evaluate(`window.confirm=()=>true
    ;[...document.querySelectorAll('#asset-planner-root div.card')].find(c=>c.innerText.includes('自选示例')).querySelectorAll('button')[1].click()
    __lastFile.arrayBuffer=undefined`)
  await until(`!document.body.innerText.includes('自选示例')`)
  await choose('watchlist-file-input','__lastFile')
  check('自选 Excel 重读恢复基金及前导零',await evaluate(`document.body.innerText.includes('自选示例') && document.body.innerText.includes('000001')`))
  await evaluate(`location.hash='#/manage?section=backup'`)
  await until(`!!document.querySelector('#restore-file-input')`)
  check('台账 JSON 和完整 Excel 恢复入口均能直接点击',await hit('restore-file-input') && await hit('ledger-file-input'))
  await evaluate(`location.hash='#/manage?section=import'`)
  await until(`!!document.querySelector('#import-file-input')`)
  check('台账 Excel / CSV 导入可直接点击',await hit('import-file-input'))
  const csv = '股票,买入日期,买入价,买入份额,目标售价\n柳工,2026-02-28,5,100,7\n'
  await choose('import-file-input', `new File([${JSON.stringify(csv)}], 'pwa.csv', {type:'text/csv'})`)
  check('台账 CSV 解析并预览新增一笔', await evaluate(`document.querySelector('[data-testid=import-plan]')?.innerText.includes('新增 1')`))
  await evaluate(`[...document.querySelectorAll('button')].find(b=>b.textContent.trim()==='写入本地').click()`)
  await until(`!document.querySelector('[data-testid=import-plan]')`)
  await evaluate(`location.hash='#/manage?section=backup'; window.__shared=[]`)
  await until(`!!document.querySelector('[data-action=export-ledger]')`)
  await evaluate(`document.querySelector('[data-action=export-ledger]').click()`)
  await sharePrepared()
  await choose('ledger-file-input', '__lastFile')
  check('系统分享的完整 Excel 原文件可重读并核对通过', await evaluate(`(() => {
    const text=document.querySelector('[data-testid=ledger-restore-preview]')?.innerText
    return text?.includes('1 笔记录') && text.includes('核对通过')
  })()`))
  await evaluate(`window.__shared=[];document.querySelector('[data-action=export-json]').click()`)
  await sharePrepared()
  await evaluate(`window.__ledgerFile=__lastFile;window.__shared=[]`)
  await choose('restore-file-input','__ledgerFile',sharePrepared)
  await until(`document.body.innerText.includes('备份已恢复')`)
  check('台账 JSON 回读前交付恢复前快照，恢复后记录完整', await evaluate(`(async()=>{
    const {db}=await import('/src/store/db.ts')
    const records=await db.records.toArray()
    return __lastFile.name.startsWith('grid-backup-before-restore-') &&
      JSON.parse(await __lastFile.text()).records.length===1 &&
      records.length===1 && records[0].stockName==='柳工' && records[0].buyPriceCents===500
  })()`))
  console.log('EXPORT SAVE E2E PASS (' + passed + ')')
} finally {
  await session.close()
}
