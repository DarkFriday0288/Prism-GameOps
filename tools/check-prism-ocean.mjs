// Exercise the built pages only. Every API call, including the ad request, is synthetic.
import fs from 'node:fs'
import path from 'node:path'
import {fileURLToPath} from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const at = (...parts) => path.join(root, ...parts)
const scratch = at('.cache', 'ocean-ui')
for (const [key, name] of Object.entries({
  TMP: 'tmp', TEMP: 'tmp', TMPDIR: 'tmp', USERPROFILE: 'home', HOME: 'home',
  APPDATA: 'home/AppData/Roaming', LOCALAPPDATA: 'home/AppData/Local',
  XDG_CACHE_HOME: 'cache', PLAYWRIGHT_BROWSERS_PATH: 'browsers'
})) {
  process.env[key] = path.join(scratch, name)
  fs.mkdirSync(process.env[key], {recursive: true})
}
if (process.platform === 'win32') {
  process.env.HOMEDRIVE = path.parse(process.env.HOME).root.slice(0, 2)
  process.env.HOMEPATH = process.env.HOME.slice(2)
}

function browserPath() {
  if (process.env.LOCAL_CHROME_PATH) return process.env.LOCAL_CHROME_PATH
  const versions = at('data', 'prism', 'runtime', 'components', 'browsers', 'local', 'versions')
  return fs.readdirSync(versions).filter(v => /^\d+(\.\d+){3}$/.test(v))
    .sort((a, b) => b.localeCompare(a, 'en', {numeric: true}))
    .map(v => path.join(versions, v, 'Application', 'chrome.exe')).find(p => fs.existsSync(p))
}

const site = 'http://127.0.0.1:17733'

const report={phase:'load',checked:[],remote:0,unexpected:0,errors:0,actions:[]}
const secret='synthetic-only-credential'
const scope={advertiserId:'7000000000000000123',projectId:'7000000000000000234'}
const ad='7000000000000000345'
const archiveId='91940721-47ca-45aa-9471-57bff1111acb'
const waitingId='92940721-47ca-45aa-9471-57bff1111acb'
const oldAd='7000000000000000467'
const recoveredAd='7000000000000000567'
let archiveOperation='ENABLE',recovered=false
const job={id:'83090721-47ca-45aa-9471-57bff1111acb',state:'done',created:Date.now(),
  stage:'已完成',config:{title:'海岛模拟',source:'',variant:0,lines:null,targets:[],budgetFen:99999},
  media:{sha256:'e'.repeat(64),bytes:800,frames:450,duration:15},posts:[]}
const verify=(condition,label)=>{if(!condition)throw Error(label);report.checked.push(label)}
let browser,promotionId='',operation='',ticket='',uncertain=false
try{
  const {chromium}=await import('playwright-core')
  browser=await chromium.launch({executablePath:browserPath(),headless:true,args:[
    '--disable-background-networking','--disable-component-update','--disable-sync','--disable-extensions',
    '--disable-breakpad','--disable-crash-reporter','--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1']})
  const page=await browser.newPage({locale:'zh-CN',viewport:{width:1350,height:980},serviceWorkers:'block'})
  page.setDefaultTimeout(7000)
  page.on('pageerror',()=>report.errors++)
  await page.route('**/*',async route=>{
    const req=route.request(),url=new URL(req.url()),path=url.pathname
    if(url.origin!==site){report.remote++;return route.abort()}
    if(req.method()==='GET'){
      if(path==='/gameops'||path.startsWith('/_next/static/'))return route.continue()
      if(path==='/api/v1/gameops/state')return route.fulfill({json:{local:true,jobs:[job],sources:[],stories:[{name:'测试',copy:[]}]}})
      if(/\.(?:mp4|jpg|svg|png|ico|woff2)$/.test(path))return route.fulfill({status:204})
      return route.fulfill({json:{success:true,data:[],result:{}}})
    }
    if(req.method()!=='POST'||path!=='/api/v1/gameops/ocean'){
      report.unexpected++
      return route.abort()
    }
    const input=req.postDataJSON(),kind=input.action
    if(input.advertiserId!==scope.advertiserId||input.projectId!==scope.projectId||
       req.headers()['x-prism-ocean-token']!==secret||req.headers()['x-prism-action']!=='ocean-console'||
       JSON.stringify(input).includes(secret)||url.search){
      report.unexpected++
      return route.abort()
    }
    report.actions.push(kind)
    if(kind==='receipts'){
      if(input.id||![1,2].includes(input.page)||input.ticket||input.confirmation){
        report.unexpected++
        return route.abort()
      }
      const row=input.page===1?
        {id:waitingId,stage:recovered?'created':'creating',promotionId:recovered?recoveredAd:''}:
        {id:archiveId,stage:'created',promotionId:oldAd}
      return route.fulfill({json:{...scope,page:input.page,hasMore:input.page===1,
        rows:[{...row,changed:1711111111}]}})
    }
    if(input.useReceipt===true&&[archiveId,waitingId].includes(input.id)){
      const waiting=input.id===waitingId
      const promotionId=waiting?(recovered?recoveredAd:''):oldAd
      const operation=waiting?'DISABLE':archiveOperation
      if(kind==='inspect'){
        ticket='d'.repeat(62)+String(report.actions.length).padStart(2,'0')
        return route.fulfill({json:{...scope,promotionId,operation,ticket,budgetFen:12345,
          mediaMatches:false,videoMatches:true,microType:'BYTE_GAME',projectName:'历史项目',
          projectOperation:'ENABLE',stage:promotionId?'created':'creating',
          allowed:!promotionId?'recover':operation==='ENABLE'?'disable':'none'}})
      }
      if(kind==='report'&&promotionId)return route.fulfill({json:{...scope,promotionId,hasData:false}})
      if(ticket&&input.ticket===ticket&&input.budgetFen===12345){
        ticket=''
        if(!waiting&&kind==='disable'&&input.confirmation==='确认暂停'+oldAd){
          archiveOperation='DISABLE'
          return route.fulfill({json:{...scope,promotionId,operation:archiveOperation}})
        }
        if(waiting&&kind==='recover'&&input.recoveryId===recoveredAd){
          recovered=true
          return route.fulfill({json:{...scope,promotionId:recoveredAd,operation:'DISABLE'}})
        }
      }
      report.unexpected++
      return route.abort()
    }
    if(input.id!==job.id||input.useReceipt){
      report.unexpected++
      return route.abort()
    }
    if(kind==='inspect'){
      ticket='b'.repeat(62)+String(report.actions.length).padStart(2,'0')
      return route.fulfill({json:{...scope,promotionId,operation,ticket,budgetFen:12345,
        microType:'BYTE_GAME',projectName:'演示项目',projectOperation:'ENABLE',stage:promotionId?'created':'new',
        allowed:!promotionId?'create':operation==='ENABLE'?'disable':'enable'}})
    }
    if(kind==='report')return route.fulfill({json:{...scope,promotionId,hasData:true,spendFen:145,clicks:9,impressions:55,conversions:2}})
    if(input.ticket!==ticket||input.budgetFen!==12345||!ticket||input.confirmation!==({
      create:'确认创建暂停广告',enable:'确认启用'+ad,disable:'确认暂停'+ad})[kind]){
      report.unexpected++
      return route.abort()
    }
    ticket=''
    if(uncertain)return route.fulfill({status:502,json:{detail:'请先核对广告开关'}})
    promotionId=ad; operation=kind==='enable'?'ENABLE':'DISABLE'
    return route.fulfill({json:{...scope,promotionId,operation}})
  })
  await page.goto(site+'/gameops',{waitUntil:'domcontentloaded'})
  const click=name=>page.getByRole('button',{name,exact:true}).click()
  const inspect=async()=>{await click('核对项目与广告状态');await page.getByText('项目日预算 ¥123.45').waitFor()}
  await click('广告管理')
  const dialog=page.getByRole('dialog')
  const fill=(name,value)=>dialog.locator('input[name="'+name+'"]').fill(value)
  await fill('advertiserId',scope.advertiserId);await fill('projectId',scope.projectId);await fill('access',secret)
  verify(report.actions.length===0,'no-auto-send')
  report.phase='preview'
  await inspect()
  verify(await dialog.getByRole('button',{name:'上传并创建暂停广告'}).isDisabled(),'no-unconfirmed-write')
  await fill('name','修改测试')
  verify(!(await dialog.getByRole('checkbox').count()),'changed-input-voids-review')
  await inspect()
  report.phase='create'
  await dialog.getByRole('checkbox').check()
  await click('上传并创建暂停广告')
  await dialog.getByText(/开关已暂停/).waitFor()
  verify(promotionId===ad&&operation==='DISABLE','create-paused')
  await inspect()
  await click('今日报表')
  await dialog.getByText('消耗 ¥1.45').waitFor()
  report.phase='switch'
  await dialog.getByRole('checkbox').check()
  const confirm=dialog.getByLabel('输入完整广告编号确认启用')
  await confirm.fill(ad.slice(0,-1))
  verify(await dialog.getByRole('button',{name:'启用广告'}).isDisabled(),'reject-inexact-id')
  await confirm.fill(ad)
  await click('启用广告')
  await dialog.getByText(/开关已启用/).waitFor()
  await inspect()
  await dialog.getByRole('checkbox').check()
  await click('暂停广告')
  await dialog.getByText(/开关已暂停/).waitFor()
  verify(operation==='DISABLE','pause-confirmed')
  report.phase='lost-response'
  await inspect()
  uncertain=true
  await confirm.fill(ad);await dialog.getByRole('checkbox').check()
  await click('启用广告')
  await dialog.getByText('请先核对广告开关').waitFor()
  verify(!(await dialog.getByRole('checkbox').count()),'no-write-on-old-ticket')
  await page.keyboard.press('Escape')
  await dialog.waitFor({state:'hidden'})
  await page.setViewportSize({width:390,height:850})
  await click('广告管理')
  verify(await dialog.locator('input[name=access]').inputValue()==='','secret-cleared')
  verify(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth+1),'narrow-screen')
  await page.keyboard.press('Escape')
  await dialog.waitFor({state:'hidden'})
  report.phase='receipts'
  await click('广告回执')
  await dialog.getByText(/请从巨量引擎投放平台获取/).waitFor()
  await fill('advertiserId',scope.advertiserId);await fill('projectId',scope.projectId);await fill('access',secret)
  const requestsBefore=report.actions.length
  await click('查询广告回执')
  await dialog.getByText('待恢复 · 创建结果未确认').waitFor()
  verify(report.actions.length===requestsBefore+1&&report.actions.at(-1)==='receipts','no-auto-check-history')
  await click('下一页')
  await dialog.getByText('广告 '+oldAd,{exact:true}).click()
  await inspect()
  await dialog.getByText(/本地成片缺失或已变动/).waitFor()
  await click('今日报表')
  await dialog.getByText('今天暂无报表数据。').waitFor()
  verify(await dialog.getByRole('button',{name:'暂停广告'}).isDisabled(),'history-pause-needs-consent')
  await dialog.getByRole('checkbox').check()
  await click('暂停广告')
  await dialog.getByText(/开关已暂停/).waitFor()
  await inspect()
  verify(archiveOperation==='DISABLE'&&!(await dialog.getByRole('button',{name:'启用广告'}).count()),'pause-without-source')
  verify(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth+1),'narrow-receipt')
  await click('返回列表')
  await click('上一页')
  await dialog.getByText('待恢复 · 创建结果未确认').click()
  await inspect()
  await dialog.getByLabel(/上次创建结果未确认/).fill(recoveredAd)
  await dialog.getByRole('checkbox').check()
  await click('核对并恢复回执')
  await dialog.getByText(/开关已暂停/).waitFor()
  verify(recovered&&report.actions.filter(k=>k==='create').length===1,'restore-without-create')
  await fill('projectId','42')
  verify(!(await dialog.getByText('广告 '+recoveredAd,{exact:true}).count()),'history-cleared-on-scope-change')
  verify(report.remote===0&&report.unexpected===0&&report.errors===0,'isolated')
  report.phase='done'
}catch(e){
  report.failure=e.name
  process.exitCode=1
}finally{
  await browser?.close()
  fs.writeFileSync(at('data','prism-ocean-ui-check.json'),JSON.stringify(report,null,2))
  console.log(JSON.stringify(report))
}
