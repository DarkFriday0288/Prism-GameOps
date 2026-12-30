// Only a numeric ID appears in the navigation URL. Keep import identity tab-local.
type Binding = { storageKey: string, sha256: string, bytes: number }
const chunkSize = 4 * 1024 * 1024
const unreadable = "素材库中的原视频缺失或无法读取，请核对文件后重试"

function bindingKey(id: string) {
  return "prism:gameops:video:" + id
}

function validBinding(value: Binding | null): value is Binding {
  if (!value || typeof value.sha256 !== "string" || !/^[a-f0-9]{64}$/.test(value.sha256) ||
      !Number.isSafeInteger(value.bytes) || value.bytes < 8) return false
  // No directory components, encoded traversal, drive paths, or Windows devices.
  const key = value.storageKey
  if (typeof key !== "string" || !key || key.length > 255 || key !== key.trim() ||
      !/^.+\.mp4$/i.test(key) || /[\\/:*?"<>|]|%(?:00|25|2e|2f|3a|5c)/i.test(key) ||
      key.startsWith(".") || /^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(key) ||
      Array.from(key).some(char => char.charCodeAt(0) < 32)) return false
  const original = /^gameops_([a-f0-9]{64})\.mp4$/i.exec(key)
  return !original || original[1].toLowerCase() === value.sha256
}

export function bindImportedVideo(job: {id: string, media?: {sha256: string, bytes: number}}, result: Binding & {
  success: boolean, id: string, fileId: number,
}) {
  if (result.success !== true || result.id !== job.id || !Number.isSafeInteger(result.fileId) ||
      result.fileId < 1 || !job.media || !validBinding(result) || result.sha256 !== job.media.sha256 ||
      result.bytes !== job.media.bytes) {
    throw new Error("未能确认当前成片的入库编号或文件内容，请重新导入")
  }
  const {storageKey, sha256, bytes} = result
  try {
    sessionStorage.setItem(bindingKey(String(result.fileId)), JSON.stringify({storageKey, sha256, bytes}))
  } catch {
    throw new Error("视频已入库。浏览器无法保存本页的关联信息，请在素材库中手动选择该视频。")
  }
}

async function readRange(video: Binding, start: number, end: number) {
  const response = await fetch("/getFile?filename=" + encodeURIComponent(video.storageKey), {
    method: "GET", cache: "no-store", redirect: "error", signal: AbortSignal.timeout(12000),
    headers: { Range: `bytes=${start}-${end}` },
  }).catch(() => null)
  if (!response?.body || response.status !== 206 ||
      response.headers.get("Content-Range") !== `bytes ${start}-${end}/${video.bytes}`) {
    await response?.body?.cancel().catch(() => {})
    throw new Error(unreadable)
  }
  // Bound allocations even if the server sends more data than its declared range.
  const block = new Uint8Array(end - start + 1)
  const reader = response.body.getReader()
  let offset = 0
  try {
    while (true) {
      const {value, done} = await reader.read()
      if (done) break
      if (value.byteLength > block.length - offset) throw new Error(unreadable)
      block.set(value, offset)
      offset += value.byteLength
    }
    if (offset !== block.length) throw new Error(unreadable)
    return block
  } catch {
    await reader.cancel().catch(() => {})
    throw new Error(unreadable)
  } finally {
    reader.releaseLock()
  }
}

async function verifyContent(video: Binding) {
  // Import has already verified both complete files. For the original, content-
  // addressed key, only probe the MP4 header and current size on each handoff.
  const renamed = video.storageKey !== `gameops_${video.sha256}.mp4`
  const hash = renamed ? (await import("@noble/hashes/sha2.js")).sha256.create() : undefined
  const length = renamed ? video.bytes : 8
  for (let start = 0; start < length; start += chunkSize) {
    const block = await readRange(video, start, Math.min(start + chunkSize, length) - 1)
    if (start === 0 && String.fromCharCode(...block.subarray(4, 8)) !== "ftyp") {
      throw new Error("原视频格式异常，请核对成片后重新导入")
    }
    hash?.update(block)
  }
  if (hash && Array.from(hash.digest(), n => n.toString(16).padStart(2, "0")).join("") !== video.sha256) {
    throw new Error("视频内容与导入成片不一致，请核对文件后重新导入")
  }
}

export async function verifyImportedVideo(id: string) {
  if (typeof id !== "string" || !/^[1-9]\d*$/.test(id) || !Number.isSafeInteger(Number(id))) {
    throw new Error("素材编号无效，请从游戏投放页重新打开成片")
  }
  let video: Binding | null = null
  try { video = JSON.parse(sessionStorage.getItem(bindingKey(id)) || "null") } catch { /* See message below. */ }
  if (!validBinding(video)) {
    throw new Error("当前标签页没有这条入库记录，请从游戏投放页重新导入")
  }
  const response = await fetch("/api/v1/files/" + id, {
    signal: AbortSignal.timeout(12000), cache: "no-store", redirect: "error",
  }).catch(() => null)
  if (response?.status === 404) throw new Error("原素材已删除或不在当前工作区，请重新导入")
  if (!response?.ok) throw new Error("无法读取入库视频，请检查本机服务后重试")
  const file = await response.json().catch(() => null)
  if (file?.id !== Number(id) || file.file_path !== video.storageKey) {
    throw new Error("编号对应的视频与入库成片不一致，请检查当前工作区后重新导入")
  }
  if (file.status === "published") throw new Error("该素材已发布，请先在素材库核对状态，未重复选择")
  await verifyContent(video)
  return video.storageKey
}
