import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { copyFile, lstat, mkdir, readFile, realpath, rename, stat, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { parseMultiPublishRequest } from '../vendor/MatrixMedia/src/main/cli/parsePublishArgs.js';
import { buildAccountPartitionOf } from '../vendor/MatrixMedia/src/shared/accountIdentity.js';
import { isDefaultPublishToDraftEnabled } from '../vendor/MatrixMedia/src/shared/accountPublishSettings.js';
import { resolvedLink } from '../vendor/MatrixMedia/src/shared/publishedVideoLink.js';
import { CLI_PUBLISH_TIMEOUT_MS } from '../vendor/MatrixMedia/src/main/services/upLoad/uploadTimeouts.js';

const root = path.resolve(import.meta.dirname, '..');
const platforms = new Set(['dy', 'ks', 'sph']);
const hash = text => createHash('sha256').update(text).digest('hex');

function relative(file) {
  if (typeof file !== 'string' || !path.isAbsolute(file)) throw Error('请使用 GameOps 内的绝对路径');
  const name = path.relative(root, file);
  if (path.isAbsolute(name) || name.split(path.sep).includes('..') || name.includes(':')) {
    throw Error('仅允许使用 GameOps 内的文件');
  }
  return name;
}

async function ensureDirectory(folder) {
  // Check each component before creating children, including Windows junctions.
  let current = root;
  for (const name of relative(folder).split(path.sep).filter(Boolean)) {
    current = path.join(current, name);
    try { await mkdir(current); } catch (e) { if (e.code !== 'EEXIST') throw e; }
    const s = await lstat(current);
    if (!s.isDirectory() || s.isSymbolicLink()) throw Error('收件目录不能是链接或普通文件');
  }
}

async function digest(file) {
  relative(await realpath(file));
  if (!(await stat(file)).isFile()) throw Error('请选择本地视频文件');
  const sha = createHash('sha256');
  let bytes = 0;
  for await (const chunk of createReadStream(file)) {
    bytes += chunk.length;
    sha.update(chunk);
  }
  if (!bytes) throw Error('视频文件为空');
  return { bytes, sha256: sha.digest('hex') };
}

async function post(route, body, token) {
  const resp = await fetch('http://127.0.0.1:30088/' + route, {
    method: 'POST', redirect: 'error',
    headers: { 'Content-Type': 'application/json', 'X-Matrix-Token': token },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(route === 'publish' ? CLI_PUBLISH_TIMEOUT_MS + 60000 : 15000),
  });
  if (resp.status !== 200) throw Error('MatrixMedia ' + route + ' HTTP ' + resp.status);
  const obj = await resp.json();
  if (obj?.success !== true) throw Error('MatrixMedia 拒绝请求，状态 ' + (obj?.status || 'unknown'));
  return obj;
}

async function rows(fileName, token) {
  const pageSize = fileName === 'account' ? 9999 : 2;
  const { data, totalDays } = await post('changeData', { type: 'get', fileName, item: { page: 1, pageSize } }, token);
  if (!data || typeof data !== 'object' || Array.isArray(data) || !Object.values(data).every(Array.isArray) ||
      (fileName === 'account' && totalDays !== Object.keys(data).length)) {
    throw Error('MatrixMedia 返回的数据不完整');
  }
  return Object.values(data).flat();
}

async function live(request, pt, dir, receipt) {
  const token = process.env.MATRIX_TOKEN;
  if (!token || !/^[a-f0-9]{48}$/.test(token)) throw Error('需要当前 MatrixMedia GUI 签发的 MATRIX_TOKEN');
  const accounts = (await rows('account', token)).filter(a => a.pt === pt && a.phone === request.phone);
  if (accounts.length !== 1) throw Error('请指定该平台唯一的完整账号名 phone，不允许分组模糊匹配');
  const [account] = accounts;
  if (isDefaultPublishToDraftEnabled(account)) throw Error('账号默认只保存草稿，未提交');
  const partition = buildAccountPartitionOf(account, pt);
  if (partition === 'persist:' + pt) throw Error('账号登录分区为空');
  // MatrixMedia has no client idempotency key. A persistent send marker prevents
  // retries after a lost response, a crash, or an unverified publication.
  try {
    await writeFile(path.join(dir, 'attempt.json'), JSON.stringify({ ...receipt, partition,
      status: 'send_attempt', attemptedAt: new Date().toISOString() }, null, 2), { flag: 'wx' });
  } catch (e) {
    if (e.code === 'EEXIST') throw Error('任务已尝试发送，须在 MatrixMedia 核对后再处理，未重发');
    throw e;
  }
  const start = Date.now();
  const result = await post('publish', { ...request, partition }, token);
  if (result.status !== 'success' || result.exitCode !== 0 || result.publishMode !== 'publish' ||
      result.needsAttention || result.scheduled || result.nativeScheduled || result.skipped ||
      typeof result.id !== 'string' || !result.id.trim()) {
    throw Error('未确认发布成功，MatrixMedia 状态 ' + (result.status || 'unknown'));
  }
  const matches = (await rows('pushData', token)).filter(row => row.id === result.id);
  const [row] = matches;
  if (matches.length !== 1 || row.pt !== pt || row.phone !== request.phone || row.partition !== partition ||
      row.title !== request.title || row.filePath !== request.file || row.publishStatus !== 'success' ||
      row.publishMode !== 'publish' || row.publishToDraft || row.scheduledTask || row.publishTaskActive ||
      !(row.publishSuccessCount > 0) || !(row.lastPublishAt >= start)) {
    throw Error('发布历史与账号、文件或本次回执不一致，请在 MatrixMedia 核对，勿重发');
  }
  const link = resolvedLink(pt, row.publishWorkUrl, 'receipt', row.publishWorkId);
  if (row.publishWorkId && (!link || typeof row.publishWorkId !== 'string')) throw Error('作品 ID 缺少可核对的作品链接');
  if ((row.publishWorkUrl && !link) || (result.publishWorkId && result.publishWorkId !== link?.publishWorkId) ||
      (result.publishWorkUrl && result.publishWorkUrl !== link?.publishWorkUrl)) {
    throw Error('作品链接与发布历史不一致，请人工核对');
  }
  return { status: 'matrix_confirmed', postId: link?.publishWorkId || 'matrix:' + result.id,
    recordId: result.id, workUrl: link?.publishWorkUrl || null, workId: link?.publishWorkId || null };
}

export async function publish({ id, file, title, platform, account, outDir, mode = 'local' }) {
  if (!['local', 'live'].includes(mode) || !platforms.has(platform)) throw Error('不支持的发布模式或平台');
  if (![id, title, account].every(x => typeof x === 'string' && x.trim() && !x.includes('\0'))) {
    throw Error('任务 ID、标题、账号均须为非空字符串');
  }
  if (account !== account.trim()) throw Error('账号名首尾不能含空白');
  relative(file);
  relative(outDir);
  file = path.resolve(file);
  if (!/\.(mp4|mov|mkv|webm)$/i.test(file)) throw Error('请选择本地视频文件');
  title = title.trim();
  const request = { platform, file, title, phone: account };
  const parsed = parseMultiPublishRequest(request);
  if (!parsed.ok) throw Error('MatrixMedia 校验失败，' + parsed.error);
  if (parsed.multi || parsed.value.phone !== account || parsed.value.title !== title || parsed.value.file !== file) {
    throw Error('MatrixMedia 参数解析不一致');
  }
  const pt = parsed.value.platform;
  const media = await digest(file);
  const key = hash(id);
  const dir = path.join(outDir, 'matrix', mode, key);
  await ensureDirectory(dir);
  const receiptPath = path.join(dir, 'receipt.json');
  const target = mode === 'local' ? path.join(dir, 'video' + path.extname(file).toLowerCase()) : file;
  const base = { id, mode, platform, platformName: pt, account, title, file: target, receiptPath, ...media };
  async function previous() {
    let saved;
    try { saved = JSON.parse(await readFile(receiptPath, 'utf8')); }
    catch (e) { if (e.code === 'ENOENT') return null; throw e; }
    const valid = mode === 'local'
      ? saved?.status === 'local_received' && saved.postId === 'local:' + key
      : saved?.status === 'matrix_confirmed' && saved.recordId && saved.postId === (saved.workId || 'matrix:' + saved.recordId);
    if (!valid || !Object.keys(base).every(k => saved[k] === base[k])) {
      throw Error('同一任务 ID 已对应其他内容或回执异常，拒绝覆盖');
    }
    if (mode === 'local' && (await digest(target)).sha256 !== media.sha256) throw Error('本地收件视频校验失败');
    return saved;
  }
  const saved = await previous();
  if (saved) return saved;
  const marker = path.join(dir, 'processing');
  try { await writeFile(marker, '', { flag: 'wx' }); }
  catch (e) {
    if (e.code === 'EEXIST') throw Error('同一任务正在处理或曾异常中断，请核对记录');
    throw e;
  }
  try {
    // A different process may have completed between our first read and lock.
    const completed = await previous();
    if (completed) return completed;
    let result;
    if (mode === 'local') {
      const tmp = path.join(dir, randomUUID() + '.part');
      await copyFile(file, tmp);
      if ((await digest(tmp)).sha256 !== media.sha256) throw Error('源视频在复制过程中发生变化');
      await rename(tmp, target);
      result = { status: 'local_received', postId: 'local:' + key };
    } else {
      result = await live(request, pt, dir, base);
      if ((await digest(file)).sha256 !== media.sha256) throw Error('发布过程中源视频已变化，请核对作品，勿重发');
    }
    const receipt = { ...base, ...result, receivedAt: new Date().toISOString() };
    const tmp = path.join(dir, randomUUID() + '.json.tmp');
    await writeFile(tmp, JSON.stringify(receipt, null, 2), { flag: 'wx' });
    await rename(tmp, receiptPath);
    return receipt;
  } finally {
    await unlink(marker);
  }
}
