// Explicit integration check. Opens the official creator sign-in page through
// Prism, never scans the QR or saves a picture, and closes its own session.
import {chromium} from 'playwright-core'
import {spawnSync} from 'node:child_process'
import fs from 'node:fs'
import {here} from '../lib/paths.mjs'

const base='http://127.0.0.1:17733', backend='http://127.0.0.1:17732'
const audit={success:false,phase:'browser',worker:false,platform:'douyin'}
let browser, page, session
const timeout=125000
const endpoint=(res,path)=>new URL(res.url()).pathname==='/api/v1/auth/'+path
const classify=msg=>['ERR_NAME_NOT_RESOLVED','ERR_CONNECTION','ERR_CERT','ERR_TIMED_OUT','ERR_NETWORK','ERR_PROXY','No QR code','Timeout','BrowserType.launch','BROWSER_ENGINE_NOT_READY','Worker','NotImplementedError','TargetClosedError','PermissionError','ModuleNotFoundError','FileNotFoundError'].find(key=>msg.includes(key))||'other'
function requireCheck(value) { if (!value) throw Error('check') }
try {
 browser=await chromium.launch({
  executablePath:process.env.LOCAL_CHROME_PATH||'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  headless:true,args:['--disable-sync','--disable-extensions','--disable-component-update','--disable-background-networking','--disable-breakpad','--disable-crash-reporter','--disk-cache-dir='+here('.cache/login-ui-test'),'--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1']
 })
 page=await browser.newPage({viewport:{width:1440,height:1000},locale:'zh-CN'})
 await page.route('**/*',r=>/^http:\/\/127\.0\.0\.1:1773[23]\//.test(r.request().url())?r.continue():r.abort())
 audit.phase='health'
 const health=await (await page.request.get('http://127.0.0.1:17734/health')).json()
 requireCheck(health.status==='ok'&&health.service==='automation-worker'&&health.event_loop.includes('Proactor'))
 audit.worker=true
 audit.phase='account-dialog'
 await page.goto(base+'/account',{waitUntil:'domcontentloaded'})
 await page.getByRole('button',{name:'添加账号',exact:true}).first().click({timeout:12000})
 const dialog=page.getByRole('dialog')
 const platform=dialog.getByRole('combobox').first()
 if(!(await platform.innerText()).includes('抖音')){
  await platform.click()
  await page.getByRole('option',{name:'抖音',exact:true}).click({timeout:5000})
 }
 audit.phase='generate'
 const start=Date.now()
 const generating=page.waitForResponse(r=>endpoint(r,'qrcode/generate')&&r.request().method()==='POST',{timeout})
 await dialog.getByRole('button',{name:'获取二维码',exact:true}).click({timeout:8000})
 const response=await generating
 audit.generateHttp=response.status()
 audit.generateMs=Date.now()-start
 const data=await response.json()
 if(!data.success){audit.failure=classify(JSON.stringify(data.detail||data.message||''));throw Error('check')}
 session=data.qr_id
 requireCheck(session)
 async function checkImage(){
   audit.phase='qr-image'
   const poll=page.waitForResponse(r=>endpoint(r,'qrcode/poll'),{timeout:17000}).catch(()=>null)
   const img=dialog.locator('img[alt="登录二维码"]')
   await img.waitFor({state:'visible',timeout:14500})
   const imageData=await img.evaluate(async el=>{
     await el.decode()
     return {width:el.naturalWidth,height:el.naturalHeight,src:el.src}
   })
   audit.imageSize=[imageData.width,imageData.height]
   requireCheck(imageData.width>=100&&imageData.height>=100)
   audit.phase='qr-geometry'
   const pixels=imageData.src.startsWith('data:image/')?Buffer.from(imageData.src.split(',')[1],'base64'):await img.screenshot()
   const detection=spawnSync(here('.cache/prism-venv/Scripts/python.exe'),['-B','-c',
     'import cv2,sys,numpy as np; a=cv2.imdecode(np.frombuffer(sys.stdin.buffer.read(),np.uint8),0); a=cv2.copyMakeBorder(a,40,40,40,40,cv2.BORDER_CONSTANT,value=255); sys.exit(0 if cv2.QRCodeDetector().detect(a)[0] else 1)'
   ],{input:pixels,windowsHide:true,timeout:10000})
   audit.qrDetected=detection.status===0
   requireCheck(audit.qrDetected)
   audit.phase='poll'
   const polled=await poll
   requireCheck(polled?.ok())
   const state=await polled.json()
   audit.waiting=state.success&&state.status==='waiting'
   requireCheck(audit.waiting)
 }
 await checkImage()
 audit.phase='refresh'
 const pending=page.waitForResponse(r=>endpoint(r,'qrcode/generate')&&r.request().method()==='POST',{timeout})
 await dialog.getByRole('button',{name:'刷新二维码',exact:true}).click({timeout:7500})
 const refreshed=await pending
 audit.refreshHttp=refreshed.status()
 const next=await refreshed.json()
 requireCheck(refreshed.ok()&&next.success&&next.qr_id===session&&next.qr_image)
 audit.sameSession=true
 await checkImage()
 audit.refreshVerified=true
 audit.phase='cancel'
 const cancelled=page.waitForResponse(r=>r.request().method()==='DELETE'&&endpoint(r,'sessions/'+session),{timeout:12000})
 await dialog.getByRole('button',{name:'结束登录会话',exact:true}).click()
 const ended=await cancelled
 audit.cancelled=ended.ok()&&(await ended.json()).success
 requireCheck(audit.cancelled)
 session=null
 audit.phase='complete'
 audit.success=true
} catch(err) {
 audit.failure??=classify(String(err))
 process.exitCode=1
} finally {
 if(session&&page)await page.request.delete(backend+'/api/v1/auth/sessions/'+encodeURIComponent(session),{timeout:10000}).catch(()=>{})
 if(browser)await browser.close()
 fs.writeFileSync(here('data/prism-login-check.json'),JSON.stringify(audit,null,2))
 console.log(JSON.stringify(audit))
}
