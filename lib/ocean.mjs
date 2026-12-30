import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { rename, lstat, mkdir, readFile, realpath, stat, unlink, writeFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';

const root = path.resolve(import.meta.dirname, '..');
const program = path.join(root, 'ocean', 'ocean-local.exe');
const pending = new Map();
const steps = [
  ['POST', '/open_api/2/file/video/ad/'],
  ['POST', '/open_api/v3.0/project/create/'],
  ['POST', '/open_api/v3.0/promotion/create/'],
  ['GET', '/open_api/v3.0/report/custom/get/'],
];
const busy = '巨量联调任务正在运行或曾异常中断，请核对回执';

function inside(file) {
  if (typeof file !== 'string' || !path.isAbsolute(file) || file.includes('\0')) {
    throw Error('巨量联调要求 GameOps 内的绝对路径');
  }
  const rel = path.relative(root, file);
  if (path.isAbsolute(rel) || rel.split(path.sep).includes('..') || rel.includes(':')) {
    throw Error('仅允许使用 GameOps 目录内的文件');
  }
  return rel;
}

async function ensureDir(folder) {
  let current = root;
  for (const name of inside(folder).split(path.sep).filter(Boolean)) {
    current = path.join(current, name);
    try { await mkdir(current); } catch (e) { if (e.code !== 'EEXIST') throw e; }
    const s = await lstat(current);
    if (!s.isDirectory() || s.isSymbolicLink()) throw Error('巨量回执目录不允许链接或普通文件');
  }
}

async function hashFile(file) {
  inside(file);
  inside(await realpath(file));
  const s = await stat(file);
  if (!s.isFile() || !s.size || s.size > 256 * 1024 * 1024) {
    throw Error('请选择非空且不超过 256 MiB 的本地视频');
  }
  const hash = createHash('sha256');
  let bytes = 0;
  for await (const chunk of createReadStream(file)) {
    bytes += chunk.length;
    if (bytes > s.size) throw Error('读取广告素材时文件已变化');
    hash.update(chunk);
  }
  if (bytes !== s.size) throw Error('读取广告素材时文件已变化');
  return { digest: hash.digest('hex'), bytes };
}

function run(job, tmp) {
  // Only the Go helper's private scratch path is passed. No inherited tokens, proxies or endpoint settings.
  return new Promise((resolve, reject) => {
    const child = execFile(program, [], {
      cwd: root, windowsHide: true, timeout: 60000, maxBuffer: 256 * 1024,
      env: { TMP: tmp, TEMP: tmp, HOME: tmp, USERPROFILE: tmp, APPDATA: tmp, LOCALAPPDATA: tmp },
    }, (e, out, err) => {
      if (e?.code === 'ENOENT') return reject(Error('请先运行 ocean/build.ps1 离线构建巨量联调程序'));
      if (e) return reject(Error('巨量 SDK 本地联调失败，' + (err.trim() || e.message)));
      try { resolve(JSON.parse(out)); } catch { reject(Error('巨量 SDK 返回的 JSON 无效')); }
    });
    child.stdin.on('error', e => { if (e.code !== 'EPIPE') reject(e); });
    const { id, file, title, budgetFen, digest } = job;
    child.stdin.end(JSON.stringify({ id, file, title, budgetFen, digest }));
  });
}

function validate(value, job) {
  const calls = value?.requests;
  const integer = k => Number.isSafeInteger(value[k]) && value[k] >= 0;
  if (value?.id !== job.id || value.title !== job.title || value.budgetFen !== job.budgetFen || value.sha256 !== job.digest ||
      value.mode !== 'local' || value.simulated !== true || value.mock !== true || value.actualSpendFen !== 0 ||
      value.status !== 'PAUSED' || value.transport !== 'in-memory' ||
      value.sdk !== 'github.com/oceanengine/ad_open_sdk_go' || typeof value.sdkVersion !== 'string' || !value.sdkVersion.trim() ||
      !Array.isArray(calls) || calls.length !== steps.length ||
      !steps.every(([method, url], i) => calls[i]?.method === method && calls[i].path === url && calls[i].code === 0) ||
      calls[0].bytes !== job.bytes || calls[1].budgetYuan !== job.budgetFen / 100 ||
      calls[1]?.operation !== 'DISABLE' || calls[2]?.operation !== 'DISABLE' ||
      ![value.projectId, value.promotionId].every(x => typeof x === 'string' && /^[1-9]\d{17}$/.test(x)) ||
      value.videoId !== 'mock-' + job.digest.slice(0, 24) ||
      !['spendFen', 'impressions', 'clicks', 'conversions'].every(integer) || value.spendFen > job.budgetFen ||
      value.conversions > value.clicks || value.clicks > value.impressions) {
    throw Error('巨量回执异常或同一任务 ID 对应不同内容，请核对后换用新 ID');
  }
  return value;
}

async function regularFile(file, limit) {
  const s = await lstat(file);
  if (!s.isFile() || s.isSymbolicLink() || s.nlink !== 1 || s.size > limit) throw Error('巨量联调文件异常，请核对回执和任务锁');
}

async function readMarker(marker) {
  try {
    await regularFile(marker, 2048);
    return await readFile(marker, 'utf8');
  } catch (e) {
    if (e.code === 'ENOENT') return null;
    throw e;
  }
}

function abandoned(raw, key) {
  let lease;
  try { lease = JSON.parse(raw); } catch { return false; }
  // An old timestamp alone is never proof of a crash. Leave legacy, malformed,
  // recently created, inaccessible or still-live process markers untouched.
  if (lease?.version !== 1 || lease.key !== key || !Number.isSafeInteger(lease.pid) ||
      lease.pid <= 0 || lease.pid > 0x7fffffff || !Number.isSafeInteger(lease.started) ||
      lease.started <= 0 || Date.now() - lease.started < 120_000) return false;
  try { process.kill(lease.pid, 0); } catch (e) { return e.code === 'ESRCH'; }
  return false;
}

async function withJobLock(dir, work) {
  // SQLite owns the cross-process lock, including the stale-marker check and
  // replacement. The OS releases it on process exit. Never unlink this guard.
  const guard = path.join(dir, 'guard.sqlite');
  try { await regularFile(guard, 0); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  const db = new DatabaseSync(guard);
  try {
    try { db.exec('PRAGMA busy_timeout=0; BEGIN IMMEDIATE'); }
    catch (e) {
      if (e.errcode === 5 || e.errcode === 6) throw Error(busy);
      throw e;
    }
    const marker = path.join(dir, 'processing');
    const key = path.basename(dir);
    const previous = await readMarker(marker);
    if (previous !== null) {
      if (!abandoned(previous, key)) throw Error(busy);
      await unlink(marker);
    }
    const mine = JSON.stringify({ version: 1, key, pid: process.pid, started: Date.now() });
    await writeFile(marker, mine, { flag: 'wx' });
    try { return await work(); }
    finally {
      if (await readMarker(marker) === mine) await unlink(marker);
    }
  } finally { db.close(); }
}

async function once(job, dir, receiptPath) {
  await ensureDir(dir);
  async function previous() {
    try {
      await regularFile(receiptPath, 256 * 1024);
      const parsed = JSON.parse(await readFile(receiptPath, 'utf8'));
      return { ...validate(parsed, job), receiptPath };
    } catch (e) {
      if (e.code === 'ENOENT') return null;
      throw e;
    }
  }
  const saved = await previous();
  if (saved) return saved;
  return withJobLock(dir, async () => {
    // Another process may have committed between checking the receipt and acquiring the lock.
    const winner = await previous();
    if (winner) return winner;
    const result = { ...validate(await run(job, dir), job), receiptPath };
    const tmp = path.join(dir, randomUUID() + '.part');
    await writeFile(tmp, JSON.stringify(result, null, 2), { flag: 'wx' });
    await rename(tmp, receiptPath);
    return result;
  });
}

export async function buy({ id, file, title, budgetFen, outDir, mode = 'local', expectedSha256 }) {
  if (mode !== 'local') throw Error('巨量只允许 local 模式，不连接广告账户');
  if (![id, title].every(x => typeof x === 'string' && x.trim() && x.length <= 512 && !x.includes('\0'))) {
    throw Error('巨量任务 ID 和标题须为非空字符串，最多 512 字符');
  }
  if (!Number.isSafeInteger(budgetFen) || budgetFen < 1 || budgetFen > 1e12) {
    throw Error('巨量模拟预算须为正整数，单位为分');
  }
  inside(outDir);
  const job = { id, file, title: title.trim(), budgetFen, ...await hashFile(file) };
  if (expectedSha256 !== undefined && expectedSha256 !== job.digest) throw Error('广告素材与已分发成片不匹配');
  const key = createHash('sha256').update(id).digest('hex');
  const dir = path.join(outDir, 'ocean', mode, key);
  const receiptPath = path.join(dir, 'receipt.json');
  if (pending.has(receiptPath)) return validate(await pending.get(receiptPath), job);
  const active = once(job, dir, receiptPath);
  pending.set(receiptPath, active);
  try { return await active; } finally { pending.delete(receiptPath); }
}
