// Audit every local sidebar route, including dynamic platform tabs. Only keep counts and route names.
import {chromium} from 'playwright-core'
import {readFileSync, writeFileSync} from 'node:fs'
import {here} from '../lib/paths.mjs'
const base='http://127.0.0.1:17733'
const links=readFileSync(here('Prism/prism_frontend/src/components/layout/sidebar-new.tsx'),'utf8')
const routes=new Set([...links.matchAll(/href:\s*"(\/[a-z0-9/-]+)"/g)].map(m=>m[1]))
for(const url of ['/','/ai-agent/settings','/ai-agent/prompts','/materials/groups','/publish/distribution','/tasks/verification','/tasks/distribution','/tasks/publish','/analytics/trends','/campaigns'])routes.add(url)
const report={routes:[],defects:[]}
const browser=await chromium.launch({headless:true,executablePath:process.env.LOCAL_CHROME_PATH||'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
 args:['--disable-background-networking','--disable-component-update','--disable-sync','--disable-extensions','--disable-breakpad','--disable-crash-reporter','--disk-cache-dir='+here('.cache/route-check'),'--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost']})
async function probe(url){
 const page=await browser.newPage({locale:'zh-CN',viewport:{width:1490,height:960},serviceWorkers:'block'})
 const item={route:url,errors:[],controls:0}
 const ok=/^http:\/\/127\.0\.0\.1:(1773[12345]|9119|5173|8787)\//
 await page.route('**/*',r=>{
   const req=r.request()
   if (!ok.test(req.url()))return r.abort()
   if (!['GET','HEAD','OPTIONS'].includes(req.method())&&!['/api/v1/persona/dashboard/start','/api/ws-ticket'].includes(new URL(req.url()).pathname))return r.abort()
   return r.continue()
 })
 page.on('pageerror',e=>item.errors.push([e.name,e.message.match(/Minified React error #\d+|Hydration failed|is not a function|is not defined|Cannot read properties of (?:null|undefined)/)?.[0]??'unclassified']))
 page.on('response',r=>{if(ok.test(r.url())&&r.status()>=400){
   const path=new URL(r.url()).pathname
   const stem=path.split('/').slice(0,5).map(part=>/^[a-z-]{0,24}$|^v1$/.test(part)?part:'*').join('/')
   item.errors.push([stem,r.status()])
 }})
 try{
   const res=await page.goto(base+url,{waitUntil:'domcontentloaded',timeout:25000})
   item.http=res.status()
   await page.waitForTimeout(url==='/persona'||url==='/ai-agent'?4300:1700)
   const main=page.locator('main').first()
   const frame=main.locator('iframe:visible').first()
   const view=(await frame.count())?frame.contentFrame().locator('body'):main
   let text=await view.innerText({timeout:6000})
   for(let wait=0;!text.trim()&&wait<24;wait++){
     await page.waitForTimeout(350)
     text=await view.innerText({timeout:2000})
   }
   item.size=text.trim().length
   item.controls=await view.locator('button:visible, input:visible, a:visible, [role="button"]:visible').count()
   const problem=text.match(/Application error|Internal Server Error|请求失败|读取失败|加载失败|连接失败|连接错误|启动失败|无法连接|拒绝连接|服务不可用|加载异常|ERR_CONNECTION|运行异常|未启用|暂不支持|不可用|缺少依赖|Failed to fetch|404 Not Found|尚未启动|正在启动/)
   if(problem){
     const phrase=text.slice(Math.max(0,problem.index-18),problem.index+problem[0].length+12)
     if(!phrase.includes('macOS 不可用'))item.warning=phrase.replace(/[^\u4e00-\u9fa5\s，。]/g,'').trim()||problem[0]
   }
   if(!item.size)item.errors.push('empty')
 }catch(e){item.errors.push(e.name)}
 finally{await page.close()}
 report.routes.push(item)
 if(item.errors.length||item.http>=400||item.warning)report.defects.push(item)
}
try{
 const list=[...routes].filter(url=>!process.argv.includes('--skip-persona')||url!='/persona')
 const selected=process.argv.filter(a=>a.startsWith('/'))
 const todo=selected.length?list.filter(url=>selected.includes(url)):list
 for(let i=0;i<todo.length;i+=3)await Promise.all(todo.slice(i,i+3).map(probe))
}finally{
 await browser.close()
 writeFileSync(here('data/prism-routes-check.json'),JSON.stringify(report,null,2))
 console.log(JSON.stringify({count:report.routes.length,check:report.defects}))
 if(report.defects.some(x=>x.errors.length||x.http>=400))process.exitCode=1
}
