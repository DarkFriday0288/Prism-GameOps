"use client"

import { useEffect, useState, useMemo, useRef } from "react"
import { useQuery } from "@tanstack/react-query"
import { Loader2, RefreshCw, Server, ShieldCheck, CheckCircle2, XCircle, Trash2, FileUp } from "lucide-react"
import { PageHeader, PageSection } from "@/components/layout/page-scaffold"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Card, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Badge } from "@/components/ui/badge"
import { useToast } from "@/components/ui/use-toast"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"

import {
  type Action, type Source, GatewayError, applyGatewayAction, getGatewayStatus,
  localStudio, missing, offline, waitSeconds,
} from "./gateway"

const actionLabels = { import: "导入", reload: "重载", clear: "取消导入" }
type Progress = { action: Action; started: number; readingFile: boolean }
type Failure = { action: Action; title: string; message: string }

function Waiting({ progress, fileMode, stop }: { progress: Progress; fileMode: boolean; stop: () => void }) {
  const { action, started, readingFile } = progress
  const [seconds, setSeconds] = useState(0)
  useEffect(() => {
    const timer = window.setInterval(() => {
      setSeconds(Math.floor((performance.now() - started) / 1000))
    }, 1000)
    return () => window.clearInterval(timer)
  }, [started])

  const label = {
    import: readingFile ? "正在读取本地文件" : fileMode
      ? "等待网关解析文件、分配端口并重载配置"
      : "等待网关下载订阅、解析节点并重载配置",
    reload: "等待网关重载配置并确认端口状态",
    clear: "等待网关移除订阅并加载空配置",
  }[action]

  return (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-muted/30 p-3">
      <div className="space-y-1 text-sm">
        <p role="status">{label}</p>
        <p className="text-xs tabular-nums text-muted-foreground">
          已等待 {seconds} 秒 · 最多等待 {waitSeconds[action]} 秒
        </p>
        {seconds >= 8 && (
          <p className="text-xs text-muted-foreground">
            {localStudio && action === "import" && !fileMode
              ? "订阅下载较慢时，可以停止等待，确认网关状态后改用本地文件导入。"
              : "仍在等待网关确认。停止等待后，网关可能继续处理。"}
          </p>
        )}
      </div>
      <Button variant="outline" size="sm" onClick={stop}>停止等待</Button>
    </div>
  )
}

export default function PersonaProxyPage() {
  const { toast } = useToast()
  // Keep subscription URLs, file names and contents out of state and the query cache.
  const subscription = useRef<HTMLInputElement>(null)
  const fileInput = useRef<HTMLInputElement>(null)
  const request = useRef<AbortController | null>(null)
  const [mode, setMode] = useState<Source["kind"]>("url")
  const [fileSize, setFileSize] = useState<number | null>(null)
  const [progress, setProgress] = useState<Progress | null>(null)
  const [failure, setFailure] = useState<Failure | null>(null)
  const [editing, setEditing] = useState(false)
  const [search, setSearch] = useState("")
  const busy = progress !== null
  const pending = progress?.action

  useEffect(() => () => {
    request.current?.abort()
    request.current = null
  }, [])

  const { data, isLoading, isFetching, error, refetch } = useQuery({
    queryKey: ["persona-proxy-status"],
    queryFn: ({ signal }) => getGatewayStatus(signal),
    // Browser "offline" does not mean the loopback gateway is unavailable.
    networkMode: "always",
    retry: false,
    refetchInterval: busy ? false : 15000,
  })
  const status = error ? undefined : data

  const nodeEntries = useMemo(() => {
    if (!status?.port_map) return []
    return Object.entries(status.port_map)
      .sort((a, b) => a[1] - b[1])
      .map(([name, port]) => ({
        name: /:\/\//.test(name) ? `节点 ${port}` : name,
        port,
        up: status.ports[name] ?? false,
      }))
  }, [status])

  const filteredEntries = useMemo(() => {
    const q = search.trim().toLowerCase()
    if (!q) return nodeEntries
    return nodeEntries.filter((n) => n.name.toLowerCase().includes(q))
  }, [nodeEntries, search])

  const listeningCount = nodeEntries.filter((n) => n.up).length
  const totalNodes = nodeEntries.length

  const hasSubscription = totalNodes > 0
  const canReload = hasSubscription && status?.controller_ok === true

  function changeMode(next: Source["kind"]) {
    setMode(next)
    setFailure(null)
  }

  async function submit(action: Action) {
    if (request.current || !status?.controller_ok || (action !== "import" && !canReload)) return
    const controller = new AbortController()
    request.current = controller
    setFailure(null)
    setProgress({ action, started: performance.now(), readingFile: action === "import" && mode === "file" })
    try {
      const source: Source | undefined = action !== "import" ? undefined : mode === "file"
        ? { kind: "file", file: fileInput.current?.files?.[0] }
        : { kind: "url", value: subscription.current?.value ?? "" }
      const count = await applyGatewayAction(action, controller.signal, source, () => {
        setProgress((current) => current && { ...current, readingFile: false })
      })
      if (controller.signal.aborted) return
      if (action !== "reload") {
        if (subscription.current) subscription.current.value = ""
        if (fileInput.current) fileInput.current.value = ""
        setFileSize(null)
      }
      if (action === "import") {
        toast({ title: "订阅已生效", description: `已导入 ${count} 个节点并重载配置。` })
      } else if (action === "reload") {
        toast({ title: "配置已重载" })
      } else {
        toast({ title: "已取消导入", description: "网关已加载空配置。" })
      }
    } catch (err) {
      if (request.current !== controller) return
      const problem = err instanceof GatewayError ? err : new GatewayError("无法完成操作，请刷新状态后再试。")
      const title = problem.reason === "stopped" ? "已停止等待"
        : problem.reason === "timeout" ? "等待超时" : actionLabels[action] + "失败"
      setFailure({ action, title, message: problem.message })
    } finally {
      if (request.current === controller) {
        request.current = null
        setProgress(null)
        // Refresh separately so a slow status endpoint cannot hold the action open.
        void refetch()
      }
    }
  }

  return (
    <div className="space-y-6 p-6">
      <PageHeader
        eyebrow="Persona"
        title="代理网关"
        description="导入订阅后自动解析节点，每个节点分配独立 mixed 代理端口（8001 起）。"
        actions={
          <Button variant="outline" onClick={() => refetch()} disabled={isFetching || busy}>
            <RefreshCw className={`mr-2 h-4 w-4 ${isFetching ? "animate-spin" : ""}`} />
            刷新
          </Button>
        }
      />

      <PageSection
        title="订阅"
        description={mode === "file"
          ? "支持 UTF-8 编码的 .yaml、.yml 或 .txt 文件，最大 4 MiB。导入时无需访问订阅地址。"
          : localStudio ? "仅接受公网 HTTPS 订阅。下载较慢时，可以改用本地文件导入。" : "导入后自动为每个节点分配端口并热重载，无需重启。"}
        actions={localStudio && (
          <div role="group" aria-label="导入方式" className="flex gap-1 rounded-xl bg-muted/40 p-1">
            <Button size="sm" variant={mode === "url" ? "secondary" : "ghost"}
              aria-pressed={mode === "url"} disabled={busy} onClick={() => changeMode("url")}>
              订阅链接
            </Button>
            <Button size="sm" variant={mode === "file" ? "secondary" : "ghost"}
              aria-pressed={mode === "file"} disabled={busy} onClick={() => changeMode("file")}>
              本地文件
            </Button>
          </div>
        )}
      >
        <div className="flex flex-wrap items-end gap-3">
          <div hidden={mode !== "url"} className="flex-1 min-w-[min(320px,100%)] space-y-1">
            <label htmlFor="proxy-subscription" className="text-sm text-foreground/70">订阅 URL</label>
            <Input
              id="proxy-subscription"
              ref={subscription}
              type="password"
              autoComplete="new-password"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              data-1p-ignore="true"
              data-lpignore="true"
              readOnly={!editing}
              onFocus={() => setEditing(true)}
              onBlur={() => setEditing(false)}
              onChange={() => setFailure(null)}
              disabled={busy || mode !== "url"}
              placeholder="粘贴 Clash / Base64 订阅链接"
            />
          </div>
          {localStudio && (
            <div hidden={mode !== "file"} className="flex-1 min-w-[min(320px,100%)] space-y-1">
              <p className="text-sm text-foreground/70">订阅文件</p>
              <input
                hidden
                type="file"
                id="proxy-subscription-file"
                ref={fileInput}
                accept=".yaml,.yml,.txt"
                disabled={busy || mode !== "file"}
                onChange={(event) => {
                  setFileSize(event.currentTarget.files?.[0]?.size ?? null)
                  setFailure(null)
                }}
              />
              <div className="flex h-9 items-center gap-3 rounded-md border border-border/70 bg-card/20 px-1">
                <Button size="sm" variant="secondary" disabled={busy} onClick={() => fileInput.current?.click()}>
                  <FileUp />选择文件
                </Button>
                <span role="status" className="text-xs text-muted-foreground">
                  {fileSize === null ? "未选择文件" : `已选择文件 · ${Math.ceil(fileSize / 1024)} KiB`}
                </span>
              </div>
            </div>
          )}
          <Button onClick={() => submit("import")} disabled={busy || !status?.controller_ok}>
            {pending === "import" ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <ShieldCheck className="mr-2 h-4 w-4" />}
            {pending === "import" ? "正在导入" : "导入并生效"}
          </Button>
          <Button variant="outline" onClick={() => submit("reload")} disabled={busy || !canReload}>
            {pending === "reload" ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Server className="mr-2 h-4 w-4" />}
            重载配置
          </Button>
          {hasSubscription && (
            <Button variant="destructive" onClick={() => submit("clear")} disabled={busy || !canReload}>
              {pending === "clear" ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Trash2 className="mr-2 h-4 w-4" />}
              取消导入
            </Button>
          )}
        </div>
        {progress && <Waiting progress={progress} fileMode={mode === "file"} stop={() => request.current?.abort()} />}
        {failure && (
          <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-500/30 bg-amber-500/5 p-3">
            <div className="space-y-1 text-sm">
              <p className="font-medium">{failure.title}</p>
              <p className="text-xs leading-5 text-muted-foreground">{failure.message}</p>
            </div>
            <Button size="sm" variant="outline" disabled={failure.action === "import" ? !status?.controller_ok : !canReload}
              onClick={() => submit(failure.action)}>
              <RefreshCw />重试{actionLabels[failure.action]}
            </Button>
          </div>
        )}
        {status && !busy && (
          <p role="status" className="mt-3 text-xs text-foreground/60">
            {hasSubscription ? "已导入订阅" : missing}
            {hasSubscription && status.updated_at && /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(status.updated_at)
              ? ` · 更新于 ${status.updated_at}` : ""}
            {!status.controller_ok && <span className="ml-2 text-amber-600">{offline}</span>}
          </p>
        )}
      </PageSection>

      <div className="grid grid-cols-2 gap-4 md:grid-cols-3">
        <Card>
          <CardHeader className="pb-2">
            <CardDescription>解析节点</CardDescription>
            <CardTitle className="text-2xl">{status ? totalNodes : "—"}</CardTitle>
          </CardHeader>
        </Card>
        <Card>
          <CardHeader className="pb-2">
            <CardDescription>监听中</CardDescription>
            <CardTitle className="text-2xl">{status ? <>{listeningCount}<span className="text-sm text-foreground/50">/{totalNodes}</span></> : "—"}</CardTitle>
          </CardHeader>
        </Card>
        <Card>
          <CardHeader className="pb-2">
            <CardDescription>网关控制</CardDescription>
            <CardTitle className="text-xl flex items-center gap-2">
              {!status ? (
                <span className="text-foreground/50">—</span>
              ) : status?.controller_ok ? (
                <><CheckCircle2 className="h-5 w-5 text-emerald-500" /> 在线</>
              ) : (
                <><XCircle className="h-5 w-5 text-red-500" /> 离线</>
              )}
            </CardTitle>
          </CardHeader>
        </Card>
      </div>

      <PageSection title="节点端口" description="每个节点分配独立的 HTTP+SOCKS mixed 代理端口。节点多时可用搜索框过滤。">
        {error ? (
          <div role="alert" className="text-sm text-red-500">{error instanceof GatewayError ? error.message : "无法读取网关状态，请刷新后再试。"}</div>
        ) : isLoading ? (
          <div className="text-sm text-foreground/50">正在读取网关状态…</div>
        ) : nodeEntries.length === 0 ? (
          <div className="text-sm text-foreground/50">暂无节点，请先导入订阅</div>
        ) : (
          <div className="space-y-3">
            <div className="flex items-center gap-3">
              <Input
                placeholder="搜索节点名称..."
                autoComplete="off"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                className="max-w-sm"
              />
              <span className="text-sm text-foreground/50">
                共 {filteredEntries.length} / {totalNodes} 个节点
              </span>
            </div>
            <div className="max-h-[600px] overflow-auto rounded-md border">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className="w-[60px]">端口</TableHead>
                    <TableHead>节点名称</TableHead>
                    <TableHead className="w-[90px]">状态</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {filteredEntries.map((n) => (
                    <TableRow key={n.port}>
                      <TableCell>
                        <Badge variant="outline" className="font-mono text-xs">{n.port}</Badge>
                      </TableCell>
                      <TableCell className="max-w-[400px] truncate" title={n.name}>
                        {n.name}
                      </TableCell>
                      <TableCell>
                        {n.up ? (
                          <Badge className="bg-emerald-500/15 text-emerald-600"><CheckCircle2 className="mr-1 h-3 w-3" /> 监听</Badge>
                        ) : (
                          <Badge className="bg-red-500/15 text-red-600"><XCircle className="mr-1 h-3 w-3" /> 未监听</Badge>
                        )}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          </div>
        )}
      </PageSection>
    </div>
  )
}
