import http from 'node:http'
import {join} from 'node:path'
import fs from 'node:fs'
import {fileURLToPath} from 'node:url'
import {Queue} from './lib/queue.mjs'
import {here,inputs,data} from './lib/paths.mjs'
import {stories} from './lib/creative.mjs'

export function serve({port=17731,directory=data}={}){
 const jobs=new Queue(directory)
 const next=()=>jobs.next().catch(e=>console.error(e.message))
 const worker=setInterval(next,1000)
 const web=http.createServer(async(req,res)=>{
  const host='127.0.0.1:'+web.address().port
  res.setHeader('X-Content-Type-Options','nosniff')
  res.setHeader('Content-Security-Policy',"default-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'")
  res.setHeader('Cache-Control','no-store')
  res.setHeader('Cross-Origin-Resource-Policy','same-origin')
  const json=(obj,status=200)=>{res.writeHead(status,{'Content-Type':'application/json; charset=utf-8'});res.end(JSON.stringify(obj))}
  try{
   if(req.headers.host!==host||req.headers.origin&&req.headers.origin!=='http://'+host||req.headers['sec-fetch-site']==='cross-site')
     return json({error:'仅接受本机工作台的请求'},403)
   const url=new URL(req.url,'http://'+host),p=url.pathname
   if(req.method==='POST'){
    if(req.headers['x-gameops']!=='local'||req.headers['content-type']!=='application/json')return json({error:'需要本机 JSON 请求'},403)
    let size=0,parts=[]
    for await(const part of req){size+=part.length;if(size>16384)return json({error:'请求超过限制'},413);parts.push(part)}
    const body=JSON.parse(Buffer.concat(parts).toString())
    let result
    if(p==='/api/jobs')result=jobs.add(body)
    else if(p==='/api/retry'&&typeof body.id==='string')result=jobs.retry(body.id)
    else return json({error:'未知操作'},404)
    json(result,202);setImmediate(next);return
   }
   if(!['GET','HEAD'].includes(req.method))return json({error:'不支持的方法'},405)
   if(p==='/api/state')return json({local:true,jobs:jobs.list(),sources:inputs(),stories})
   if(p==='/health')return json({app:'gameops-local',mode:'local',root:here(),pid:process.pid,busy:!!jobs.busy})
   let file
   if(['/','/app.js','/style.css','/mark.svg'].includes(p))file=here('web',p==='/'?'index.html':p.slice(1))
   const match=p.match(/^\/runs\/([a-f0-9-]{36})\/(video\.mp4|story\.json|result\.json|poster\.jpg)$/)
   if(match&&jobs.get(match[1]))file=join(directory,match[1],match[2])
   if(!file||!fs.existsSync(file))return json({error:'文件暂不可用'},404)
   const type={html:'text/html; charset=utf-8',js:'text/javascript; charset=utf-8',css:'text/css; charset=utf-8',mp4:'video/mp4',json:'application/json; charset=utf-8',jpg:'image/jpeg',svg:'image/svg+xml'}[file.split('.').at(-1)]
   const length=fs.statSync(file).size
   let start=0,end=length-1,code=200
   if(req.headers.range){
    const range=req.headers.range.match(/^bytes=(\d+)-(\d*)$/)
    if(!range||Number(range[1])>=length||range[2]&&Number(range[2])<Number(range[1])){
     res.writeHead(416,{'Content-Range':'bytes */'+length});res.end();return
    }
    start=Number(range[1]);if(range[2])end=Math.min(end,Number(range[2]));code=206
    res.setHeader('Content-Range','bytes '+start+'-'+end+'/'+length)
   }
   res.writeHead(code,{'Content-Type':type,'Content-Length':end-start+1,'Accept-Ranges':'bytes'})
   if(req.method==='HEAD'){res.end();return}
   const stream=fs.createReadStream(file,{start,end})
   stream.once('error',()=>res.destroy());res.once('close',()=>stream.destroy());stream.pipe(res)
  }catch(err){
   if(!res.headersSent)json({error:err.message},400)
   else res.destroy()
  }
 })
 web.once('close',()=>{clearInterval(worker);if(!jobs.busy)jobs.db.close()})
 web.once('error',()=>clearInterval(worker))
 web.listen(port,'127.0.0.1',()=>{console.log('GameOps local  http://127.0.0.1:'+web.address().port);next()})
 return web
}
if(process.argv[1]===fileURLToPath(import.meta.url))serve()
