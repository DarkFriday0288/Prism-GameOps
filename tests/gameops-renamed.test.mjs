// Synthetic MP4-shaped buffers, in-memory session storage, stubbed fetch only.
import test from 'node:test'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {bindImportedVideo, verifyImportedVideo} from '../Prism/prism_frontend/src/app/publish/matrix/gameops-video.ts'

const chunk = 4 * 1024 * 1024

function fixture(t, size = 100) {
  const body = Buffer.alloc(size, 97)
  body.write('0000ftyp')
  const sha256 = createHash('sha256').update(body).digest('hex')
  const job = {id: 'demo-job', media: {sha256, bytes: body.length}}
  const receipt = {id: job.id, success: true, duplicate: true, fileId: 81, fileName: '标题.mp4',
    storageKey: '改名后的海岛 #1 + 2 & 3.MP4', ...job.media}
  const item = {id: 81, file_path: receipt.storageKey, status: 'pending'}
  const storage = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage')
  const values = new Map()
  Object.defineProperty(globalThis, 'sessionStorage', {configurable: true, value: {
    getItem: key => values.get(key), setItem: (key, value) => values.set(key, value),
  }})
  const ranges = []
  const original = globalThis.fetch
  const response = {status: 206, length: body.length, delta: 0}
  globalThis.fetch = async (path, options) => {
    assert.equal(options.redirect, 'error')
    if (path === '/api/v1/files/81') return Response.json(item)
    assert.equal(path, '/getFile?filename=' + encodeURIComponent(receipt.storageKey))
    const match = /^bytes=(\d+)-(\d+)$/.exec(options.headers.Range)
    assert.ok(match)
    const start = Number(match[1]), end = Number(match[2])
    ranges.push([start, end])
    const bytes = body.subarray(start, end + 1)
    const data = response.delta > 0 ? Buffer.concat([bytes, Buffer.from('!')]) : bytes.subarray(0, bytes.length + response.delta)
    return new Response(data, {status: response.status, headers: {
      'Content-Range': 'bytes ' + start + '-' + end + '/' + response.length,
    }})
  }
  t.after(() => {
    globalThis.fetch = original
    if (storage) Object.defineProperty(globalThis, 'sessionStorage', storage)
    else delete globalThis.sessionStorage
  })
  return {job, receipt, item, body, values, ranges, response}
}

test('renamed video hashes bounded ranges including its final partial chunk', async t => {
  const {job, receipt, ranges} = fixture(t, chunk * 2 + 111)
  bindImportedVideo(job, receipt)
  assert.equal(await verifyImportedVideo('81'), receipt.storageKey)
  assert.deepEqual(ranges, [[0, chunk - 1], [chunk, chunk * 2 - 1], [chunk * 2, chunk * 2 + 110]])
})

test('same-size replacement of the final byte after handoff is rejected on resubmission', async t => {
  const {job, receipt, body} = fixture(t, chunk + 50)
  bindImportedVideo(job, receipt)
  assert.equal(await verifyImportedVideo('81'), receipt.storageKey)
  body[body.length - 1] ^= 1
  await assert.rejects(verifyImportedVideo('81'), /内容与导入成片不一致/)
})

test('a canonical import verified by the backend needs only an eight-byte probe', async t => {
  const {job, receipt, item, ranges, response} = fixture(t)
  item.file_path = receipt.storageKey = 'gameops_' + receipt.sha256 + '.mp4'
  bindImportedVideo(job, receipt)
  assert.equal(await verifyImportedVideo('81'), receipt.storageKey)
  assert.deepEqual(ranges, [[0, 7]])
  response.length++
  await assert.rejects(verifyImportedVideo('81'), /原视频缺失/)
})

test('rejects mismatched receipt and non-basename storage keys before making a request', async t => {
  const {job, receipt, values, ranges} = fixture(t)
  for (const patch of [{bytes: 99}, {bytes: '100'}, {sha256: '1'.repeat(64)}, {sha256: ''}, {storageKey: null},
    {storageKey: 'gameops_' + 'b'.repeat(64) + '.mp4'}]) {
    assert.throws(() => bindImportedVideo(job, {...receipt, ...patch}))
  }
  for (const storageKey of ['../a.mp4', '..\\a.mp4', 'C:\\a.mp4', '/a.mp4', '..%2fa.mp4', 'a%5cb.mp4',
    'x%252fabc.mp4', 'AUX.mp4', 'a\0b.mp4', 'a.mp4:stream.mp4', 'a.mov', 'photo.jpg', 'a.mp4 ']) {
    assert.throws(() => bindImportedVideo(job, {...receipt, storageKey}))
  }
  assert.equal(values.size, 0)
  bindImportedVideo(job, receipt)
  const key = values.keys().next().value
  const binding = JSON.parse(values.get(key))
  values.set(key, JSON.stringify({...binding, storageKey: '../wrong.mp4'}))
  await assert.rejects(verifyImportedVideo('81'), /没有这条入库记录/)
  assert.deepEqual(ranges, [])
})

test('refuses malformed ranges, truncated, oversized or substituted files', async t => {
  const {job, receipt, item, response, body} = fixture(t)
  bindImportedVideo(job, receipt)
  response.status = 200
  await assert.rejects(verifyImportedVideo('81'), /无法读取/)
  response.status = 206
  response.length++
  await assert.rejects(verifyImportedVideo('81'), /无法读取/)
  response.length--
  for (const delta of [-1, 1]) {
    response.delta = delta
    await assert.rejects(verifyImportedVideo('81'), /无法读取/)
  }
  response.delta = 0
  body[4] ^= 1
  await assert.rejects(verifyImportedVideo('81'), /视频格式异常/)
  item.file_path = 'renamed-after-import.mp4'
  await assert.rejects(verifyImportedVideo('81'), /视频与入库成片不一致/)
})
