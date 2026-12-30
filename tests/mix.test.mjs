import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { mix, renderViaMptApi } from '../lib/mix.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const ffmpeg = join(root, 'node_modules/@ffmpeg-installer/win32-x64/ffmpeg.exe');
const ffprobe = join(root, 'node_modules/@ffprobe-installer/win32-x64/ffprobe.exe');
const exec = promisify(execFile);

async function fixture(t) {
  const parent = join(root, 'data/mix-test');
  await mkdir(parent, { recursive: true });
  const outDir = await mkdtemp(join(parent, "中文 clip's "));
  t.after(() => rm(outDir, { recursive: true, force: true, maxRetries: 3 }));
  const env = { ...process.env, TEMP: outDir, TMP: outDir, HOME: outDir, USERPROFILE: outDir };
  delete env.FFREPORT;
  const run = async args => (await exec(ffmpeg, ['-v', 'error', '-nostdin', ...args], {
    env, cwd: root, windowsHide: true, encoding: 'buffer'
  })).stdout;
  async function createClip(name, color, duration, recording = false) {
    const file = join(outDir, name + '.mp4');
    const props = recording ? 's=480x270:r=24' : 's=720x1280:r=30';
    await run([
      '-f', 'lavfi', '-i', 'color=c=' + color + ':' + props + ':d=' + duration,
      ...(recording ? ['-f', 'lavfi', '-i', 'sine=d=' + duration, '-c:a', 'aac'] : ['-an']),
      '-c:v', 'libx264', '-threads', '2', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', file
    ]);
    return file;
  }
  return { createClip, run, settings: { ffmpeg, ffprobe, outDir, output: join(outDir, '结果.mp4') } };
}

test('MPT 按原次序连接相同格式的四段视频，并验证单条重导出', async t => {
  const { settings, createClip, run } = await fixture(t);
  const files = [];
  for (const [color, seconds] of [['red', 3], ['lime', 5], ['blue', 5], ['white', 2]]) {
    files.push(await createClip(color, color, seconds));
  }
  const result = await mix({ files, ...settings });
  assert.equal(result.method, 'concat_video_clips_with_ffmpeg');
  assert.equal(result.frames, 450);
  assert.equal(result.durationSeconds, 15);
  assert.equal(result.normalized, false);
  assert.equal(result.audio, false);
  const pixels = await run(['-i', settings.output, '-vf',
    'select=eq(n\\,0)+eq(n\\,90)+eq(n\\,240)+eq(n\\,390),scale=1:1',
    '-vsync', '0', '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1']);
  assert.deepEqual(Array.from(pixels, n => Number(n > 125)), [1,0,0, 0,1,0, 0,0,1, 1,1,1]);
  const one = await mix({ ...settings, files: [settings.output], output: join(settings.outDir, '单段.mp4') });
  assert.equal(one.frames, 450);
  assert.equal(one.duration, 15);
  assert.equal(one.normalized, false);
});

test('带声音的横屏录屏自动转为 30fps 无声竖屏，并保留重复镜头', async t => {
  const { settings, createClip } = await fixture(t);
  const clip = await createClip('录屏', 'yellow', 1, true);
  const result = await mix({ files: [clip, clip], ...settings });
  assert.equal(result.normalized, true);
  assert.deepEqual([result.width, result.height, result.fps, result.audio, result.frames], [720, 1280, 30, false, 60]);
  assert.equal(result.duration, 2);
});

test('坏文件不替换已有输出，临时文件会清理', async t => {
  const { settings } = await fixture(t);
  const broken = join(settings.outDir, '损坏.mp4');
  await writeFile(settings.output, '保留');
  await writeFile(broken, 'invalid');
  await assert.rejects(mix({ files: [broken], ...settings }));
  assert.equal(await readFile(settings.output, 'utf8'), '保留');
  assert.equal((await readdir(settings.outDir)).some(f => f.startsWith('.mix-')), false);
  await assert.rejects(mix({ files: [], ...settings }), /至少需要/);
  await assert.rejects(mix({ files: [settings.output], ...settings }), /覆盖/);
});

test('可选本机 API 适配器上传、提交、轮询并返回成片地址，使用测试服务器', async t => {
  const { settings } = await fixture(t);
  const file = join(settings.outDir, 'upload.mp4');
  await writeFile(file, 'fixture');
  const requests = [];
  const server = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    requests.push({ method: req.method, url: req.url, key: req.headers['x-api-key'], body });
    const data = [{ file: 'storage-1.mp4' }, { task_id: 'test-id' }, { state: 4 },
      { state: 1, videos: ['/tasks/test-id/final.mp4'] }][requests.length - 1];
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ status: 200, data }));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const origin = 'http://127.0.0.1:' + server.address().port;
  const task = await renderViaMptApi({ origin, apiKey: 'test', files: [file], script: '开始探索' });
  assert.deepEqual(task.videos, [origin + '/tasks/test-id/final.mp4']);
  assert.deepEqual(requests.map(r => r.method + ' ' + r.url), [
    'POST /api/v1/video_materials', 'POST /api/v1/videos',
    'GET /api/v1/tasks/test-id', 'GET /api/v1/tasks/test-id'
  ]);
  assert.ok(requests.every(r => r.key === 'test'));
  assert.match(requests[0].body, /fixture/);
  const args = JSON.parse(requests[1].body);
  assert.deepEqual(args.video_materials, [{ provider: 'local', url: 'storage-1.mp4' }]);
  assert.equal(args.video_source, 'local');
  assert.equal(args.video_script, '开始探索');
  assert.match(args.voice_name, /^kokoro:/);
  await assert.rejects(renderViaMptApi({ origin: 'https://example.com' }), /本机/);
});
