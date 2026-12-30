const unconfirmed = "取消结果未确认，请刷新任务列表核对"

export function canCancel(task: {status: string, source?: string}) {
  return task.source !== "history" && ["pending", "scheduled", "retry"].includes(task.status)
}

async function request(path: string, body?: {task_ids: string[]}) {
  const response = await fetch("/api/v1/tasks/" + path, {
    method: "POST", cache: "no-store", signal: AbortSignal.timeout(15000),
    ...(body && { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
  }).catch(() => { throw new Error(unconfirmed) })
  const result = await response.json().catch(() => null)
  if (!response.ok) {
    if (response.status === 409) throw new Error("任务已开始执行、已结束或状态已变更，请核对平台结果")
    if (response.status === 404) throw new Error("队列中未找到该任务，请核对发布记录")
    throw new Error(unconfirmed)
  }
  return result
}

export async function cancelTask(id: string) {
  if (!id.trim()) throw new Error("无效的任务编号")
  const result = await request("cancel/" + encodeURIComponent(id))
  if (result?.success !== true || result?.status !== "cancelled" || result?.task_id !== id) {
    throw new Error(unconfirmed)
  }
}

export async function cancelTasks(ids: string[]) {
  const unique = [...new Set(ids)]
  if (!unique.length || unique.some(id => !id.trim())) throw new Error("没有可取消的任务")
  const result = await request("batch/cancel", {task_ids: unique})
  const cancelled: unknown = result?.cancelled_ids
  if (!Array.isArray(cancelled) || new Set(cancelled).size !== cancelled.length ||
      cancelled.some(id => !unique.includes(id)) || result.success_count !== cancelled.length ||
      result.failed_count !== unique.length - cancelled.length || result.success !== (result.failed_count === 0)) {
    throw new Error(unconfirmed)
  }
  return {count: cancelled.length, failed: unique.length - cancelled.length}
}
