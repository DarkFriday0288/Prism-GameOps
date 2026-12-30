import { test, before, after } from 'node:test';
import { strict as assert } from 'node:assert';
import { execFileSync, spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { buy } from '../lib/ocean.mjs';

const root = path.resolve(import.meta.dirname, '..');
const scratch = path.join(root, 'data/ocean-test');
let dir, job;

before(async () => {
  await mkdir(scratch, { recursive: true });
  dir = await mkdtemp(path.join(scratch, 'run-'));
  job = { id: 'sdk-验收', title: '海岛营地实机演示', budgetFen: 12345,
    file: path.join(dir, '竖屏.mp4'), outDir: dir };
  execFileSync(path.join(root, 'node_modules/@ffmpeg-installer/win32-x64/ffmpeg.exe'), [
    '-nostdin', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=size=96x160:duration=0.5:rate=10:color=navy',
    '-vcodec', 'libx264', '-pix_fmt', 'yuv420p', job.file,
  ], { cwd: root, windowsHide: true, env: { TEMP: dir, TMP: dir, HOME: dir, USERPROFILE: dir } });
});

after(async () => {
  if (dir && path.dirname(dir) === scratch && path.basename(dir).startsWith('run-')) {
    await rm(dir, { recursive: true, force: true });
  }
});

test('官方 SDK 在内存中上传 MP4、创建暂停项目和广告、解析报表', async () => {
  const [a, b] = await Promise.all([buy(job), buy(job)]);
  assert.deepEqual(a, b);
  assert.deepEqual(a, JSON.parse(await readFile(a.receiptPath, 'utf8')));
  assert.equal(a.mode, 'local');
  assert.equal(a.mock, true);
  assert.equal(a.simulated, true);
  assert.equal(a.actualSpendFen, 0);
  assert.equal(a.status, 'PAUSED');
  assert.equal(a.transport, 'in-memory');
  assert.equal(a.sdk, 'github.com/oceanengine/ad_open_sdk_go');
  assert.equal(a.sha256, createHash('sha256').update(await readFile(job.file)).digest('hex'));
  assert.equal(a.videoId, 'mock-' + a.sha256.slice(0, 24));
  assert.match(a.promotionId, /^\d{18}$/);
  assert.match(a.projectId, /^\d{18}$/);
  assert.deepEqual(a.requests.map(x => x.method + ' ' + x.path), [
    'POST /open_api/2/file/video/ad/',
    'POST /open_api/v3.0/project/create/',
    'POST /open_api/v3.0/promotion/create/',
    'GET /open_api/v3.0/report/custom/get/',
  ]);
  assert.equal(a.requests[0].bytes, (await stat(job.file)).size);
  assert.equal(a.requests[1].budgetYuan, 123.45);
  assert.equal(a.requests[1].operation, 'DISABLE');
  assert.equal(a.requests[2].operation, 'DISABLE');
  assert.ok(a.spendFen >= 0 && a.spendFen <= job.budgetFen);
  assert.ok(a.impressions >= a.clicks && a.clicks >= a.conversions);
  assert.doesNotMatch(JSON.stringify(a), /gameops-local-only|Access-Token/i);
  const mtime = (await stat(a.receiptPath)).mtimeMs;
  assert.deepEqual(await buy(job), a);
  assert.equal((await stat(a.receiptPath)).mtimeMs, mtime);
});

test('任务 ID 重用时验证预算、标题和素材内容', async () => {
  const args = { ...job, id: 'retain', budgetFen: 1 };
  const a = await buy(args);
  assert.equal(a.spendFen, 0);
  const changed = path.join(dir, 'different.mp4');
  await writeFile(changed, Buffer.concat([await readFile(job.file), Buffer.from('change')]));
  for (const diff of [{ budgetFen: 2 }, { title: '换标题' }, { file: changed }]) {
    await assert.rejects(buy({ ...args, ...diff }), /同一任务/);
  }
  assert.deepEqual(await buy(args), a);
});

test('拒绝真实投放、非整数预算、越界路径和零字节素材', async () => {
  for (const mode of ['live', 'real', '', null]) await assert.rejects(buy({ ...job, mode }), /local/);
  for (const budgetFen of [0, -1, 0.2, '100', NaN, Infinity]) await assert.rejects(buy({ ...job, budgetFen }), /正整数/);
  await assert.rejects(buy({ ...job, file: 'input.mp4' }), /绝对路径/);
  await assert.rejects(buy({ ...job, outDir: path.dirname(root) }), /GameOps/);
  const blank = path.join(dir, 'blank.mp4');
  await writeFile(blank, '');
  await assert.rejects(buy({ ...job, file: blank }), /非空/);
});

function location(id) {
  const key = createHash('sha256').update(id).digest('hex');
  const folder = path.join(dir, 'ocean', 'local', key);
  return { key, folder, marker: path.join(folder, 'processing'), receipt: path.join(folder, 'receipt.json') };
}

test('复用前逐步验证 SDK 回执，拒绝缺项、错序、错误码和金额或字节数不一致', async () => {
  const args = { ...job, id: 'damaged-record' };
  const good = await buy(args);
  const file = good.receiptPath;
  const mutations = [
    x => { x.requests[0] = null; },
    x => { x.requests[3] = null; },
    x => { x.requests.reverse(); },
    x => { x.requests[0].bytes++; },
    x => { x.requests[1].budgetYuan += 1; },
    x => { x.requests[2].operation = 'ENABLE'; },
    x => { x.sdk = 'unknown'; },
  ];
  for (let i = 0; i < 4; i++) {
    mutations.push(x => { x.requests[i].method = 'DELETE'; },
      x => { x.requests[i].path = '/other'; }, x => { x.requests[i].code = 1; });
  }
  for (const mutate of mutations) {
    const bad = structuredClone(good);
    mutate(bad);
    const contents = JSON.stringify(bad);
    await writeFile(file, contents);
    await assert.rejects(buy(args), /巨量回执异常/);
    assert.equal(await readFile(file, 'utf8'), contents);
  }
  await writeFile(file, JSON.stringify(good));
  const before = await stat(file);
  assert.deepEqual(await buy(args), good);
  assert.equal((await stat(file)).mtimeMs, before.mtimeMs);
});

test('保留无法核实的锁，只在已超时且持有者确认退出后回收', async () => {
  const args = { ...job, id: 'recover-lock' };
  const { key, folder, marker, receipt } = location(args.id);
  await mkdir(folder, { recursive: true });
  const env = { TEMP: dir, TMP: dir, HOME: dir, USERPROFILE: dir, LOCALAPPDATA: dir, APPDATA: dir };
  const child = spawnSync(process.execPath, ['-e', 'process.exit(0)'], { cwd: root, env, windowsHide: true, timeout: 10000 });
  assert.equal(child.status, 0);
  assert.ok(child.pid > 0);
  const expired = { version: 1, key, pid: child.pid, started: Date.now() - 300000 };
  for (const raw of ['', '{', '{}', JSON.stringify({ ...expired, pid: process.pid }),
    JSON.stringify({ ...expired, started: Date.now() }), JSON.stringify({ ...expired, key: 'another' })]) {
    await writeFile(marker, raw);
    await assert.rejects(buy(args), /任务正在运行/);
    assert.equal(await readFile(marker, 'utf8'), raw);
    await assert.rejects(stat(receipt), { code: 'ENOENT' });
  }
  await writeFile(marker, JSON.stringify(expired));
  // A second process cannot remove an apparently stale marker while another
  // process still holds the real guard, even during the recovery window.
  const guard = new DatabaseSync(path.join(folder, 'guard.sqlite'));
  try {
    guard.exec('BEGIN IMMEDIATE');
    const contender = spawnSync(process.execPath, ['--input-type=module', '-e', `
      import { buy } from './lib/ocean.mjs';
      try { await buy(JSON.parse(process.argv[1])); process.exitCode = 2; }
      catch (e) { if (!/任务正在运行/.test(e.message)) throw e; }
    `, JSON.stringify(args)], { cwd: root, env, windowsHide: true, encoding: 'utf8', timeout: 10000 });
    assert.equal(contender.status, 0, contender.stderr);
    assert.equal(await readFile(marker, 'utf8'), JSON.stringify(expired));
    await assert.rejects(stat(receipt), { code: 'ENOENT' });
  } finally { guard.close(); }
  const [a, b] = await Promise.all([buy(args), buy(args)]);
  assert.deepEqual(a, b);
  assert.equal(a.actualSpendFen, 0);
  await assert.rejects(stat(marker), { code: 'ENOENT' });
  assert.deepEqual(await buy(args), a);
});

test('收件后若成片被替换，广告阶段不写入错片回执，恢复原片可以重试', async () => {
  const { Queue } = await import('../lib/queue.mjs');
  const q = new Queue(path.join(dir, 'queue'));
  try {
    const task = q.add({ title: job.title, budgetFen: job.budgetFen, targets: [{ platform: 'dy', account: '测试收件' }] });
    const folder = path.join(q.directory, task.id);
    const video = path.join(folder, 'video.mp4');
    await mkdir(folder);
    const original = await readFile(job.file);
    await writeFile(video, original);
    task.media = { sha256: createHash('sha256').update(original).digest('hex') };
    q.change(task, 'queued', '成片校验完成');
    const change = q.change.bind(q);
    q.change = (item, state, stage) => {
      change(item, state, stage);
      if (stage.startsWith('巨量 SDK')) writeFileSync(video, Buffer.concat([original, Buffer.from('changed')]));
    };
    const failed = await q.next();
    assert.equal(failed.state, 'failed');
    assert.match(failed.error, /广告素材与已分发成片不匹配/);
    assert.equal(failed.posts[0].sha256, task.media.sha256);
    await assert.rejects(stat(path.join(folder, 'ocean')), { code: 'ENOENT' });
    q.change = change;
    await writeFile(video, original);
    q.retry(task.id);
    const done = await q.next();
    assert.equal(done.state, 'done', done.error);
    assert.equal(done.ad.sha256, done.media.sha256);
    assert.equal(done.ad.actualSpendFen, 0);
    assert.deepEqual(done.posts, failed.posts);
  } finally { q.db.close(); }
});
