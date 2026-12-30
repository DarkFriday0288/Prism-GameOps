"use client"

import { useState } from "react"
import Link from "next/link"
import { usePathname } from "next/navigation"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { TaskVerifications, usePublishVerifications } from "./task-verifications"

export function PublishOtpDialog() {
  const onTasks = usePathname().startsWith("/tasks")
  const { data: events = [] } = usePublishVerifications(true)
  const [dismissed, setDismissed] = useState<string[]>([])
  const [selected, setSelected] = useState<string[]>([])
  const ids = events.map(event => event.id)
  const open = ids.some(id => selected.includes(id) || (!onTasks && !dismissed.includes(id)))
  const dismiss = () => { setDismissed(ids); setSelected([]) }
  if (!ids.length) return null

  return <>
    {!open && <div className="fixed bottom-5 right-5 z-50 flex gap-2 rounded-lg border bg-background p-2">
      <Button type="button" onClick={() => setSelected(ids)}>待验证任务（{ids.length}）</Button>
      {!onTasks && <Button variant="outline" asChild><Link href="/tasks">任务管理</Link></Button>}
    </div>}
    <Dialog open={open} onOpenChange={value => { if (value) setSelected(ids); else dismiss() }}>
      <DialogContent className="max-h-[85vh] max-w-2xl overflow-y-auto border-border/70">
        <DialogHeader>
          <DialogTitle>发布身份验证 · {ids.length} 个待处理</DialogTitle>
          <p className="text-sm text-muted-foreground">每条验证只对应一个发布请求。收起窗口后仍可在任务管理中处理，超过验证时限需重试。</p>
          {!onTasks && <Link href="/tasks" className="text-sm underline" onClick={dismiss}>打开任务管理</Link>}
        </DialogHeader>
        <TaskVerifications showEmpty />
        <DialogFooter><Button type="button" variant="ghost" onClick={dismiss}>收起，稍后处理</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  </>
}
