// Built Prism client, a synthetic MP4 and an isolated FastAPI TestClient.
// Only the page HTML and static Next files may contact the local web server.
import fs from 'node:fs'
import path from 'node:path'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {fileURLToPath} from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const at = (...parts) => path.join(root, ...parts)
const scratch = at('.cache', 'materials-ui')
fs.mkdirSync(scratch, {recursive: true})
const fixture = fs.mkdtempSync(path.join(scratch, 'case-'))
for (const [key, subdir] of Object.entries({
  TEMP: 'tmp', TMP: 'tmp', TMPDIR: 'tmp', USERPROFILE: 'home', HOME: 'home',
  APPDATA: 'home/AppData/Roaming', LOCALAPPDATA: 'home/AppData/Local',
  XDG_CACHE_HOME: 'cache', PLAYWRIGHT_BROWSERS_PATH: 'browsers'
})) {
  process.env[key] = path.join(scratch, subdir)
  fs.mkdirSync(process.env[key], {recursive: true})
}
process.env.HOMEDRIVE = path.parse(process.env.HOME).root.slice(0, 2)
process.env.HOMEPATH = process.env.HOME.slice(2)
const run = promisify(execFile)
const site = 'http://127.0.0.1:17733'
const pagePath = '/materials/videos'
const files = '/api/v1/files/1'
const title = '海岛挑战'
const transcript = '这是一段用于检查重试与复制的模拟转录。'
const report = {ready: false, phase: 'fixtures', checks: [], transcription: 'simulated', cover: 'ffmpeg-pillow',
  speechRequests: 0, coverRequests: 0, pageErrors: 0, unexpected: 0}
function verify(ok, name) {
  if (!ok) {
    report.failedCheck = name
    throw new Error(name)
  }
  report.checks.push(name)
}
function executable() {
  if (process.env.LOCAL_CHROME_PATH) return process.env.LOCAL_CHROME_PATH
  const versions = at('data', 'prism', 'runtime', 'components', 'browsers', 'local', 'versions')
  return fs.readdirSync(versions).filter(v => /^\d+(\.\d+){3}$/.test(v))
    .sort((a, b) => b.localeCompare(a, 'en', {numeric: true}))
    .map(v => path.join(versions, v, 'Application', 'chrome.exe')).find(p => fs.existsSync(p))
}

// An in-process ASGI request, not a second server. Reopen the scratch database
// on every request so the browser refresh cannot rely on an editor draft.
const bridge = String.raw`
import json, os, sqlite3, sys
from pathlib import Path
from contextlib import closing
root, case = Path.cwd(), Path(sys.argv[1])
assert case.resolve().is_relative_to((root / ".cache/materials-ui").resolve())
sys.path.insert(0, str(root / "Prism/prism_backend"))
def offline(event, args):
    if event == "socket.getaddrinfo" or (event == "socket.connect" and sys._getframe(1).f_code.co_name != "_fallback_socketpair"):
        raise PermissionError("Offline fixture")
sys.addaudithook(offline)
from fastapi import FastAPI
from fastapi.testclient import TestClient
from fastapi_app.api.v1.files import services, router as files
from loguru import logger
logger.remove()
services.mysql_enabled = lambda: False
service = services.FileService.__new__(services.FileService)
service.video_dir = case
service.covers_dir = case / "covers"
service.covers_dir.mkdir(exist_ok=True)
app = FastAPI()
app.include_router(files.router)
with closing(sqlite3.connect(case / "library.sqlite", check_same_thread=False)) as db:
    db.row_factory = sqlite3.Row
    service._ensure_file_record_columns(db.cursor(), db)
    db.execute("INSERT OR IGNORE INTO file_records(id,filename,file_path,filesize) VALUES (1,'demo.mp4','demo.mp4',1)")
    db.commit()
    app.dependency_overrides[files.get_db] = lambda: db
    app.dependency_overrides[files.get_file_service] = lambda: service
    with TestClient(app) as client:
        if sys.argv[2] == "state":
            response = client.get("/files/1/covers")
            response.raise_for_status()
            result = response.json()
            result["cover_image"] = client.get("/files/1").json()["cover_image"]
        else:
            response = client.post("/files/1/covers/local", json=json.loads(sys.argv[2]))
            response.raise_for_status()
            result = response.json()
        print(json.dumps(result))
`
async function localCover(request) {
  const environment = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    /^(WINDIR|SYSTEMROOT|SYSTEMDRIVE|COMSPEC|PATHEXT|PATH|TEMP|TMP|TMPDIR|USERPROFILE|HOME|HOMEDRIVE|HOMEPATH|APPDATA|LOCALAPPDATA|XDG_CACHE_HOME)$/i.test(key)))
  const {stdout} = await run(at('.cache', 'prism-venv', 'Scripts', 'python.exe'),
    ['-I', '-B', '-X', 'utf8', '-c', bridge, fixture, request ? JSON.stringify(request) : 'state'],
    {cwd: root, windowsHide: true, timeout: 31000, maxBuffer: 3 * 1024 * 1024,
      env: {...environment, PRISM_LOCAL_STUDIO: '1', PRISM_WORKSPACE: 'default',
        PRISM_DATA_DIR: path.join(fixture, 'data'), PRISM_RUNTIME_DATA_DIR: path.join(fixture, 'runtime'),
        DATABASE_URL: '', NO_PROXY: 'localhost,127.0.0.1'}})
  return JSON.parse(stdout.trim().split(/\r?\n/).at(-1))
}

let browser, video, still, speechReleased
let library = {data: {items: [], selected: {}}, cover_image: null}
let saved = ''
const speechGate = new Promise(resolve => { speechReleased = resolve })
const noCache = {'Cache-Control': 'no-store'}
const fixtureImage = /^covers\/local_1_all_[0-9a-f]{24}\.jpg$/
async function intercept(route) {
  const req = route.request()
  const url = new URL(req.url())
  const p = url.pathname.replace(/\/$/, '')
  const method = req.method()
  const json = (body, status = 200) => route.fulfill({status, headers: noCache, json: body})
  const reject = () => { report.unexpected++; return route.abort() }
  if (url.origin !== site) return route.abort()
  if (method === 'GET' && ((p === pagePath && !url.search && req.resourceType() === 'document') ||
      p.startsWith('/_next/static/'))) {
    const response = await route.fetch({maxRedirects: 0})
    if (response.ok()) return route.fulfill({response})
    return reject()
  }
  if (method === 'GET' && p === '/api/materials') {
    if (saved) library = await localCover()
    return json({code: 200, msg: 'success', data: {total: 1, data: [{
      id: '1', filename: 'demo.mp4', title, type: 'video', filesize: video.length / 1048576,
      status: 'pending', uploadTime: '2026-01-01 00:00:00', group: 'GameOps',
      fileUrl: site + '/getFile?filename=demo.mp4', duration: 3, orientation: 'portrait',
      video_width: 360, video_height: 640, cover_image: library.cover_image
    }]}})
  }
  if (method === 'GET' && p === '/getFile') {
    const file = url.searchParams.get('filename')
    if (file === 'still.jpg') return route.fulfill({contentType: 'image/jpeg', body: still})
    if (file === saved && fixtureImage.test(file)) return route.fulfill({
      contentType: 'image/jpeg', body: fs.readFileSync(path.join(fixture, file))})
    if (file !== 'demo.mp4') return reject()
    const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers().range || '')
    const first = range ? Number(range[1]) : 0
    const last = Math.min(Number(range?.[2] || video.length - 1), video.length - 1)
    if (first > last) return route.fulfill({status: 416, headers: {'Content-Range': 'bytes */' + video.length}})
    return route.fulfill({status: range ? 206 : 200, contentType: 'video/mp4', body: video.subarray(first, last + 1),
      headers: {'Accept-Ranges': 'bytes', ...(range ? {'Content-Range': `bytes ${first}-${last}/${video.length}`} : {})}})
  }
  if (method === 'GET' && p === files + '/first-frame') return json({data: {first_frame_path: 'still.jpg'}})
  if (method === 'GET' && p === files + '/covers') return json({data: library.data})
  if (method === 'GET' && p === files + '/presets') return json({data: {}})
  if (method === 'GET' && p === files + '/text-history') return json({data: {titles: [], tags: []}})
  if (method === 'POST' && p === '/api/v1/files/transcribe-audio') {
    const body = req.postDataJSON()
    if (body.file_id !== 1 || body.language !== 'auto' || body.model !== 'Qwen3-ASR-1.7B') return reject()
    if (++report.speechRequests === 1) {
      await speechGate
      return json({detail: '本地转录超时，请重试。'}, 504)
    }
    return json({file_id: 1, duration: 3, language: 'zh', transcript})
  }
  if (method === 'POST' && p === files + '/covers/local') {
    const body = req.postDataJSON()
    if (body.title !== title || body.platform !== 'all' || body.layout !== 'top' ||
        body.aspect !== '3:4' || !body.primary || (body.frame !== undefined && body.frame !== 2)) return reject()
    if (++report.coverRequests === 1) return json({detail: '视频取帧超时，请重试。'}, 504)
    const result = await localCover(body)
    if (body.frame !== undefined) {
      if (!fixtureImage.test(result.cover_image)) return reject()
      library = result
      saved = result.cover_image
    }
    return json(result)
  }
  if (method === 'PATCH' && p === '/api/files/1') {
    const body = req.postDataJSON()
    if (body.cover_image && body.cover_image !== saved) return reject()
    return json({success: true, data: {id: 1}})
  }
  if (p.startsWith('/api/')) {
    if (/publish|send.sms|ai-cover|\/login|\/auth\//i.test(p) && method !== 'GET') return reject()
    return json({status: 'success', success: true, result: {}, data: [], workspaces: []})
  }
  if (req.resourceType() === 'document') return route.fulfill({contentType: 'text/html', body: '<!doctype html>'})
  return route.abort()
}

try {
  const ffmpeg = at('node_modules', '@ffmpeg-installer', 'win32-x64', 'ffmpeg.exe')
  const ff = args => run(ffmpeg, ['-v', 'error', '-nostdin', ...args],
    {cwd: fixture, windowsHide: true, timeout: 15000})
  await ff(['-f', 'lavfi', '-i', 'testsrc2=size=360x640:rate=12', '-t', '3', '-c:v', 'libx264',
    '-pix_fmt', 'yuv420p', '-movflags', '+faststart', 'demo.mp4'])
  await ff(['-ss', '1.4', '-i', 'demo.mp4', '-frames:v', '1', 'still.jpg'])
  video = fs.readFileSync(path.join(fixture, 'demo.mp4'))
  still = fs.readFileSync(path.join(fixture, 'still.jpg'))
  report.phase = 'launch'
  const {chromium} = await import('playwright-core')
  const executablePath = executable()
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
  await context.addInitScript(() => Object.defineProperty(navigator, 'clipboard', {
    value: {writeText: async text => { window.__testCopy = text }}
  }))
  const page = await context.newPage()
  page.on('pageerror', () => { report.pageErrors++ })
  page.setDefaultTimeout(9000)
  const button = name => page.getByRole('button', {name, exact: true}).first()
  const visible = text => page.getByText(text, {exact: true}).first().waitFor()
  report.phase = 'preview'
  await page.goto(site + pagePath, {waitUntil: 'domcontentloaded', timeout: 25000})
  await button('预览').click()
  await page.waitForFunction(() => document.querySelector('[role=dialog] video')?.videoHeight === 640)
  verify(true, 'synthetic-video-decodes')
  report.phase = 'speech-retry'
  await button('开始转录').click()
  await button('识别中').waitFor()
  verify(await button('识别中').isDisabled(), 'no-duplicate-transcription')
  speechReleased()
  await visible('本地转录超时，请重试。')
  await button('重试转录').click()
  await button('复制文字').waitFor()
  verify(await page.getByLabel('转录结果').inputValue() === transcript, 'transcription-recovered')
  await button('复制文字').click()
  await button('已复制').waitFor()
  verify(await page.evaluate(() => window.__testCopy) === transcript, 'copy-isolated')
  await page.keyboard.press('Escape')
  report.phase = 'cover-retry'
  await button('编辑详情').click()
  await visible('封面工坊 · 视频取帧')
  await button('标题在上').click()
  await page.getByLabel('封面标题', {exact: true}).fill(title)
  await button('从视频生成四张候选').click()
  await visible('视频取帧超时，请重试。')
  await button('从视频生成四张候选').click()
  const pictures = page.locator('section[aria-label="视频取帧和本地排版"] img')
  await pictures.nth(3).waitFor({timeout: 37000})
  await pictures.nth(3).scrollIntoViewIfNeeded()
  await page.waitForFunction(() => {
    const images = [...document.querySelectorAll('section[aria-label="视频取帧和本地排版"] img')]
    return images.length === 4 && images.every(img => img.naturalWidth > 0 && img.naturalHeight > img.naturalWidth)
  })
  verify(await pictures.evaluateAll(images => new Set(images.map(img => img.src)).size) === 4, 'four-different-real-frames')
  await pictures.nth(2).click()
  verify(await pictures.nth(2).evaluate(img => img.closest('button')?.getAttribute('aria-pressed')) === 'true',
    'third-frame-selected')
  report.phase = 'save'
  await button('保存并设为主封面').click()
  const full = page.locator('img[alt="封面预览"]').first()
  await full.waitFor({timeout: 37000})
  await full.scrollIntoViewIfNeeded()
  await page.waitForFunction(() => document.querySelector('img[alt="封面预览"]')?.naturalWidth === 900)
  verify(fixtureImage.test(saved) && library.data.items.length === 1, 'main-cover-saved')
  report.phase = 'refresh'
  await page.evaluate(() => localStorage.clear())
  await page.reload({waitUntil: 'domcontentloaded', timeout: 25000})
  await page.waitForFunction(() => document.querySelector('img[alt="封面缩略图"]')?.naturalHeight === 1200, null,
    {timeout: 20000})
  verify(saved === library.cover_image && library.data.items[0]?.source === 'frame', 'cover-persists-without-editor-draft')
  verify(report.speechRequests === 2 && report.coverRequests === 3 && !report.unexpected && !report.pageErrors,
    'requests-and-errors')
  report.ready = true
  report.phase = 'done'
} catch (error) {
  report.failure = error.name
  process.exitCode = 1
} finally {
  speechReleased()
  await browser?.close()
  fs.mkdirSync(at('data'), {recursive: true})
  fs.writeFileSync(at('data', 'prism-materials-ui-check.json'), JSON.stringify(report, null, 2))
  console.log(JSON.stringify(report))
}
