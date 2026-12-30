// Run with Node 24+ (native TypeScript erasure). Never opens a browser or a socket.
import test from 'node:test'
import assert from 'node:assert/strict'
import {bindImportedVideo, verifyImportedVideo} from '../Prism/prism_frontend/src/app/publish/matrix/gameops-video.ts'
import {materialItem, nextBeijingSlot, parseSubmission, scheduleFor} from '../Prism/prism_frontend/src/app/publish/matrix/submission.ts'

const now = Date.parse('2030-06-01T23:59:00+08:00')
const plan = {platforms: ['douyin'], publishTiming: 'scheduled', scheduleDate: '2030-06-02', scheduleTime: '15:05'}

test('never truncates a title or duplicates titles and topics in final copy', () => {
  const file = {id: '81', cover_image: 'old.png'}
  const title = '测试标题'.repeat(16)
  const description = '  正文第一行\n\n第二行，保留原文 #片内标记  '
  const edit = {title, description, tags: ['海岛', '演示'], cover_image: 'edited.png'}
  for (const platforms of [['kuaishou'], ['douyin'], ['channels'], ['kuaishou', 'douyin']]) {
    const result = materialItem(file, edit, {platforms, title: '旧标题', tags: ['旧话题']},
      {kuaishou: 'ks-preset', youtube: 'unselected'})
    assert.deepEqual(result, {file_id: '81', title, description, topics: ['海岛', '演示'], cover_path: 'edited.png',
      platform_material_presets: platforms.includes('kuaishou') ? {kuaishou: 'ks-preset'} : {}})
  }
  const cleared = materialItem(file, {title: '', tags: []}, {platforms: ['channels'], title: '保留手动清空', tags: ['旧话题']})
  assert.equal(cleared.title, '')
  assert.deepEqual(cleared.topics, [])
})

test('uses Beijing date across midnight and never drops a broken schedule', () => {
  assert.deepEqual(nextBeijingSlot(now), {date: '2030-06-02', time: '00:05'})
  assert.equal(scheduleFor(plan, undefined, now), '2030-06-02 15:05')
  for (const patch of [{scheduleTime: ''}, {scheduleDate: undefined}, {scheduleDate: '2032-02-31'},
    {scheduleTime: '27:00'}, {scheduleDate: '2020-01-01'}]) {
    assert.throws(() => scheduleFor({...plan, ...patch}, undefined, now))
  }
})

test('checks secondary Douyin schedule and refuses ambiguous mixed targets', () => {
  const douyin = {timing: '定时发布', publishDatetime: '2030-06-02T11:20'}
  const immediate = {...plan, publishTiming: 'immediate'}
  assert.equal(scheduleFor(immediate, undefined, now), undefined)
  assert.equal(scheduleFor(immediate, douyin, now), '2030-06-02 11:20')
  assert.throws(() => scheduleFor(plan, douyin, now))
  assert.throws(() => scheduleFor({...immediate, platforms: ['douyin', 'kuaishou']}, douyin, now))
})

test('receipt must identify expected account, platform, file and a real task ID', () => {
  const task = {status: 'pending', platform: 3, account_id: 'sample', file_id: 81, task_id: 'queued-1'}
  const parse = (tasks, count = 1) => parseSubmission({success: true, data: {
    success_count: count, failed_count: 0, tasks,
  }}, ['81'], new Map([['sample', 3]]))
  assert.deepEqual(parse([task]), {submitted: 1, failed: 0, skipped: 0})
  assert.deepEqual(parse([task, {status: 'skipped'}]), {submitted: 1, failed: 0, skipped: 1})
  for (const patch of [{platform: 4}, {account_id: 'other'}, {file_id: 80}, {task_id: ''}, {status: 'failed'}]) {
    assert.throws(() => parse([{...task, ...patch}]))
  }
  assert.throws(() => parse([task, task], 2))
  assert.throws(() => parse([]))
  assert.throws(() => parse([{status: 'skipped'}], 0), /已跳过/)
})

test('validates current workspace video, matches the exact imported digest, refuses missing files', async t => {
  const originalFetch = globalThis.fetch
  const storage = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage')
  const values = new Map()
  Object.defineProperty(globalThis, 'sessionStorage', {configurable: true,
    value: {getItem: key => values.get(key), setItem: (key, value) => values.set(key, value)}})
  t.after(() => {
    globalThis.fetch = originalFetch
    if (storage) Object.defineProperty(globalThis, 'sessionStorage', storage)
    else delete globalThis.sessionStorage
  })
  const job = {id: 'fake', media: {sha256: 'e'.repeat(64), bytes: 1234}}
  const key = 'gameops_' + job.media.sha256 + '.mp4'
  const receipt = {success: true, id: job.id, fileId: 81, storageKey: key, ...job.media}
  const file = {id: 81, file_path: key, status: 'pending'}
  let missing = false
  globalThis.fetch = async (url, init) => {
    if (url === '/api/v1/files/81') return Response.json(file)
    assert.equal(url, '/getFile?filename=' + key)
    assert.equal(init.headers.Range, 'bytes=0-7')
    return missing ? new Response('', {status: 404}) : new Response('0000ftyp', {status: 206,
      headers: {'Content-Range': 'bytes 0-7/1234'}})
  }
  for (const patch of [{success: false}, {id: 'wrong'}, {fileId: 0}, {fileId: '81'}]) {
    assert.throws(() => bindImportedVideo(job, {...receipt, ...patch}))
  }
  await assert.rejects(verifyImportedVideo('81'))
  bindImportedVideo(job, receipt)
  assert.equal(await verifyImportedVideo('81'), key)
  missing = true
  await assert.rejects(verifyImportedVideo('81'), /原视频缺失/)
  missing = false
  file.file_path = 'other.mp4'
  await assert.rejects(verifyImportedVideo('81'), /不一致/)
  file.file_path = key
  file.status = 'published'
  await assert.rejects(verifyImportedVideo('81'), /已发布/)
  await assert.rejects(verifyImportedVideo('../81'), /编号无效/)
})
