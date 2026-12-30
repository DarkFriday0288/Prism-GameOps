// Exercise the built pages only. Every API call, including the save, is synthetic.
import fs from 'node:fs'
import path from 'node:path'
import {fileURLToPath} from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const at = (...parts) => path.join(root, ...parts)
const scratch = at('.cache', 'drafts-ui')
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
const report = {ready: false, phase: 'launch', checks: [], cancels: 0, batches: 0, unexpected: 0, pageErrors: 0}
function verify(ok, name) {
  if (!ok) { report.failedCheck = name; throw new Error(name) }
  report.checks.push(name)
}
const created = '2031-02-14T11:20:00+08:00'
const states = {
  'mock-waiting': 'pending', 'mock-running': 'running', 'mock-done': 'success',
  'mock-race': 'retry', 'mock-uncertain': 'scheduled', 'mock-batch': 'pending'
}
const statuses = () => Object.entries(states)
let browser
async function intercept(route) {
  const req = route.request()
  const url = new URL(req.url())
  const p = url.pathname.replace(/\/$/, '')
  const method = req.method()
  const reject = () => { report.unexpected++; return route.abort() }
  const json = (body, status = 200) => route.fulfill({status, json: body,
    headers: {'Cache-Control': 'no-store', 'Access-Control-Allow-Origin': site}})
  if (url.origin !== site && url.origin !== 'http://127.0.0.1:17732') return route.abort()
  if (method === 'GET' && url.origin === site && (p.startsWith('/_next/static/') ||
      (['/tasks', '/tasks/publish'].includes(p) && req.resourceType() === 'document'))) {
    const response = await route.fetch({maxRedirects: 0})
    if (!response.ok()) return reject()
    return route.fulfill({response})
  }
  if (method === 'GET' && p === '/api/v1/tasks/list') {
    return json({success: true, data: statuses().map(([id, status]) => ({
      task_id: id, status, created_at: created, retry_count: 0, task_type: 'publish',
      data: {title: id, account_id: 'fake', platform: 3},
    }))})
  }
  if (method === 'GET' && p === '/api/tasks') {
    return json({code: 200, msg: null, data: statuses().map(([id, status]) => ({
      id, title: id, status, createdAt: created, platform: '抖音', account: 'fake', material: 'mock.mp4', source: 'queue',
    }))})
  }
  if (method === 'POST' && p.startsWith('/api/v1/tasks/cancel/') && url.origin === site && !url.search) {
    const id = decodeURIComponent(p.split('/').at(-1))
    report.cancels++
    if (id === 'mock-race') {
      states[id] = 'running'
      return json({detail: '已执行'}, 409)
    }
    if (id === 'mock-uncertain') return json({success: true, task_id: id, status: 'running'})
    if (id !== 'mock-waiting' || states[id] !== 'pending') return reject()
    states[id] = 'cancelled'
    return json({success: true, task_id: id, status: 'cancelled'})
  }
  if (method === 'POST' && p === '/api/v1/tasks/batch/cancel' && url.origin === site && !url.search) {
    const ids = req.postDataJSON().task_ids
    if (!Array.isArray(ids) || ids.length !== 2 || !ids.includes('mock-uncertain') || !ids.includes('mock-batch')) return reject()
    report.batches++
    states['mock-uncertain'] = 'success'
    states['mock-batch'] = 'cancelled'
    return json({success: false, success_count: 1, failed_count: 1, cancelled_ids: ['mock-batch'], errors: ['已完成']})
  }
  if (p.startsWith('/api/')) {
    if (method !== 'GET' && /cancel|tasks|auth|publish|login|sms|accounts|gameops/i.test(p)) return reject()
    return json({status: 'success', success: true, data: [], result: {}, workspaces: []})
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
    '--disable-breakpad', '--disable-crash-reporter', '--no-proxy-server', '--mute-audio',
    '--disk-cache-dir=' + path.join(scratch, 'browser-cache'),
    '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'
  ]})
  const context = await browser.newContext({locale: 'zh-CN', serviceWorkers: 'block', viewport: {width: 1440, height: 950}})
  await context.route('**/*', route => intercept(route).catch(async error => {
    report.unexpected++
    report.routeFailure = error.name
    await route.abort().catch(() => {})
  }))
  await context.routeWebSocket('**/*', socket => socket.close())
  const page = await context.newPage()
  page.on('pageerror', () => { report.pageErrors++ })
  page.setDefaultTimeout(12000)
  page.on('dialog', dialog => dialog.type() === 'confirm' ? dialog.accept() : dialog.dismiss())
  const row = id => page.getByRole('row').filter({has: page.getByText(id, {exact: true})}).first()
  const cancel = id => row(id).getByRole('button', {name: '取消', exact: true})
  const visible = text => page.getByText(text, {exact: true}).first().waitFor()
  report.phase = 'eligibility'
  await page.goto(site + '/tasks/publish', {waitUntil: 'domcontentloaded', timeout: 25000})
  await row('mock-running').waitFor()
  await row('mock-done').waitFor()
  verify(!await cancel('mock-running').count() && !await cancel('mock-done').count(), 'running-and-complete-locked')
  report.phase = 'cancel'
  await cancel('mock-waiting').click()
  await row('mock-waiting').getByText('已取消').waitFor()
  verify(report.cancels === 1 && !await cancel('mock-waiting').count(), 'confirmed-and-refreshed')
  report.phase = 'race'
  await cancel('mock-race').click()
  await row('mock-race').getByText('执行中').waitFor()
  await visible('任务已开始执行、已结束或状态已变更，请核对平台结果')
  verify(!await cancel('mock-race').count(), 'worker-started-conflict')
  report.phase = 'invalid-receipt'
  await cancel('mock-uncertain').click()
  await visible('取消结果未确认，请刷新任务列表核对')
  verify(await cancel('mock-uncertain').isVisible(), 'no-false-success')
  report.phase = 'batch'
  await page.goto(site + '/tasks', {waitUntil: 'domcontentloaded', timeout: 25000})
  await row('mock-batch').waitFor()
  verify(!await row('mock-running').getByTitle('取消任务').count() &&
    !await page.getByText(/强制取消/).count(), 'no-forced-cancellation')
  await page.locator('thead').getByRole('checkbox').first().click()
  await page.getByRole('button', {name: /取消待执行任务.*2/}).click()
  await visible('已取消 1 个，未取消 1 个')
  await row('mock-batch').getByText('已取消').waitFor()
  verify(report.cancels === 3 && report.batches === 1 && !report.pageErrors && !report.unexpected,
    'batch-filtered-and-partial-receipt')
  report.ready = true
  report.phase = 'done'
} catch (error) {
  report.failure = error.name
  process.exitCode = 1
} finally {
  await browser?.close()
  fs.mkdirSync(at('data'), {recursive: true})
  fs.writeFileSync(at('data', 'prism-cancel-check.json'), JSON.stringify(report, null, 2))
  console.log(JSON.stringify(report))
}
