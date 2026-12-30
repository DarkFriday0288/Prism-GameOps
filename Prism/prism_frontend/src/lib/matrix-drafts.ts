import { z } from "zod"

const positiveId = z.number().int().positive().max(Number.MAX_SAFE_INTEGER)
const base = z.object({ success: z.literal(true) })
const draft = z.object({
  plan_id: positiveId,
  name: z.string(),
  platforms: z.array(z.string()),
  status: z.string(),
  goal_type: z.string().nullable(),
  remark: z.string().nullable(),
  start_date: z.string().nullable(),
  end_date: z.string().nullable(),
})
const taskPackage = z.object({
  package_id: positiveId, plan_id: positiveId, name: z.string(), platform: z.string(), status: z.string(),
  account_ids_scope: z.array(z.string()), material_ids_scope: z.array(z.string()),
  time_strategy: z.object({
    date: z.string().optional(), time_points: z.array(z.string()).optional(),
    note: z.string().optional(),
    editor: z.object({
      title: z.string(), tags: z.array(z.string()), scheduled: z.boolean(),
      intervalMode: z.enum(["account_first", "video_first"]),
      intervalControlEnabled: z.boolean(), intervalSeconds: z.number(), randomOffsetSeconds: z.number(),
      videosPerDay: z.number(),
      assignmentStrategy: z.enum(["one_per_account", "all_per_account", "cross_platform_all", "per_platform_custom"]),
      onePerAccountMode: z.enum(["random", "round_robin", "sequential"]),
      perPlatformOverrides: z.record(z.string(), z.string()).optional(),
    }).optional(),
  }),
})
const fullDraft = draft.extend({ packages: z.array(taskPackage) })
export type MatrixDraft = z.infer<typeof fullDraft>

async function request<T>(path: string, schema: z.ZodType<T>, body?: object): Promise<T> {
  const response = await fetch("/api/v1/" + path, {
    cache: "no-store",
    ...(body && { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
  }).catch(() => { throw new Error("无法连接本机草稿库，请刷新列表核对后再试") })
  const payload = await response.json().catch(() => null)
  if (!response.ok) {
    if (typeof payload?.detail === "string" && [404, 409, 422, 503].includes(response.status)) {
      throw new Error(payload.detail)
    }
    throw new Error(response.status === 422 ? "请检查平台、账号、素材和草稿名称" : "草稿操作失败，请刷新后重试")
  }
  const parsed = schema.safeParse(payload?.result)
  if (payload?.status !== "success" || !parsed.success) {
    throw new Error("未能确认草稿数据，请刷新列表核对")
  }
  return parsed.data
}

export async function saveDraft(body: { packages: object[] } & Record<string, unknown>) {
  const result = await request("plans", base.extend({
    plan_id: positiveId, package_ids: z.array(positiveId).min(1),
  }), body)
  if (result.package_ids.length !== body.packages.length || new Set(result.package_ids).size !== body.packages.length) {
    throw new Error("任务包回执不完整，请刷新草稿列表核对")
  }
  return result
}

export async function addDraftPackage(body: object) {
  return request("task-packages", base.extend({ package_id: positiveId }), body)
}

export async function listDrafts() {
  const result = await request("plans", base.extend({ items: z.array(draft.extend({ package_count: z.number().int().nonnegative() })) }))
  return result.items.filter(item => item.goal_type === "matrix_publish" && item.status === "draft")
}

export async function loadDraft(id: string) {
  if (!/^[1-9]\d*$/.test(id) || !Number.isSafeInteger(Number(id))) throw new Error("草稿编号无效")
  const { plan } = await request("plans/" + id, base.extend({ plan: fullDraft }))
  if (String(plan.plan_id) !== id || plan.status !== "draft" || plan.packages.some(pkg => pkg.plan_id !== plan.plan_id)) {
    throw new Error("草稿已变更，请从列表重新打开")
  }
  return plan
}

export function canOpenTogether(items: MatrixDraft["packages"]) {
  const first = items[0]
  return !!first && new Set(items.map(item => item.platform)).size === items.length &&
    items.every(item => item.status === "draft" &&
      JSON.stringify(item.material_ids_scope) === JSON.stringify(first.material_ids_scope) &&
      JSON.stringify(item.time_strategy) === JSON.stringify(first.time_strategy))
}
