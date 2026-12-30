import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import {
  appendFile, copyFile, mkdir, mkdtemp, readFile, readdir, rm, stat, truncate, unlink, writeFile
} from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { encode, here, inbox, probe } from '../lib/paths.mjs';
import { Queue, demo, validate } from '../lib/queue.mjs';

const hash = value => createHash('sha256').update(value).digest('hex');
const json = async file => JSON.parse(await readFile(file, 'utf8'));
const missing = async file => assert.rejects(stat(file), { code: 'ENOENT' });

test('录屏队列只接收有效的本机账号、排期、录屏、四句字幕及整数分预算', () => {
  const valid = demo();
  const [first] = valid.targets;
  assert.equal(validate({ ...valid, title: '  验收  ', budgetFen: 1 }).title, '验收');
  assert.equal(validate({ ...valid, mode: 'local', budgetFen: 100000000 }).budgetFen, 100000000);
  for (const patch of [
    { mode: 'live' }, { mode: 'online' }, { title: '\n' }, { title: '长'.repeat(31) },
    { variant: -1 }, { variant: '1' }, { source: '../video.mp4' },
    { lines: ['一', '二'] }, { lines: ['一', '二', '三', ''] }, { targets: [] },
    { targets: [first, { ...first, account: ' ' + first.account + ' ' }] },
    { targets: [{ platform: '__proto__', account: '未知' }] },
    { targets: [{ ...first, account: '换\n行' }] },
    { targets: Array.from({ length: 13 }, (_, i) => ({ ...first, account: '组' + i })) },
    { budgetFen: 0 }, { budgetFen: 1.5 }, { budgetFen: 100000001 }, { budgetFen: '100' },
    { scheduled: -1 }, { scheduled: Number.NaN }, { scheduled: 8640000000000001 }
  ]) assert.throws(() => validate({ ...valid, ...patch }), undefined, JSON.stringify(patch));
});

async function queueFixture(t, seconds) {
  // The SQLite database, media, markers and all receipts belong to this run.
  const root = await mkdtemp(here('data', 'test-'));
  const queues = [];
  const open = () => {
    const q = new Queue(root);
    queues.push(q);
    return q;
  };
  t.after(async () => {
    for (const q of queues) if (q.db.isOpen) q.db.close();
    assert.equal(dirname(root), here('data'));
    assert.match(basename(root), /^test-[\w-]+$/);
    await rm(root, { recursive: true, force: true, maxRetries: 4 });
  });
  // Synthesize an independent moving MP4. Never read, rename or replace a user's recording.
  const scratch = join(root, 'input.mp4');
  await encode(['-f', 'lavfi', '-i', 'testsrc2=s=360x640:r=30:d=' + seconds,
    '-an', '-c:v', 'libx264', '-threads', '2', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', scratch]);
  const source = '流水线验收-' + randomUUID() + '.mp4';
  const recording = join(inbox, source);
  await copyFile(scratch, recording, constants.COPYFILE_EXCL);
  const owned = await stat(recording, { bigint: true });
  t.after(async () => {
    const current = await stat(recording, { bigint: true });
    assert.equal(current.ino, owned.ino);
    assert.equal(current.mtimeNs, owned.mtimeNs);
    await unlink(recording);
  });
  return { root, source, open };
}

test('短录屏停在渲染前，不生成收件或广告回执', async t => {
  const { root, source, open } = await queueFixture(t, 1);
  const q = open();
  const job = q.add({ ...demo(), source });
  const failed = await q.next();
  assert.equal(failed.state, 'failed');
  assert.match(failed.error, /15/);
  assert.equal(failed.media, undefined);
  assert.deepEqual(failed.posts, []);
  assert.equal(q.get(job.id).state, 'failed');
  await missing(join(root, job.id, 'matrix'));
  await missing(join(root, job.id, 'ocean'));
  assert.equal(await q.next(), undefined);
});

test('成片丢失后仅显式重试可重建，原录屏缺失或变更则保留旧文件', async t => {
  const { root, source, open } = await queueFixture(t, 1);
  const q = open();
  const job = q.add({ ...demo(), source });
  job.media = { sha256: hash('original') };
  job.sourceSha256 = hash('another recording');
  const dir = join(root, job.id);
  await mkdir(dir);
  await writeFile(join(dir, 'story.json'), 'old-plan');
  q.change(job, 'queued', '已生成');
  assert.match((await q.next()).error, /校验/);
  assert.equal(await q.next(), undefined);
  const failed = q.get(job.id);
  failed.config.source = randomUUID() + '.mp4';
  q.change(failed, 'failed', '录屏缺失');
  assert.throws(() => q.retry(job.id), /原录屏/);
  assert.equal(q.get(job.id).state, 'failed');
  failed.config.source = source;
  q.change(failed, 'failed', '录屏被替换');
  assert.equal(q.retry(job.id).state, 'queued');
  const blocked = await q.next();
  assert.equal(blocked.state, 'failed');
  assert.match(blocked.error, /原录屏内容已变化/);
  assert.equal(await readFile(join(dir, 'story.json'), 'utf8'), 'old-plan');
  await missing(join(dir, 'matrix'));
});

test('收件、广告、磁盘回执或完成痕迹均阻止重建，执行前再次检查', async t => {
  const { root, source, open } = await queueFixture(t, 1);
  const q = open();
  for (const evidence of ['posts', 'ad', 'matrix/live/attempt.json', 'matrix/local/receipt.json',
    'ocean/local/receipt.json', 'result.json', 'late']) {
    const job = q.add({ ...demo(), source });
    const dir = join(root, job.id);
    const video = join(dir, 'video.mp4');
    await mkdir(dir);
    await writeFile(video, 'damaged');
    job.media = { sha256: hash('original') };
    if (evidence === 'posts') job.posts.push({ status: 'local_received' });
    else if (evidence === 'ad') job.ad = { promotionId: 'mock' };
    else if (evidence !== 'late') {
      const artifact = join(dir, evidence);
      await mkdir(dirname(artifact), { recursive: true });
      await writeFile(artifact, '{}');
    }
    q.change(job, 'failed', '等待核对');
    if (evidence === 'late') {
      assert.equal(q.retry(job.id).state, 'queued');
      await writeFile(join(dir, 'result.json'), '{}');
      assert.match((await q.next()).error, /不能重建/);
    } else assert.throws(() => q.retry(job.id), /不能重建/);
    assert.equal(q.get(job.id).state, 'failed');
    assert.equal(await readFile(video, 'utf8'), 'damaged');
  }
});

test('录屏成片 → 定时校验 → 三账号收件 → SDK 四步联调，失败重试和重启恢复均不重复分发', async t => {
  const network = t.mock.method(globalThis, 'fetch', () => { throw Error('离线任务禁止网络访问'); });
  const { root, source, open } = await queueFixture(t, 15);
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  let q = open();
  const config = {
    ...demo(1), source, budgetFen: 12345, scheduled: now + 60_000,
    lines: ['开局先做哪一步？', '沿着水道前进', '到达终点', '下一局轮到你']
  };
  const { id } = q.add(config);
  const dir = join(root, id);
  const video = join(dir, 'video.mp4');
  assert.equal(q.get(id).state, 'queued');
  const rendering = q.next();
  assert.equal(await q.next(), undefined);
  const waiting = await rendering;
  assert.equal(waiting.state, 'waiting', waiting.error);
  assert.equal(waiting.posts.length, 0);
  assert.equal(waiting.ad, undefined);
  assert.equal(waiting.media.assembly.method, 'concat_video_clips_with_ffmpeg');
  const story = await json(join(dir, 'story.json'));
  assert.equal(story.source, source);
  assert.deepEqual(story.clips.map(x => x.copy), config.lines);
  assert.deepEqual(story.clips.map(x => x.duration), [3, 5, 5, 2]);
  assert.ok(story.prompt.length > 0);
  const info = await probe(video);
  const v = info.streams.find(s => s.codec_type === 'video');
  assert.deepEqual([v.codec_name, v.width, v.height, v.avg_frame_rate, Number(v.nb_frames)],
    ['h264', 720, 1280, '30/1', 450]);
  assert.equal(Number(v.duration), 15);
  assert.ok(info.streams.some(s => s.codec_type === 'audio' && s.codec_name === 'aac'));
  let digest = hash(await readFile(video));
  assert.equal(digest, waiting.media.sha256);
  assert.deepEqual(await json(join(dir, 'media.json')), waiting.media);
  assert.equal(waiting.sourceSha256, hash(await readFile(join(inbox, source))));

  q.db.close();
  q = open();
  now = config.scheduled - 1;
  assert.equal(await q.next(), undefined);
  assert.equal(q.get(id).state, 'waiting');
  assert.throws(() => q.retry(id));
  await missing(join(dir, 'matrix'));
  await missing(join(dir, 'ocean'));

  // A modification after rendering must stop dispatch at the scheduled time.
  await appendFile(video, 'corrupt');
  now++;
  const failed = await q.next();
  assert.equal(failed.state, 'failed');
  assert.match(failed.error, /校验/);
  assert.deepEqual(failed.posts, []);
  await missing(join(dir, 'matrix'));
  await missing(join(dir, 'ocean'));
  // No manual repair. Only explicit retry may regenerate the damaged output.
  assert.equal(await q.next(), undefined);
  const retry = q.retry(id);
  assert.equal(retry.state, 'queued');
  assert.equal(retry.media, undefined);
  assert.deepEqual(retry.config, waiting.config);
  q.db.close();
  q = open();
  now = config.scheduled - 1;
  const rebuilt = await q.next();
  assert.equal(rebuilt.state, 'waiting', rebuilt.error);
  assert.deepEqual(rebuilt.config, waiting.config);
  assert.deepEqual(rebuilt.posts, []);
  assert.ok(rebuilt.history.some(item => item.stage.includes('重建成片')));
  assert.deepEqual(await json(join(dir, 'story.json')), story);
  const previous = (await readdir(root)).find(name => name.startsWith(id + '.previous-'));
  assert.ok(previous);
  assert.equal((await readFile(join(root, previous, 'video.mp4'))).subarray(-7).toString(), 'corrupt');
  digest = hash(await readFile(video));
  assert.equal(rebuilt.media.sha256, digest);
  const bytes = (await stat(video)).size;
  const renderedAt = (await stat(join(dir, 'silent.mp4'))).mtimeMs;
  now++;

  // Simulate the second account being busy. The first receipt must survive retry.
  const lockDir = join(dir, 'matrix', 'local', hash(id + '-p1'));
  const lock = join(lockDir, 'processing');
  await mkdir(lockDir, { recursive: true });
  await writeFile(lock, '', { flag: 'wx' });
  const partial = await q.next();
  assert.equal(partial.state, 'failed');
  assert.equal(partial.posts.length, 1, partial.error);
  await missing(join(dir, 'ocean'));
  await unlink(lock);
  // Once a receipt exists only the original bytes may be resumed.
  await appendFile(video, 'damage');
  assert.throws(() => q.retry(id), /不能重建/);
  assert.deepEqual(q.get(id).posts, partial.posts);
  await truncate(video, bytes);
  assert.equal(hash(await readFile(video)), digest);
  q.retry(id);
  const done = await q.next();
  assert.equal(done.state, 'done', done.error);
  assert.equal(done.mode, 'local');
  assert.equal(done.error, undefined);
  assert.deepEqual(done.posts[0], partial.posts[0]);
  assert.equal(done.posts.length, 3);
  assert.equal(new Set(done.posts.map(p => p.postId)).size, 3);
  for (const [i, post] of done.posts.entries()) {
    assert.equal(post.mode, 'local');
    assert.equal(post.status, 'local_received');
    assert.equal(post.platform, config.targets[i].platform);
    assert.equal(post.account, config.targets[i].account);
    assert.equal(post.sha256, digest);
    assert.equal(hash(await readFile(post.file)), digest);
    assert.deepEqual(await json(post.receiptPath), post);
  }
  const { ad } = done;
  assert.deepEqual(await json(ad.receiptPath), ad);
  assert.equal(ad.sha256, digest);
  assert.equal(ad.mode, 'local');
  assert.equal(ad.mock, true);
  assert.equal(ad.simulated, true);
  assert.equal(ad.actualSpendFen, 0);
  assert.equal(ad.status, 'PAUSED');
  assert.equal(ad.transport, 'in-memory');
  assert.equal(ad.requests[0].bytes, bytes);
  assert.equal(ad.requests[1].budgetYuan, config.budgetFen / 100);
  assert.deepEqual(ad.requests.map(x => [x.method, x.path, x.code, x.operation]), [
    ['POST', '/open_api/2/file/video/ad/', 0, undefined],
    ['POST', '/open_api/v3.0/project/create/', 0, 'DISABLE'],
    ['POST', '/open_api/v3.0/promotion/create/', 0, 'DISABLE'],
    ['GET', '/open_api/v3.0/report/custom/get/', 0, undefined]
  ]);
  assert.deepEqual(await json(join(dir, 'result.json')), done);
  assert.deepEqual(q.list(), [done]);
  assert.throws(() => q.retry(id));

  // Replay the last persisted running snapshot, as if a process exited after
  // all four receipts were committed but before committing final queue state.
  const times = async () => Promise.all([...done.posts, ad].map(async r => (await stat(r.receiptPath)).mtimeMs));
  const originalTimes = await times();
  const snapshot = structuredClone(done);
  delete snapshot.ad;
  q.change(snapshot, 'running', '联调回执已落盘');
  q.db.close();
  q = open();
  assert.equal(await q.next(), undefined);
  now += 16 * 60_000;
  const recovered = await q.next();
  assert.equal(recovered.state, 'done', recovered.error);
  assert.deepEqual(recovered.posts, done.posts);
  assert.deepEqual(recovered.ad, ad);
  assert.deepEqual(await times(), originalTimes);
  assert.equal((await stat(join(dir, 'silent.mp4'))).mtimeMs, renderedAt);
  assert.equal((await readdir(join(dir, 'matrix', 'local'))).length, 3);
  assert.equal((await readdir(join(dir, 'ocean', 'local'))).length, 1);
  assert.equal(await q.next(), undefined);
  assert.equal(network.mock.callCount(), 0);
});
