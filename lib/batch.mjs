import {readFileSync,lstatSync} from 'node:fs'
import {createHash} from 'node:crypto'
import {here} from './paths.mjs'
import {validate} from './queue.mjs'

// The manifest lives directly under GameOps. All jobs are validated before the
// transaction, and re-importing identical content never creates a second batch.
export function readManifest(name){
 if(typeof name!=='string'||!/^[\w.\- \u4e00-\u9fa5]+\.json$/iu.test(name))throw Error('请指定 GameOps 根目录下的批次 JSON 文件名')
 const path=here(name)
 const stat=lstatSync(path)
 if(!stat.isFile()||stat.size>256*1024)throw Error('批次文件仅允许 256 KB 以内的普通文件')
 const sheet=JSON.parse(readFileSync(path,'utf8').replace(/^\uFEFF/,''))
 if(!Array.isArray(sheet)||!sheet.length||sheet.length>100)throw Error('每个批次需要 1 到 100 个任务')
 return sheet.map((item,i)=>{
   try{return validate({...item,scheduled:item.scheduled?typeof item.scheduled==='string'?Date.parse(item.scheduled):item.scheduled:0})}
   catch(e){throw Error('第 '+(i+1)+' 条任务无效。'+e.message)}
 })
}
export function enqueue(q,items){
 const key=createHash('sha256').update(JSON.stringify(items)).digest('hex')
 q.db.exec('CREATE TABLE IF NOT EXISTS batches (digest TEXT PRIMARY KEY, ids TEXT); BEGIN IMMEDIATE')
 try{
  const previous=q.db.prepare('SELECT ids FROM batches WHERE digest=?').get(key)
  const ids=previous?JSON.parse(previous.ids):items.map(item=>q.add(item).id)
  if(!previous)q.db.prepare('INSERT INTO batches VALUES (?,?)').run(key,JSON.stringify(ids))
  q.db.exec('COMMIT')
  return {reused:!!previous,ids}
 }catch(e){q.db.exec('ROLLBACK');throw e}
}
