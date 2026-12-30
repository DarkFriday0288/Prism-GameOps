// Exercise the built pages only. Every API call, including the save, is synthetic.
import fs from 'node:fs'
import {createHash} from 'node:crypto'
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
const report = {ready: false, phase: 'launch', checks: [], imports: 0, fileChecks: 0,
  mockSubmissions: 0, unexpected: 0, pageErrors: 0}
function verify(ok, name) {
  if (!ok) { report.failedCheck = name; throw new Error(name) }
  report.checks.push(name)
}

const jobId = '3d845087-a334-4ab0-9114-cba8f466ab4c'
const media = Buffer.alloc(1024, 42)
media.write('0000ftyp')
const digest = createHash('sha256').update(media).digest('hex')
const storageKey = '海岛 重命名 + #1 & 2.mp4'
const job = {
  id: jobId, created: 1900000000000, stage: '完成', state: 'done', posts: [],
  config: {title: '测试成片', source: '', targets: [{platform: 'ks', account: '模拟收件'}], budgetFen: 100},
  media: {sha256: digest, bytes: media.length, frames: 24, duration: 1},
}
const account = {id: 'sample-only', name: '离线演示账号', platform: 'kuaishou', status: '正常', login_status: 'logged_in'}
const video = {id: '501', filename: 'sample-game.mp4', storageKey, type: 'video', status: 'pending',
  filesize: 1, uploadTime: '2030-06-01 12:00:00', fileUrl: site + '/getFile?filename=' + encodeURIComponent(storageKey),
  title: '用户编辑后的标题', description: '保留这段编辑后的文案', tags: '演示 海岛', cover_image: 'covers/mock.jpg'}
let browser, missing = false, saved
async function intercept(route) {
  const req = route.request()
  const url = new URL(req.url())
  const p = url.pathname.replace(/\/$/, '')
  const method = req.method()
  const reject = () => { report.unexpected++; return route.abort() }
  const noCache = {'Cache-Control': 'no-store', 'Access-Control-Allow-Origin': site}
  const json = (body, status = 200) => route.fulfill({status, json: body, headers: noCache})
  if (url.origin !== site && url.origin !== 'http://127.0.0.1:17732') return route.abort()
  if (method === 'GET' && url.origin === site && (p.startsWith('/_next/static/') ||
      (['/gameops', '/publish/matrix'].includes(p) && (req.resourceType() === 'document' || req.headers().rsc === '1')))) {
    const response = await route.fetch({maxRedirects: 0})
    if (!response.ok()) return reject()
    return route.fulfill({response})
  }
  if (method === 'GET' && p === '/api/v1/gameops/state') return json({local: true, jobs: [job], stories: [{name: '示例', copy: []}], sources: []})
  if (method === 'POST' && p === '/api/v1/gameops/import') {
    if (req.postDataJSON().id !== jobId) return reject()
    report.imports++
    return json({success: true, duplicate: true, id: jobId, fileId: 501, fileName: video.filename,
      storageKey, sha256: digest, bytes: media.length})
  }
  if (method === 'GET' && p === '/api/accounts') return json({code: 200, msg: null, data: [account]})
  if (method === 'GET' && p === '/api/materials') return json({code: 200, msg: null, data: {total: 2,
    data: [{...video, id: '500', filename: 'wrong.mp4', title: '不选择此片', storageKey: 'wrong.mp4'}, video]}})
  if (method === 'GET' && p === '/api/v1/files/501') {
    report.fileChecks++
    return missing ? json({detail: 'missing'}, 404) : json({id: 501, file_path: storageKey, status: 'pending'})
  }
  if (method === 'GET' && p === '/getFile' && url.searchParams.get('filename') === storageKey) {
    if (req.headers().range !== 'bytes=0-1023') return reject()
    return route.fulfill({status: 206, body: media, contentType: 'video/mp4',
      headers: {...noCache, 'Content-Range': 'bytes 0-1023/1024'}})
  }
  if (method === 'GET' && /^\/api\/v1\/files\/501\/(presets|first-frame)$/.test(p)) return json({data: {}})
  if (method === 'POST' && p === '/api/v1/publish/batch' && url.origin === site) {
    if (report.phase !== 'mock-submit' || report.mockSubmissions) return reject()
    report.mockSubmissions++
    saved = req.postDataJSON()
    return json({success: true, data: {success_count: 1, failed_count: 0, total_tasks: 1, tasks: [
      {task_id: 'simulated-1', platform: 4, account_id: account.id, file_id: 501, status: 'pending'}
    ]}})
  }
  if (p.startsWith('/api/')) {
    if (method !== 'GET' && /publish|login|auth|sms|gameops|accounts|generate|files|tasks|plans|adver/i.test(p)) return reject()
    if (p.startsWith('/api/v1/gameops/runs/')) return route.abort()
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
  const button = name => page.getByRole('button', {name, exact: true}).first()
  const text = value => page.getByText(value, {exact: true}).first()
  report.phase = 'import'
  await page.goto(site + '/gameops', {waitUntil: 'domcontentloaded', timeout: 25000})
  await button('导入 Prism 素材库').click()
  const link = page.getByRole('link', {name: /用此视频进入矩阵发布/})
  await link.waitFor()
  verify(report.imports === 1 && await link.getAttribute('href') === '/publish/matrix?material=501', 'only-id-in-link')
  report.phase = 'handoff'
  await link.click()
  await page.waitForURL(site + '/publish/matrix?material=501')
  await page.getByText(/已选中入库视频 #501/).first().waitFor()
  await text(video.filename).waitFor()
  verify(!await text('wrong.mp4').count() && await text(video.title).isVisible(), 'selected-exact-video-and-edited-title')
  await page.locator('button').filter({has: page.getByText('快手', {exact: true})}).first().click()
  await button('提交所选任务').click()
  await text('请至少选择一个账号').waitFor()
  verify(!report.mockSubmissions, 'no-account-selected-for-user')
  report.phase = 'review'
  await button('选择账号').click()
  const drawer = page.getByRole('dialog', {name: '选择账号'})
  await drawer.getByText(account.name, {exact: true}).click()
  await drawer.getByRole('button', {name: /确定.*1/}).click()
  await drawer.waitFor({state: 'hidden'})
  await page.getByRole('button', {name: /定时发布/}).first().click()
  await button('提交所选任务').click()
  const review = page.getByRole('dialog', {name: '核对矩阵任务'})
  await review.getByText(/定时发布 · 北京时间 \d{4}-\d\d-\d\d \d\d:\d\d/).waitFor()
  verify(await review.getByText(account.name, {exact: true}).isVisible() && !report.mockSubmissions, 'requires-review')
  await review.getByRole('button', {name: '返回修改'}).click()
  await review.waitFor({state: 'hidden'})
  verify(!report.mockSubmissions, 'cancel-does-not-submit')
  await button('提交所选任务').click()
  await review.waitFor()
  report.phase = 'mock-submit'
  await review.getByRole('button', {name: '确认提交真实发布'}).click()
  await text('任务已提交').waitFor()
  verify(report.mockSubmissions === 1 && saved.accounts.length === 1 && saved.accounts[0] === account.id &&
    saved.platform === 4 && saved.file_ids.length === 1 && String(saved.file_ids[0]) === video.id &&
    /^\d{4}-\d\d-\d\d \d\d:\d\d$/.test(saved.scheduled_time), 'mock-scheduled-account-and-video')
  const item = saved.items[0]
  verify(saved.items.length === 1 && item.title === video.title && item.description === video.description &&
    item.topics.join(' ') === video.tags && item.cover_path === video.cover_image, 'preserve-edited-metadata')
  report.phase = 'missing-video'
  missing = true
  await page.reload({waitUntil: 'domcontentloaded', timeout: 25000})
  await page.getByText(/原素材已删除或不在当前工作区/).first().waitFor()
  verify(await button('提交所选任务').isDisabled(), 'missing-video-blocked')
  missing = false
  report.phase = 'renamed-video-content-mismatch'
  media[media.length - 1] ^= 1
  await button('重试').click()
  await page.getByText(/视频内容与导入成片不一致/).first().waitFor()
  verify(await button('提交所选任务').isDisabled(), 'renamed-same-size-replacement-blocked')
  media[media.length - 1] ^= 1
  await button('重试').click()
  await page.getByText(/已选中入库视频 #501/).first().waitFor()
  verify(report.fileChecks >= 4 && !report.unexpected && !report.pageErrors, 'retry-and-check-requests')
  report.ready = true
  report.phase = 'done'
} catch (error) {
  report.failure = error.name
  process.exitCode = 1
} finally {
  await browser?.close()
  fs.mkdirSync(at('data'), {recursive: true})
  fs.writeFileSync(at('data', 'prism-gameops-matrix-check.json'), JSON.stringify(report, null, 2))
  console.log(JSON.stringify(report))
}
