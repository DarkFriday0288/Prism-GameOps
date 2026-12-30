import { z } from "zod"

export const localStudio = process.env.NEXT_PUBLIC_PRISM_LOCAL_STUDIO === "1"
export const waitSeconds = { status: 6, import: 30, reload: 10, clear: 16 } as const
export type Action = Exclude<keyof typeof waitSeconds, "status">
export type Source = { kind: "url"; value: string } | { kind: "file"; file?: File }

const statusSchema = z.object({
  port_map: z.record(z.string(), z.number().int().min(1).max(65535)),
  ports: z.record(z.string(), z.boolean()),
  updated_at: z.string().optional(),
  controller_ok: z.boolean(),
})
const actionSchema = z.object({
  reload: z.object({ ok: z.boolean() }),
  total_nodes: z.number().int().nonnegative().optional(),
})

export const offline = "网关控制器离线。请先启动网关，再刷新状态。"
export const missing = localStudio ? "尚未导入订阅，请填写订阅链接或选择本地文件。" : "尚未导入订阅，请先导入有效的订阅链接。"
export class GatewayError extends Error {
  readonly reason: "failed" | "timeout" | "stopped"

  constructor(message: string, reason: GatewayError["reason"] = "failed") {
    super(message)
    this.reason = reason
  }
}

function safeDetail(detail: unknown, status: number, action?: Action): string {
  // Recognize only the numeric/command templates our gateway emits. Keep arbitrary
  // HTTP diagnostics, credentials, validation payloads and file paths out of the UI.
  if (typeof detail === "string" && detail.length <= 100 && (
    detail === "无法连接网关，请重新运行 prism.cmd。" ||
    detail === "代理网关离线，请启动 prism.cmd 后再试。" ||
    /^当前最多支持 [1-9][0-9]{0,3} 个节点，请减少订阅节点数。$/u.test(detail) ||
    /^本机端口 [1-9][0-9]{0,4} 已被占用，已保留原配置。$/u.test(detail) ||
    /^订阅服务返回 HTTP [1-5][0-9]{2}，请检查链接和订阅状态。$/u.test(detail)
  )) return detail
  if (typeof detail === "string" && detail.length <= 100 && /[\u3400-\u9fff]/u.test(detail) &&
      /^(?:[\u3400-\u9fff ，。、！“”（）]|HTTPS?|URL|DNS|IP|API|Clash(?: Meta)?|Prism|4 MiB|UTF-8)+$/iu.test(detail)) {
    return detail
  }
  if (status === 504) return "网关处理超时，请刷新状态后再试。"
  if (status === 503) return offline
  if (status === 403) return "当前环境不允许执行此操作。"
  if (status === 409) return "网关正在处理其他操作，请稍后重试。"
  if (status === 413) return "文件过大，请选择不超过 4 MiB 的订阅文件。"
  if (status === 400 || status === 422) {
    if (action === "reload") return missing
    if (action === "import") return "请检查订阅内容和节点格式，再试一次。"
  }
  if (status === 502) return "网关未确认配置生效，请检查控制器状态。"
  return "无法完成网关请求，请刷新状态后再试。"
}

// Include reading the file, receiving headers and reading the response body in
// the same deadline. Aborting fetch alone cannot interrupt a stalled File read.
async function withDeadline<T>(
  operation: keyof typeof waitSeconds,
  signal: AbortSignal,
  run: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const controller = new AbortController()
  const stop = () => controller.abort(new GatewayError("网关可能仍在处理，请刷新状态确认结果后再试。", "stopped"))
  const timer = setTimeout(() => {
    controller.abort(new GatewayError(operation === "status"
      ? "读取网关状态超时，请检查本地服务并刷新。"
      : "未及时收到网关确认，请刷新状态确认结果后再试。", "timeout"))
  }, waitSeconds[operation] * 1000)
  const interrupted = new Promise<never>((_, reject) => {
    controller.signal.addEventListener("abort", () => reject(controller.signal.reason), { once: true })
  })
  signal.addEventListener("abort", stop, { once: true })
  try {
    if (signal.aborted) stop()
    return await Promise.race([interrupted, run(controller.signal)])
  } catch (error) {
    if (controller.signal.aborted) throw controller.signal.reason
    if (error instanceof GatewayError) throw error
    throw new GatewayError("与本地服务的连接中断，请刷新状态后再试。")
  } finally {
    clearTimeout(timer)
    signal.removeEventListener("abort", stop)
  }
}

type GatewayOptions = NonNullable<Parameters<typeof fetch>[1]>

async function gatewayRequest(path: string, signal: AbortSignal, options: GatewayOptions, action?: Action): Promise<unknown> {
  signal.throwIfAborted()
  const response = await fetch("/api/v1/persona-proxy" + path, {
    cache: "no-store",
    redirect: "error",
    signal,
    ...options,
  })
  const body = await response.json().catch(() => null)
  if (!response.ok || body?.status !== "success") {
    throw new GatewayError(safeDetail(body?.detail, response.status, action), response.status === 504 ? "timeout" : "failed")
  }
  return body.result
}

function readSubscription(value: string) {
  let parsed: URL | undefined
  try { parsed = new URL(value) } catch { /* Keep the invalid input out of errors. */ }
  if (!parsed || !/^https?:\/\//.test(value) || !parsed.hostname ||
      (localStudio && parsed.protocol !== "https:")) {
    throw new GatewayError(localStudio ? "请输入有效的公网 HTTPS 订阅链接。" : "请输入有效的 HTTP 或 HTTPS 订阅链接。")
  }
  return value
}

async function readFile(file?: File) {
  if (!localStudio || !file || !/\.(?:ya?ml|txt)$/i.test(file.name)) {
    throw new GatewayError("请选择 .yaml、.yml 或 .txt 订阅文件。")
  }
  if (file.size > 4 * 1024 * 1024) throw new GatewayError("文件过大，请选择不超过 4 MiB 的订阅文件。")
  let content: string
  try {
    content = new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer())
  } catch {
    throw new GatewayError("无法读取文件，请确认文件可访问并使用 UTF-8 编码。")
  }
  if (!content.trim()) throw new GatewayError("文件内容为空，请重新选择订阅文件。")
  return content
}

export function getGatewayStatus(signal: AbortSignal) {
  return withDeadline("status", signal, async (requestSignal) => {
    const result = statusSchema.safeParse(await gatewayRequest("", requestSignal, {}))
    if (!result.success) throw new GatewayError("网关状态不完整，请刷新后重试。")
    return result.data
  })
}

export function applyGatewayAction(action: Action, signal: AbortSignal, source?: Source, onFileRead?: () => void) {
  return withDeadline(action, signal, async (requestSignal) => {
    requestSignal.throwIfAborted()
    const path = action === "reload" ? "/reload" : "/subscription"
    const options: GatewayOptions = { method: action === "clear" ? "DELETE" : "POST" }
    if (action === "import") {
      const payload = source?.kind === "file"
        ? { content: await readFile(source.file) }
        : { url: readSubscription(source?.value.trim() ?? "") }
      requestSignal.throwIfAborted()
      if (source?.kind === "file") onFileRead?.()
      options.method = "PUT"
      options.headers = { "Content-Type": "application/json" }
      options.body = JSON.stringify(payload)
    }
    const result = actionSchema.safeParse(await gatewayRequest(path, requestSignal, options, action))
    if (!result.success || result.data.reload.ok !== true) {
      throw new GatewayError("网关未确认配置生效，请检查控制器状态后重试。")
    }
    if (action === "import" && !result.data.total_nodes) {
      throw new GatewayError("未确认可用节点，请刷新后核对订阅。")
    }
    return result.data.total_nodes
  })
}
