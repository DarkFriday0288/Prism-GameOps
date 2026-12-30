import {chromium} from 'playwright-core'
import assert from 'node:assert/strict'
import {here} from '../lib/paths.mjs'
import fs from 'node:fs'
const home='http://127.0.0.1:17733',api=home+'/api/v1/gameops/'
const browser=await chromium.launch({executablePath:'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',headless:true,
 args:['--disable-background-networking','--disable-component-update','--disable-sync','--disable-extensions','--no-default-browser-check','--disable-breakpad','--disable-crash-reporter','--disk-cache-dir='+here('.cache/chrome-cache'),'--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1']})
const state=async p=>{const res=await p.request.get(api+'state');assert.ok(res.ok(),String(res.status()));return await res.json()}
const snap=(p,n)=>p.screenshot({path:here('data/prism-'+n+'.png')})
const audit={local:true,errors:[],routes:[]}
const demo='5f6f6769-780a-4a50-9782-930d2263629a'
const focusedId=here('data/prism-demo.id')
const current=()=>fs.existsSync(focusedId)?fs.readFileSync(focusedId,'utf8').trim():demo
const stamp=()=>fs.writeFileSync(here('data/prism-check.json'),JSON.stringify(audit,null,2))
let p
try {
 p=await browser.newPage({viewport:{width:1440,height:1000},locale:'zh-CN'})
 const errors=audit.errors
 p.on('pageerror',e=>errors.push([new URL(p.url()).pathname,e.message.slice(0,130)]))
 p.on('response',r=>{if(r.status()>=400&&r.url().startsWith('http://127.0.0.1:1773'))errors.push([new URL(r.url()).pathname,r.status()])})
 await p.route('**/*',r=>/^http:\/\/127\.0\.0\.1:1773[23]\//.test(r.request().url())?r.continue():r.abort())
 await p.goto(home+'/gameops',{waitUntil:'domcontentloaded'})
 const before=await state(p)
 assert.ok(before.local)
 await p.locator('article video').first().waitFor({timeout:20000})
 const openJob=async id=>{
  const index=(await state(p)).jobs.findIndex(j=>j.id===id)
  assert.notEqual(index,-1)
  await p.locator('aside button[aria-pressed]').nth(index).click()
  await p.locator('video[src*="'+id+'"]').waitFor()
 }
 await openJob(current())
 const checkMedia=async()=>{
  const info=await p.locator('article video').evaluate(async v=>{v.muted=true;await v.play();v.pause();return [v.videoWidth,v.videoHeight,Math.round(v.duration)]})
  assert.deepEqual(info,[720,1280,15])
 }
 await checkMedia()
 await p.waitForTimeout(700)
 await snap(p,'console')
 await p.getByRole('button',{name:'新建任务'}).click()
 await p.locator('[role=dialog]').waitFor()
 await p.locator('select').filter({has:p.locator('option',{hasText:'珊瑚航线'})}).first().selectOption('2')
 await p.locator('input[name=title]').fill('逐浪小队 · 珊瑚航线')
 await p.locator('input[name=budget]').fill('80.55')
 await p.waitForTimeout(400);await snap(p,'composer')
 if(process.argv.includes('--create')){
  const wait=p.waitForResponse(r=>r.url()===api+'jobs'&&r.request().method()==='POST')
  await p.getByRole('button',{name:'生成并启动本地联调'}).click()
  const response=await wait
  assert.equal(response.status(),202)
  const result=await response.json()
  fs.writeFileSync(focusedId,result.id)
  const until=Date.now()+200000
  let job
  while(Date.now()<until){
   job=(await state(p)).jobs.find(j=>j.id===result.id)
   if(job?.state==='failed')throw Error(job.error)
   if(job?.state==='done')break
   await p.waitForTimeout(1300)
  }
  assert.equal(job.state,'done');assert.equal(job.posts.length,3);assert.equal(job.ad.budgetFen,8055)
  assert.equal(job.ad.actualSpendFen,0);assert.equal(job.ad.requests.length,4)
  assert.ok(job.posts.every(post=>post.sha256===job.media.sha256))
  await p.locator('video[src*="'+job.id+'"]').waitFor()
  await checkMedia()
 }else await p.keyboard.press('Escape')
 const j=(await state(p)).jobs.find(j=>j.id===current())
 audit.render={id:j.id,frames:j.media.frames,receipts:j.posts.length,requests:j.ad.requests.length,actualSpend:j.ad.actualSpendFen}
 await snap(p,'console')
 for(let i=0;i<2;i++){
  const pending=p.waitForResponse(r=>r.url()===api+'import'&&r.request().method()==='POST')
  await p.getByRole('button',{name:'导入 Prism 素材库'}).click()
  const res=await pending
  assert.equal(res.status(),200)
  const mat=await res.json()
  assert.ok(mat.success&&mat.fileId)
  if(i>0){assert.equal(mat.fileId,audit.materialId);assert.equal(mat.duplicate,true)}
  audit.materialId=mat.fileId
  await p.getByRole('button',{name:'导入 Prism 素材库'}).waitFor()
 }
 await p.locator('article [role=status]').waitFor()
 await snap(p,'import')
 await p.setViewportSize({width:390,height:850})
 await p.waitForTimeout(450)
 await snap(p,'mobile')
 const fits=async selector=>p.locator(selector).first().evaluate(el=>{
   const rect=el.getBoundingClientRect()
   return rect.left>=0&&rect.right<=innerWidth+1&&rect.width>0
 })
 for(const width of [390,320,768,1024,1200]){
  await p.setViewportSize({width,height:850})
  await p.waitForTimeout(150)
  for(const selector of ['article','article video','aside:has(button[aria-pressed])','article [role=status]']){
   assert.ok(await fits(selector),selector+' clipped at '+width+'px')
  }
 }
 await p.setViewportSize({width:390,height:850})
 await p.getByRole('button',{name:'新建任务'}).click()
 await p.locator('[role=dialog]').waitFor()
 await p.waitForTimeout(340)
 assert.ok(await fits('[role=dialog] input[name=budget]'))
 await snap(p,'mobile-composer')
 await p.keyboard.press('Escape')
 await p.locator('[role=dialog]').waitFor({state:'hidden'})
 audit.mobileWidths=[390,320,768,1024,1200]
 await p.setViewportSize({width:1440,height:1000})
 await p.getByRole('link',{name:/查看视频素材/}).click()
 await p.waitForURL('**/materials/videos')
 await p.waitForTimeout(2400);await snap(p,'library')
 const visible=await p.locator('main').innerText()
 audit.libraryMatch=visible.includes('珊瑚航线')||visible.includes('海上补给')||visible.includes('gameops_'+j.media.sha256.slice(0,8))
 const dashboard=await p.request.get(home+'/api/dashboard')
 assert.ok(dashboard.ok(),'未能读取仪表盘')
 const ds=await dashboard.json()
 assert.ok(ds.data.materials.total>0)
 const presets=await p.request.get(home+'/api/v1/publish/presets')
 assert.ok(presets.ok()&&Array.isArray((await presets.json()).data))
 audit.dashboardMaterials=ds.data.materials.total
 assert.equal(j.media.frames,450)
 assert.equal(j.ad.actualSpendFen,0)
 assert.equal(j.ad.requests.length,4)
 assert.equal(j.posts.length,j.config.targets.length)
 assert.ok(j.posts.every(post=>post.sha256===j.media.sha256))
 for(const route of ['/','/account','/materials','/materials/groups','/materials/images','/materials/covers',
   '/publish','/publish/matrix','/publish/matrix/douyin','/publish/matrix/kuaishou','/publish/matrix/channels',
   '/publish/distribution','/tasks','/tasks/publish','/tasks/verification','/tasks/distribution',
   '/publish/matrix/bilibili','/publish/matrix/tiktok','/publish/matrix/twitter','/publish/matrix/xiaohongshu','/publish/matrix/youtube',
   '/publish/note','/publish/note/douyin','/publish/note/kuaishou','/publish/note/xiaohongshu','/publish/note/presets',
   '/analytics','/analytics/videos','/analytics/trends','/campaigns','/settings','/tools']){
  const res=await p.goto(home+route,{waitUntil:'domcontentloaded'})
  await p.waitForTimeout(1350)
  const text=await p.locator('main').innerText({timeout:5000}).catch(()=>'')
  audit.routes.push([route,res.status(),text.length,!/Application error|unexpected error|页面加载失败/.test(text)])
 }
 console.log(JSON.stringify(audit).slice(0,1400))
 assert.deepEqual(audit.errors,[],'Page exceptions or failed requests')
 assert.ok(audit.libraryMatch,'Check name in Prism video library')
 assert.ok(audit.routes.every(([,code,size,ok])=>code===200&&size&&ok))
} catch(e) {if(p)await snap(p,'debug').catch(()=>{});throw e}
finally{stamp();await browser.close()}
