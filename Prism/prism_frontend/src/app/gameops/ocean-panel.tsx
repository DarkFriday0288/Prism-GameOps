'use client'

import {useRef, useState, type RefObject} from 'react'
import {BarChart3, CirclePause, LoaderCircle, Radio} from 'lucide-react'
import {Button} from '@/components/ui/button'
import {Input} from '@/components/ui/input'
import {Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogTrigger} from '@/components/ui/dialog'
import {api, when, yuan, type Job} from './api'

type Change = 'create'|'enable'|'disable'|'recover'
type Action = 'receipts'|'inspect'|'report'|Change
type Receipt = {id:string; stage:'created'|'creating'; promotionId:string; changed:number}
type Catalog = {rows:Receipt[]; page:number; hasMore:boolean}
type Item = {
  projectId:string; advertiserId:string; projectName:string; projectOperation:string; projectStatus?:string
  microType:string; budgetFen:number; stage:string; videoId:string; promotionId:string
  status?:string; operation?:string; videoMatches?:boolean; mediaMatches?:boolean; allowed:Change|'none'; ticket:string
}
type Metrics = { hasData:boolean; spendFen:number; clicks:number; impressions:number; conversions:number }
const labels = {create:'上传并创建暂停广告', enable:'启用广告', disable:'暂停广告', recover:'核对并恢复回执'}
const ids = /^[1-9][0-9]{0,18}$/
const inputClass='mt-1 h-9'
const muted='text-xs leading-relaxed text-muted-foreground'

export function GameOpsAdPanel({job}:{job:Job}) {
  const [open,setOpen]=useState(false)
  const lock=useRef(false)
  return <section className="mt-5 flex flex-wrap items-center justify-between gap-3 border-t pt-4">
    <div><div className="text-sm font-medium">巨量引擎 · 线上广告</div>
      <p>使用已有小游戏项目。创建时保持暂停，启用需另行确认。</p></div>
    <Dialog open={open} onOpenChange={value=>{if(!lock.current)setOpen(value)}}>
      <DialogTrigger asChild><Button variant="outline"><Radio/>广告管理</Button></DialogTrigger>
      {open&&<OceanDialog job={job} lock={lock}/>}
    </Dialog>
  </section>
}

export function GameOpsReceipts() {
  const [open,setOpen]=useState(false)
  const lock=useRef(false)
  return <Dialog open={open} onOpenChange={value=>{if(!lock.current)setOpen(value)}}>
    <DialogTrigger asChild><Button variant="outline"><Radio/>广告回执</Button></DialogTrigger>
    {open&&<OceanDialog lock={lock}/>}
  </Dialog>
}

function OceanDialog({job,lock}:{job?:Job;lock:RefObject<boolean>}) {
  const form=useRef<HTMLFormElement>(null)
  const [busy,setBusy]=useState<Action>()
  const [review,setReview]=useState<Item>()
  const [metrics,setMetrics]=useState<Metrics>()
  const [notice,setNotice]=useState('')
  const [failure,setFailure]=useState('')
  const [accept,setAccept]=useState(false)
  const [entry,setEntry]=useState('')
  const [catalog,setCatalog]=useState<Catalog>()
  const [receipt,setReceipt]=useState<Receipt>()
  const action=review?.allowed
  const cost=action==='enable'
  const creating=action==='create'
  const recovering=action==='recover'

  function invalidate(){
    setReview(undefined);setAccept(false);setEntry('');setMetrics(undefined);setNotice('');setFailure('')
  }
  function resetLookup(){
    invalidate();setCatalog(undefined);setReceipt(undefined)
  }
  async function send(kind:Action,page=1){
    if(!form.current||lock.current)return
    const fields=new FormData(form.current)
    const value=(key:string)=>String(fields.get(key)??'').trim()
    const secret=value('access')
    const advertiserId=value('advertiserId'),projectId=value('projectId'),name=job?value('name'):'历史广告回执'
    if(!ids.test(advertiserId)||!ids.test(projectId)||!name||!/^[!-~]{8,2048}$/.test(secret)){
      setFailure(job?'请检查两个数字编号、广告名称和访问令牌。':'请检查广告主、项目编号和访问令牌。');return
    }
    if(!job&&kind!=='receipts'&&(!receipt||kind==='create'))return
    const change=kind!=='inspect'&&kind!=='report'&&kind!=='receipts'
    if(change&&(!review||kind!==review.allowed||!accept))return
    if(cost&&change&&entry!==review?.promotionId)return
    if(recovering&&change&&!ids.test(entry))return
    const confirmation=kind==='enable'?'确认启用'+entry:kind==='disable'?'确认暂停'+review?.promotionId:
      kind==='create'?'确认创建暂停广告':''
    const payload=kind==='receipts'?{action:kind,advertiserId,projectId,page}:
      {action:kind,id:job?.id??receipt?.id,advertiserId,projectId,name,...(!job?{useReceipt:true}:{}),appId:value('appId'),
      awemeId:value('awemeId'),coverId:value('coverId'),...(change?{confirmation,
        recoveryId:recovering?entry:'',ticket:review?.ticket,budgetFen:review?.budgetFen}:{})}
    lock.current=true
    if(kind==='receipts')resetLookup()
    setBusy(kind);setFailure('');setNotice('');setMetrics(undefined)
    if(kind!=='report'){setReview(undefined);setAccept(false);setEntry('')}
    try{
      const res=await fetch(api+'/ocean',{method:'POST',cache:'no-store',redirect:'error',
        headers:{'Content-Type':'application/json','X-Prism-Action':'ocean-console','X-Prism-Ocean-Token':secret},
        body:JSON.stringify(payload),signal:AbortSignal.timeout(115000)})
      const result=await res.json().catch(()=>null)
      if(!res.ok||!result){
        setFailure(typeof result?.detail==='string'?result.detail:'请求失败，请先在投放平台核对结果。');return
      }
      if(result.advertiserId!==advertiserId||result.projectId!==projectId){
        setFailure('平台回执与项目不符，请核对广告主和项目。');return
      }
      if(kind==='receipts'){
        if(result.page!==page||!Array.isArray(result.rows)||typeof result.hasMore!=='boolean'){
          setFailure('未收到有效回执列表，请重新查询。');return
        }
        setCatalog(result)
      }else if(kind==='inspect'){
        if(!result.ticket||typeof result.budgetFen!=='number'){
          setFailure('未返回项目预算或核对凭证。');return
        }
        if(receipt&&(result.promotionId!==receipt.promotionId||result.allowed==='create')){
          setFailure('回执已变化，请重新查询广告回执。');return
        }
        setReview(result)
      }else if(kind==='report'){
        if(result.promotionId!==review?.promotionId||typeof result.hasData!=='boolean'){
          setFailure('报表与广告编号不符，请重新核对。');return
        }
        setMetrics(result)
      }else{
        const expected=kind==='enable'?'ENABLE':'DISABLE'
        if(!result.promotionId||(kind!=='recover'&&result.operation!==expected)||
          (kind==='recover'&&result.promotionId!==entry)||
          ((kind==='disable'||kind==='enable')&&result.promotionId!==review?.promotionId)){
          setFailure('未回读到预期状态，请到投放平台核对。');return
        }
        if(kind==='recover'&&receipt){
          setReceipt({...receipt,promotionId:result.promotionId,stage:'created'})
          setCatalog(undefined)
        }
        setNotice('广告 '+result.promotionId+' · '+(result.operation==='ENABLE'?'开关已启用，可能产生消耗':
          result.operation==='DISABLE'?'开关已暂停':'已恢复回执')+'。请重新核对项目以查询状态或报表。')
      }
    }catch{
      setFailure('连接超时或中断。请重新核对项目及平台记录，勿重复创建。')
    }finally{lock.current=false;setBusy(undefined)}
  }
  return <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-[620px]"
    onEscapeKeyDown={ev=>{if(lock.current)ev.preventDefault()}}
    onInteractOutside={ev=>{if(lock.current)ev.preventDefault()}}>
    <DialogHeader>
      <DialogTitle>{job?'巨量引擎广告管理':'巨量引擎广告回执'}</DialogTitle>
      <DialogDescription>操作真实广告账户。令牌仅在当前窗口中使用，关闭后需重新输入。核对项目只读取信息。</DialogDescription>
    </DialogHeader>
    {job?<div className="flex items-center gap-3 rounded-lg bg-muted p-3">
      <video className="h-20 w-12 rounded object-cover" muted playsInline preload="metadata" aria-label="待投放成片"
        src={api+'/runs/'+job.id+'/video.mp4'}/>
      <div className="min-w-0 break-all text-sm"><strong>{job.config.title}</strong>
        <div className={muted}>成片摘要 {job.media?.sha256.slice(0,12)} · 竖版视频</div>
        <div className={muted}>模拟预算不会写入线上项目。</div></div>
    </div>:<p className={muted}>请从巨量引擎投放平台获取广告主 ID 和项目 ID。验证读取权限后，可查看当前工作区保存的广告和待恢复回执，包括已移出任务队列的记录。</p>}
    <form ref={form} autoComplete="off" onChange={resetLookup} onSubmit={e=>{e.preventDefault();void send(job?'inspect':'receipts')}}>
      <fieldset disabled={!!busy} className="grid min-w-0 grid-cols-1 gap-3 text-sm sm:grid-cols-2">
        <label>广告主 ID<Input className={inputClass} name="advertiserId" inputMode="numeric" maxLength={19} required/></label>
        <label>已有项目 ID<Input className={inputClass} name="projectId" inputMode="numeric" maxLength={19} required/></label>
        {job&&<label>广告名称与标题<Input className={inputClass} name="name" defaultValue={job.config.title} maxLength={60} required/></label>}
        <label className={job?'':'col-span-full'}>访问令牌<Input className={inputClass} name="access" type="password" autoComplete="new-password" maxLength={2048} required/></label>
        {job&&<details className="col-span-full"><summary className="cursor-pointer text-sm">选填小游戏、抖音号与视频封面</summary>
          <div className="mt-2 grid gap-2 sm:grid-cols-3">
            <label>小游戏 App ID<Input className={inputClass} name="appId" maxLength={80}/></label>
            <label>抖音号 ID<Input className={inputClass} name="awemeId" maxLength={80}/></label>
            <label>视频封面 ID<Input className={inputClass} name="coverId" maxLength={180}/></label>
          </div>
        </details>}
        <Button type="submit" className="col-span-full" variant="outline">{(busy==='inspect'||busy==='receipts')&&<LoaderCircle className="animate-spin"/>}{job?'核对项目与广告状态':'查询广告回执'}</Button>
      </fieldset>
    </form>
    {busy&&<p role="status" className={muted}>正在等待平台回执，请勿关闭窗口或重复操作。</p>}
    {failure&&<p role="alert" className="text-sm text-destructive">{failure}</p>}
    {notice&&<p role="status" className="break-all text-sm">{notice}</p>}
    {catalog&&!receipt&&<section className="min-w-0 space-y-2 text-sm" aria-label="本机广告回执">
      {!catalog.rows.length&&<p role="status" className={muted}>当前工作区未找到该项目的广告回执。</p>}
      {catalog.rows.map(row=><button type="button" key={row.id} disabled={!!busy}
        onClick={()=>{invalidate();setReceipt(row)}}
        className="block w-full rounded-lg border p-3 text-left hover:bg-muted">
        <strong className="break-all">{row.promotionId?'广告 '+row.promotionId:'待恢复 · 创建结果未确认'}</strong>
        <div className={muted+' break-all'}>任务 {row.id} · {when(row.changed*1000)}</div>
      </button>)}
      {(catalog.page>1||catalog.hasMore)&&<div className="flex items-center justify-between gap-2">
        <Button variant="outline" size="sm" disabled={!!busy||catalog.page<=1} onClick={()=>void send('receipts',catalog.page-1)}>上一页</Button>
        <span className={muted}>第 {catalog.page} 页</span>
        <Button variant="outline" size="sm" disabled={!!busy||!catalog.hasMore} onClick={()=>void send('receipts',catalog.page+1)}>下一页</Button>
      </div>}
    </section>}
    {receipt&&<section className="min-w-0 rounded-lg border p-3 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <strong className="break-all">{receipt.promotionId?'广告 '+receipt.promotionId:'待恢复回执'}</strong>
        {catalog&&<Button variant="ghost" size="sm" disabled={!!busy} onClick={()=>{invalidate();setReceipt(undefined)}}>返回列表</Button>}
      </div>
      <div className={muted+' break-all'}>任务 {receipt.id}</div>
      <Button className="mt-2 w-full" variant="outline" disabled={!!busy} onClick={()=>void send('inspect')}>核对项目与广告状态</Button>
    </section>}
    {review&&<section className="space-y-3 rounded-lg border p-4 text-sm">
      <div className="flex flex-wrap justify-between gap-2">
        <strong className="break-all">{review.projectName||review.projectId}</strong>
        <span>项目日预算 {review.budgetFen>0?yuan(review.budgetFen):'无法核对'}</span>
      </div>
      <div className={muted}>项目 {review.projectId} · {review.microType} · 开关{review.projectOperation==='ENABLE'?'已启用':'未启用'}</div>
      {review.projectStatus&&<div className={muted}>项目状态 {review.projectStatus}</div>}
      {review.promotionId&&<>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="break-all">广告 {review.promotionId} · {review.operation} · {review.status}</span>
          <Button size="sm" variant="outline" disabled={!!busy} onClick={()=>void send('report')}><BarChart3/>今日报表</Button>
        </div>
        {metrics&&(metrics.hasData?<div role="status" className="grid grid-cols-2 gap-2 rounded bg-muted p-3">
          <span>消耗 {yuan(metrics.spendFen)}</span><span>展现 {metrics.impressions}</span>
          <span>点击 {metrics.clicks}</span><span>转化 {metrics.conversions}</span>
        </div>:<p role="status">今天暂无报表数据。</p>)}
      </>}
      {review.videoMatches===false&&<p role="alert">线上素材已变动或无法核实，不能从此处启用。</p>}
      {review.mediaMatches===false&&<p role="alert">本地成片缺失或已变动，不能启用。已启用的广告仍可暂停，也可查询今日报表。</p>}
      {action==='none'&&<p>当前项目、素材或广告状态不支持启用，请到巨量引擎核对。</p>}
      {action&&action!=='none'&&<>
        {review.stage==='uploading'&&<p role="alert">上次上传结果未确认，重试可能产生重复素材。请先核对平台素材库。</p>}
        {review.stage==='uploaded'&&<p>将复用已上传的视频。</p>}
        {(cost||recovering)&&<label className="block">{cost?'输入完整广告编号确认启用':'上次创建结果未确认，请输入平台上的广告编号以核对素材'}
          <Input className={inputClass} value={entry} onChange={e=>setEntry(e.target.value.trim())} inputMode="numeric" maxLength={19}/>
        </label>}
        <label className="flex items-start gap-2 leading-6">
          <input type="checkbox" checked={accept} onChange={e=>setAccept(e.target.checked)} className="mt-1.5" />
          {creating?'确认有权使用成片，同意将视频和广告参数发送至巨量引擎，创建暂停广告。':
            cost?'确认启用此广告，可能产生真实费用。沿用项目预算与出价设置，项目日预算由项目内所有广告共用。':
            recovering?'确认仅核对已有广告并恢复本机回执。':'确认暂停此条广告，项目内其他广告不变。'}
        </label>
        <Button type="button" className="w-full" variant={cost?'destructive':'default'}
          disabled={!!busy||!accept||(cost&&entry!==review.promotionId)||(recovering&&!ids.test(entry))}
          onClick={()=>void send(action)}>
          {action==='disable'&&<CirclePause/>}{labels[action]}
        </Button>
      </>}
    </section>}
  </DialogContent>
}
