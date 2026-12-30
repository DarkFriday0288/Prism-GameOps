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
const report = {ready: false, phase: 'launch', checks: [], saves: 0, listReads: 0, detailReads: 0,
  publicationAttempts: 0, unexpected: 0, pageErrors: 0}
function verify(ok, name) {
  if (!ok) {
    report.failedCheck = name
    throw new Error(name)
  }
  report.checks.push(name)
}

const title = '海岛练习片'
const platforms = ['douyin', 'channels']
const accounts = platforms.map((platform, idx) => ({
  platform, id: 'demo-' + platform, name: '演示账号' + idx, status: '正常', login_status: 'valid'
}))
const video = {id: '501', type: 'video', filename: 'island-demo.mp4', status: 'pending',
  uploadTime: '2026-02-14 12:00:00', filesize: 1, fileUrl: site + '/fixture.mp4'}
const editor = {
  title, tags: ['海岛', '练习'], scheduled: true, intervalMode: 'video_first', intervalControlEnabled: true,
  intervalSeconds: 240, randomOffsetSeconds: 0, videosPerDay: 1,
  assignmentStrategy: 'all_per_account', onePerAccountMode: 'round_robin'
}
const date = '2099-05-14'
const summary = {
  plan_id: 41, name: title, platforms, status: 'draft', package_count: 2, goal_type: 'matrix_publish',
  remark: '海岛 练习', start_date: date, end_date: date
}
const plan = {...summary, packages: platforms.map((platform, idx) => ({
  package_id: 70 + idx, plan_id: 41, platform, status: 'draft', name: '海岛分组' + idx,
  account_ids_scope: [accounts[idx].id], material_ids_scope: [video.id],
  time_strategy: {mode: 'once', date, time_points: ['16:20'], editor},
}))}
let browser, saved
async function intercept(route) {
  const req = route.request()
  const url = new URL(req.url())
  const p = url.pathname.replace(/\/$/, '')
  const method = req.method()
  const reject = () => { report.unexpected++; return route.abort() }
  const json = (body, status = 200) => route.fulfill({status, json: body,
    headers: {'Cache-Control': 'no-store', 'Access-Control-Allow-Origin': site}})
  const success = result => json({status: 'success', result: {success: true, ...result}})
  if (method !== 'GET' && /^\/api\/.*(publish|generate-tasks|send.sms|\/login|\/auth\/)/i.test(p)) {
    report.publicationAttempts++
    return reject()
  }
  if (url.origin !== site && url.origin !== 'http://127.0.0.1:17732') return route.abort()
  if (method === 'GET' && url.origin === site &&
      (p.startsWith('/_next/static/') || (['/campaigns', '/publish/matrix'].includes(p) &&
        (req.resourceType() === 'document' || req.headers().rsc === '1')))) {
    const response = await route.fetch({maxRedirects: 0})
    if (!response.ok()) return reject()
    return route.fulfill({response})
  }
  if (method === 'GET' && p === '/api/v1/campaigns/list') return success({items: []})
  if (method === 'GET' && p === '/api/v1/plans') {
    report.listReads++
    return success({items: [summary]})
  }
  if (method === 'GET' && p === '/api/v1/plans/41') {
    report.detailReads++
    return success({plan})
  }
  if (method === 'GET' && p === '/api/accounts') return json({code: 200, msg: null, data: accounts})
  if (method === 'GET' && p === '/api/materials') return json({code: 200, msg: null, data: {total: 1, data: [video]}})
  if (method === 'GET' && /^\/api\/v1\/files\/501\/(first-frame|presets)$/.test(p)) return json({data: {}})
  if (method === 'POST' && p === '/api/v1/plans' && url.origin === site) {
    saved = req.postDataJSON()
    report.saves++
    if (report.saves === 1) return success({plan_id: 0, package_ids: []})
    if (report.saves === 2) return success({plan_id: 42, package_ids: [81, 82]})
    return reject()
  }
  if (p.startsWith('/api/')) {
    if (method !== 'GET' && /plans|task-packages|campaigns/.test(p)) return reject()
    return json({status: 'success', success: true, result: {}, data: [], workspaces: []})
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
  report.phase = 'expand'
  await page.goto(site + '/campaigns#matrix-drafts', {waitUntil: 'domcontentloaded', timeout: 25000})
  const panel = page.locator('#matrix-drafts')
  await panel.getByRole('button', {name: /海岛练习片/}).click()
  const restore = panel.getByRole('link', {name: '载入矩阵编辑器'})
  await restore.waitFor()
  verify(report.listReads > 0 && report.detailReads > 0 &&
    await panel.getByRole('link', {name: '编辑此任务包'}).count() === 2, 'two-packages')
  report.phase = 'restore'
  await restore.click()
  await page.waitForURL(site + '/publish/matrix?draft=41')
  await page.getByText(/已载入草稿 #41 的可用账号和素材/).first().waitFor()
  const save = page.getByRole('button', {name: '存为本地草稿'})
  verify(await save.isEnabled() && await page.getByRole('button', {name: '提交所选任务'}).isVisible(), 'editable')
  report.phase = 'invalid-receipt'
  await save.click()
  await page.getByText('未能确认草稿数据，请刷新列表核对', {exact: true}).first().waitFor()
  verify(report.saves === 1 && !await page.getByText(/草稿 #0 已保存/).count(), 'reject-empty-id')
  report.phase = 'retry'
  await save.click()
  await page.getByText('草稿 #42 已保存', {exact: true}).first().waitFor()
  verify(report.saves === 2 && saved.name === title && saved.goal_type === 'matrix_publish'
    && saved.packages.length === 2 && saved.start_date === date, 'save-transaction')
  verify(saved.packages.every((pkg, i) => pkg.platform === platforms[i] && pkg.account_ids.length === 1
    && pkg.account_ids[0] === accounts[i].id && pkg.material_ids.length === 1 && pkg.material_ids[0] === video.id
    && pkg.time_strategy.time_points[0] === '16:20' && pkg.time_strategy.editor.intervalSeconds === 240
    && pkg.time_strategy.editor.tags.join(' ') === summary.remark), 'round-trip')
  verify(!report.publicationAttempts && !report.unexpected && !report.pageErrors, 'no-publication-or-errors')
  report.ready = true
  report.phase = 'done'
} catch (error) {
  report.failure = error.name
  process.exitCode = 1
} finally {
  await browser?.close()
  fs.mkdirSync(at('data'), {recursive: true})
  fs.writeFileSync(at('data', 'prism-drafts-ui-check.json'), JSON.stringify(report, null, 2))
  console.log(JSON.stringify(report))
}
