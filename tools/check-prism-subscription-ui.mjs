// Exercise the built /persona-proxy client. Only the page document and Next
// static assets can reach the local web server. Every API response is synthetic.
import fs from 'node:fs'
import path from 'node:path'
import {fileURLToPath} from 'node:url'
import {setTimeout as delay} from 'node:timers/promises'

const root = fileURLToPath(new URL('../', import.meta.url))
const at = (...parts) => path.join(root, ...parts)
const scratch = at('.cache', 'subscription-ui')
const envDirs = {
  TMP: 'tmp', TEMP: 'tmp', TMPDIR: 'tmp', USERPROFILE: 'home', HOME: 'home',
  APPDATA: 'home/AppData/Roaming', LOCALAPPDATA: 'home/AppData/Local',
  XDG_CACHE_HOME: 'cache', PLAYWRIGHT_BROWSERS_PATH: 'browsers'
}
for (const [key, name] of Object.entries(envDirs)) {
  process.env[key] = path.join(scratch, name)
  fs.mkdirSync(process.env[key], {recursive: true})
}
if (process.platform === 'win32') {
  process.env.HOMEDRIVE = path.parse(process.env.HOME).root.slice(0, 2)
  process.env.HOMEPATH = process.env.HOME.slice(2)
}
const site = 'http://127.0.0.1:17733'
const gateway = '/api/v1/persona-proxy'
const marker = 'simulated-private-value'
const link = 'https://feed.example.invalid/example?fixture=' + marker
const content = 'proxies:\n  - {name: 示例, type: http, server: fixture.invalid, port: 8080}\n'
const report = {ready: false, phase: 'launch', checks: [], statusQueries: 0, imports: 0, unexpected: 0, pageErrors: 0}
const verify = (ok, name) => {
  if (!ok) {
    report.failedCheck = name
    throw new Error(name)
  }
  report.checks.push(name)
}
const eventual = async (condition, limit = 4000) => {
  const deadline = Date.now() + limit
  do {
    if (await condition()) return true
    await delay(40)
  } while (Date.now() < deadline)
  return false
}
function gate() {
  let release
  const done = new Promise(resolve => { release = resolve })
  return {done, release, reached: false}
}
function browserPath() {
  if (process.env.LOCAL_CHROME_PATH) return process.env.LOCAL_CHROME_PATH
  const versions = at('data', 'prism', 'runtime', 'components', 'browsers', 'local', 'versions')
  return fs.readdirSync(versions).filter(v => /^\d+(\.\d+){3}$/.test(v))
    .sort((a, b) => b.localeCompare(a, 'en', {numeric: true}))
    .map(v => path.join(versions, v, 'Application', 'chrome.exe')).find(p => fs.existsSync(p))
}

let browser, pending, blockedRefresh, plan, nodeName
const syntheticStatus = () => ({
  controller_ok: true,
  port_map: nodeName ? {[nodeName]: 8001} : {},
  ports: nodeName ? {[nodeName]: true} : {},
  updated_at: nodeName ? '2026-01-01 12:00:00' : ''
})
async function intercept(route) {
  const req = route.request()
  const url = new URL(req.url())
  const p = url.pathname.replace(/\/$/, '')
  const method = req.method()
  const cors = {'Access-Control-Allow-Origin': site, 'Access-Control-Allow-Methods': 'GET, PUT, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type', 'Cache-Control': 'no-store'}
  const json = (body, status = 200) => route.fulfill({status, headers: cors, json: body})
  if (p.startsWith(gateway)) {
    if (method === 'OPTIONS') return route.fulfill({status: 204, headers: cors})
    if (method === 'GET' && p === gateway) {
      report.statusQueries++
      const hold = blockedRefresh
      if (hold && nodeName === '模拟链接节点') {
        hold.reached = true
        await hold.done
      }
      return json({status: 'success', result: syntheticStatus()})
    }
    if (method !== 'PUT' || p !== gateway + '/subscription' || !plan) {
      report.unexpected++
      return route.abort()
    }
    report.imports++
    const action = plan
    plan = null
    const body = req.postDataJSON()
    const expected = action.startsWith('file') ? body.content === content : body.url === link
    if (!expected || Object.keys(body).length !== 1 || url.search) {
      report.unexpected++
      return route.abort()
    }
    if (action === 'stop' || action === 'timeout') {
      const hold = pending
      hold.reached = true
      await hold.done
      // This simulated successful reply must be ignored after cancellation.
      return json({status: 'success', result: {total_nodes: 99, reload: {ok: true}}}).catch(() => {})
    }
    if (action === 'failure') return json({detail: '诊断信息 ' + link}, 502)
    if (action === 'file-unconfirmed') {
      return json({status: 'success', result: {total_nodes: 1, reload: {ok: false}}})
    }
    nodeName = action === 'file-success' ? '模拟文件节点' : '模拟链接节点'
    return json({status: 'success', result: {total_nodes: 1, reload: {ok: true}}})
  }
  // Do not forward other backend traffic, iframe loads, or redirects either.
  if (p.startsWith('/api/')) return json({status: 'success', result: {}, data: [], workspaces: []})
  if (method === 'GET' && url.origin === site &&
      ((p === '/persona-proxy' && !url.search && req.resourceType() === 'document') || p.startsWith('/_next/static/'))) {
    const response = await route.fetch({maxRedirects: 0})
    if (response.ok()) return route.fulfill({response})
    report.unexpected++
    return route.abort()
  }
  if (req.resourceType() === 'document') return route.fulfill({contentType: 'text/html', body: '<!doctype html>'})
  return route.abort()
}

try {
  const {chromium} = await import('playwright-core')
  const executablePath = browserPath()
  verify(Boolean(executablePath && fs.existsSync(executablePath)), 'chromium')
  browser = await chromium.launch({headless: true, executablePath, args: [
    '--disable-background-networking', '--disable-component-update', '--disable-sync', '--disable-extensions',
    '--disable-breakpad', '--disable-crash-reporter', '--no-proxy-server',
    '--disk-cache-dir=' + path.join(scratch, 'browser-cache'),
    '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'
  ]})
  const context = await browser.newContext({locale: 'zh-CN', serviceWorkers: 'block',
    viewport: {width: 1440, height: 920}})
  await context.route('**/*', route => intercept(route).catch(async () => {
    report.unexpected++
    await route.abort().catch(() => {})
  }))
  await context.routeWebSocket('**/*', socket => socket.close())
  const page = await context.newPage()
  page.on('pageerror', () => { report.pageErrors++ })
  page.setDefaultTimeout(6500)
  await page.clock.install()
  const button = name => page.getByRole('button', {name, exact: true}).first()
  const visible = text => page.getByText(text).first().waitFor({state: 'visible'})
  const field = page.locator('#proxy-subscription')
  const noLeak = async () => !(await page.locator('body').innerText()).includes(marker)
  const retry = button('重试导入')
  report.phase = 'ready'
  await page.goto(site + '/persona-proxy', {waitUntil: 'domcontentloaded', timeout: 20000})
  await field.waitFor()
  await visible('在线')
  verify(report.statusQueries > 0 && await field.getAttribute('type') === 'password', 'masked-online')
  await field.click()
  await field.fill(link)

  for (const kind of ['stop', 'timeout']) {
    report.phase = kind
    pending = gate()
    plan = kind
    const previous = report.imports
    await (kind === 'stop' ? button('导入并生效') : retry).click()
    verify(await eventual(() => pending.reached), kind + '-request')
    await visible('正在导入')
    await visible(/最多等待\s*30\s*秒/)
    verify(await field.isDisabled() && await button('正在导入').isDisabled() &&
      await button('本地文件').isDisabled() && await noLeak(), kind + '-pending')
    if (kind === 'stop') {
      await page.clock.fastForward(9000)
      await visible(/已等待\s*[1-9]\d*\s*秒/)
      await visible('订阅下载较慢时')
      await button('停止等待').click()
      await visible('已停止等待')
    } else {
      await page.clock.fastForward(31000)
      await visible('等待超时')
    }
    await retry.waitFor()
    pending.release()
    await delay(120)
    verify(report.imports === previous + 1 && await retry.isEnabled() &&
      await field.inputValue() === link && !(await page.getByText('订阅已生效').count()),
      kind + '-retryable-no-stale-success')
  }

  report.phase = 'failure'
  plan = 'failure'
  await retry.click()
  await visible('导入失败')
  verify(await noLeak() && await field.inputValue() === link && await retry.isEnabled(), 'safe-failure')
  report.phase = 'retry-success'
  blockedRefresh = gate()
  plan = 'success'
  await retry.click()
  await visible('订阅已生效')
  verify(await eventual(() => blockedRefresh.reached), 'refresh-started')
  verify(await eventual(async () => await field.isEnabled() && await field.inputValue() === '' &&
    !(await page.getByText('正在导入').count()), 2500), 'success-independent-of-refresh')
  blockedRefresh.release()
  blockedRefresh = null
  await visible('模拟链接节点')

  report.phase = 'file-unconfirmed'
  await button('本地文件').click()
  const file = page.locator('#proxy-subscription-file')
  await file.setInputFiles({name: marker + '.yaml', mimeType: 'application/yaml', buffer: Buffer.from(content)})
  await visible('已选择文件')
  verify(await noLeak(), 'filename-hidden')
  plan = 'file-unconfirmed'
  await button('导入并生效').click()
  await retry.waitFor()
  verify(!plan && await file.evaluate(el => el.files.length === 1), 'reload-unconfirmed-retryable')
  report.phase = 'file-success'
  plan = 'file-success'
  await retry.click()
  await visible('模拟文件节点')
  verify(await file.evaluate(el => el.files.length === 0) && await noLeak(), 'file-success-cleared')
  verify(report.imports === 6 && !report.unexpected && !report.pageErrors, 'requests-and-errors')
  report.ready = true
  report.phase = 'done'
} catch (error) {
  report.failure = error.name
  process.exitCode = 1
} finally {
  pending?.release()
  blockedRefresh?.release()
  await browser?.close()
  fs.mkdirSync(at('data'), {recursive: true})
  fs.writeFileSync(at('data', 'prism-subscription-ui-check.json'), JSON.stringify(report, null, 2))
  console.log(JSON.stringify(report))
}
