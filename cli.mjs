import {Queue,demo} from './lib/queue.mjs'
import {data} from './lib/paths.mjs'
import {join} from 'node:path'
import {setTimeout as wait} from 'node:timers/promises'

import {enqueue,readManifest} from './lib/batch.mjs'
const q=new Queue()
const action=process.argv[2]
if(action==='demo'){
 const config=demo(Number(process.argv[3]||0))
 const {id}=q.add(config)
 console.log('本地任务 '+id)
 for(;;){
  const j=q.get(id)
  if(j.state==='done'){
   console.log('已完成，本地收件 '+j.posts.length+' 份，模拟广告 '+j.ad.promotionId+'，实际花费 0 元')
   console.log(join(data,id,'video.mp4'))
   break
  }
  if(j.state==='failed'){console.error(j.error);process.exitCode=1;break}
  if(!(await q.next()))await wait(800)
 }
}else if(action==='list'){
 console.table(q.list().map(j=>({id:j.id,title:j.config.title,status:j.stage,localPosts:j.posts.length,simulatedAd:j.ad?.promotionId})))
 }else if(action==='batch'||action==='check'){
 const items=readManifest(process.argv[3])
 console.log('清单校验通过，'+items.length+' 条任务，共 '+items.reduce((n,c)=>n+c.targets.length,0)+' 份本地收件')
 if(action==='batch'){
  const result=enqueue(q,items)
  console.log(result.reused?'批次已存在，复用原任务':'已加入本地队列，工作台运行时自动处理')
  console.table(result.ids.map(id=>({id,title:q.get(id)?.config.title})))
 }
}else{console.log('node cli.mjs demo [0|1|2] | list | check <清单> | batch <清单>')}
q.db.close()
