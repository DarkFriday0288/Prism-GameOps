"use client"

import { useEffect, useState } from "react"
import Link from "next/link"
import { Loader2, RefreshCw, Settings2, Unplug } from "lucide-react"

import { Button } from "@/components/ui/button"
import { resolveRuntimeBackendBase } from "@/lib/runtime-backend"

const localStudio = process.env.NEXT_PUBLIC_PRISM_LOCAL_STUDIO === "1"
const startupHint = localStudio
  ? "请双击项目目录中的 prism.cmd 启动服务，稍后重试。"
  : "请确认 Hermes Dashboard 服务已启动，稍后重试。"

type HermesRuntime = {
  dashboard_running?: boolean
  dashboard_port?: number
  dashboard_url?: string
}

type HostState =
  | { phase: "checking" }
  | { phase: "loading" | "ready"; url: string }
  | { phase: "failed"; message: string }

function extractRuntime(payload: unknown): HermesRuntime | null {
  if (!payload || typeof payload !== "object" || !("success" in payload) || payload.success !== true) return null
  const data = (payload as { data?: HermesRuntime | { runtime?: HermesRuntime } }).data
  if (!data || typeof data !== "object") return null
  if ("runtime" in data) return data.runtime ?? null
  return data as HermesRuntime
}

function resolveHostUrl(runtime: HermesRuntime): URL {
  const port = runtime.dashboard_port ?? 9119
  const url = new URL(runtime.dashboard_url || "http://127.0.0.1:" + port)
  const loopback = (host: string) => ["localhost", "127.0.0.1", "[::1]"].includes(host)
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) {
    throw new Error("Invalid Dashboard URL")
  }
  if (localStudio && (!loopback(url.hostname) || Number(url.port) !== port || url.search || url.hash)) {
    throw new Error("Invalid local Dashboard URL")
  }
  if (loopback(url.hostname) && !loopback(window.location.hostname)) {
    // Remote Docker clients need the authenticated Prism proxy, not their own loopback.
    return new URL("/hermes-dashboard", window.location.origin)
  }
  return url
}

async function connectDashboard(signal: AbortSignal): Promise<HostState> {
  let message = "无法读取 Prism 后端的运行状态。" + startupHint
  try {
    const base = await resolveRuntimeBackendBase()
    const response = await fetch(base + "/api/v1/agent/config/hermes/runtime", { cache: "no-store", signal })
    if (!response.ok) return { phase: "failed", message }
    const runtime = extractRuntime(await response.json())
    if (typeof runtime?.dashboard_running !== "boolean") return { phase: "failed", message }

    message = "Hermes Dashboard 地址配置无效，请在运行设置中核对地址和端口。"
    const url = resolveHostUrl(runtime)
    if (!runtime.dashboard_running) {
      const port = localStudio ? "（端口 " + url.port + "）" : ""
      return { phase: "failed", message: "Hermes Dashboard" + port + " 尚未就绪。" + startupHint }
    }

    // The backend also reports running for a starting process or an occupied port.
    // Hermes allows cross-origin health checks from localhost and 127.0.0.1.
    if (localStudio || url.origin === window.location.origin) {
      message = "Hermes Dashboard 没有响应，请检查服务和端口是否可用。" + startupHint
      const options = { cache: "no-store", credentials: "omit", redirect: "error", signal } as const
      const healthUrl = new URL(url.href)
      healthUrl.pathname = url.pathname.replace(/\/$/, "") + "/api/health"
      healthUrl.search = ""
      healthUrl.hash = ""
      const health = await fetch(healthUrl, options)
      const status = health.ok ? await health.json() : null
      if (status?.ok !== true || typeof status.version !== "string") return { phase: "failed", message }

      if (localStudio && status.auth_required === false) {
        message = "Hermes 服务已启动，但无法加载界面。请检查 Dashboard 前端是否已安装完整。"
        const entry = await fetch(url, options)
        // The HTML contains a session token. Check only the status and content type.
        void entry.body?.cancel().catch(() => {})
        if (!entry.ok || !entry.headers.get("content-type")?.includes("text/html")) {
          return { phase: "failed", message }
        }
      }
    }
    return { phase: "loading", url: url.href }
  } catch {
    return { phase: "failed", message }
  }
}

export function HermesEmbeddedHost({ active }: { active: boolean }) {
  const [state, setState] = useState<HostState>({ phase: "checking" })
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    try {
      if (!window.localStorage.getItem("hermes-locale")) {
        window.localStorage.setItem("hermes-locale", "zh")
      }
    } catch {
      // Storage is optional.
    }
  }, [])

  useEffect(() => {
    if (!active) return
    const controller = new AbortController()
    const timer = window.setTimeout(() => {
      controller.abort()
      setState({ phase: "failed", message: "检查 Hermes 运行状态超时。" + startupHint })
    }, 10000)
    void connectDashboard(controller.signal).then((result) => {
      window.clearTimeout(timer)
      if (!controller.signal.aborted) setState(result)
    })
    return () => {
      window.clearTimeout(timer)
      controller.abort()
    }
  }, [active, attempt])

  useEffect(() => {
    if (!active || state.phase !== "loading") return
    const timer = window.setTimeout(() => {
      setState({ phase: "failed", message: "Hermes 界面加载超时。请确认服务正常后重试。" })
    }, 15000)
    return () => window.clearTimeout(timer)
  }, [active, state.phase])

  function retry() {
    setState({ phase: "checking" })
    setAttempt((n) => n + 1)
  }

  const failed = state.phase === "failed"
  return (
    <div className={active ? "absolute inset-0 z-10 bg-card" : "pointer-events-none absolute inset-0 -z-10 bg-card opacity-0"}>
      {"url" in state && (
        <iframe
          src={state.url}
          title="Hermes Dashboard"
          className="block h-full w-full border-0 bg-card"
          onLoad={() => setState({ phase: "ready", url: state.url })}
          onError={() => setState({ phase: "failed", message: "无法打开 Hermes 界面，请检查服务后重试。" })}
        />
      )}
      {state.phase !== "ready" && (
        <div className="absolute inset-0 grid place-items-center overflow-auto bg-card p-6">
          <div className="flex max-w-sm flex-col items-center gap-3 text-center" role={failed ? "alert" : "status"}>
            {failed ? <Unplug className="size-7 text-muted-foreground" /> : <Loader2 className="size-6 animate-spin text-primary" />}
            <h2 className="text-base font-semibold">
              {failed ? "无法连接 Hermes" : state.phase === "loading" ? "正在加载 Hermes 界面…" : "正在连接 Hermes…"}
            </h2>
            {failed && (
              <>
                <p className="text-sm leading-6 text-muted-foreground">{state.message}</p>
                <div className="mt-2 flex flex-wrap justify-center gap-2">
                  <Button onClick={retry}>
                    <RefreshCw />重试
                  </Button>
                  <Button asChild variant="outline">
                    <Link href="/ai-agent/settings"><Settings2 />运行设置</Link>
                  </Button>
                </div>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  )
}
