/**
 * PWA 导出：iOS 主屏独立模式（display-mode: standalone）下 saveFile 走系统分享面板。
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
  await until(`Boolean(document.querySelector('[data-action="export-full-ledger"]'))`)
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
  console.log('EXPORT SAVE E2E PASS (' + passed + ')')
} finally {
  await session.close()
}
