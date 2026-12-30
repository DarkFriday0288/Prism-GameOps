// Prism's publish/batch parses naive date strings as Beijing time. Do not let
// browser locale, UTC midnight, or a partial date turn a schedule into "now".
const OFFSET = 8 * 60 * 60 * 1000

// Send one copy of each edited field. Uploaders handle platform-specific layout.
export function materialItem(
  file: { id: number | string, cover_image?: string | null },
  edit: { title?: string, description?: string, tags?: string[], cover_image?: string | null, coverPath?: string | null } | undefined,
  plan: { title: string, tags: string[], coverPath?: string, platforms: readonly string[] },
  selections: Record<string, string> = {},
) {
  return {
    file_id: file.id,
    platform_material_presets: Object.fromEntries(Object.entries(selections).filter(([key]) => plan.platforms.includes(key))),
    title: edit?.title ?? plan.title,
    description: edit?.description ?? "",
    topics: edit?.tags ?? plan.tags,
    cover_path: edit?.cover_image ?? edit?.coverPath ?? file.cover_image ?? plan.coverPath ?? undefined,
  }
}

export function nextBeijingSlot(now = Date.now()) {
  const interval = 5 * 60000
  const dateTime = new Date(Math.ceil(now / interval) * interval + interval + OFFSET).toISOString()
  return { date: dateTime.slice(0, 10), time: dateTime.slice(11, 16) }
}

export function scheduleFor(plan: {
  platforms: string[], publishTiming: string, scheduleDate?: string, scheduleTime?: string,
}, douyin?: { timing?: string, publishDatetime?: string }, now = Date.now()) {
  const local = douyin?.timing === "定时发布" ? douyin.publishDatetime || "" : undefined
  const global = plan.publishTiming === "scheduled" ? `${plan.scheduleDate}T${plan.scheduleTime}` : undefined
  if (local !== undefined && (plan.platforms.length !== 1 || (global && local !== global))) {
    throw new Error("抖音专属时间与矩阵设置冲突，请关闭抖音单独定时并统一设置矩阵时间")
  }
  const slot = global ?? local
  if (slot === undefined) return undefined
  const instant = Date.parse(slot + ":00+08:00")
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(slot) || !Number.isFinite(instant) ||
      new Date(instant + OFFSET).toISOString().slice(0, 16) !== slot) {
    throw new Error("请填写有效的定时日期和时间（北京时间）")
  }
  if (instant <= now) throw new Error("定时发布时间已过，请选择未来时间（北京时间）")
  return slot.replace("T", " ")
}

type BatchReceipt = {
  success?: boolean
  data?: {
    success_count?: number
    failed_count?: number
    tasks?: Array<{ task_id?: string, account_id?: string, file_id?: number, status?: string, platform?: number }>
  }
}

export function parseSubmission(response: BatchReceipt, fileIds: string[], accounts: Map<string, number>) {
  const result = response?.data
  const invalid = () => new Error("未能确认任务回执，请先在任务管理核对，避免重复提交")
  if (response?.success !== true || !Array.isArray(result?.tasks)) throw invalid()
  const uncertain = result.tasks.filter(task => task?.status === "unconfirmed")
  if (uncertain.length) {
    const id = uncertain[0].task_id
    if (!id || !/^publish_[a-zA-Z0-9_.@-]{1,180}$/.test(id)) throw invalid()
    throw new Error(`有 ${uncertain.length} 条任务投递结果待确认。请先在任务管理核对 ${id}，不要重复提交`)
  }
  const pending = result.tasks.filter(task => task?.status === "pending")
  const failed = result.tasks.filter(task => task?.status === "failed").length
  const skipped = result.tasks.filter(task => task?.status === "skipped").length
  if (result.success_count !== pending.length || result.failed_count !== failed ||
      pending.length + failed + skipped !== result.tasks.length ||
      new Set(pending.map(task => task.task_id)).size !== pending.length ||
      pending.some(task => typeof task.task_id !== "string" || !task.task_id.trim() ||
        !task.account_id || !accounts.has(task.account_id) || accounts.get(task.account_id) !== task.platform ||
        !fileIds.includes(String(task.file_id)))) throw invalid()
  if (!pending.length) {
    if (skipped && !failed) throw new Error("重复任务已跳过，没有新任务入队，请先核对任务管理")
    throw new Error("没有任务成功进入发布队列，请核对账号、素材和本机服务")
  }
  return { submitted: pending.length, failed, skipped }
}
