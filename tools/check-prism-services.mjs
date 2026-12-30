// Read-only browser verification for the embedded Dashboard and proxy UI.
// Do not log cookies, tokens, response bodies, node names or user-provided URLs.
import {chromium} from 'playwright-core'
import fs from 'node:fs'
import {here} from '../lib/paths.mjs'
const base='http://127.0.0.1:17733'
const report={ready:false,phase:'launch',errors:[]}
const check=ok=>{if(!ok)throw Error('check failed')}
let browser
try{
 browser=await chromium.launch({headless:true,executablePath:process.env.LOCAL_CHROME_PATH||'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
   args:['--disable-background-networking','--disable-component-update','--disable-sync','--disable-extensions','--disable-breakpad','--disable-crash-reporter','--disk-cache-dir='+here('.cache/studio-check'),'--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost']})
 const page=await browser.newPage({locale:'zh-CN',viewport:{width:1450,height:920}})
 const local=/^http:\/\/(127\.0\.0\.1|localhost):(9119|1773[23])\//
 await page.route('**/*',r=>local.test(r.request().url())?r.continue():r.abort())
 page.on('pageerror',e=>report.errors.push(e.name))
 page.on('response',r=>{if(local.test(r.url())&&r.status()>=400){
    const u=new URL(r.url())
    report.errors.push([u.port,u.pathname.split('/').slice(0,3).join('/'),r.status()])
 }})
 report.phase='gateway'
 const gateway=await (await page.request.get(base+'/api/v1/persona-proxy')).json()
 report.gateway=gateway.result?.controller_ok===true
 report.nodeCount=Object.keys(gateway.result?.port_map||{}).length
 report.listening=Object.values(gateway.result?.ports||{}).filter(v=>v===true).length
 check(report.gateway&&!('subscription_url' in gateway.result))
 await page.goto(base+'/persona-proxy',{waitUntil:'domcontentloaded'})
 const field=page.locator('main input[type=password]').first()
 await field.waitFor({timeout:9000})
 await page.getByText('在线',{exact:true}).first().waitFor({timeout:7500})
 report.maskedInput=await field.isVisible()
 check(report.maskedInput)
 report.phase='runtime'
 const health=await (await page.request.get('http://127.0.0.1:9119/api/health')).json()
 report.health=health.ok
 report.version=String(health.version).match(/^[0-9.]+/)?.[0]
 const runtime=await page.request.get(base+'/api/v1/agent/config/hermes/runtime')
 report.runtimeHttp=runtime.status()
 const reply=await runtime.json()
 const rt=reply.data?.runtime??reply.data
 report.runtimeRunning=rt?.dashboard_running
 report.phase='dashboard'
 await page.goto(base+'/ai-agent',{waitUntil:'domcontentloaded'})
 const frame=page.frameLocator('iframe[title="Hermes Dashboard"]')
 await frame.locator('body').waitFor({timeout:18000})
 await frame.locator('button, [role=button], a').first().waitFor({state:'attached',timeout:14000})
 await page.waitForTimeout(2400)
 const body=await frame.locator('body').innerText()
 report.embedded=body.length>60&&!/ERR_CONNECTION|拒绝连接|404 Not Found|Internal Server Error|无法访问此网站/.test(body)
 report.controls=await frame.locator('button:visible,a:visible').count()
 check(report.runtimeRunning&&report.embedded&&report.controls>2)
 report.phase='done'
 report.ready=true
}catch(e){report.failure=e.name;process.exitCode=1}
finally{
 if(browser)await browser.close()
 fs.writeFileSync(here('data/prism-services-check.json'),JSON.stringify(report,null,2))
 console.log(JSON.stringify(report))
}
