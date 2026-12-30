'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import Image from 'next/image'
import { ArrowUpRight, Check, Clapperboard, FolderInput, LoaderCircle, Plus, RefreshCw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { api, call, channel, message, when, yuan, type Job, type Material, type Dashboard } from './api'
import { Composer } from './composer'
import { RuntimeCheck } from './runtime'
import { GameOpsAdPanel, GameOpsReceipts } from './ocean-panel'
import { bindImportedVideo } from '../publish/matrix/gameops-video'
import s from './studio.module.css'

const statuses={done:'已完成',queued:'等待生成',running:'执行中',waiting:'已排期',failed:'需处理'}
const action=['素材上传','项目创建','广告创建','报表查询']

function Delivery({job}:{job:Job}) {
  const report=job.ad
  return <div className={s.delivery}>
    <section>
      <h3>矩阵分发 <small>本地收件</small></h3>
      {job.config.targets.map((t,i)=>
        <div key={i} className={s.row}>
          <span><b>{channel[t.platform]}</b>　{t.account}</span>
          {job.posts[i]?.status==='local_received' && job.posts[i].sha256===job.media?.sha256 ?
            <em><Check size={14}/>已校验</em>:<small>待收件</small>}
        </div>)}
    </section>
    <section>
      <h3>巨量引擎 <small>{report?'模拟广告 · 暂停':'等待模拟'}</small></h3>
      <div className={s.row}><span>模拟日预算</span><b>{yuan(job.config.budgetFen)}</b></div>
      {report&&<>
        <div className={s.row}><span>模拟消耗</span><b>{yuan(report.spendFen)}</b></div>
        <div className={s.metrics}>{[['曝光',report.impressions],['点击',report.clicks],['转化',report.conversions]].map(([k,v])=>
          <div key={k}><small>模拟{k}</small><strong>{v.toLocaleString('zh-CN')}</strong></div>)}</div>
        <details><summary>查看 SDK 请求记录</summary>
          <p>模拟广告编号 {report.promotionId}</p>
          {report.requests.map((r,i)=><p key={r.path}>{action[i]} · 返回码 {r.code}<br/><code>{r.method} {r.path}</code></p>)}
        </details>
      </>}
    </section>
  </div>
}

function Result({job,refresh}:{job:Job;refresh:()=>Promise<void>}) {
  const [busy,setBusy]=useState(false)
  const [error,setError]=useState('')
  const [material,setMaterial]=useState<Material>()
  const url=api+'/runs/'+job.id+'/'
  async function run(kind:'import'|'retry'){
    setBusy(true);setError('')
    try{
      if(kind==='import'){
        setMaterial(undefined)
        const result=await call<Material>(kind,{id:job.id})
        bindImportedVideo(job,result)
        setMaterial(result)
      }else{await call(kind,{id:job.id});await refresh()}
    }catch(err){setError(message(err))}
    finally{setBusy(false)}
  }
  return <article className={s.panel}>
    <div className={s.heading}>
      <div><h2>{job.config.title}</h2>
        <p>{when(job.created)}　·　{job.config.source||'原创动画'}　·　{job.state==='waiting'?when(job.config.scheduled)+' 分发':job.stage}</p>
      </div>
      {job.state==='done' && <Button disabled={busy} onClick={()=>run('import')} variant="secondary"><FolderInput/>{busy?'入库中…':'导入 Prism 素材库'}</Button>}
      {job.state==='failed'&&<Button variant="outline" disabled={busy} onClick={()=>run('retry')}><RefreshCw/>重试</Button>}
    </div>
    {material&&<div className={s.notice} role="status">
      <div className="flex flex-wrap items-center gap-3">
        <span>{material.duplicate?'已在素材库，保留已有编辑':'导入成功'} · 视频 #{material.fileId}</span>
        <Link href="/materials/videos">查看视频素材 ↗</Link>
        <Button asChild size="sm"><Link prefetch={false} href={`/publish/matrix?material=${material.fileId}`}>用此视频进入矩阵发布<ArrowUpRight/></Link></Button>
      </div>
      <p className="mt-1 text-sm">只带入当前成片。请在矩阵发布页选择已授权账号，核对后手动提交。</p>
    </div>}
    {(error||job.error)&&<p className={s.error} role="alert">{error||job.error}</p>}
    <div className={s.body}>
      <div>
        {job.media ? <>
          <video className={s.video} src={url+'video.mp4'} controls playsInline preload="none" poster={url+'poster.jpg'} />
          <div className={s.links}>
            <a target="_blank" rel="noreferrer" href={url+'video.mp4'}>成片<ArrowUpRight/></a>
            <a target="_blank" rel="noreferrer" href={url+'story.json'}>分镜<ArrowUpRight/></a>
            {job.state==='done'&&<a target="_blank" rel="noreferrer" href={url+'result.json'}>回执<ArrowUpRight/></a>}
          </div>
        </> : <div className={s.video}>{job.state!=='failed' && <LoaderCircle className="animate-spin"/>}{job.stage}</div>}
      </div>
      <Delivery job={job}/>
    </div>
    {process.env.NEXT_PUBLIC_PRISM_LOCAL_STUDIO==='1'&&job.state==='done'&&job.media&&<GameOpsAdPanel job={job}/>}
  </article>
}

export default function GameOpsPage(){
  const [data,setData]=useState<Dashboard>()
  const [selected,select]=useState('')
  const [open,setOpen]=useState(false)
  const [error,setError]=useState('')
  const sequence=useRef(0)
  const refresh=useCallback(async()=>{
    const key=++sequence.current
    try{
      const next=await call<Dashboard>('state')
      if(!next.local||!Array.isArray(next.jobs)||!next.stories?.length)throw Error('本地服务未就绪')
      if(key===sequence.current){setData(next);setError('')}
    }catch(e){if(key===sequence.current)setError(message(e))}
  },[])
  const processing=data?.jobs.some(j=>j.state==='queued'||j.state==='running'||j.state==='waiting')
  useEffect(()=>{
    void refresh()
    const timer=setInterval(()=>{if(!document.hidden)void refresh()},processing?2000:12000)
    return ()=>clearInterval(timer)
  },[refresh,processing])
  const jobs=data?.jobs??[],job=jobs.find(j=>j.id===selected)??jobs[0]
  const stats=[['生成视频',jobs.filter(j=>j.media).length],['本地收件',jobs.reduce((n,j)=>n+j.posts.length,0)],
    ['模拟广告',jobs.filter(j=>j.ad).length],['本地联调支出',yuan(jobs.reduce((n,j)=>n+(j.ad?.actualSpendFen||0),0))]]
  return <div className={s.studio}>
    <div className={s.intro}>
      <div><h1>游戏投放</h1><p>本地生成与模拟分发 · 成片入库后可进入矩阵发布</p></div>
      <div className="flex flex-wrap gap-2">
        {process.env.NEXT_PUBLIC_PRISM_LOCAL_STUDIO==='1'&&<><GameOpsReceipts/><RuntimeCheck/></>}
        <Button aria-label="刷新" size="icon" variant="outline" onClick={()=>refresh()}><RefreshCw/></Button>
        <Button onClick={()=>setOpen(true)} disabled={!data||!!error}><Plus/>新建任务</Button>
      </div>
    </div>
    {error&&<p className={s.error} role="alert">{error}　请确认本机 GameOps 和 Prism 后端已启动。</p>}
    {data&&<>
      <div className={s.stats}>{stats.map(([name,n])=><div key={name}><small>{name}</small><strong>{n}</strong></div>)}</div>
      <div className={s.grid}>
        <aside className={s.queue}>
          <h3>任务队列 <small>最近 {jobs.length} 条</small></h3>
          <div className={s.jobs}>{jobs.map(j=>
            <button key={j.id} aria-pressed={job?.id===j.id} onClick={()=>select(j.id)}>
              {j.media?<Image width={45} height={80} alt="" unoptimized src={api+'/runs/'+j.id+'/poster.jpg'}/>:<Clapperboard size={32}/>}
              <span><b>{j.config.title}</b><small>{when(j.created)} · {j.config.targets.length} 个账号</small><em data-state={j.state}>{statuses[j.state]}</em></span>
            </button>)}</div>
        </aside>
        {job?<Result job={job} key={job.id} refresh={refresh}/>:<div className={s.panel}><p>点击「新建任务」，用本机录屏或原创动画制作第一条成片。</p></div>}
      </div>
    </>}
    {!error&&!data&&<div className="p-12"><LoaderCircle className="animate-spin"/></div>}
    {open&&data&&<Composer data={data} close={newJob=>{setOpen(false);if(newJob){select(newJob.id);void refresh()}}}/>}
  </div>
}
