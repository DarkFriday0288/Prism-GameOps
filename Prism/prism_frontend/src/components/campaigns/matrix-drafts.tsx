"use client"

import { useState } from "react"
import Link from "next/link"
import { useQuery } from "@tanstack/react-query"
import { PLATFORMS } from "@/app/publish/components/PlatformSelector"
import { Button } from "@/components/ui/button"
import { listDrafts, loadDraft, canOpenTogether } from "@/lib/matrix-drafts"

const platformName = (key: string) => PLATFORMS.find(item => item.key === key)?.name || key

function DraftDetails({ id }: { id: number }) {
  const { data, isPending, error, refetch } = useQuery({
    queryKey: ["matrix-drafts", id], queryFn: () => loadDraft(String(id)), retry: false,
  })
  if (isPending) return <p>正在读取任务包…</p>
  if (error || !data) return <Button variant="outline" onClick={() => refetch()}>{error?.message || "读取失败"} · 重试</Button>
  return <div className="space-y-3 rounded-xl bg-muted/30 p-3">
    {data.remark && <p className="break-words text-muted-foreground">{data.remark}</p>}
    {data.packages.map(pkg => (
      <div key={pkg.package_id} className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <p className="break-all">{pkg.name} · {platformName(pkg.platform)}</p>
          <p className="text-muted-foreground">
            {pkg.account_ids_scope.length} 个账号 · {pkg.material_ids_scope.length} 条素材
            {pkg.time_strategy.editor?.scheduled && ` · ${pkg.time_strategy.date} ${pkg.time_strategy.time_points?.join("、")}`}
          </p>
          {pkg.time_strategy.note && <p className="break-words">{pkg.time_strategy.note}</p>}
        </div>
        {pkg.status === "draft" && <Button asChild size="sm" variant="outline">
          <Link href={`/publish/matrix?draft=${id}&package=${pkg.package_id}`}>编辑此任务包</Link>
        </Button>}
      </div>
    ))}
    <div className="flex flex-wrap items-center gap-2">
      {canOpenTogether(data.packages) && <Button asChild size="sm">
        <Link href={`/publish/matrix?draft=${id}`}>载入矩阵编辑器</Link>
      </Button>}
      <Button asChild variant="outline" size="sm"><Link href={`/campaigns/${id}/new`}>新增任务包</Link></Button>
      {!data.packages.length && <span>暂无任务包，添加后可载入编辑器。</span>}
      {!!data.packages.length && !canOpenTogether(data.packages) && <span>各任务包的范围或设置不同，请分别载入。</span>}
    </div>
  </div>
}

export function MatrixDrafts({ search }: { search: string }) {
  const [opened, setOpened] = useState<number>()
  const { data, isPending, error, refetch, isFetching } = useQuery({
    queryKey: ["matrix-drafts"], queryFn: listDrafts, retry: false, refetchOnMount: "always",
  })
  const items = data?.filter(plan => plan.name.toLowerCase().includes(search.trim().toLowerCase()))
  return <section id="matrix-drafts" className="space-y-3 rounded-2xl border p-4 text-sm">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div>
        <h2 className="text-base font-semibold">矩阵草稿</h2>
        <p className="text-muted-foreground">保存在当前工作区。仅在矩阵编辑器中手动提交后才进入发布流程。</p>
      </div>
      <Button size="sm" variant="outline" asChild><Link href="/publish/matrix">新建草稿</Link></Button>
    </div>
    {isPending ? <p>读取草稿中…</p> : error ? (
      <Button variant="outline" disabled={isFetching} onClick={() => refetch()}>{error.message} · 重试</Button>
    ) : !items?.length ? <p className="text-muted-foreground">{search ? "没有匹配的草稿" : "暂无矩阵草稿"}</p> :
      <div className="max-h-96 space-y-2 overflow-y-auto">
        {items.map(plan => <div key={plan.plan_id} className="border-t pt-2">
          <button className="flex w-full flex-wrap justify-between gap-2 py-2 text-left" aria-expanded={opened === plan.plan_id}
            onClick={() => setOpened(opened === plan.plan_id ? undefined : plan.plan_id)}>
            <span className="break-all">#{plan.plan_id} · {plan.name}</span>
            <span className="text-muted-foreground">{plan.platforms.map(platformName).join("、")} · {plan.package_count} 个任务包 · {opened === plan.plan_id ? "收起" : "查看详情"}</span>
          </button>
          {opened === plan.plan_id && <DraftDetails id={plan.plan_id} />}
        </div>)}
      </div>}
  </section>
}
