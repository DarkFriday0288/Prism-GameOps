// Real local inference through the Prism editor. Never submit a job or include account details.
import {chromium} from 'playwright-core'
import {writeFileSync} from 'node:fs'
import {here} from '../lib/paths.mjs'
const base='http://127.0.0.1:17733'
const report={phase:'launch',localOnly:true,services:null,errors:[]}
const check=ok=>{if(!ok)throw Error('check failed')}
let browser
try{
 browser=await chromium.launch({headless:true,executablePath:process.env.LOCAL_CHROME_PATH||'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
   args:['--disable-background-networking','--disable-component-update','--disable-sync','--disable-extensions','--disable-breakpad','--disable-crash-reporter','--disk-cache-dir='+here('.cache/inference-check'),'--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost']})
 const page=await browser.newPage({locale:'zh-CN',viewport:{width:1450,height:920},serviceWorkers:'block'})
 await page.route('**/*',r=>{
   const req=r.request()
   if(req.method()==='POST'&&req.url()===base+'/api/v1/ai/chat'){
     const data=req.postDataJSON()
     report.localOnly=!!data.local_only&&!!data.structured_output&&!/account|budget/.test(JSON.stringify(data))
     return report.localOnly?r.continue():r.abort()
   }
   return /^http:\/\/127\.0\.0\.1:1773[23]\//.test(req.url())&&['GET','HEAD','OPTIONS'].includes(req.method())?r.continue():r.abort()
 })
 page.on('pageerror',e=>report.errors.push(e.name))
 report.phase='runtime'
 await page.goto(base+'/gameops',{waitUntil:'domcontentloaded'})
 await page.getByRole('button',{name:'检查本机服务'}).click()
 await page.getByRole('button',{name:'重新检查'}).waitFor()
 await page.locator('[role=dialog] [role=status]').filter({hasText:/服务已连接/}).waitFor({timeout:12000})
 report.services=await page.getByRole('dialog').getByText('已连接',{exact:true}).count()
 check(report.services===8)
 await page.keyboard.press('Escape')
 await page.getByRole('dialog').waitFor({state:'hidden'})
 report.phase='draft'
 await page.getByRole('button',{name:'新建任务'}).click()
 const dialog=page.getByRole('dialog')
 const title=dialog.locator('input[name=title]')
 const lines=dialog.locator('input[name=copy]')
 const snapshot=async()=>[await title.inputValue(),...(await lines.evaluateAll(nodes=>nodes.map(n=>n.value)))]
 const before=await snapshot()
 const start=Date.now()
 const pending=page.waitForResponse(r=>r.url()===base+'/api/v1/ai/chat',{timeout:86000})
 await dialog.getByRole('button',{name:'本机 AI 改写'}).click()
 report.http=(await pending).status()
 report.responseMs=Date.now()-start
 const undo=dialog.getByRole('button',{name:'还原上版'})
 await undo.waitFor({timeout:6000})
 const draft=await snapshot()
 report.lengths=draft.map(s=>s.length)
 check(draft.length===5&&draft.every((s,i)=>s.trim().length&&s.length<=(i?22:30)))
 check(draft.join('')!==before.join(''))
 report.phase='restore'
 await undo.click()
 check((await snapshot()).join('')===before.join(''))
 check(report.errors.length===0&&report.localOnly)
 report.phase='done'
}catch(error){report.failure=error.name;process.exitCode=1}
finally{
 if(browser)await browser.close()
 writeFileSync(here('data/prism-inference-check.json'),JSON.stringify(report,null,2))
 console.log(JSON.stringify(report))
}
