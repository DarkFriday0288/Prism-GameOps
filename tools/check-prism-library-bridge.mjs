// Read the actual local fixture through both UI routes. Only allow de-duplication of that fixture.
import fs from 'node:fs'
import path from 'node:path'
import {fileURLToPath} from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const at = (...parts) => path.join(root, ...parts)
const scratch = at('.cache', 'library-bridge-ui')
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

const report={phase:'load',reads:[],errors:0,imports:0,blockedWrites:0}
const previous=JSON.parse(fs.readFileSync(at('data','prism-check.json'),'utf-8'))
const fixture=previous.render.id
if(!previous.libraryMatch||!Number.isSafeInteger(previous.materialId)||previous.render.frames!==450)throw Error('No verified demo')
let browser
try{
  const {chromium}=await import('playwright-core')
  browser=await chromium.launch({executablePath:browserPath(),headless:true,args:[
    '--disable-background-networking','--disable-component-update','--disable-sync','--disable-extensions',
    '--disable-breakpad','--disable-crash-reporter','--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1']})
  const page=await browser.newPage({locale:'zh-CN',viewport:{width:1510,height:930},serviceWorkers:'block'})
  page.setDefaultTimeout(15000)
  page.on('pageerror',()=>report.errors++)
  page.on('response',res=>{
    const url=new URL(res.url())
    for(const name of ['/api/materials','/api/v1/files/','/getFile'])if(url.pathname.startsWith(name))report.reads.push([name,res.status()])
  })
  await page.route('**/*',route=>{
    const req=route.request(),url=new URL(req.url()),path=url.pathname
    if(url.origin!==site)return route.abort()
    if(req.method()==='GET'||req.method()==='HEAD'){
      if(path.includes('account'))return route.fulfill({json:{success:true,data:[]}})
      return route.continue()
    }
    if(req.method()==='POST'&&path==='/api/v1/gameops/import'&&req.postDataJSON().id===fixture&&report.imports===0){
      report.imports++
      return route.continue()
    }
    report.blockedWrites++
    return route.abort()
  })
  await page.goto(site+'/gameops',{waitUntil:'domcontentloaded'})
  const jobs=(await (await page.request.get(site+'/api/v1/gameops/state')).json()).jobs
  const index=jobs.findIndex(item=>item.id===fixture&&item.state==='done')
  if(index<0)throw Error('No verified demo')
  await page.locator('aside button[aria-pressed]').nth(index).click()
  await page.locator('video[src*="'+fixture+'"]').first().waitFor()
  report.phase='import'
  const wait=page.waitForResponse(res=>res.url()===site+'/api/v1/gameops/import')
  await page.getByRole('button',{name:'导入 Prism 素材库'}).click()
  const item=await (await wait).json()
  if(!item.duplicate||item.fileId!==previous.materialId)throw Error('unexpected-library-result')
  report.phase='handoff'
  await page.getByRole('link',{name:'用此视频进入矩阵发布'}).click()
  await page.waitForURL(site+'/publish/matrix?material='+item.fileId)
  report.phase='verify'
  await page.getByText('已选中入库视频 #'+item.fileId,{exact:false}).first().waitFor()
  if(report.errors||report.blockedWrites||!report.reads.some(([path,http])=>path==='/getFile'&&http===206))throw Error('checks')
  report.phase='done'
}catch(e){
  report.failure=e.name
  process.exitCode=1
}finally{
  await browser?.close()
  fs.writeFileSync(at('data','prism-library-bridge-check.json'),JSON.stringify(report,null,2))
  console.log(JSON.stringify(report))
}
