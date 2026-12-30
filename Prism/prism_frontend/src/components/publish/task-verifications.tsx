"use client"

import { useEffect, useRef, useState } from "react"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { platformLabel } from "@/lib/platform-label"

type Verification = {
  id: string
  task_id?: string
  account?: string
  platform?: number
  message?: string
  code_length?: number
  expires_at?: number
  can_resend?: boolean
  cooldown?: number
  can_cancel?: boolean
}

type Action = "submit-code" | "resend-code" | "cancel"

const local = process.env.NEXT_PUBLIC_PRISM_LOCAL_STUDIO === "1"
const base = local ? "/api/v1/verification" : "/api/publish"
const queryKey = ["publish-verifications"]

export function usePublishVerifications(poll = false) {
  return useQuery<Verification[]>({
    queryKey,
    queryFn: async ({ signal }) => {
      const response = await fetch(base + "/otp-events", {
        cache: "no-store", signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]),
      })
      if (!response.ok) throw new Error("验证状态读取失败")
      const payload = await response.json()
      if (!Array.isArray(payload.events)) throw new Error("验证状态无效")
      return payload.events
    },
    // Only the global dialog polls. Rows subscribe to its shared query cache.
    staleTime: 5000,
    refetchInterval: poll ? query => query.state.data?.length ? 5000 : local ? 10000 : 60000 : false,
    refetchIntervalInBackground: false,
    retry: 1,
  })
}

function VerificationItem({ event }: { event: Verification }) {
  const client = useQueryClient()
  const input = useRef<HTMLInputElement>(null)
  const [length, setLength] = useState(0)
  const [notice, setNotice] = useState("")
  const [busy, setBusy] = useState<Action | null>(null)
  const [now, setNow] = useState(() => Date.now() / 1000)
  const required = event.code_length || 6
  const expired = Boolean(event.expires_at && event.expires_at <= now)
  const cooldown = Math.max(0, Math.ceil((event.cooldown || 0) - now))

  useEffect(() => {
    if (expired) return
    const timer = setInterval(() => setNow(Date.now() / 1000), 1000)
    return () => clearInterval(timer)
  }, [expired])

  async function send(action: Action) {
    if (busy || expired || !input.current) return
    if (action === "submit-code" && input.current.value.length !== required) return
    setBusy(action)
    setNotice("")
    const body = JSON.stringify({
      account_id: event.id,
      code: action === "submit-code" ? input.current.value : undefined,
    })
    // No codes in React state, query data, persistence or error messages.
    input.current.value = ""
    setLength(0)
    try {
      const response = await fetch(base + "/" + action, {
        method: "POST", headers: { "Content-Type": "application/json" }, body,
        cache: "no-store", signal: AbortSignal.timeout(10000),
      })
      if (response.status === 429) {
        setNotice("请等待 60 秒后重新获取验证码。")
      } else if (!response.ok || (await response.json()).success !== true) {
        setNotice("请求未受理，请检查验证码位数或刷新验证状态。")
      } else if (action === "resend-code") {
        setNotice("已通知发布浏览器重新获取，请以平台实际发送结果为准。")
      } else {
        await client.cancelQueries({ queryKey })
        client.setQueryData<Verification[]>(queryKey, previous => previous?.filter(item => item.id !== event.id))
        void client.invalidateQueries({ queryKey: ["tasks"] })
      }
    } catch {
      setNotice("无法确认请求结果，请刷新验证状态后再试。")
    } finally {
      setBusy(null)
      void client.invalidateQueries({ queryKey })
    }
  }

  return <div className="space-y-2 rounded-lg border border-zinc-600 p-3">
    <p className="text-sm font-medium">{platformLabel(event.platform || 0)} · {event.account || "发布账号"}</p>
    {event.task_id && <p className="break-all text-xs text-muted-foreground">任务：{event.task_id}</p>}
    {expired ? <p role="status" className="text-sm">本次验证已过期，请回到任务管理重试。</p> : <>
      <p className="text-sm">{event.message || "请输入手机收到的验证码"}</p>
      <div className="flex flex-wrap items-center gap-2">
        <Input ref={input} aria-label={(event.task_id || event.id) + " 验证码"}
          className="min-w-32 flex-1" type="password" inputMode="numeric" autoComplete="off"
          disabled={!!busy} placeholder={"请输入 " + required + " 位验证码"} maxLength={required}
          onChange={e => {
            e.target.value = e.target.value.replace(/[^0-9]/g, "")
            setLength(e.target.value.length)
          }}
          onKeyDown={e => {
            if (e.key === "Enter") { e.preventDefault(); void send("submit-code") }
          }} />
        <Button type="button" variant="outline" disabled={!!busy || length !== required}
          onClick={() => void send("submit-code")}>{busy === "submit-code" ? "回传中…" : "回传验证码"}</Button>
      </div>
      <div className="flex flex-wrap gap-2">
        {event.can_resend && <Button type="button" variant="outline" disabled={!!busy || cooldown > 0}
          onClick={() => void send("resend-code")}>
          {cooldown ? cooldown + " 秒后可重发" : "重新获取验证码"}
        </Button>}
        {event.can_cancel && <Button type="button" variant="ghost" disabled={!!busy}
          onClick={() => void send("cancel")}>{busy === "cancel" ? "取消中…" : "取消本次验证"}</Button>}
      </div>
      {event.expires_at && <p className="text-xs text-muted-foreground">请求过期时间：{new Date(event.expires_at * 1000).toLocaleTimeString("zh-CN")}</p>}
      {notice && <p role="status" className="text-sm">{notice}</p>}
      <p className="text-xs text-muted-foreground">平台确认通过后，发布任务才能继续。{event.can_cancel && "取消验证将结束本次等待。"}</p>
    </>}
  </div>
}

export function TaskVerifications({ showEmpty = false, taskId }: { showEmpty?: boolean; taskId?: string }) {
  const { data: allEvents = [], isError, isPending, refetch } = usePublishVerifications()
  const events = taskId ? allEvents.filter(event => event.task_id === taskId) : allEvents
  if (!events.length && !showEmpty && (taskId || !isError)) return null
  return <section aria-label="发布任务身份验证" className="space-y-3 rounded-xl border border-zinc-600 p-4">
    <h2 className="font-semibold">{taskId ? "等待短信验证" : "发布任务等待验证（" + events.length + "）"}</h2>
    {showEmpty && <Button type="button" variant="outline" onClick={() => void refetch()}>刷新验证请求</Button>}
    {showEmpty && isPending && <p className="text-sm text-muted-foreground">正在加载验证请求…</p>}
    {showEmpty && !isPending && !isError && !events.length && <p className="text-sm text-muted-foreground">暂无等待回传的验证码。已过期或失败的任务请回到任务管理重试。</p>}
    {isError && <p role="alert" className="text-sm text-destructive">暂时无法读取验证请求，正在重试。</p>}
    {events.map(event => <VerificationItem key={event.id} event={event} />)}
  </section>
}
