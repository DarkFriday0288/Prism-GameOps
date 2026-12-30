"use client"

import { useState } from "react"
import { AudioLines, Check, Copy, Loader2 } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Textarea } from "@/components/ui/textarea"

export function MaterialTranscript({ fileId }: { fileId: string }) {
  const [busy, setBusy] = useState(false)
  const [text, setText] = useState("")
  const [error, setError] = useState("")
  const [copied, setCopied] = useState(false)

  async function transcribe() {
    setBusy(true)
    setError("")
    const signal = AbortSignal.timeout(115_000)
    try {
      const response = await fetch("/api/v1/files/transcribe-audio", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ file_id: Number(fileId), language: "auto", model: "Qwen3-ASR-1.7B" }),
        signal,
      })
      const payload = await response.json().catch(() => null)
      if (!response.ok || typeof payload?.transcript !== "string" || !payload.transcript.trim()) {
        setError(typeof payload?.detail === "string" ? payload.detail : "转录失败，请检查本机服务后重试。")
        return
      }
      setText(payload.transcript)
    } catch {
      setError(signal.aborted ? "等待识别超时，请缩短视频后重试。" : "无法连接本机转录服务，请稍后重试。")
    } finally {
      setBusy(false)
    }
  }

  async function copy() {
    try {
      await navigator.clipboard.writeText(text)
      setCopied(true)
      setError("")
    } catch {
      setError("无法自动复制，请选中下方文字手动复制。")
    }
  }

  return (
    <section className="space-y-3 border-t border-border p-4" aria-label="本地语音转文字">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div aria-live="polite">
          <h3 className="flex items-center gap-2 text-sm font-medium">
            <AudioLines className="size-4" /> 本地语音转文字
          </h3>
          <p className="mt-1 text-xs text-muted-foreground">
            {busy ? "正在加载模型并识别人声，请保持预览窗口打开。" : text
              ? "关闭预览前请复制文字。素材描述保持不变。"
              : "Qwen3-ASR 自动识别语言，支持 10 分钟以内的音轨。音视频留在本机。"}
          </p>
        </div>
        {text ? (
          <Button size="sm" variant="secondary" onClick={copy}>
            {copied ? <Check className="size-4" /> : <Copy className="size-4" />}
            {copied ? "已复制" : "复制文字"}
          </Button>
        ) : (
          <Button size="sm" onClick={transcribe} disabled={busy}>
            {busy && <Loader2 className="size-4 animate-spin" />}
            {busy ? "识别中" : error ? "重试转录" : "开始转录"}
          </Button>
        )}
      </div>
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      {text && <Textarea aria-label="转录结果" readOnly value={text} rows={4} className="max-h-48 resize-y" />}
    </section>
  )
}
