// Drive the real dashboard's xterm. Record no session IDs, tokens or transcripts.
import {chromium} from 'playwright-core'
import {randomInt} from 'node:crypto'
import {stripVTControlCharacters} from 'node:util'
import {writeFileSync} from 'node:fs'
import {here} from '../lib/paths.mjs'
const terminalOnly=process.argv.includes('--terminal')
const report={phase:'launch',model:false,terminal:false,replied:false,errors:[]}
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms))
const until=async(test,ms)=>{
 const stop=Date.now()+ms
 do {if(await test())return; await pause(250)} while(Date.now()<stop)
 throw Error('timeout')
}
let browser,output='',closed=false,reply=null,stats=false
try{
 browser=await chromium.launch({headless:true,executablePath:process.env.LOCAL_CHROME_PATH||'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  args:['--disable-background-networking','--disable-component-update','--disable-sync','--disable-extensions','--disable-breakpad','--disable-crash-reporter','--disk-cache-dir='+here('.cache/chat-check'),'--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost']})
 const page=await browser.newPage({locale:'zh-CN',viewport:{width:1660,height:990}})
 await page.route('**/*',r=>/^http:\/\/127\.0\.0\.1:(9119|1773[23])\//.test(r.request().url())?r.continue():r.abort())
 page.on('websocket',socket=>{
   const path=new URL(socket.url()).pathname
   if(path==='/api/events'){
     socket.on('framereceived',({payload})=>{
       let evt
       try {evt=JSON.parse(payload.toString()).params} catch{return}
       if(!evt||report.phase!=='inference')return
       if(evt.type==='message.complete'){
         reply=evt.payload?.text??''
         report.finish=evt.payload?.status
         report.length=reply.length
       }
       if(evt.type==='tool.complete'&&JSON.stringify(evt.payload).includes('gameops_state'))stats=true
     })
   }
   if(path==='/api/pty'){
     output='';closed=false
     socket.on('framereceived',({payload})=>{
       output=(output+stripVTControlCharacters(payload.toString())).slice(-90000)
     })
     socket.on('close',()=>closed=true)
   }
 })
 page.on('pageerror',e=>report.errors.push(e.name))
 report.phase='open'
 await page.goto('http://127.0.0.1:17733/ai-agent',{waitUntil:'domcontentloaded'})
 const frame=page.frameLocator('iframe[title="Hermes Dashboard"]')
 const chat=frame.locator('a[href$="/chat"]:visible').first()
 await chat.waitFor({timeout:18000})
 report.phase='terminal'
 await chat.click()
 const input=frame.locator('textarea.xterm-helper-textarea').first()
 await input.waitFor({state:'attached',timeout:12000})
 await until(()=>/qwen3-4b/i.test(output),20000)
 report.terminal=!closed&&!/Chat unavailable|Chat failed to start|Setup Required/i.test(output)
 report.phase='sidebar'
 await until(async()=>/qwen3-4b|agent init failed|Chat disconnected/i.test(await frame.locator('body').innerText()),16000)
 await pause(500)
 const body=await frame.locator('body').innerText()
 report.model=!/agent init failed|No inference provider|Chat disconnected/.test(body)
 report.sidebar=/qwen3-4b/i.test(body)
 if(!report.sidebar)throw Error('model')
 if(!report.model||!report.terminal||report.errors.length)throw Error('not ready')
 if(!terminalOnly){
   report.phase='inference'
   const subject=['珊瑚','海岛','灯塔','星河'][randomInt(4)]
   const expected=subject+'航线'
   const prompt='请把“'+subject+'”和“航线”两个词拼成一个四字游戏标题，直接输出这四个字。'
   const start=Date.now()
   output=''
   await input.focus()
   await page.keyboard.insertText(prompt)
   await pause(650)
   await page.keyboard.press('Enter')
   await until(()=>reply!==null||/Chat unavailable|Chat failed to start/i.test(output),80000)
   report.toolUsedForChat=stats
   if(stats||report.finish!=='complete'||!reply?.includes(expected))throw Error('inference')
   report.phase='paint'
   await until(()=>output.replace(/\s/g,'').includes(expected),4000)
   report.phase='inference'
   report.responseMs=Date.now()-start
   report.replied=true
   if(process.argv.includes('--stats')){
     await pause(800)
     reply=null
     await input.focus()
     await page.keyboard.insertText('请调用 gameops_state 查询本机游戏投放任务统计，只回复本地任务总数，格式为“任务数”加阿拉伯数字。')
     await pause(550)
     await page.keyboard.press('Enter')
     await until(()=>reply!==null,70000)
     report.stats=stats
     report.countMatches=false
     if(stats){
       const response=await page.request.get('http://127.0.0.1:17733/api/v1/gameops/state')
       const data=await response.json()
       report.countMatches=Array.isArray(data.jobs)&&!!reply.match(/\d+/g)?.includes(String(data.jobs.length))
     }
     if(!report.countMatches||report.finish!=='complete')throw Error('stats')
   }
 }
 if(closed)throw Error('closed')
 report.phase='done'
}catch(e){
 report.failure=e.name
 report.closed=closed
 report.received=output.length
 report.diagnostics=['Chat unavailable','Chat failed to start','ERR_ACCESS_DENIED','Setup Required','Error','gateway','Qwen3','Access to this API','TypeError','Permission denied','Cannot find module','No inference provider','合计'].filter(x=>output.toLowerCase().includes(x.toLowerCase()))
 process.exitCode=1
}finally{
 if(browser)await browser.close()
 writeFileSync(here('data/prism-chat'+(terminalOnly?'-terminal':'')+'-check.json'),JSON.stringify(report,null,2))
 console.log(JSON.stringify(report))
}
