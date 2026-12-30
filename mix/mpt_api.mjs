import { openAsBlob } from 'node:fs';
import { basename, isAbsolute } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

// Optional client for an independently installed local MoneyPrinterTurbo API.
// No calls to this client are made by the offline GameOps mixing pipeline.
export async function renderViaMptApi({
  origin = 'http://127.0.0.1:8080', apiKey = '', files, script,
  voice = 'kokoro:zf_xiaobei', count = 1, clipSeconds = 5, timeoutMs = 600_000
}) {
  const base = new URL(origin);
  if (!['127.0.0.1', '[::1]'].includes(base.hostname) || base.protocol !== 'http:' ||
      base.username || base.password || base.pathname !== '/' || base.search || base.hash) {
    throw new Error('MoneyPrinterTurbo API 仅支持本机 HTTP 地址');
  }
  if (!Array.isArray(files) || !files.length || !files.every(isAbsolute) || !script?.trim()) {
    throw new Error('请提供本机素材绝对路径和完整口播稿');
  }
  if (!/^(kokoro|chatterbox):[\w.-]+$/.test(voice)) throw new Error('请指定本地配音服务的音色');
  if (!Number.isInteger(count) || count < 1 || count > 5 ||
      !Number.isInteger(clipSeconds) || clipSeconds < 1 || clipSeconds > 15) {
    throw new Error('批量数量需为 1 至 5，分段秒数需为 1 至 15');
  }

  const signal = AbortSignal.timeout(timeoutMs);
  async function call(path, body) {
    const headers = apiKey ? { 'x-api-key': apiKey } : {};
    if (typeof body === 'string') headers['content-type'] = 'application/json';
    const response = await fetch(new URL('/api/v1/' + path, base), {
      method: body ? 'POST' : 'GET', body, headers, signal, redirect: 'error'
    });
    if (!response.ok) throw new Error('MoneyPrinterTurbo HTTP ' + response.status + ' ' + path);
    const { data, status } = await response.json();
    if (status !== 200 || !data) throw new Error('MoneyPrinterTurbo 接口返回异常 ' + path);
    return data;
  }

  const materials = [];
  for (const file of files) {
    const form = new FormData();
    form.set('file', await openAsBlob(file), basename(file));
    const { file: name } = await call('video_materials', form);
    if (!name || typeof name !== 'string') throw new Error('未收到素材文件名');
    materials.push({ provider: 'local', url: name });
  }
  const { task_id: taskId } = await call('videos', JSON.stringify({
    video_script: script.trim(), video_subject: script.trim().slice(0, 45), video_source: 'local',
    video_materials: materials, video_aspect: '9:16', video_fit_mode: 'contain',
    video_concat_mode: 'sequential', video_count: count, video_clip_duration: clipSeconds,
    voice_name: voice, subtitle_enabled: false, bgm_type: ''
  }));
  if (!/^[\w-]+$/.test(taskId ?? '')) throw new Error('未收到有效的任务编号');
  for (;;) {
    const task = await call('tasks/' + taskId);
    if (task.state === -1) throw new Error('MoneyPrinterTurbo 生成失败 ' + (task.failed_stage || taskId));
    if (task.state === 1) {
      if (!task.videos?.length) throw new Error('MoneyPrinterTurbo 未返回视频');
      const videos = task.videos.map(path => {
        const url = new URL(path, base);
        if (url.origin !== base.origin || !url.pathname.startsWith('/tasks/') ||
            url.username || url.password) throw new Error('拒绝访问本机任务目录外的成片');
        return url.href;
      });
      return { engine: 'MoneyPrinterTurbo', mode: 'api', taskId, videos };
    }
    await delay(1000, undefined, { signal });
  }
}
