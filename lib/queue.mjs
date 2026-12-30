import {DatabaseSync} from 'node:sqlite'
import {randomUUID,createHash} from 'node:crypto'
import {basename,join,resolve} from 'node:path'
import fs from 'node:fs'
import {here,inputs,data,inbox,save} from './paths.mjs'
import {render} from './render.mjs'
import {publish} from './matrix.mjs'

export const channels={dy:'抖音',ks:'快手',sph:'视频号'}
function clean(x,limit) {
 if(typeof x!=='string'||!x.trim()||Array.from(x.trim()).length>limit||/[\x00-\x1f]/.test(x))throw Error('文案或账号名为空、过长或含有控制字符')
 return x.trim()
}
export function validate(x){
 if(!x||typeof x!=='object'||('mode' in x && x.mode!=='local'))throw Error('本机只开放离线任务')
 const title=clean(x.title,30)
 const variant=x.variant??0
 if(![0,1,2].includes(variant))throw Error('未知模板')
 const source=x.source??''
 if(source!==''&&!inputs().includes(source))throw Error('找不到工作目录内的录屏')
 const lines=x.lines??null
 if(lines!==null&&(!Array.isArray(lines)||lines.length!==4))throw Error('请填写四句字幕')
 if(!Array.isArray(x.targets)||x.targets.length<1||x.targets.length>12)throw Error('请选择 1 到 12 个测试账号')
 const targets=x.targets.map(({platform,account})=>{
   if(typeof platform!=='string'||!Object.hasOwn(channels,platform))throw Error('不支持该平台')
   return {platform,account:clean(account,30)}
 })
 if(new Set(targets.map(t=>t.platform+'|'+t.account)).size!==targets.length)throw Error('存在重复的账号')
 const budgetFen=x.budgetFen
 if(!Number.isSafeInteger(budgetFen)||budgetFen<1||budgetFen>100000000)throw Error('模拟日预算需大于 0 且不超过 100 万元')
 const scheduled=x.scheduled??0
 if(!Number.isSafeInteger(scheduled)||scheduled<0||scheduled>8640000000000000)throw Error('无效的排期时间')
 return {title,variant,source,lines:lines?.map(l=>clean(l,22))??null,targets,budgetFen,scheduled}
}

export function demo(variant=0){
 return {title:['逐浪小队 · 海上补给','逐浪小队 · 暮色领航','逐浪小队 · 珊瑚航线'][variant],
  variant,budgetFen:10000,targets:Object.keys(channels).map(platform=>({platform,account:'试航组 '+(variant+1)}))}
}

const missingSource='找不到原录屏，请将原文件放回收件箱后再重试'
const delivered='已有收件、广告或完成记录，不能重建成片，请恢复原成片或新建任务'
const inspect=file=>fs.lstatSync(file,{throwIfNoEntry:false})
function mediaDigest(file){
 const stat=inspect(file)
 if(!stat)return null
 if(!stat.isFile())throw Error('成片路径异常，请先核对任务目录')
 return createHash('sha256').update(fs.readFileSync(file)).digest('hex')
}

function checkRender(job,dir){
 if(job.mode!=='local'||(inspect(dir)&&!inspect(dir).isDirectory()))throw Error('成片路径异常，请先核对任务目录')
 // A process can exit after writing a delivery but before saving it in SQLite.
 // Treat even an unfinished send, live attempt or completed result as evidence.
 if(job.posts?.length||job.ad||job.history.some(h=>h.state==='done')||
    ['matrix','ocean','result.json','result.json.part'].some(name=>inspect(join(dir,name))))throw Error(delivered)
 const source=job.config.source
 if(source&&(basename(source)!==source||!inspect(join(inbox,source))?.isFile()))throw Error(missingSource)
}

async function sourceDigest(source){
 const hash=createHash('sha256')
 try{
  for await(const chunk of fs.createReadStream(join(inbox,source)))hash.update(chunk)
 }catch{throw Error(missingSource)}
 return hash.digest('hex')
}

export class Queue{
 constructor(directory=data){
  if(!resolve(directory).startsWith(here('data')+'\\'))throw Error('工作目录越界')
  this.directory=directory
  fs.mkdirSync(directory,{recursive:true})
  const db=this.db=new DatabaseSync(join(directory,'jobs.sqlite'))
  db.exec('PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA temp_store=MEMORY; CREATE TABLE IF NOT EXISTS jobs (id TEXT PRIMARY KEY, created INTEGER, state TEXT, due INTEGER, lease INTEGER DEFAULT 0, body TEXT);')
 }
 list(){return this.db.prepare('SELECT body FROM jobs ORDER BY created DESC,rowid DESC LIMIT 100').all().map(r=>JSON.parse(r.body))}
 get(id){const row=this.db.prepare('SELECT body FROM jobs WHERE id=?').get(id);return row?JSON.parse(row.body):null}
 add(cfg){
  const config=validate(cfg),id=randomUUID(),created=Date.now()
  const job={id,created,config,state:'queued',stage:'等待生成',mode:'local',posts:[],history:[]}
  this.db.prepare('INSERT INTO jobs (id,created,state,due,body) VALUES (?,?,?,?,?)').run(id,created,'queued',0,JSON.stringify(job))
  return job
 }
 change(job,state,stage){
  const now=Date.now()
  job.state=state;job.stage=stage;job.updated=now
  job.history.push({at:now,state,stage})
  const due=state==='waiting'?job.config.scheduled:0
  this.db.prepare('UPDATE jobs SET state=?, due=?, lease=?, body=? WHERE id=?').run(state,due,now+900000,JSON.stringify(job),job.id)
 }
 retry(id){
  this.db.exec('BEGIN IMMEDIATE')
  try{
   const job=this.get(id)
   if(job?.state!=='failed')throw Error('仅失败任务可以重试')
   const dir=join(this.directory,id)
   if(!job.media||!job.media.sha256||mediaDigest(join(dir,'video.mp4'))!==job.media.sha256){
    checkRender(job,dir)
    delete job.media
    job.rebuild=true
   }
   delete job.error
   this.change(job,'queued',job.rebuild?'等待按原配置重建成片':'重试排队中')
   this.db.exec('COMMIT')
   return job
  }catch(error){this.db.exec('ROLLBACK');throw error}
 }
 async next(){
  if(this.busy)return
  const now=Date.now()
  const row=this.db.prepare("UPDATE jobs SET state='running',lease=? WHERE id=(SELECT id FROM jobs WHERE ((state='queued' OR state='waiting') AND due<=?) OR (state='running' AND lease<?) ORDER BY created,rowid LIMIT 1) RETURNING body").get(now+900000,now,now)
  if(!row)return
  const job=JSON.parse(row.body)
  this.busy=true
  const track=msg=>this.change(job,'running',msg)
  const {id,config}=job
  const dir=join(this.directory,id),file=join(dir,'video.mp4')
  try{
   if(!job.media){
    checkRender(job,dir)
    const sourceHash=config.source?await sourceDigest(config.source):null
    if(job.sourceSha256&&sourceHash!==job.sourceSha256)throw Error('原录屏内容已变化，请恢复原录屏或新建任务')
    checkRender(job,dir)
    if(job.rebuild&&inspect(dir)){
     // Keep the previous output intact. ffmpeg may overwrite files in its output folder.
     fs.renameSync(dir,dir+'.previous-'+randomUUID())
    }
    track(job.rebuild?'按原配置重建成片':'生成分镜与字幕')
    job.media=await render(config,dir,track)
    if(sourceHash)job.sourceSha256=sourceHash
    delete job.rebuild
    track('成片校验完成')
   }
   if(config.scheduled>Date.now()){
    this.change(job,'waiting','等待定时分发')
    return job
   }
   const digest=mediaDigest(file)
   if(!digest||job.media.sha256!==digest)throw Error('成片校验未通过，已停止分发')
   const base={mode:'local',title:config.title,file,outDir:dir}
   for(const [idx,target] of config.targets.entries()){
    track('本地收件 · '+channels[target.platform]+' '+(idx+1)+' / '+config.targets.length)
    const receipt=await publish({...base,...target,id:id+'-p'+idx})
    if(receipt.status!=='local_received'||receipt.sha256!==digest)throw Error('回执与成片不匹配')
    job.posts[idx]=receipt
   }
   track('巨量 SDK · 本地广告与报表联调')
   const {buy}=await import('./ocean.mjs')
   const report=await buy({...base,id:id+'-ad',budgetFen:config.budgetFen,expectedSha256:digest})
   if(report.sha256!==digest||report.mode!=='local'||!report.simulated||report.actualSpendFen!==0||!report.promotionId)throw Error('模拟广告回执校验失败')
   job.ad=report
   this.change(job,'done','本地联调完成')
   save(join(dir,'result.json'),job)
  }catch(err){
   job.error=String(err.message||err).slice(0,1800)
   this.change(job,'failed','任务中断')
  }finally{this.busy=false}
  return job
 }
}
