"use client"

import { useState } from "react"
import Image from "next/image"
import { Film, Loader2 } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { cn } from "@/lib/utils"

type Frame = { index: number; seconds: number; url: string }
type Cover = { id: string; path: string; platform: string; orientation: string; width: number; height: number; source?: string }
type Props = {
  id: string
  aspect: "3:4" | "4:3"
  platform: string
  title: string
  primary: boolean
  onSaved: (path: string, library: { items: Cover[]; selected: Record<string, string> }) => void
}

export function MaterialLocalCover({ id, title, aspect, platform, primary, onSaved }: Props) {
  const [headline, setHeadline] = useState<string>()
  const [layout, setLayout] = useState("bottom")
  const [busy, setBusy] = useState(false)
  const [frames, setFrames] = useState<Frame[]>([])
  const [selected, setSelected] = useState(0)
  const [rendered, setRendered] = useState("")
  const [error, setError] = useState("")
  const text = headline ?? Array.from(title).slice(0, 32).join("")
  const options = { title: layout === "none" ? "" : text, aspect, layout, platform, primary }
  const current = JSON.stringify(options)
  const ready = frames.length > 0 && current === rendered

  async function generate(save: boolean) {
    setError("")
    setBusy(true)
    try {
      const response = await fetch(`/api/v1/files/${encodeURIComponent(id)}/covers/local`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(save ? { ...options, frame: selected } : options),
        signal: AbortSignal.timeout(38_000),
      })
      const result = await response.json()
      if (!response.ok) {
        setError(typeof result.detail === "string" ? result.detail : "无法处理此素材，请检查视频。")
      } else if (save) {
        onSaved(result.cover_image, result.data)
      } else {
        setFrames(result.frames)
        setSelected(0)
        setRendered(current)
      }
    } catch {
      setError("本机取帧服务未响应，请稍后重试。")
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="min-w-0 space-y-3 md:col-span-3" aria-label="视频取帧和本地排版">
      <p className="text-xs leading-relaxed text-muted-foreground">从视频中选取四个时刻，使用真实画面制作{aspect}封面。只在本机处理。</p>
      <div className="flex flex-wrap gap-1.5">
        {[["top", "标题在上"], ["bottom", "标题在下"], ["none", "纯画面"]].map(([key, label]) => (
          <Button key={key} size="sm" type="button" disabled={busy} aria-pressed={key === layout}
            variant={key === layout ? "default" : "secondary"} onClick={() => setLayout(key)}>{label}</Button>
        ))}
      </div>
      {layout !== "none" && <Input value={text} aria-label="封面标题" placeholder="封面标题，最多 32 字"
        maxLength={32} disabled={busy} onChange={event => setHeadline(event.target.value)} />}
      <Button type="button" className="w-full" variant="secondary" onClick={() => generate(false)} disabled={busy}>
        {busy ? <Loader2 className="size-4 animate-spin" /> : <Film className="size-4" />}
        {busy ? "正在处理…" : frames.length ? "重新取帧并排版" : "从视频生成四张候选"}
      </Button>
      {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
      {ready && (
        <>
          <div className="grid grid-cols-2 gap-2">
            {frames.map(frame => (
              <button type="button" key={frame.index} disabled={busy} aria-pressed={selected === frame.index}
                className={cn("relative overflow-hidden rounded-lg border-2", selected === frame.index ? "border-blue-400" : "border-transparent")}
                onClick={() => setSelected(frame.index)}>
                <Image unoptimized alt={`第 ${frame.seconds} 秒的画面`} src={frame.url} width={420} height={420} className="h-auto w-full" />
                <span className="absolute right-1 top-1 rounded bg-black/75 px-1.5 py-0.5 text-[11px] text-white">{frame.seconds.toFixed(1)} 秒</span>
              </button>
            ))}
          </div>
          <Button type="button" className="w-full" onClick={() => generate(true)} disabled={busy}>
            {primary ? "保存并设为主封面" : "保存到封面库并选用"}
          </Button>
        </>
      )}
    </section>
  )
}
