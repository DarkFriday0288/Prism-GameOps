import test from 'node:test'
import assert from 'node:assert/strict'
import {once} from 'node:events'
import {mkdtempSync,rmSync} from 'node:fs'
import {serve} from '../server.mjs'
import {here} from '../lib/paths.mjs'
import {Queue,demo} from '../lib/queue.mjs'
import {readManifest,enqueue} from '../lib/batch.mjs'
function fixture(t){
 const folder=mkdtempSync(here('data/test-server-'))
 t.after(()=>rmSync(folder,{recursive:true,force:true,maxRetries:3}))
 return folder
}
test('批量导入先校验后写入，失败回滚，重复清单复用任务',t=>{
 const dir=fixture(t),q=new Queue(dir)
 try{
  const items=readManifest('batch.example.json')
  assert.throws(()=>readManifest('../batch.example.json'))
  assert.throws(()=>enqueue(q,[items[0],{...items[1],mode:'live'}]))
  assert.equal(q.list().length,0)
  const first=enqueue(q,items)
  assert.equal(first.ids.length,3)
  assert.equal(first.reused,false)
  const repeat=enqueue(q,items)
  assert.equal(repeat.reused,true)
  assert.deepEqual(repeat.ids,first.ids)
  assert.equal(q.list().length,3)
 }finally{q.db.close()}
})
test('控制台仅本机访问，拒绝外站请求、真实投放及路径越界',async t=>{
 const directory=fixture(t),app=serve({port:0,directory})
 await once(app,'listening')
 const url='http://127.0.0.1:'+app.address().port
 try{
  const get=path=>fetch(url+path)
  const post=(cfg,h)=>fetch(url+'/api/jobs',{method:'POST',body:JSON.stringify(cfg),headers:{'content-type':'application/json','x-gameops':'local',...h}})
  assert.equal((await get('/health').then(r=>r.json())).mode,'local')
  for(const asset of ['/','/app.js','/style.css','/mark.svg'])assert.equal((await get(asset)).status,200)
  assert.equal((await post({...demo(),mode:'live'})).status,400)
  assert.equal((await post(demo(),{'x-gameops':''})).status,403)
  assert.equal((await post(demo(),{origin:'https://example.invalid'})).status,403)
  assert.equal((await get('/data/runs/jobs.sqlite')).status,404)
  assert.deepEqual((await get('/api/state').then(r=>r.json())).jobs,[])
 }finally{app.close();await once(app,'close')}
})
