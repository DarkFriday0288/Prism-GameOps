import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { publish } from '../lib/matrix.mjs';

const base = path.resolve(import.meta.dirname, '../.cache/tmp');
const video = Buffer.from('000000186674797069736f6d0000020069736f6d69736f32', 'hex');
const fakeToken = 'c'.repeat(48);

async function fixture(t) {
  await mkdir(base, { recursive: true });
  const outDir = await mkdtemp(path.join(base, 'matrix-test-'));
  t.after(async () => {
    assert.equal(path.dirname(outDir), base);
    assert.match(path.basename(outDir), /^matrix-test-[\w-]+$/);
    await rm(outDir, { recursive: true, force: true, maxRetries: 2 });
  });
  const file = path.join(outDir, '视频样例.mp4');
  await writeFile(file, video);
  return { id: 'job1', file, title: '开局选哪片海域', platform: 'dy', account: '测试组-海岛一号', outDir };
}

test('三平台本地收件、原始文件摘要和同 ID 重放，全程不联网', async t => {
  const noNetwork = t.mock.method(globalThis, 'fetch', () => assert.fail('意外联网'));
  const input = await fixture(t);
  for (const [platform, name] of Object.entries({ dy: '抖音', sph: '视频号', ks: '快手' })) {
    const task = { ...input, platform, id: platform + '-01' };
    const got = await publish(task);
    assert.equal(got.status, 'local_received');
    assert.equal(got.platformName, name);
    assert.equal(got.account, task.account);
    assert.equal(got.mode, 'local');
    assert.match(got.postId, /^local:/);
    assert.deepEqual(await readFile(got.file), video);
    assert.equal(got.sha256, createHash('sha256').update(video).digest('hex'));
    assert.deepEqual(JSON.parse(await readFile(got.receiptPath, 'utf8')), got);
    assert.deepEqual(await publish(task), got);
    await assert.rejects(publish({ ...task, account: '另一个账号' }), /拒绝覆盖/);
  }
  assert.equal(noNetwork.mock.callCount(), 0);
});

test('上游标题长度按 Unicode 计数，输入、目标与模式校验', async t => {
  const task = await fixture(t);
  await assert.rejects(publish({ ...task, title: '船'.repeat(31) }), /抖音标题不能超过 30/);
  await assert.rejects(publish({ ...task, outDir: path.resolve(base, '../../..') }), /GameOps/);
  await assert.rejects(publish({ ...task, file: 'https://invalid.invalid/a.mp4' }), /绝对路径/);
  await assert.rejects(publish({ ...task, mode: 'external' }), /模式/);
  await assert.rejects(publish({ ...task, platform: 'xhs' }), /平台/);
  await assert.rejects(publish({ ...task, account: ' ' }), /账号/);
  await publish({ ...task, title: '🚤'.repeat(30) });
});

test('相同 ID 不可覆盖已收件内容，现有副本被改写需报错', async t => {
  const task = await fixture(t);
  const got = await publish(task);
  await writeFile(task.file, 'changed');
  await assert.rejects(publish(task), /拒绝覆盖/);
  await writeFile(task.file, video);
  await writeFile(got.file, 'corrupt');
  await assert.rejects(publish(task), /校验失败/);
});

// Intercept the whole request boundary, including account and history queries.
// No test connects to a running GUI or touches any actual platform account.
function mockGUI(t, task, { accounts, response, history, httpCode = 200 } = {}) {
  const calls = [];
  const old = process.env.MATRIX_TOKEN;
  t.after(() => { if (old === undefined) delete process.env.MATRIX_TOKEN; else process.env.MATRIX_TOKEN = old; });
  process.env.MATRIX_TOKEN = fakeToken;
  t.mock.method(globalThis, 'fetch', async (url, opts) => {
    assert.match(url, /^http:\/\/127\.0\.0\.1:30088\/(changeData|publish)$/);
    assert.equal(opts.headers['X-Matrix-Token'], fakeToken);
    assert.equal(opts.redirect, 'error');
    const req = JSON.parse(opts.body);
    calls.push(req);
    if (httpCode !== 200) return Response.json({ success: false }, { status: httpCode });
    if (url.endsWith('/changeData')) {
      assert.equal(req.type, 'get');
      const rows = req.fileName === 'account' ?
        accounts ?? [{ phone: task.account, pt: '抖音', accountKey: '第一岛' }] :
        [{ id: '123', pt: '抖音', partition: 'persist:第一岛抖音', phone: task.account,
          title: task.title, filePath: task.file, publishStatus: 'success', publishMode: 'publish',
          publishSuccessCount: 1, lastPublishAt: Date.now(), publishWorkId: '987654321',
          publishWorkUrl: 'https://www.douyin.com/video/987654321', ...history }];
      return Response.json({ success: true, totalDays: 1, data: { '2026-01-01': rows } });
    }
    assert.equal(req.phone, task.account);
    assert.equal(req.partition, 'persist:第一岛抖音');
    return Response.json({ success: true, status: 'success', exitCode: 0, publishMode: 'publish', id: '123', ...response });
  });
  return calls;
}

test('模拟真实接口，核对发布账号及作品 ID，重放不再提交', async t => {
  const task = { ...await fixture(t), mode: 'live' };
  const calls = mockGUI(t, task);
  const got = await publish(task);
  assert.equal(got.postId, '987654321');
  assert.equal(got.recordId, '123');
  assert.equal(got.status, 'matrix_confirmed');
  assert.equal((await readFile(got.receiptPath, 'utf8')).includes(fakeToken), false);
  assert.deepEqual(await publish(task), got);
  assert.equal(calls.length, 3);
});

test('令牌缺失阻止发起请求', async t => {
  const task = { ...await fixture(t), mode: 'live' };
  const calls = mockGUI(t, task);
  delete process.env.MATRIX_TOKEN;
  await assert.rejects(publish(task), /MATRIX_TOKEN/);
  assert.equal(calls.length, 0);
});

for (const [why, options, expected, submitted] of [
  ['令牌失效', { httpCode: 403 }, /HTTP 403/, false],
  ['账号仅分组匹配', { accounts: [{ phone: '测试组', pt: '抖音' }] }, /完整账号/, false],
  ['默认进草稿箱', { accounts: [{ phone: '测试组-海岛一号', pt: '抖音', defaultPublishToDraft: true }] }, /草稿/, false],
  ['相同名称多账号', { accounts: Array(2).fill({ phone: '测试组-海岛一号', pt: '抖音' }) }, /完整账号/, false],
  ['登录过期', { response: { success: false, status: 'login_required', exitCode: 5 } }, /login_required/, true],
  ['只进入队列', { response: { status: 'submitted' } }, /submitted/, true],
  ['仅存草稿', { response: { publishMode: 'draft' } }, /未确认/, true],
  ['历史账号不一致', { history: { phone: '另一个账号' } }, /历史与账号/, true],
  ['历史记录过旧', { history: { lastPublishAt: 10 } }, /历史与账号/, true],
  ['链接与 ID 冲突', { history: { publishWorkId: '321' } }, /作品链接/, true],
]) {
  test('模拟接口阻止误报，' + why, async t => {
    const task = { ...await fixture(t), mode: 'live' };
    const calls = mockGUI(t, task, options);
    await assert.rejects(publish(task), expected);
    if (submitted) await assert.rejects(publish(task), /未重发/);
    assert.equal(calls.filter(c => c.platform === 'dy').length, submitted ? 1 : 0);
  });
}

test('模拟接口没有公开链接时区分本机记录号和平台作品号', async t => {
  const input = await fixture(t);
  const calls = mockGUI(t, input, { history: { publishWorkId: '', publishWorkUrl: '' } });
  const local = await publish(input);
  assert.equal(calls.length, 0);
  const live = await publish({ ...input, mode: 'live' });
  assert.equal(live.postId, 'matrix:123');
  assert.equal(live.workId, null);
  assert.equal(live.workUrl, null);
  assert.notEqual(local.receiptPath, live.receiptPath);
});

test('拒绝篡改的本地回执', async t => {
  const input = await fixture(t);
  const receipt = await publish(input);
  await writeFile(receipt.receiptPath, JSON.stringify({ ...receipt, postId: 'fake' }));
  await assert.rejects(publish(input), /回执异常/);
});
