import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, realpath, rename, rm, stat } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { performance } from 'node:perf_hooks';

const root = fileURLToPath(new URL('../', import.meta.url));
const execute = promisify(execFile);
const pythonCandidates = [
  process.env.GAMEOPS_PYTHON,
  join(root, '.cache', 'prism-venv', 'Scripts', 'python.exe'),
  join(root, '.venv', 'Scripts', 'python.exe'),
  ...(process.env.PATH ?? '').split(';').filter(p => isAbsolute(p) && !/[/\\]WindowsApps[/\\]?$/i.test(p))
    .map(p => join(p, 'python.exe'))
].filter(Boolean);

function checkInside(base, target) {
  const rel = relative(base, target);
  if (isAbsolute(rel) || rel === '..' || rel.startsWith('..' + sep)) {
    throw new Error('混剪产物和临时目录须位于 GameOps 内');
  }
}

async function probe(file, ffprobe, opts) {
  const { stdout } = await execute(ffprobe, [
    '-v', 'error', '-show_entries',
    'stream=codec_type,codec_name,width,height,avg_frame_rate,r_frame_rate,nb_frames,duration,time_base,pix_fmt,sample_aspect_ratio:stream_side_data=rotation',
    '-of', 'json', file
  ], opts);
  const { streams = [] } = JSON.parse(stdout);
  const v = streams.find(stream => stream.codec_type === 'video');
  if (!v) throw new Error('文件没有视频轨道 ' + file);
  return { ...v, videoOnly: streams.length === 1 };
}

function ready(v) {
  return v.videoOnly && v.width === 720 && v.height === 1280 &&
    v.codec_name === 'h264' && v.pix_fmt === 'yuv420p' &&
    v.avg_frame_rate === '30/1' && v.r_frame_rate === '30/1' &&
    (!v.sample_aspect_ratio || v.sample_aspect_ratio === '1:1') &&
    !v.side_data_list?.some(item => item.rotation);
}

// MPT's concat demuxer expects a uniform codec, time base and geometry.
// Keep native clips in order. Normalize heterogeneous recordings without
// stretching the picture or carrying over an unwanted soundtrack.
async function prepare(files, ffmpeg, ffprobe, temp, opts) {
  const meta = [];
  for (const file of files) meta.push(await probe(file, ffprobe, opts));
  if (meta.every(v => ready(v) && v.time_base === meta[0].time_base && Number(v.nb_frames) > 0)) {
    return { clips: files, frames: meta.reduce((n, v) => n + Number(v.nb_frames), 0), normalized: false };
  }
  const clips = [];
  let frames = 0;
  for (const file of files) {
    const clip = join(temp, 'clip-' + clips.length + '.mp4');
    await execute(ffmpeg, [
      '-nostdin', '-v', 'error', '-xerror', '-i', file, '-map', '0:v:0', '-an', '-sn', '-dn',
      '-vf', 'fps=30,scale=720:1280:force_original_aspect_ratio=decrease,pad=720:1280:(ow-iw)/2:(oh-ih)/2,setsar=1',
      '-map_metadata', '-1', '-c:v', 'libx264', '-preset', 'veryfast', '-threads', '2',
      '-crf', '16', '-pix_fmt', 'yuv420p', clip
    ], opts);
    const v = await probe(clip, ffprobe, opts);
    if (!ready(v) || !(Number(v.nb_frames) > 0)) throw new Error('录屏规格转换失败 ' + file);
    frames += Number(v.nb_frames);
    clips.push(clip);
  }
  return { clips, frames, normalized: true };
}

export async function mix({
  files, output, ffmpeg, outDir,
  ffprobe = join(root, 'node_modules/@ffprobe-installer/win32-x64/ffprobe.exe'),
  python = pythonCandidates.find(existsSync)
}) {
  const start = performance.now();
  if (!Array.isArray(files) || !files.length) throw new Error('至少需要一段录屏');
  if (!python) throw new Error('未找到 Python 3.10+，请设置 GAMEOPS_PYTHON 为本地解释器绝对路径');
  for (const path of [ffmpeg, ffprobe, output, outDir, python, ...files]) {
    if (typeof path !== 'string' || !isAbsolute(path) || /[\r\n\0]/.test(path)) {
      throw new Error('请使用不含换行符的绝对文件路径');
    }
  }
  checkInside(root, output);
  checkInside(root, outDir);
  if (!/\.mp4$/i.test(output)) throw new Error('混剪结果应为 MP4 文件');
  for (const file of files) {
    if (resolve(file).toLowerCase() === resolve(output).toLowerCase()) throw new Error('请勿覆盖输入录屏');
    if (!(await stat(file)).isFile()) throw new Error('录屏路径不是文件 ' + file);
  }
  await mkdir(outDir, { recursive: true });
  await mkdir(dirname(output), { recursive: true });
  const base = await realpath(root);
  checkInside(base, await realpath(outDir));
  checkInside(base, await realpath(dirname(output)));
  const temp = await mkdtemp(join(outDir, '.mix-'));
  try {
    const opts = {
      cwd: root, windowsHide: true, timeout: 600_000, maxBuffer: 2 ** 20,
      env: {
        ...process.env, TEMP: temp, TMP: temp, TMPDIR: temp, HOME: temp, USERPROFILE: temp,
        APPDATA: temp, LOCALAPPDATA: temp, XDG_CACHE_HOME: temp, PIP_CACHE_DIR: temp,
        PYTHONDONTWRITEBYTECODE: '1', PYTHONNOUSERSITE: '1'
      }
    };
    const { clips, frames, normalized } = await prepare(files, ffmpeg, ffprobe, temp, opts);
    const staged = join(temp, 'mix.mp4');
    const { stdout } = await execute(python, [
      '-I', '-B', '-X', 'utf8', join(root, 'mix/mpt_concat.py'),
      ffmpeg, staged, ...clips
    ], opts);
    const engine = JSON.parse(stdout);
    const result = await probe(staged, ffprobe, opts);
    if (!ready(result) || Number(result.nb_frames) !== frames || !Number.isFinite(Number(result.duration))) {
      throw new Error('混剪成片校验失败，期望 720×1280 30fps 无声 H.264 共 ' + frames + ' 帧');
    }
    await rename(staged, output);
    return {
      ...engine, output, inputCount: files.length, normalized, frames,
      duration: Number(result.duration), durationSeconds: Number(result.duration),
      width: result.width, height: result.height, fps: 30, audio: false,
      elapsedMs: Math.round(performance.now() - start)
    };
  } finally {
    await rm(temp, { recursive: true, force: true, maxRetries: 3 });
  }
}
export { renderViaMptApi } from '../mix/mpt_api.mjs';
