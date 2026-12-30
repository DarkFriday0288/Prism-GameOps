import { NextResponse } from "next/server"

import { backendBaseUrl } from "@/lib/env"
import { dashboardSchema } from "@/lib/schemas"

export async function GET() {
  try {
    const [statsRes, tasksRes] = await Promise.all([
      fetch(`${backendBaseUrl}/api/v1/dashboard/stats`, { cache: "no-store" }),
      fetch(`${backendBaseUrl}/api/v1/publish/history?limit=500`, { cache: "no-store" }),
    ])

    if (!statsRes.ok || !tasksRes.ok) {
      throw new Error(`Dashboard upstream HTTP status ${statsRes.status}/${tasksRes.status}`)
    }
    const [statsPayload, tasksPayload] = await Promise.all([statsRes.json(), tasksRes.json()])
    const stats = statsPayload?.data
    const counts = [
      stats?.accounts?.total, stats?.materials?.total,
      stats?.publish?.todays_publish, stats?.publish?.pending_alerts,
    ]
    if (statsPayload?.success !== true || counts.some(n => !Number.isSafeInteger(n) || n < 0) ||
        !stats.materials.by_status || tasksPayload?.success !== true || !Array.isArray(tasksPayload.data)) {
      throw new Error("Dashboard upstream returned incomplete data")
    }

    const tasks = tasksPayload.data.map((row: Record<string, unknown>) => ({
      id: String(row?.task_id ?? row?.id ?? Math.random().toString(36).slice(2)),
      title: ((row?.title as string) ?? "发布任务").trim() || "发布任务",
      platform: (row?.platform as string) ?? "",
      account: (row?.account_id as string) ?? "-",
      material: (row?.material_id as string) ?? "-",
      status: (row?.status as string) ?? "pending",
      createdAt: (row?.created_at as string) ?? new Date().toISOString(),
      scheduledAt: (row?.schedule_time as string) || undefined,
      result: (row?.error_message as string) || undefined,
    }))

    const normalized = {
      accounts: {
        total: stats.accounts.total,
        byStatus: stats.accounts.by_status,
        byPlatform: stats.accounts.by_platform,
      },
      materials: {
        total: stats.materials.total,
        byStatus: stats.materials.by_status,
        lastUpload: stats.materials.last_upload ?? null,
      },
      publish: {
        todaysPublish: stats.publish.todays_publish,
        pendingAlerts: stats.publish.pending_alerts,
      },
      tasks,
      timestamp: Date.now(),
    }

    return NextResponse.json(dashboardSchema.parse({ code: 200, msg: null, data: normalized }))
  } catch {
    return NextResponse.json(
      { code: 502, msg: "无法获取仪表盘统计或发布历史，请稍后重试。", data: null },
      { status: 502 }
    )
  }
}
