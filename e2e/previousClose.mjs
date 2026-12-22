/** 全局真实收盘协调：临时profile、动态端口、完全mock主备行情，不生成截图。 */
import assert from 'node:assert/strict'
import { openBrowser, pause } from './lib/browser.mjs'

const BASE = (process.argv[2] ?? 'http://127.0.0.1:5173').replace(/\/+$/, '')
const browser = await openBrowser({ name: 'grid-previous-close' })
const { send, evaluate: run, until } = browser
const problems = []
browser.onEvent(message => {
  if (message.method === 'Runtime.exceptionThrown') problems.push(message.params.exceptionDetails.exception?.description ?? message.params.exceptionDetails.text)
})
let checks = 0
const check = (name, passed, detail) => { assert(passed, name + (detail ? ': ' + JSON.stringify(detail) : '')); checks++; console.log('  PASS ' + name) }
const input = async (selector, value) => {
  await run(`(()=>{const input=document.querySelector(${JSON.stringify(selector)});Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,${JSON.stringify(value)});input.dispatchEvent(new Event('input',{bubbles:true}))})()`)
  await pause(100)
}
const selectStock = async name => {
  await run(`document.querySelector('[aria-label="选择股票"]').click()`)
  await until(`[...document.querySelectorAll('[role="option"]')].some(option=>option.textContent.trim()===${JSON.stringify(name)})`)
  await run(`[...document.querySelectorAll('[role="option"]')].find(option=>option.textContent.trim()===${JSON.stringify(name)}).click()`)
  await pause(100)
}
try {
  await send('Runtime.enable'); await send('Page.enable')
  await send('Emulation.setFocusEmulationEnabled', { enabled: true })
  await send('Emulation.setTimezoneOverride', { timezoneId: 'America/Los_Angeles' })
  await send('Page.addScriptToEvaluateOnNewDocument', { source: String.raw`
    (()=>{
      const RealDate=Date;window.quoteNow=RealDate.parse('2026-12-08T10:00:00+08:00');
      window.Date=class extends RealDate{constructor(...args){super(...(args.length?args:[window.quoteNow]))}static now(){return window.quoteNow}};
      Object.defineProperty(navigator,'webdriver',{configurable:true,get:()=>false});
      if(!sessionStorage.getItem('quote-e2e-seeded')){
        localStorage.setItem('grid-trading:orders-session',JSON.stringify({stockName:'柳工',closes:{柳工:'0.01',三一重工:'0.01'},confirmedCents:{柳工:1,三一重工:1},overrides:{柳工:{up:2,down:1}},closeDates:{柳工:'2026-12-07'}}));
        localStorage.setItem('grid-trading:prev-close-cache-v1',JSON.stringify({'0.000528':{fetchedOn:'2026-12-08',date:'2026-12-07',closeCents:1}}));
        sessionStorage.setItem('quote-e2e-seeded','1');
      }
      window.quoteRequests=[];window.quotePending=[];window.quoteMode='defer';window.quoteFailureCodes=[];
      window.quotePastCents=782;window.quoteCurrentCents=800;window.quoteFinal=false;window.quoteActive=0;window.quoteMaxActive=0;
      const nativeFetch=window.fetch.bind(window),json=value=>new Response(JSON.stringify(value),{status:200,headers:{'Content-Type':'application/json'}});
      window.fetch=(input,options)=>{
        const url=new URL(typeof input==='string'?input:input.url??String(input),location.href);
        if(url.hostname.endsWith('eastmoney.com')||url.hostname.endsWith('gtimg.cn')){
          const secid=url.searchParams.get('secid')??'',symbol=(url.searchParams.get('param')??'').split(',')[0],code=secid.split('.')[1]??symbol.slice(2);
          window.quoteRequests.push({secid,code,url:url.href});window.quoteActive++;window.quoteMaxActive=Math.max(quoteMaxActive,quoteActive);
          const reply=()=>{
            if(url.hostname.endsWith('gtimg.cn'))return new Response('controlled unavailable backup',{status:502});
            if(window.quoteMode==='error'||window.quoteFailureCodes.includes(code))throw new Error('controlled quote network failure');
            if(url.pathname.includes('/kline/'))return json({rc:0,data:{code,market:Number(secid.split('.')[0]),klines:['2026-12-07,'+(window.quotePastCents/100).toFixed(2),'2026-12-08,'+(window.quoteCurrentCents/100).toFixed(2)]}});
            return json({rc:0,data:{f43:window.quoteCurrentCents,f60:window.quotePastCents,f59:2,f292:5,f57:code,f86:Math.floor((window.quoteFinal?window.quoteNow:RealDate.parse('2026-12-08T14:59:00+08:00'))/1000)}});
          };
          const result=window.quoteMode==='defer'?new Promise((resolve,reject)=>window.quotePending.push({code,resolve:()=>{try{resolve(reply())}catch(error){reject(error)}},reject})):Promise.resolve().then(reply);
          return result.finally(()=>{window.quoteActive--});
        }
        return nativeFetch(input,options);
      };
      window.releaseQuotes=()=>{for(const request of window.quotePending.splice(0))request.resolve()};
      // Read the already-mounted public context; mounting a second Provider would create a second coordinator.
      Object.defineProperty(window,'quoteApp',{get(){
        const root=document.getElementById('root'),key=Object.keys(root??{}).find(key=>key.startsWith('__reactContainer$'));
        const host=key?root[key]:null,start=host?.stateNode?.current??host,stack=start?[start]:[];
        while(stack.length){const fiber=stack.pop(),value=fiber?.memoizedProps?.value;if(value?.previousClose&&value?.ordersSession&&value?.commitImport)return value;if(fiber?.sibling)stack.push(fiber.sibling);if(fiber?.child)stack.push(fiber.child)}
        return null;
      }});
    })();
  ` })
  await send('Page.navigate', { url: BASE + '/' })
  await until('window.quoteApp?.ready&&quoteRequests.length>=2')
  let value = await run(`({requests:quoteRequests,max:quoteMaxActive,session:quoteApp.ordersSession,orders:!!document.querySelector('[aria-label="昨收价"]')})`)
  check('默认概览启动即自动取收盘，不需要先进入挂单页', !value.orders && value.requests.some(request=>request.secid==='0.000528'), value)
  check('启动请求有界并发最多两只股票', value.max <= 2 && value.requests.length === 2, value.requests)
  check('旧自动0.01及旧区间先清除，无戳旧人工值在请求期间保留', value.session.confirmedCents.柳工 === undefined
    && value.session.overrides.柳工 === undefined && value.session.confirmedCents.三一重工 === 1, value.session)
  await run(`quoteMode='normal';releaseQuotes()`)
  await until(`['柳工','三一重工','奥佳华','安道麦'].every(name=>quoteApp.ordersSession.autoCloseMeta?.[name]?.parserVersion===3)`)
  value = await run(`({session:quoteApp.ordersSession,requests:quoteRequests,max:quoteMaxActive})`)
  check('真实未复权日线自动接管旧无戳0.01，四股均写当前阶段v3来源', value.session.confirmedCents.柳工 === 782
    && value.session.confirmedCents.三一重工 === 782 && value.session.autoCloseMeta.柳工.phase === 'previous'
    && value.session.closeDates.柳工 === '2026-12-07' && value.max <= 2, value.session)
  check('日线请求明确使用fqt=0和日期/收盘字段，无盘中quote冒充收盘', value.requests.every(request=>request.url.includes('fqt=0')&&request.url.includes('fields2=f51,f53')), value.requests)
  await run(`(async()=>{const{parseCsvText}=await import('/src/io/parseWorkbook.ts');await quoteApp.commitImport(await parseCsvText(${JSON.stringify('股票,日期,买入价,买入份额,目标售价,实现份数,卖出日期,提前卖的买价\n柳工,2026-12-01,7,100,8.5,,,\n三一重工,2026-12-01,6,100,7,,,')}),'previous-close-e2e.csv')})()`)
  await run(`location.hash='#/orders'`)
  await until(`document.querySelector('[aria-label="昨收价"]')?.value==='7.82'`)
  value = await run(`({hint:document.querySelector('[data-testid="auto-close-hint"]')?.textContent,up:document.querySelector('[data-tag="limit-up"]')?.textContent,down:document.querySelector('[data-tag="limit-down"]')?.textContent})`)
  check('挂单复用7.82，范围7.04至8.60，隐藏日期和来源', value.up?.includes('8.60')&&value.down?.includes('7.04')&&!value.hint && await run(`!document.body.innerText.includes('东方财富') && !document.body.innerText.includes('2026-12-07')`), value)
  check('成功后图标显示对号，旧确认和手工调整入口已移除', await run(`
    !!document.querySelector('[data-action="auto-close"][data-state="success"] svg.lucide-check')
    && !document.querySelector('[data-action="confirm-close"]') && !document.body.innerText.includes('手工调整')`))
  const samePhase = await run('quoteRequests.length')
  await run(`window.dispatchEvent(new Event('focus'))`)
  await pause(200)
  check('同阶段成功后聚焦和页面切换不重复联网', await run('quoteRequests.length') === samePhase)

  await run(`quoteNow=Date.parse('2026-12-08T15:00:05+08:00');quoteMode='defer';window.dispatchEvent(new Event('focus'))`)
  await until(`quotePending.length>=2`)
  value = await run(`({input:document.querySelector('[aria-label="昨收价"]').value,limit:!!document.querySelector('[data-tag="limit-up"]')})`)
  check('同日15点进入盘后阶段，先失效上午自动确认再获取', value.input === ''&&!value.limit, value)
  await run(`quoteMode='normal';releaseQuotes()`)
  await until(`quoteApp.ordersSession.autoCloseMeta?.柳工?.phase==='after-close'&&quoteApp.ordersSession.autoCloseMeta.柳工.provisional`)
  value = await run(`({session:quoteApp.ordersSession,state:document.querySelector('[data-action="auto-close"]').dataset.state})`)
  check('盘后quote仍14:59时只沿用真实上一交易日，不把8.00盘中投影当收盘', value.session.confirmedCents.柳工===782
    &&value.session.closeDates.柳工==='2026-12-07'&&value.state==='success', value)
  await run(`quoteNow+=61_000;quoteFinal=true`)
  await until(`['柳工','三一重工','奥佳华','安道麦'].every(name=>quoteApp.ordersSession.closeDates[name]==='2026-12-08'&&!quoteApp.ordersSession.autoCloseMeta[name].provisional)`)
  check('短等待后自动重试确认当日8.00，无需手点刷新', await run(`quoteApp.ordersSession.confirmedCents.柳工===800`))
  const afterConfirmed = await run('quoteRequests.length')
  await run(`window.dispatchEvent(new Event('focus'))`)
  await pause(200)
  check('盘后确认完成后停止重复网络请求', await run('quoteRequests.length') === afterConfirmed)

  await run(`quoteNow=Date.parse('2026-12-09T10:00:00+08:00');window.dispatchEvent(new Event('focus'))`)
  await until(`quoteApp.ordersSession.autoCloseMeta?.柳工?.fetchedOn==='2026-12-09'&&quoteApp.ordersSession.autoCloseMeta.柳工.phase==='previous'`)
  check('保持打开跨上海日期后自动取最近已完成12-08日线', await run(`quoteApp.ordersSession.closeDates.柳工==='2026-12-08'&&quoteApp.ordersSession.confirmedCents.柳工===800`))
  await run(`quoteMode='defer';document.querySelector('[data-action="auto-close"]').click()`)
  await until('quotePending.length>0')
  check('再次获取时显示加载图标且防止重复提交', await run(`
    !!document.querySelector('[data-action="auto-close"][aria-busy="true"]:disabled svg.lucide-loader-circle')`))
  await run(`document.querySelector('[aria-label="昨收价"]').focus()`)
  await input('[aria-label="昨收价"]', '8.25')
  await run(`document.querySelector('[aria-label="昨收价"]').blur();quoteCurrentCents=900;quoteMode='normal';releaseQuotes()`)
  await pause(150)
  value = await run('quoteApp.ordersSession')
  check('force开始后的新人工8.25胜出，人工保护只记当前上海阶段', value.confirmedCents.柳工===825&&value.closeDates.柳工===undefined
    &&value.manualCloseWindows?.柳工?.day==='2026-12-09'&&value.manualCloseWindows.柳工.phase==='previous', value)
  await run(`window.dispatchEvent(new Event('focus'))`)
  await pause(150)
  check('当前阶段的新人工输入不会被后台自动请求覆盖', await run(`quoteApp.ordersSession.confirmedCents.柳工===825`))
  await run(`quoteMode='error';document.querySelector('[data-action="auto-close"]').click()`)
  await until(`document.querySelector('[data-action="auto-close"]')?.dataset.state==='error'`)
  check('失败显示可重试的错误图标，保留手填昨收', await run(`
    !!document.querySelector('[data-action="auto-close"]:enabled svg.lucide-circle-x') &&
    quoteApp.ordersSession.confirmedCents.柳工===825 && !document.querySelector('[data-testid=auto-close-hint]')`))

  await run(`quoteMode='normal';quoteCurrentCents=815;document.querySelector('[data-action="auto-close"]').click()`)
  await until(`quoteApp.ordersSession.confirmedCents.柳工===815`)
  check('重试成功后恢复对号', await run(`!!document.querySelector('[data-action="auto-close"]:enabled svg.lucide-check')`))
  await run(`(async()=>{quoteMode='defer';const stock=quoteApp.stocks.find(stock=>stock.name==='柳工');await quoteApp.updateStock({...stock,code:'000001'})})()`)
  await until(`quotePending.some(request=>request.code==='000001')`)
  value=await run(`({input:document.querySelector('[aria-label="昨收价"]').value,limit:!!document.querySelector('[data-tag="limit-up"]')})`)
  check('同名股票改代码时清除旧secid自动区间，不等待新响应',value.input===''&&!value.limit,value)
  await run(`quoteCurrentCents=818;quoteMode='normal';releaseQuotes()`)
  await until(`quoteApp.ordersSession.confirmedCents.柳工===818`)
  check('更新后的自动来源证券身份与新代码一致',await run(`quoteApp.ordersSession.autoCloseMeta.柳工.secid==='0.000001'`))

  await run(`location.hash='#/manage?section=money'`)
  await until(`!!document.querySelector('[aria-label="昨收价-柳工"]')`)
  await input('[aria-label="昨收价-柳工"]','9.05')
  await run(`document.querySelector('[data-action="money-confirm-close"][data-stock="柳工"]').click()`)
  await until(`quoteApp.ordersSession.confirmedCents.柳工===905`)
  check('规划页人工确认同步当前阶段保护并清旧自动身份',await run(`!quoteApp.ordersSession.autoCloseMeta?.柳工&&!quoteApp.ordersSession.closeDates.柳工&&quoteApp.ordersSession.manualCloseWindows.柳工.phase==='previous'`))
  await run(`location.hash='#/orders'`)
  await until(`document.querySelector('[aria-label="昨收价"]')?.value==='9.05'`)
  check('回到挂单复用规划页9.05，不重新挂起第二自动actor',await run(`document.querySelector('[data-tag="limit-up"]')?.textContent.includes('9.96')`))
  await selectStock('三一重工')
  check('未进入过的其它股票也已在后台更新',await run(`document.querySelector('[aria-label="昨收价"]').value==='8.00'`))
  await run(`(async()=>{quoteNow=Date.parse('2026-12-09T15:00:05+08:00');quoteFailureCodes=['600032'];const stock=quoteApp.stocks.find(stock=>stock.name==='三一重工');await quoteApp.updateStock({...stock,code:'600032'});window.dispatchEvent(new Event('focus'))})()`)
  await until(`quoteApp.previousClose.byStock.三一重工==='error'&&quoteApp.ordersSession.autoCloseMeta?.柳工?.phase==='after-close'`)
  check('一股主备请求失败不阻断其它股，上一阶段人工9.05可自动接管',await run(`quoteApp.ordersSession.confirmedCents.柳工===818&&!quoteApp.ordersSession.manualCloseWindows?.柳工&&quoteApp.previousClose.byStock.三一重工==='error'`))
  await run(`quoteFailureCodes=[];window.dispatchEvent(new Event('online'))`)
  await until(`quoteApp.ordersSession.autoCloseMeta?.三一重工?.phase==='after-close'`)
  check('恢复在线后自动重试失败股票，仍标实际最近收盘日期',await run(`quoteApp.ordersSession.closeDates.三一重工==='2026-12-08'&&quoteApp.ordersSession.autoCloseMeta.三一重工.provisional`))
  await until(`['柳工','三一重工','奥佳华','安道麦'].every(name=>quoteApp.previousClose.byStock[name]!=='loading')`)
  const beforeHidden=await run(`Object.defineProperty(document,'visibilityState',{configurable:true,value:'hidden'});quoteNow+=61_000;quoteRequests.length`)
  await pause(5_300)
  check('后台页面暂停短等待重试，不持续消耗行情请求',await run('quoteRequests.length')===beforeHidden)
  await run(`Object.defineProperty(document,'visibilityState',{configurable:true,value:'visible'});document.dispatchEvent(new Event('visibilitychange'))`)
  await until(`quoteRequests.length>${beforeHidden}`)
  check('回到前台会恢复待确认收盘的自动获取',true)
  check('浏览器无运行时异常',problems.length===0,problems)
  console.log(`PREVIOUS CLOSE E2E PASS (${checks} checks)`)
} catch(error) {
  console.error('页面诊断',await run('({url:location.href,text:document.body.innerText.slice(0,1500),requests:window.quoteRequests,session:window.quoteApp?.ordersSession,status:window.quoteApp?.previousClose?.byStock})'),problems)
  throw error
} finally {await browser.close()}
