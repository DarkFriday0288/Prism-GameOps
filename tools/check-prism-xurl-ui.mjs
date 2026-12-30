// Exercise the built pages only. Every API call, including the save, is synthetic.
import fs from 'node:fs'
import path from 'node:path'
import {fileURLToPath} from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const at = (...parts) => path.join(root, ...parts)
const scratch = at('.cache', 'xurl-ui')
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
import assert from 'node:assert/strict'

let browser
const report = {phase:'launch', login:0, whoami:0, bind:0, unexpected:0, errors:0, checks:[]}
try {
  const {chromium} = await import('playwright-core')
  browser = await chromium.launch({headless:true,executablePath:browserPath(),args:[
    '--disable-background-networking','--disable-component-update','--disable-sync','--disable-extensions',
    '--disable-breakpad','--disable-crash-reporter','--no-proxy-server',
    '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1']})
  const page = await browser.newPage({locale:'zh-CN',serviceWorkers:'block',viewport:{width:1440,height:980}})
  page.setDefaultTimeout(8000)
  page.on('pageerror',()=>report.errors++)
  await page.route('**/*',route=>{
    const r=route.request(), url=new URL(r.url())
    const p=url.pathname
    if(url.origin!==site)return route.abort()
    if(r.method()==='GET'&&(p==='/account'||p.startsWith('/_next/')||r.resourceType()==='image'||r.resourceType()==='font'))return route.continue()
    const command = p.match(/^\/api\/v1\/accounts\/twitter\/(login|whoami|bind)$/)?.[1]
    if(command&&r.method()==='POST'){
      const form=r.postDataJSON()
      if(form.app!=='fixture'||(command==='bind'&&form.handle!=='sample_user'))report.unexpected++
      report[command]++
      return route.fulfill({json:{success:true,data:{ok:true,handle:'sample_user',app:'fixture'}}})
    }
    if(r.method()!=='GET')report.unexpected++
    return route.fulfill({json:{success:true,data:[],result:[]}})
  })
  report.phase='open'
  await page.goto(site+'/account',{waitUntil:'domcontentloaded'})
  await page.getByRole('button',{name:'添加账号',exact:true}).first().click()
  const panel=page.getByRole('dialog')
  await panel.getByRole('combobox').first().click()
  await page.getByRole('option',{name:'推特',exact:true}).click()
  report.phase='start'
  const button=name=>panel.getByRole('button',{name,exact:true})
  const app=panel.getByPlaceholder('my-app')
  await panel.getByText('prism-xurl.cmd',{exact:true}).waitFor()
  report.phase='fill'
  await app.fill('fixture')
  assert.ok(await button('绑定账号').isDisabled())
  report.checks.push('requires-identity')
  await button('登录 X 账号（浏览器）').click()
  await button('停止等待').waitFor()
  assert.ok(await app.isDisabled() && await button('绑定账号').isDisabled())
  await button('停止等待').click()
  report.checks.push('cancel')
  report.phase='identity'
  await button('检测').click()
  await panel.getByText('@sample_user',{exact:true}).waitFor()
  await app.fill('changed')
  assert.ok(await button('绑定账号').isDisabled())
  report.checks.push('changed-app-clears-identity')
  await app.fill('fixture')
  await app.press('Enter')
  await panel.getByText('@sample_user',{exact:true}).waitFor()
  assert.equal(report.bind,0)
  report.phase='bind'
  const bound=page.waitForResponse(r=>new URL(r.url()).pathname.endsWith('/twitter/bind'))
  await button('绑定账号').click()
  await bound
  assert.equal(report.bind,1)
  assert.equal(report.whoami,2)
  assert.equal(report.unexpected+report.errors,0)
  report.checks.push('explicit-bind-to-verified-user')
  report.phase='done'
} catch(e) {
  report.failure=e.name
  console.log(e.message?.split('\n').slice(0,3).join(' '))
  process.exitCode=1
} finally {
  await browser?.close()
  fs.writeFileSync(at('data','prism-xurl-ui-check.json'),JSON.stringify(report,null,2))
  console.log(JSON.stringify(report))
}
