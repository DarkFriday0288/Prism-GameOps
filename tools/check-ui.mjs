import {here} from '../lib/paths.mjs'
import {chromium} from 'playwright-core'
import assert from 'node:assert/strict'
import fs from 'node:fs'
const home='http://127.0.0.1:17731'
const browser=await chromium.launch({executablePath:'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',headless:true,
 args:['--disable-background-networking','--disable-component-update','--disable-sync','--no-default-browser-check','--disable-extensions','--disable-breakpad','--disable-crash-reporter','--disk-cache-dir='+here('.cache/chrome-cache'),'--disable-features=OptimizationHints,MediaRouter,Translate','--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1']})
try {
 const page=await browser.newPage({viewport:{width:1360,height:970},locale:'zh-CN'})
 const errors=[]
 page.on('pageerror',e=>errors.push(e.message))
 page.on('console',m=>{if(m.type()==='error')errors.push(m.text())})
 await page.route('**/*',r=>r.request().url().startsWith(home+'/')?r.continue():r.abort())
 await page.goto(home)
 await page.waitForSelector('video',{timeout:10000})
 const checkMedia=async()=>{
  const info=await page.locator('video').evaluate(async v=>{v.muted=true;await v.play();v.pause();return [v.videoWidth,v.videoHeight,Math.round(v.duration)]})
  assert.deepEqual(info,[720,1280,15])
 }
 await checkMedia()
 await page.click('#new')
 await page.waitForSelector('#dialog[open]')
 assert.equal(await page.locator('.account').count(),3)
 await page.click('#add')
 await page.locator('.account input').last().fill('试航组 02')
 await page.selectOption('#variant','1')
 await page.fill('#budget','120.50')
 await page.screenshot({path:here('data/new-task.png')})
 if(process.argv.includes('--create')){
  await page.click('#submit')
  await page.waitForSelector('#dialog[open]',{state:'hidden'})
  await page.waitForFunction(()=>document.querySelector('.job.focus')?.innerText.includes('暮色领航'))
  await page.waitForFunction(()=>!!document.querySelector('#detail .done, #detail .failed'),null,{timeout:190000})
  assert.equal(await page.locator('#detail .failed').count(),0,await page.locator('#detail').innerText())
  assert.equal(await page.locator('#detail .ok').count(),4)
  assert.ok((await page.locator('#detail').innerText()).includes('120.50'))
  await checkMedia()
 }else await page.click('#close')
 await page.reload()
 await page.waitForSelector('#detail .done')
 await page.evaluate(()=>document.fonts.ready)
 await page.screenshot({path:here('data/console.png'),fullPage:true})
 await page.setViewportSize({width:390,height:844})
 await page.screenshot({path:here('data/mobile.png'),fullPage:true})
 assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true)
 assert.deepEqual(errors,[])
 const state=await (await page.request.get(home+'/api/state')).json()
 console.log(state.jobs.map(j=>[j.id,j.state,j.posts.length,j.ad?.status,j.ad?.actualSpendFen]))
}finally{await browser.close()}
