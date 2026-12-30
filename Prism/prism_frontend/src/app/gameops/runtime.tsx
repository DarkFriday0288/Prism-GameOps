'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { Activity, RefreshCw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogTrigger } from '@/components/ui/dialog'
import { api } from './api'

const services = [
  ['render','素材与投放工作台','/gameops'],
  ['queue','发布任务队列','/tasks/publish'],
  ['login','扫码登录','/account'],
  ['gateway','代理网关','/persona-proxy'],
  ['persona','Persona 服务','/persona'],
  ['persona_ui','Persona 面板','/persona'],
  ['hermes','Hermes 聊天面板','/ai-agent'],
  ['model','本机文字模型','/ai-agent/settings'],
] as const

export function RuntimeCheck() {
  const [open,setOpen] = useState(false)
  const [version,refresh] = useState(0)
  const [results,setResults] = useState<Record<string,boolean>|null>(null)
  useEffect(()=>{
    if(!open)return
    const controller = new AbortController()
    void fetch(api+'/runtime',{cache:'no-store',signal:AbortSignal.any([controller.signal,AbortSignal.timeout(8500)])})
      .then(r=>r.ok?r.json():null)
      .then(data=>{if(!controller.signal.aborted)setResults(data?.services??{})})
      .catch(()=>{if(!controller.signal.aborted)setResults({})})
    return ()=>controller.abort()
  },[open,version])
  const count = services.filter(([key])=>results?.[key]).length
  return <Dialog open={open} onOpenChange={value=>{setResults(null);setOpen(value)}}>
    <DialogTrigger asChild>
      <Button variant="outline" size="icon" aria-label="检查本机服务" title="检查本机服务"><Activity/></Button>
    </DialogTrigger>
    <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-md">
      <DialogHeader>
        <DialogTitle>本机服务检查</DialogTitle>
        <DialogDescription>检查应用能否连接各个服务。不会登录账号、导入订阅、发布作品或产生广告费用。</DialogDescription>
      </DialogHeader>
      <ul className="divide-y text-sm">
        {services.map(([id,name,href])=><li key={id} className="flex items-center justify-between gap-2 py-2">
          <Link href={href} className="underline-offset-4 hover:underline" onClick={()=>setOpen(false)}>{name}</Link>
          <span className={!results?'text-muted-foreground':results[id]?'text-emerald-500':'text-amber-500'}>
            {!results?'检查中…':results[id]?'已连接':'未连接'}
          </span>
        </li>)}
      </ul>
      <div role="status" className="text-sm">
        {!results?'正在检查本机服务…':!Object.keys(results).length?'无法连接 Prism 后端。':count+' / '+services.length+' 个服务已连接'}
        {results&&count<services.length&&<p className="mt-1 text-muted-foreground">请重新运行项目目录下的 prism.cmd，然后再次检查。</p>}
      </div>
      <Button variant="outline" disabled={!results} onClick={()=>{setResults(null);refresh(v=>v+1)}}>
        <RefreshCw className={!results?'animate-spin':''}/>重新检查
      </Button>
    </DialogContent>
  </Dialog>
}
