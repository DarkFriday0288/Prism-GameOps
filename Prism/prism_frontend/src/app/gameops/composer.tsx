'use client'

import { useEffect, useRef, useState, type FormEvent } from 'react'
import { LoaderCircle, Plus, Sparkles, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from '@/components/ui/dialog'
import { call, channel, message, type Job, type Dashboard, type Target, type Platform } from './api'
import styles from './studio.module.css'

const defaults = ['这一局，你会怎么选？','关键就在这一步','看看最后的结果','换你来试试']
const platforms=Object.keys(channel) as Platform[]
type Copy={title:string; lines:string[]}
const prompt='请为 15 秒游戏短视频改写简体中文标题和四句字幕。保留主题与实际画面，短句口语化，避免夸张承诺、虚构福利或奖励。依次写出开场悬念、玩法选择、结果和互动提问。仅输出 JSON 对象，title 最多 20 字，lines 必须是恰好四个字符串，每句 6 到 14 字。'
function CopyFields({initial,locked,pending,setPending}:{initial:Copy;locked:boolean;pending:boolean;setPending:(value:boolean)=>void}) {
  const [copy,setCopy]=useState(initial)
  const [previous,setPrevious]=useState<Copy>()
  const [alert,setAlert]=useState('')
  const signal=useRef<AbortController|null>(null)
  useEffect(()=>()=>signal.current?.abort(),[])
  async function rewrite(){
    if(locked||pending)return
    setPending(true)
    setAlert('')
    const controller=new AbortController()
    signal.current=controller
    try{
      const reply=await fetch('/api/v1/ai/chat',{
        method:'POST',headers:{'Content-Type':'application/json'},
        signal:AbortSignal.any([controller.signal,AbortSignal.timeout(80000)]),
        body:JSON.stringify({local_only:true,structured_output:true,stream:false,
          messages:[{role:'user',content:prompt+'\n原稿 '+JSON.stringify(copy)}]})
      })
      if(!reply.ok)throw Error()
      const draft=JSON.parse((await reply.json()).content)
      const valid=(value:unknown,limit:number)=>typeof value==='string'&&value.trim().length>0&&value.length<=limit&&!/[\r\n]/.test(value)
      if(!valid(draft.title,30)||!Array.isArray(draft.lines)||draft.lines.length!==4||
          !draft.lines.every((line:unknown)=>valid(line,22))){
        setAlert('生成的文字不符合视频长度要求，原稿已保留。请再试一次。')
        return
      }
      if(!controller.signal.aborted){
        setPrevious(copy)
        setCopy({title:draft.title.trim(),lines:draft.lines.map((line:string)=>line.trim())})
      }
    }catch{
      if(!controller.signal.aborted)setAlert('未获取到本机模型回复。原稿已保留，可以继续编辑或重试。')
    }finally{
      if(signal.current===controller){setPending(false);signal.current=null}
    }
  }
  return <div className={styles.copy}>
    <div className="flex flex-wrap items-center justify-between gap-1">
      <span className="font-medium">标题与字幕</span>
      <div className="flex items-center">
        {previous&&!pending&&<Button type="button" variant="ghost" size="sm" disabled={locked}
          onClick={()=>{setCopy(previous);setPrevious(undefined);setAlert('')}}>还原上版</Button>}
        <Button type="button" variant="outline" size="sm" disabled={locked}
          onClick={()=>pending?signal.current?.abort():void rewrite()}>
          {pending?<><LoaderCircle className="animate-spin"/>取消改写</>:<><Sparkles/>本机 AI 改写</>}
        </Button>
      </div>
    </div>
    {alert&&<p role="alert">{alert}</p>}
    <label>作品标题<input name="title" required maxLength={30} value={copy.title}
      readOnly={pending||locked} onChange={e=>setCopy({...copy,title:e.target.value})}/></label>
    {copy.lines.map((line,i)=><label key={i} className={styles.caption}>
      <span>{['0 – 3 秒','3 – 8 秒','8 – 13 秒','13 – 15 秒'][i]}</span>
      <input name="copy" required maxLength={22} value={line} readOnly={pending||locked}
        onChange={e=>setCopy({...copy,lines:copy.lines.map((v,j)=>j===i?e.target.value:v)})}/>
    </label>)}
  </div>
}
export function Composer({data, close}:{data:Dashboard;close:(job?:Job)=>void}) {
  const [source,setSource] = useState('')
  const [variant,setVariant] = useState(data.jobs.length%data.stories.length)
  const [targets,setTargets] = useState<Target[]>(platforms.map(platform=>({platform,account:'测试账号 01'})))
  const [error,setError]=useState('')
  const [busy,setBusy]=useState(false)
  const [pending,setPending]=useState(false)
  const story=data.stories[variant]
  const patch=(index:number,value:Partial<Target>)=>setTargets(list=>list.map((target,i)=>i===index?{...target,...value}:target))
  async function submit(e:FormEvent<HTMLFormElement>){
    e.preventDefault()
    const form=new FormData(e.currentTarget)
    if(busy||pending)return
    setError('')
    setBusy(true)
    try{
      const scheduled=form.get('time') ? new Date(String(form.get('time'))).getTime() : 0
      if(scheduled && scheduled<=Date.now())throw Error('请选择未来的分发时间，或留空立即执行')
      if(!targets.length||targets.some(t=>!t.account.trim()))throw Error('请填写本地账号名称')
      if(new Set(targets.map(t=>t.platform+'|'+t.account.trim())).size!==targets.length)throw Error('请勿重复选择同一账号')
      const title=String(form.get('title')).trim(),lines=form.getAll('copy').map(x=>String(x).trim())
      if(!title || lines.some(x=>!x))throw Error('标题与字幕不能为空')
      const job=await call<Job>('jobs',{source,variant,title,lines,targets,scheduled,budgetFen:Math.round(Number(form.get('budget'))*100)})
      close(job)
    }catch(err){setError(message(err));setBusy(false)}
  }
  return <Dialog open onOpenChange={open=>{if(!open&&!busy)close()}}>
    <DialogContent className="max-h-[92dvh] overflow-y-auto sm:max-w-[600px]">
      <DialogHeader>
        <DialogTitle>新建游戏素材</DialogTitle>
        <DialogDescription>生成 15 秒竖屏视频。账号分发与广告投放均在本机模拟。</DialogDescription>
      </DialogHeader>
      <form className={styles.form} onSubmit={submit}>
        <div className={styles.pair}>
          <label>素材来源<select disabled={busy||pending} value={source} onChange={e=>setSource(e.target.value)}>
            <option value="">原创航海动画</option>
            {data.sources.map(n=><option key={n}>{n}</option>)}
          </select></label>
          <label>视觉主题<select disabled={busy||pending} value={variant} onChange={e=>setVariant(Number(e.target.value))}>
            {data.stories.map((s,i)=><option key={s.name} value={i}>{s.name}</option>)}
          </select></label>
        </div>
        <p>自有录屏请放在 GameOps\inbox，重新打开窗口后选择。保留前 15 秒画面，原声替换为合成音乐。</p>
        <CopyFields key={source+'-'+variant} locked={busy} pending={pending} setPending={setPending} initial={{
          title:source?source.replace(/\.[^.]+$/,'').slice(0,30):'逐浪小队 · '+story.name,
          lines:source?defaults:story.copy,
        }}/>
        <div className={styles.row}><b>本地测试账号</b>
          <Button type="button" size="sm" variant="ghost" disabled={targets.length>=12} onClick={()=>setTargets([...targets,{platform:'dy',account:''}])}><Plus/>添加账号</Button></div>
        {targets.map((t,i)=><div key={i} className={styles.target}>
          <select aria-label="平台" value={t.platform} onChange={e=>patch(i,{platform:e.target.value as Platform})}>
            {platforms.map(code=><option key={code} value={code}>{channel[code]}</option>)}
          </select>
          <input aria-label="账号名称" placeholder="仅填写测试昵称" value={t.account} onChange={e=>patch(i,{account:e.target.value})} required maxLength={30}/>
          <Button type="button" aria-label="移除" disabled={targets.length===1} size="icon" variant="ghost" onClick={()=>setTargets(targets.filter((_,n)=>i!==n))}><X/></Button>
        </div>)}
        <div className={styles.pair}>
          <label>模拟日预算（元）<input name="budget" required type="number" min="0.01" max="1000000" step=".01" defaultValue="100"/></label>
          <label>定时分发（选填）<input name="time" type="datetime-local"/></label>
        </div>
        {error&&<p role="alert">{error}</p>}
        <Button type="submit" disabled={busy||pending} size="lg">{busy?'提交中…':'生成并启动本地联调'}</Button>
      </form>
    </DialogContent>
  </Dialog>
}
