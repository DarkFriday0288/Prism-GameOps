"use client"

import { useCallback, useEffect, useRef, useState } from "react"
import Link from "next/link"
import {
  ArrowUpRight,
  Bot,
  CheckCircle2,
  Database,
  ExternalLink,
  FileSpreadsheet,
  Loader2,
  RefreshCw,
  Send,
  ShieldAlert,
  Sparkles,
  Table2,
  Users,
} from "lucide-react"

import { PageHeader } from "@/components/layout/page-scaffold"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { useToast } from "@/components/ui/use-toast"

interface OfficialOverview {
  workspace_id?: string
  creator_center?: {
    accounts_count?: number
    followers_total?: number
    works_count?: number
    total_views?: number
    total_likes?: number
    total_comments?: number
    total_shares?: number
    total_favorites?: number
    avg_full_play_rate?: number | null
    last_updated?: string | null
  }
}

interface OfficialAccountItem {
  id: number
  platform: string
  platform_label?: string
  account_name: string
  followers_total?: number | null
  works_count?: number | null
  total_views?: number | null
  total_interactions?: number | null
  last_synced_at?: string | null
}

interface FeishuExportStatus {
  mode?: "local"
  manual_sync?: { requires_user_confirmation: boolean }
  exports?: LocalExport[]
  workspace_id?: string
  ready?: boolean
  bots?: Array<{ name?: string; app_id?: string; status?: string }>
  last_bitable?: { url?: string; name?: string; updated_at?: string; rows?: number } | null
  last_sheet?: { url?: string; name?: string; updated_at?: string; rows?: number } | null
}

type LocalExport = {
  dataset: "works" | "daily" | "accounts" | "sentiment"
  name: string
  rows: number
  columns: number
}

const localStudio = process.env.NEXT_PUBLIC_PRISM_LOCAL_STUDIO === "1"
const localSources = {
  works: { limit: "按发布时间，最多 1,000 条", href: "/official-data" },
  daily: { limit: "最近 30 天的运营数据", href: "/official-data" },
  accounts: { limit: "当前工作区全部已采集账号", href: "/official-data" },
  sentiment: { limit: "按风险排序，最多 100 条", href: "/sentiment" },
}

type SyncPreview = { ticket: string; columns: string[]; rows: number; sheet_name: string }
type SyncTarget = "sheet" | "bitable"
const syncTargets = { sheet: "电子表格", bitable: "多维表格" }
const syncErrors: Record<string, string> = {
  origin: "请从本机工作台打开此页并重试。",
  destination: "请使用所选类型的飞书文档直链，暂不接受知识库或分享短链。",
  stale: "确认已失效或工作区数据有变化。请关闭同步面板，刷新状态后重新预览。",
  unsupported: "数据过大或存在整行空值，请使用本地 CSV。",
  busy: "正在处理其他同步，请稍后重新预览。",
  credentials: "应用 ID 或 Secret 格式有误，请核对飞书自建应用信息。",
  authentication: "未通过飞书鉴权，请检查网络、应用 ID 和 Secret。尚未发送表格内容。",
  unverified: "未能确认全部写入，飞书中可能已有部分记录。请先核对目标文档和应用的编辑权限，避免重复同步。",
}

function ManualFeishuSync({ workspace, tables, close }: {
  workspace: string
  tables: LocalExport[]
  close: () => void
}) {
  const [dataset, setDataset] = useState("")
  const [target, setTarget] = useState<SyncTarget | "">("")
  const [destination, setDestination] = useState("")
  const [preview, setPreview] = useState<SyncPreview | null>(null)
  const [approved, setApproved] = useState(false)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState("")
  const [result, setResult] = useState("")
  const appId = useRef<HTMLInputElement>(null)
  const secret = useRef<HTMLInputElement>(null)
  const table = tables.find(t => t.dataset === dataset)
  const doc = destination.trim().split(/[?#]/)[0]
  const selected = table && table.rows > 0 && target && doc
  const clearPreview = useCallback(() => {
    if (appId.current) appId.current.value = ""
    if (secret.current) secret.current.value = ""
    setApproved(false)
    setPreview(null)
  }, [])

  useEffect(() => {
    if (!preview || pending) return
    const timer = window.setTimeout(() => {
      clearPreview()
      setError("预览已过期，请重新预览。")
    }, 300000)
    window.addEventListener("pagehide", clearPreview)
    return () => {
      window.clearTimeout(timer)
      window.removeEventListener("pagehide", clearPreview)
    }
  }, [preview, pending, clearPreview])

  async function submit(send: boolean) {
    if (!table || !selected || pending || (send && (!preview || !approved))) return
    setError("")
    const selection = { workspace_id: workspace, target, destination: doc, dataset, rows: table.rows }
    if (send && (!appId.current?.value.trim() || !secret.current?.value.trim())) {
      setError("请填写本次使用的应用 ID 和 Secret。")
      return
    }
    const body = JSON.stringify(send ? {
      ...selection, ticket: preview?.ticket, confirmed: approved,
      app_id: appId.current?.value.trim(), app_secret: secret.current?.value.trim(),
    } : selection)
    setDestination(doc)
    setPending(true)
    if (send) clearPreview()
    try {
      const response = await fetch("/api/v1/official-data/feishu-export/local-sync/" + (send ? "send" : "preview"), {
        method: "POST", headers: { "Content-Type": "application/json" }, body, redirect: "error",
        cache: "no-store", credentials: "omit", signal: AbortSignal.timeout(send ? 90000 : 15000),
      })
      const reply = await response.json()
      const data = reply.data
      if (!response.ok || reply.success !== true) {
        if (Object.hasOwn(syncErrors, reply.error)) {
          setError(syncErrors[reply.error])
          return
        }
        throw new Error()
      }
      if (!data || data.rows !== table.rows || typeof data.sheet_name !== "string" || !data.sheet_name) throw new Error()
      if (send) {
        if (data.verified !== true || data.dataset !== dataset || data.target !== target ||
            data.sheet_name !== preview?.sheet_name) throw new Error()
        setResult("飞书已确认写入「" + data.sheet_name + "」，共 " + data.rows + " 行。")
      } else {
        if (!data.ticket || !Array.isArray(data.columns) || data.columns.length !== table.columns) throw new Error()
        setPreview(data)
      }
    } catch {
      setError(send ? syncErrors.unverified : "无法生成本地预览。请检查工作台服务后重试。")
    } finally { setPending(false) }
  }

  const selectStyle = "h-9 w-full rounded-md border border-border bg-card px-3 text-sm"
  return <section aria-label="单次在线同步" className="space-y-4 rounded-xl border border-border p-5 text-sm">
    <div className="flex items-center justify-between gap-3">
      <h2 className="text-base font-semibold">单次在线同步</h2>
      <Button type="button" size="sm" variant="outline" disabled={pending}
        onClick={() => { clearPreview(); close() }}>关闭同步面板</Button>
    </div>
    {result ? <p role="status">{result}</p> : <>
      <p className="text-muted-foreground">在飞书中将自建应用添加为文档协作者并授予编辑权限。每次同步新增一张工作表，原有记录和共享权限保持不变。</p>
      <fieldset disabled={pending || !!preview} className="grid gap-4 md:grid-cols-2">
        <label className="space-y-2"><span>发送范围</span>
          <select aria-label="发送范围" className={selectStyle} value={dataset} onChange={e => setDataset(e.target.value)}>
            <option value="">选择一个数据集</option>
            {tables.map(t => <option key={t.dataset} value={t.dataset} disabled={!t.rows}>{t.name} · {t.rows} 行</option>)}
          </select>
        </label>
        <label className="space-y-2"><span>飞书表格类型</span>
          <select aria-label="飞书表格类型" className={selectStyle} value={target} onChange={e => setTarget(e.target.value as SyncTarget)}>
            <option value="">选择目标类型</option>
            <option value="bitable">多维表格</option>
            <option value="sheet">电子表格</option>
          </select>
        </label>
        <label className="space-y-2 md:col-span-2"><span>飞书目标文档链接</span>
          <Input autoComplete="off" spellCheck={false} maxLength={2048} value={destination}
            onChange={e => setDestination(e.target.value)}
            placeholder={target === "bitable" ? "https://团队.feishu.cn/base/…" : "https://团队.feishu.cn/sheets/…"} />
          <span className="text-xs text-muted-foreground">使用 /base/ 或 /sheets/ 直链。预览时会去除查询参数和片段。请自行核对目标文档及其可见成员。</span>
        </label>
      </fieldset>
      {preview && table && target && <>
        <div className="space-y-2 rounded-lg bg-muted/50 p-4">
          <p>工作区 {workspace} · {table.name} · {localSources[table.dataset].limit} · {table.rows} 行</p>
          <p className="break-all">{syncTargets[target]} · {doc}</p>
          <p>新增工作表「{preview.sheet_name}」</p>
          <p className="text-muted-foreground">发送字段包括{preview.columns.join("、")}。</p>
        </div>
        <p>预览有效期 5 分钟。应用凭据仅用于本次飞书鉴权，工作台不会保存。确认前不会连接飞书。</p>
        <div className="grid gap-4 md:grid-cols-2">
          <label className="space-y-2"><span>应用 ID</span>
            <Input ref={appId} type="password" autoComplete="new-password" maxLength={100} placeholder="cli_…" />
          </label>
          <label className="space-y-2"><span>应用 Secret</span>
            <Input ref={secret} type="password" autoComplete="new-password" maxLength={256} />
          </label>
        </div>
        <label className="flex items-start gap-2">
          <input type="checkbox" className="mt-1" checked={approved} onChange={e => setApproved(e.target.checked)} />
          我已核对目标和发送范围，授权将{table.name}的 {table.rows} 行数据发送到上述飞书{syncTargets[target]}，仅限一次。
        </label>
      </>}
      {error && <p role="alert" className="text-destructive">{error}</p>}
      <div className="flex flex-wrap gap-2">
        {preview && <Button type="button" size="sm" variant="outline" onClick={() => { clearPreview(); setError("") }}>修改范围</Button>}
        <Button type="button" size="sm" disabled={!selected || pending || (!!preview && !approved)}
          onClick={() => void submit(!!preview)}>
          {pending ? "处理中…" : preview ? "确认并同步一次" : "本地预览发送范围"}
        </Button>
      </div>
    </>}
  </section>
}

function LocalFeishuExports({ status, loading, refresh }: {
  status: FeishuExportStatus | null
  loading: boolean
  refresh: () => Promise<void>
}) {
  const [busy, setBusy] = useState<string | null>(null)
  const [online, setOnline] = useState(false)
  const [error, setError] = useState("")
  const [file, setFile] = useState<{ url: string; name: string; rows: number; dataset: string } | null>(null)
  const tables = status?.mode === "local" ? status.exports : null
  useEffect(() => () => {
    if (file) URL.revokeObjectURL(file.url)
  }, [file])

  async function prepare(table: LocalExport) {
    if (!table.rows || busy) return
    setBusy(table.dataset)
    setError("")
    setFile(null)
    try {
      const response = await fetch("/api/v1/official-data/feishu-export/local-csv?dataset=" + table.dataset, {
        cache: "no-store", signal: AbortSignal.timeout(20000),
      })
      if (response.status === 409) {
        setError("此表已没有可导出的数据，请刷新状态。")
        return
      }
      const rows = Number(response.headers.get("X-Prism-Data-Rows"))
      if (!response.ok || !response.headers.get("Content-Type")?.startsWith("text/csv") || !Number.isSafeInteger(rows) || rows < 1) {
        throw new Error("导出失败")
      }
      const blob = await response.blob()
      if (!blob.size) throw new Error("空文件")
      setFile({ url: URL.createObjectURL(blob), rows, name: table.name, dataset: table.dataset })
    } catch {
      setError("未能生成 CSV，请确认本地服务正在运行后重试。")
    } finally { setBusy(null) }
  }

  return <div className="space-y-6 pb-10">
    <PageHeader eyebrow="FEISHU · CSV" title="飞书协同与数据推送"
      description="默认只在本机生成 CSV。若要在线同步，请先预览数据范围并确认目标文档。工作台不会自动读取飞书凭据。"
      actions={<div className="flex items-center gap-3">
        <Badge variant="outline">本地模式</Badge>
        <Button type="button" variant="outline" size="sm" disabled={loading || !!busy || online}
          onClick={() => { setFile(null); setError(""); void refresh() }}>
          <RefreshCw className={`mr-1.5 size-3.5 ${loading ? "animate-spin" : ""}`} />刷新状态
        </Button>
      </div>} />
    {tables && status?.manual_sync?.requires_user_confirmation && status.workspace_id &&
      (online ? <ManualFeishuSync key={status.workspace_id} workspace={status.workspace_id}
          tables={tables} close={() => setOnline(false)} />
        : <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border p-4">
          <p className="text-sm text-muted-foreground">可选 · 向已授权的飞书多维表格或电子表格新增一张工作表。</p>
          <Button type="button" variant="outline" size="sm" disabled={loading || !!busy || !tables.some(t => t.rows)}
            onClick={() => setOnline(true)}>单次同步到飞书</Button>
        </div>)}
    <section className="space-y-4" aria-label="本地 CSV 导出">
      <h2 className="text-lg font-semibold">导出 CSV</h2>
      {loading && <p role="status" className="text-sm text-muted-foreground">正在读取本地数据量…</p>}
      {!loading && !tables && <p role="alert" className="text-sm text-destructive">无法读取工作区，请检查本地服务并刷新状态。</p>}
      {tables && tables.every(table => !table.rows) &&
        <p role="status" className="text-sm text-muted-foreground">当前工作区暂无可导出数据。请先在官方数据中台或舆情监控中采集数据，再刷新此页。</p>}
      <div className="grid gap-4 sm:grid-cols-2">
        {tables?.map(table => <article key={table.dataset} className="space-y-3 rounded-xl border border-border/70 bg-card/60 p-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="flex items-center gap-2 font-medium"><FileSpreadsheet className="size-4" />{table.name}</h3>
            <Badge variant="outline">{table.rows ? table.rows.toLocaleString("zh-CN") + " 行" : "暂无数据"} · {table.columns} 列</Badge>
          </div>
          <p className="text-sm text-muted-foreground">{localSources[table.dataset].limit}</p>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <Link href={localSources[table.dataset].href} prefetch={false} className="inline-flex items-center gap-1 text-sm hover:underline">
              {table.dataset === "sentiment" ? "舆情监控" : "官方数据中台"}<ArrowUpRight className="size-3.5" />
            </Link>
            <Button type="button" size="sm" aria-label={"导出" + table.name + " CSV"} disabled={!table.rows || !!busy || loading}
              onClick={() => void prepare(table)}>
              {busy === table.dataset ? <><Loader2 className="mr-1 size-4 animate-spin" />生成中</> : "导出 CSV"}
            </Button>
          </div>
        </article>)}
      </div>
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      {file && <div role="status" className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-muted/30 p-4">
        <div className="space-y-1 text-sm">
          <p>{file.name} · 已在本机生成 {file.rows} 行，CSV 不会自动上传。</p>
          <p className="text-muted-foreground">保存位置由浏览器设置决定。要指定文件夹，可右键点击「保存 CSV」并选择「链接另存为」。</p>
        </div>
        <Button asChild size="sm"><a href={file.url} download={file.name + ".csv"}>保存 CSV</a></Button>
      </div>}
    </section>
    <div className="space-y-3 rounded-xl border border-border/70 p-5 text-sm">
      <h2 className="font-semibold">导入飞书多维表格或电子表格</h2>
      <p className="text-muted-foreground">每张表单独保存为 UTF-8 CSV。在飞书中选择导入本地文件，首行作为列名。作品 ID 和官方账号 ID 请按文本导入，避免长数字丢失精度。</p>
      <details>
        <summary className="cursor-pointer font-medium">如何配置在线同步</summary>
        <p className="mt-2 text-muted-foreground">在飞书开放平台为自建应用开通目标类型的读写权限，发布应用并授权其编辑目标文档。点击「单次同步到飞书」后可预览范围并填写凭据。舆情明细也可单独同步，此操作不会发送群消息。</p>
      </details>
    </div>
  </div>
}

interface HermesRuntimeStatus {
  running?: boolean
  installed?: boolean
  status?: string
  gateway_running?: boolean
  version?: string | null
}

function fmtNum(v?: number | null): string {
  if (v == null || Number.isNaN(v)) return "—"
  if (Math.abs(v) >= 10000) return `${(v / 10000).toFixed(1)}w`
  return v.toLocaleString("zh-CN")
}

export default function FeishuSyncPage() {
  const { toast } = useToast()
  const [loading, setLoading] = useState(true)
  const [overview, setOverview] = useState<OfficialOverview | null>(null)
  const [accounts, setAccounts] = useState<OfficialAccountItem[]>([])
  const [feishuStatus, setFeishuStatus] = useState<FeishuExportStatus | null>(null)
  const [hermesRuntime, setHermesRuntime] = useState<HermesRuntimeStatus | null>(null)
  const [syncingTarget, setSyncingTarget] = useState<string | null>(null)
  const [lastResult, setLastResult] = useState<{ target: string; message: string; url?: string; ok: boolean } | null>(null)

  const loadAll = useCallback(async () => {
    setLoading(true)
    try {
      // Resolve the backend mode before consulting services that inspect credentials.
      const status = await fetch("/api/v1/official-data/feishu-export/status", {
        cache: "no-store", signal: AbortSignal.timeout(localStudio ? 15000 : 60000),
      })
      const info = status.ok ? (await status.json()).data : null
      setFeishuStatus(info)
      if (localStudio || info?.mode === "local" || !info) return
      const [ovRes, accRes, hmRes] = await Promise.allSettled([
        fetch("/api/v1/official-data/overview", { cache: "no-store" }),
        fetch("/api/v1/official-data/accounts", { cache: "no-store" }),
        fetch("/api/v1/agent/config/hermes/runtime", { cache: "no-store" }),
      ])

      if (ovRes.status === "fulfilled" && ovRes.value.ok) {
        const json = await ovRes.value.json()
        setOverview(json?.data || null)
      }
      if (accRes.status === "fulfilled" && accRes.value.ok) {
        const json = await accRes.value.json()
        setAccounts(Array.isArray(json?.data?.items) ? json.data.items : [])
      }
      if (hmRes.status === "fulfilled" && hmRes.value.ok) {
        const json = await hmRes.value.json()
        setHermesRuntime(json?.data || json || null)
      }
    } catch {
      setFeishuStatus(null)
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void loadAll()
  }, [loadAll])

  if (localStudio || feishuStatus?.mode === "local") {
    return <LocalFeishuExports status={feishuStatus} loading={loading} refresh={loadAll} />
  }
  if (!feishuStatus) {
    return <div className="space-y-4">
      <PageHeader title="飞书协同与数据推送" description={loading ? "正在检查连接模式…" : "飞书状态暂时不可用，请检查服务后重试。"} />
      {!loading && <Button variant="outline" onClick={() => void loadAll()}>刷新状态</Button>}
    </div>
  }

  const triggerSync = async (kind: "official_bitable" | "official_sheet" | "sentiment_bitable") => {
    setSyncingTarget(kind)
    setLastResult(null)
    try {
      const isSentiment = kind === "sentiment_bitable"
      const endpoint = isSentiment ? "/api/v1/sentiment/feishu-export" : "/api/v1/official-data/feishu-export"
      const target = kind === "official_sheet" ? "sheet" : "bitable"
      const res = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(isSentiment ? { target } : { target, days: 30 }),
      })
      const json = await res.json().catch(() => ({}))
      if (res.ok && json?.success === true && json?.data?.url) {
        const url = json?.data?.url || json?.url
        const msg = json?.message || (target === "bitable" ? "已同步至飞书多维表格（妙搭数据源已更新）" : "已同步至飞书电子表格")
        setLastResult({ target: kind, message: msg, url, ok: true })
        toast({ title: "飞书同步成功", description: msg })
        await loadAll()
      } else {
        const msg = json?.detail || json?.message || json?.error || "当前工作区尚未配置飞书应用凭据或目标多维表格"
        setLastResult({ target: kind, message: String(msg), ok: false })
        toast({ title: "飞书同步未执行", description: String(msg), variant: "destructive" })
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : "网络请求失败"
      setLastResult({ target: kind, message: msg, ok: false })
      toast({ title: "同步请求异常", description: msg, variant: "destructive" })
    } finally {
      setSyncingTarget(null)
    }
  }

  const cc = overview?.creator_center
  const totalInteractions =
    (cc?.total_likes || 0) + (cc?.total_comments || 0) + (cc?.total_shares || 0) + (cc?.total_favorites || 0)
  const bots = feishuStatus?.bots || []
  const hermesOnline = Boolean(hermesRuntime?.running || hermesRuntime?.gateway_running)

  return (
    <div className="space-y-6 pb-10">
      <PageHeader
        eyebrow="FEISHU BITABLE · MIAODA · BOT AUTOMATION"
        title="飞书协同与数据推送"
        description="官号经营数据与品牌舆情一键落盘飞书多维表格，直接驱动妙搭管理看板；配合飞书 Bot 在群内完成账号巡检、草稿预览与审批发布。"
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="outline" size="sm" onClick={() => void loadAll()} disabled={loading}>
              <RefreshCw className={`mr-1.5 h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
              刷新状态
            </Button>
            <Button
              size="sm"
              onClick={() => void triggerSync("official_bitable")}
              disabled={syncingTarget !== null}
            >
              {syncingTarget === "official_bitable" ? (
                <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
              ) : (
                <Table2 className="mr-1.5 h-3.5 w-3.5" />
              )}
              同步至飞书多维表格
            </Button>
          </div>
        }
      />

      {/* KPI Row */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <div className="rounded-xl border border-border/70 bg-card/60 p-4">
          <div className="flex items-center justify-between text-xs text-muted-foreground">
            <span>待推送官号总播放</span>
            <Database className="h-3.5 w-3.5 text-muted-foreground/70" />
          </div>
          <div className="mt-2 text-2xl font-semibold tabular-nums tracking-tight">
            {fmtNum(cc?.total_views)}
          </div>
          <div className="mt-1 text-xs text-muted-foreground">
            覆盖 {cc?.works_count ?? 0} 条作品 · 互动 {fmtNum(totalInteractions)}
          </div>
        </div>

        <div className="rounded-xl border border-border/70 bg-card/60 p-4">
          <div className="flex items-center justify-between text-xs text-muted-foreground">
            <span>官号矩阵规模</span>
            <Users className="h-3.5 w-3.5 text-muted-foreground/70" />
          </div>
          <div className="mt-2 text-2xl font-semibold tabular-nums tracking-tight">
            {cc?.accounts_count ?? accounts.length} 个官号
          </div>
          <div className="mt-1 text-xs text-muted-foreground">
            累计粉丝 {fmtNum(cc?.followers_total)} · 完播率 {cc?.avg_full_play_rate != null ? `${cc.avg_full_play_rate}%` : "—"}
          </div>
        </div>

        <div className="rounded-xl border border-border/70 bg-card/60 p-4">
          <div className="flex items-center justify-between text-xs text-muted-foreground">
            <span>多维表格 / 妙搭管道</span>
            <Badge variant={feishuStatus?.ready ? "default" : "secondary"} className="text-[10px]">
              {feishuStatus?.ready ? "已就绪" : "待绑定应用"}
            </Badge>
          </div>
          <div className="mt-2 text-xl font-semibold tracking-tight">
            {feishuStatus?.last_bitable?.name || "官号经营多维表格"}
          </div>
          <div className="mt-1 text-xs text-muted-foreground">
            {feishuStatus?.last_bitable?.updated_at
              ? `上次写入：${feishuStatus.last_bitable.updated_at}`
              : `工作区 ${feishuStatus?.workspace_id || overview?.workspace_id || "ws-01"} · 支持 Bitable & Sheet`}
          </div>
        </div>

        <div className="rounded-xl border border-border/70 bg-card/60 p-4">
          <div className="flex items-center justify-between text-xs text-muted-foreground">
            <span>飞书 Bot / Hermes 协同</span>
            <Badge variant={hermesOnline ? "default" : "secondary"} className="text-[10px]">
              {hermesOnline ? "运行中" : "已接入"}
            </Badge>
          </div>
          <div className="mt-2 text-xl font-semibold tracking-tight">
            {bots.length > 0 ? `${bots.length} 个飞书应用` : "Hermes 飞书桥接"}
          </div>
          <div className="mt-1 text-xs text-muted-foreground">
            支持群内指令巡检、草稿预览与审批回写
          </div>
        </div>
      </div>

      {lastResult && (
        <div
          className={`flex items-center justify-between rounded-xl border px-4 py-3 text-sm ${
            lastResult.ok
              ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-300"
              : "border-amber-500/30 bg-amber-500/10 text-amber-200"
          }`}
        >
          <div className="flex items-center gap-2">
            {lastResult.ok ? <CheckCircle2 className="h-4 w-4 shrink-0" /> : <ShieldAlert className="h-4 w-4 shrink-0" />}
            <span>{lastResult.message}</span>
          </div>
          {lastResult.url && (
            <a
              href={lastResult.url}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 text-xs underline underline-offset-4"
            >
              打开飞书表格 <ExternalLink className="h-3 w-3" />
            </a>
          )}
        </div>
      )}

      {/* Main 2-column content */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* Left: Official accounts -> Feishu Bitable / Miaoda */}
        <div className="space-y-4 rounded-xl border border-border/70 bg-card/60 p-5 lg:col-span-7">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/60 pb-3">
            <div>
              <h2 className="text-base font-semibold">官号数据 → 飞书多维表格 & 妙搭数据源</h2>
              <p className="mt-0.5 text-xs text-muted-foreground">
                以下为当前工作区实时入库的官方创作者中心明细，一键写入多维表格后自动驱动妙搭经营看板
              </p>
            </div>
            <div className="flex items-center gap-2">
              <Button
                variant="outline"
                size="sm"
                onClick={() => void triggerSync("official_sheet")}
                disabled={syncingTarget !== null}
              >
                {syncingTarget === "official_sheet" ? (
                  <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
                ) : (
                  <FileSpreadsheet className="mr-1.5 h-3.5 w-3.5" />
                )}
                同步电子表格
              </Button>
              <Button
                variant="outline"
                size="sm"
                onClick={() => void triggerSync("sentiment_bitable")}
                disabled={syncingTarget !== null}
              >
                {syncingTarget === "sentiment_bitable" ? (
                  <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
                ) : (
                  <ShieldAlert className="mr-1.5 h-3.5 w-3.5" />
                )}
                推送舆情表
              </Button>
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead>
                <tr className="border-b border-border/60 text-xs text-muted-foreground">
                  <th className="py-2.5 pr-3 font-medium">平台 / 官方账号</th>
                  <th className="py-2.5 px-3 font-medium text-right">作品数</th>
                  <th className="py-2.5 px-3 font-medium text-right">累计播放</th>
                  <th className="py-2.5 px-3 font-medium text-right">粉丝数</th>
                  <th className="py-2.5 pl-3 font-medium text-right">最近采集</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border/40">
                {accounts.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="py-8 text-center text-xs text-muted-foreground">
                      {loading ? "正在加载当前工作区官号数据..." : "当前工作区暂无已采集官号数据"}
                    </td>
                  </tr>
                ) : (
                  accounts.map((acc) => (
                    <tr key={acc.id} className="hover:bg-muted/30">
                      <td className="py-3 pr-3">
                        <div className="flex items-center gap-2">
                          <Badge variant="outline" className="text-[11px] font-normal">
                            {acc.platform_label || acc.platform}
                          </Badge>
                          <span className="font-medium text-foreground">{acc.account_name}</span>
                        </div>
                      </td>
                      <td className="py-3 px-3 text-right tabular-nums">{acc.works_count ?? 0}</td>
                      <td className="py-3 px-3 text-right font-medium tabular-nums">{fmtNum(acc.total_views)}</td>
                      <td className="py-3 px-3 text-right tabular-nums text-muted-foreground">
                        {fmtNum(acc.followers_total)}
                      </td>
                      <td className="py-3 pl-3 text-right font-mono text-xs text-muted-foreground">
                        {acc.last_synced_at ? acc.last_synced_at.slice(5, 16) : "—"}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/60 pt-3 text-xs text-muted-foreground">
            <span>数据链路：Prism 创作者采集 → Feishu Bitable API → 妙搭管理驾驶舱</span>
            <Link href="/official-data" className="inline-flex items-center gap-1 text-foreground hover:underline">
              查看官方数据中台明细 <ArrowUpRight className="h-3.5 w-3.5" />
            </Link>
          </div>
        </div>

        {/* Right: Feishu Bot task execution loop */}
        <div className="space-y-4 rounded-xl border border-border/70 bg-card/60 p-5 lg:col-span-5">
          <div className="flex items-center justify-between border-b border-border/60 pb-3">
            <div>
              <h2 className="text-base font-semibold">飞书 Bot 群聊任务闭环</h2>
              <p className="mt-0.5 text-xs text-muted-foreground">
                通过内置 Hermes Agent 与飞书桥接，群内直接下发运营指令并回传核对证据
              </p>
            </div>
            <Bot className="h-4 w-4 text-muted-foreground" />
          </div>

          <div className="space-y-3">
            {[
              {
                step: "01",
                title: "多平台账号在线巡检",
                desc: "群内 @Bot 一键实测当前工作区抖音 / 视频号 / 小红书 / B站登录态，掉线即时提醒。",
                href: "/account",
                cta: "账号矩阵",
              },
              {
                step: "02",
                title: "官号与舆情数据定时回传",
                desc: "自动汇总各平台播放、完播与高风险舆情，落盘飞书多维表格并刷新妙搭看板。",
                href: "/sentiment",
                cta: "舆情监控",
              },
              {
                step: "03",
                title: "定稿存草稿与预览截图核对",
                desc: "严格按定稿标题/正文/AI 声明自动存草稿，群内回发预览截图与手机预览码。",
                href: "/publish/matrix",
                cta: "矩阵发布",
              },
              {
                step: "04",
                title: "负责人群内批准后执行发布",
                desc: "仅在业务负责人明确确认后触发真实发布或定时分发，发布后自动回读作品链接。",
                href: "/ai-agent",
                cta: "Hermes 工作台",
              },
            ].map((item) => (
              <div
                key={item.step}
                className="flex items-start justify-between gap-3 rounded-lg border border-border/60 bg-background/50 p-3.5 transition-colors hover:border-border"
              >
                <div className="space-y-1">
                  <div className="flex items-center gap-2">
                    <span className="font-mono text-[11px] text-muted-foreground">{item.step}</span>
                    <span className="text-sm font-medium text-foreground">{item.title}</span>
                  </div>
                  <p className="text-xs leading-relaxed text-muted-foreground">{item.desc}</p>
                </div>
                <Link
                  href={item.href}
                  className="inline-flex shrink-0 items-center gap-1 rounded-md border border-border/70 px-2.5 py-1 text-xs text-muted-foreground transition-colors hover:border-foreground/40 hover:text-foreground"
                >
                  {item.cta}
                  <ArrowUpRight className="h-3 w-3" />
                </Link>
              </div>
            ))}
          </div>

          <div className="flex items-center justify-between rounded-lg border border-border/60 bg-muted/20 px-3.5 py-2.5 text-xs">
            <span className="inline-flex items-center gap-1.5 text-muted-foreground">
              <Sparkles className="h-3.5 w-3.5 text-foreground" />
              工作区：{overview?.workspace_id || "ws-01"} · 最近采集：{cc?.last_updated?.slice(5, 16) || "实时"}
            </span>
            <Link href="/ai-agent" className="inline-flex items-center gap-1 font-medium text-foreground hover:underline">
              <Send className="h-3 w-3" /> 打开 Bot 控制台
            </Link>
          </div>
        </div>
      </div>
    </div>
  )
}
