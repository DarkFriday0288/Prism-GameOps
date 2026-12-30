const $=s=>document.querySelector(s)
let state,active,lastDetail='',lastList=''
const names={dy:'抖音',ks:'快手',sph:'视频号'},status={queued:'排队中',running:'进行中',done:'已完成',waiting:'已排期',failed:'需处理'}
const fmt=n=>new Date(n).toLocaleString('zh-CN',{month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false})
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]))
const money=v=>'¥'+(v/100).toFixed(2)
const row=(k,v)=>'<div class="row"><span>'+esc(k)+'</span><b>'+esc(v)+'</b></div>'
const badge=j=>'<span class="badge '+j.state+'">'+status[j.state]+'</span>'
const stat=(label,value)=>'<div class="stat"><span>'+label+'</span><b>'+value+'</b></div>'
const metric=(k,n)=>'<div><small>'+k+'</small><b>'+n.toLocaleString('zh-CN')+'</b></div>'
const heading=(i,t)=>'<h3><span class="num">0'+i+'</span>'+t+'</h3>'
function display(){
 const a=state.jobs,j=a.find(x=>x.id===active)||a[0]
 active=j?.id
 const snapshot=JSON.stringify([active,a.map(j=>[j.id,j.updated,j.state])])
 if(snapshot!==lastList){
  lastList=snapshot
  $('#stats').innerHTML=stat('已生成成片',a.filter(j=>j.media).length)+stat('本地收件',a.reduce((n,j)=>n+j.posts.length,0))+stat('模拟广告',a.filter(j=>j.ad).length)+stat('实际支出','¥0.00')
  $('#count').textContent=a.length===100?'最近 100 条':a.length+' 条'
  $('#jobs').innerHTML=a.map(job=>'<button class="job '+(job.id===active?'focus':'')+'" data-job="'+job.id+'">'+
   (job.media?'<img class="thumb" alt="" src="/runs/'+job.id+'/poster.jpg">':'<div class="thumb"></div>')+
   '<div><strong>'+esc(job.config.title)+'</strong><small>'+fmt(job.created)+' · '+job.config.targets.length+' 个账号</small>'+badge(job)+'</div></button>').join('')||'<p class="blank">暂无任务</p>'
 }
 const key=JSON.stringify([j?.id,j?.updated,j?.stage])
 if(lastDetail===key)return
 lastDetail=key
 if(!j){$('#detail').innerHTML='<div class="blank">点击「新建任务」制作第一条视频</div>';return}
 const path='/runs/'+j.id+'/',c=j.config,m=j.media,r=j.ad
 const preview=m?'<video class="video" preload="none" controls playsinline poster="'+path+'poster.jpg" src="'+path+'video.mp4"></video><div class="actions"><a target="_blank" href="'+path+'video.mp4">打开成片 ↗</a><a target="_blank" href="'+path+'story.json">查看分镜 ↗</a></div>':'<div class="video">'+esc(j.stage)+'</div>'
 const receipts=c.targets.map(({platform,account},i)=>'<div class="row"><span>'+names[platform]+' · '+esc(account)+'</span>'+(j.posts[i]?'<span class="ok">✓ 收件已校验</span>':'<small>等待分发</small>')+'</div>').join('')
 const budget=row('模拟日预算',money(c.budgetFen))
 const report=r?row('广告状态','模拟 · 已暂停')+row('广告编号',r.promotionId)+
  '<div class="metrics">'+metric('模拟曝光',r.impressions)+metric('模拟点击',r.clicks)+metric('模拟转化',r.conversions)+'</div>':'<p class="hint">等待模拟上传、创建项目、创建广告和回查报表</p>'
 const text=j.error?'<div class="callout">'+esc(j.error)+' <button class="action" id="retry">重试</button></div>':j.state==='waiting'?'<div class="callout">'+fmt(c.scheduled)+' 自动分发到本机测试账号</div>':''
 $('#detail').innerHTML='<div class="top"><div><h2>'+esc(c.title)+'</h2><div class="sub">'+fmt(j.created)+' &nbsp; · &nbsp; '+esc(j.stage)+'</div></div>'+badge(j)+'</div>'+text+
  '<div class="content"><div>'+preview+'</div><div class="steps"><div class="step">'+heading(1,'素材生成')+
  row('素材来源',c.source||state.stories[c.variant].name+' · 本地动画')+
  row('成片规格',m?'720 × 1280 · 15 秒 · 30 fps':'等待合成')+'</div>'+
  '<div class="step">'+heading(2,'矩阵分发 · 本机')+receipts+'</div><div class="step">'+heading(3,'巨量引擎 · 模拟')+budget+report+'</div>'+
  (r?'<a target="_blank" href="'+path+'result.json">查看完整联调回执 ↗</a>':'')+'</div></div>'
 if($('#retry'))$('#retry').onclick=async()=>{try{await send('/api/retry',{id:j.id});await sync()}catch(e){alert(e.message)}}
}
async function sync(){
 try{
  const res=await fetch('/api/state')
  if(!res.ok)throw Error('本地服务不可用')
  state=await res.json()
  display()
  $('#sync').textContent='本机服务已连接 · 仅显示最近 100 条任务'
 }catch(e){$('#sync').textContent='本机连接中断，请检查服务是否运行'}
}
$('#jobs').onclick=e=>{const el=e.target.closest('[data-job]');if(el){active=el.dataset.job;display()}}
function addTarget(platform='dy',name=''){
 if($('#targets').children.length>=12)return
 const div=document.createElement('div')
 div.className='account'
 div.innerHTML='<select aria-label="发布平台">'+Object.entries(names).map(([code,n])=>'<option value="'+code+'">'+n+'</option>').join('')+'</select><input aria-label="测试账号" required maxlength="30" placeholder="本地账号名"><button class="x" type="button" aria-label="移除账号">×</button>'
 div.querySelector('select').value=platform
 div.querySelector('input').value=name
 div.querySelector('button').onclick=()=>div.remove()
 $('#targets').append(div)
}
function template(){
 const s=state.stories[Number($('#variant').value)],source=$('#source').value
 const lines=source?['这一局，你会怎么选？','关键就在这一步','看看最后的结果','换你来试试']:s.copy
 $('#lines').innerHTML=lines.map((val,i)=>'<label class="line"><small>'+['0 – 3 秒','3 – 8 秒','8 – 13 秒','13 – 15 秒'][i]+'</small><input required maxlength="22" value="'+esc(val)+'"></label>').join('')
 $('#title').value=source?source.replace(/\.[^.]+$/,'').slice(0,30):'逐浪小队 · '+s.name
}
$('#add').onclick=()=>addTarget()
$('#source').onchange=$('#variant').onchange=template
$('#new').onclick=async()=>{
 await sync();if(!state)return
 $('#create').reset();$('#error').textContent=''
 $('#source').replaceChildren(new Option('原创航海动画',''),...state.sources.map(n=>new Option(n,n)))
 $('#variant').replaceChildren(...state.stories.map((s,i)=>new Option(s.name,i)))
 $('#variant').value=String(state.jobs.length%state.stories.length)
 $('#targets').replaceChildren()
 for(const code of Object.keys(names))addTarget(code,'测试账号 01')
 template();$('#dialog').showModal()
}
$('#close').onclick=()=>$('#dialog').close()
async function send(url,body){
 const res=await fetch(url,{method:'POST',headers:{'Content-Type':'application/json','X-GameOps':'local'},body:JSON.stringify(body)})
 const item=await res.json()
 if(!res.ok)throw Error(item.error)
 return item
}
$('#create').onsubmit=async e=>{
 e.preventDefault();$('#submit').disabled=true
 try{
  const scheduled=$('#schedule').value?new Date($('#schedule').value).getTime():0
  if(scheduled&&scheduled<=Date.now())throw Error('请选择未来的时间或清空时间')
  const item=await send('/api/jobs',{title:$('#title').value,variant:Number($('#variant').value),source:$('#source').value,scheduled,
   lines:[...document.querySelectorAll('#lines input')].map(i=>i.value),budgetFen:Math.round(Number($('#budget').value)*100),
   targets:[...document.querySelectorAll('.account')].map(el=>({platform:el.querySelector('select').value,account:el.querySelector('input').value}))})
  active=item.id;$('#dialog').close();await sync()
 }catch(e){$('#error').textContent=e.message}finally{$('#submit').disabled=false}
}
await sync()
setInterval(sync,1800)
