import {createCanvas,GlobalFonts} from '@napi-rs/canvas'
import fs from 'node:fs'
import {join} from 'node:path'
import {once} from 'node:events'
import {encode,probe} from './paths.mjs'
const font=join(process.env.WINDIR||'C:\\Windows','Fonts','msyhbd.ttc')
if(fs.existsSync(font))GlobalFonts.registerFromPath(font,'YaHei')
const PI=Math.PI,T=PI*2,{sin,cos}=Math
const palettes=[
 ['#123875','#1284b1','#1bcfc4','#caffea','#ffcf59','#fc663e','#0b2846'],
 ['#171942','#374582','#a46294','#ffd1ab','#ffd65d','#fa5872','#1a133b'],
 ['#004965','#039b98','#5adaad','#f0ffcf','#ffe066','#f64853','#073d4c']]
const route=(t,v)=>180+sin((t-2.5)*1.25+v*1.84)*51+18*sin(t*2.57+v)
const travel=t=>t<12.5?t:12.5+1.25*(1-Math.exp(-(t-12.5)/1.25))
export function paint(c,plan,index,t,overlay=false){
 const {variant:v,clips,tag,script}=plan,[sea,mid,surf,foam,gold,red,ink]=palettes[v]
 const white='#fffdf2',s=travel(t),boatY=400+3*sin(t*3),boatX=route(s,v)
 c.save();c.scale(2,2)
 function ell(x,y,rx,ry,col){c.fillStyle=col;c.beginPath();c.ellipse(x,y,rx,ry,0,0,T);c.fill()}
 function box(x,y,w,h,r,col){c.fillStyle=col;c.beginPath();c.roundRect(x,y,w,h,r);c.fill()}
 function line(points,w,col,fill=false){c.beginPath();c.moveTo(...points[0]);for(const p of points.slice(1))c.lineTo(...p)
   c.lineCap='round';c.lineJoin='round';if(fill){c.closePath();c.fillStyle=fill;c.fill()}
   if(w){c.lineWidth=w;c.strokeStyle=col;c.stroke()}}
 function print(label,x,y,size,col=white,max=320,align='center',family='YaHei, Microsoft YaHei, sans-serif'){
   c.fillStyle=col;c.textAlign=align;c.font='bold '+size+'px '+family
   c.fillText(label,x,y,max)}
 function group(x,y,angle,scale,draw){c.save();c.translate(x,y);c.rotate(angle);c.scale(scale,scale);draw();c.restore()}
 function star(x,y,r,col){const p=[];for(let k=0;k<10;k++){const a=k*PI/5-PI/2,l=k%2?r*.5:r;p.push([x+cos(a)*l,y+sin(a)*l])}line(p,1.3,ink,col)}
 function island(x,y,z,beacon=false){
   group(x,y,0,z,()=>{
    for(const [k,col] of [[93,'#94fbfc23'],[82,'#bcffec44'],[74,foam],[71,'#34cbbd'],[64,'#926341'],[62,'#ffce78'],[56,'#fff0ae']])
     ell(0,k>70?sin(t*3)*1.4:-6,k,k*.76,col)
    ell(0,-13,45,33,'#359464');ell(-4,-17,44,32,'#90cc55')
    for(let k=0;k<5;k++){const a=k*1.38;ell(46*cos(a),-7+sin(a)*32,5,3,'#d6a454')}
    for(const [a,b,f] of [[-21,0,.85],[14,-3,1.06],[36,8,.48]]){
     if(beacon&&a===14)continue
     group(a,b,0,f,()=>{
       ell(0,0,14,5,'#214a4444')
       line([[0,0],[6,-15],[3,-36]],7,'#734237')
       line([[1,-2],[7,-16],[4,-35]],3,'#d5863c')
       group(3,-35,sin(t*2)*.04,1,()=>{
        for(let j=0;j<7;j++)group(0,0,j*T/7,1,()=>line([[0,0],[10,-9],[22,-7],[29,0],[16,-3],[10,1]],1.1,'#155a50',j%2?'#42b774':'#1d9762'))
        ell(-1,0,5,4,gold)
       })
     })
    }
    if(beacon){
     ell(8,3,25,8,'#54383169');line([[-5,0],[2,-54],[19,-54],[26,0]],2,ink,white)
     line([[-1,-22],[22,-22],[20,-36],[0,-36]],0,null,red)
     box(-4,-67,28,15,2,ink);box(0,-65,20,11,1,gold);line([[-7,-67],[10,-80],[27,-67]],1.5,ink,red)
     group(10,-60,2.6+.48*sin(t*2),1,()=>line([[0,0],[180,-31],[180,31]],0,null,'#fff6a73d'))
     ell(10,-59,5,5,white)
    }
   })
 }
 function cargo(x,y,scale=1){
  group(x,y,.12*sin(t*3.2),scale,()=>{
   ell(0,8,24,10,'#09385658')
   if(v===0){
    box(-15,-11,30,26,4,'#522e24');box(-13,-10,26,21,2,'#d68734')
    box(-13,-10,26,8,2,'#ffcf5c');box(-14,-3,28,3,1,'#663816')
    for(const i of [-10,6])box(i,-9,4,20,1,gold)
    box(-3,-2,6,7,1,'#fff490')
   }else star(0,0,17,gold)
  })
 }
 if(!overlay){
  const grad=c.createLinearGradient(10,0,320,670);grad.addColorStop(0,sea);grad.addColorStop(.54,mid);grad.addColorStop(1,surf)
  c.fillStyle=grad;c.fillRect(0,0,360,640)
  for(let k=0;k<46;k++){
   const y=(k*16+s*63)%730-40,arr=[]
   for(let x=-5;x<380;x+=12)arr.push([x,y+sin(x/28+k*.4+t)*4+sin(x/12+t*1.4)*1.5])
   line(arr,1.4,k%3?'#f2fff512':'#03183914')
  }
  for(let k=0;k<108;k++){
   const x=(k*137.2+8*sin(k*2+t*2))%370,y=(k*51.4+91*s)%680-20,span=3+4*(1+cos(k+t*4))
   line([[x,y],[x+span,y+1]],1.4,k%6?'#edffff45':'#fffcefaa')
  }
  for(let i=0;i<7;i++)island(i%2?343:11,440-250*i+s*100,.74+.18*cos(2*i+v))
  island(201,160+(s-13.64)*100,1.17,true)
  for(let k=0;k<17;k++){
   const y=(k*18+s*100)%340+60
   ell(route(s+(400-y)/100,v),y,1.8,2.4,'#fffcdfbb')
  }
  for(let k=0;k<52;k++){
   const age=(t*1.35+k/52)%1,px=route(Math.max(0,s-age*.59),v),shift=(k%2?1:-1)*(18+30*age+3*sin(k*25))
   c.globalAlpha=(1-age)*.63
   ell(px+shift,boatY+age*130,5-2*age,8,foam);ell(px+shift*.4,boatY+27+age*149,3,4,white)
  }
  c.globalAlpha=1
  const at=[3.65,5.52,7.36]
  for(const m of at){
   const amt=t-m
   if(amt<-.08){
    const y=boatY+(s-m)*100
    if(y>-50){ell(route(m,v),y,23+sin(5*t)*3,23+sin(5*t)*3,'#ffeb7647');cargo(route(m,v),y)}
   }else if(amt<1){
    c.globalAlpha=Math.min(1,(1-amt)*2)
    for(let i=0;i<9;i++)ell(boatX+cos(i*T/9)*65*amt,boatY+sin(i*T/9)*65*amt,3,3,gold)
    print('+1',boatX,boatY-77-amt*31,23,gold);c.globalAlpha=1
   }
  }
  group(boatX,boatY,(route(s+.05,v)-route(s-.05,v))*.034,1+.025*sin(t*4),()=>{
   ell(4,7,27,49,'#0d204263')
   line([[-19,35],[-26,-5],[-18,-30],[0,-53],[18,-30],[26,-5],[19,35],[0,41]],3,ink,'#96452f')
   line([[-17,28],[-21,-4],[-15,-29],[0,-47],[15,-29],[21,-4],[17,28],[0,32]],3,'#ffd388','#dc8c3c')
   for(let i=0;i<at.filter(x=>x<=t).length;i++)cargo((i-1)*11,20,.35)
   line([[0,-37],[0,12]],4,ink)
   line([[-22,6],[-28,-9],[-23,-23],[0,-41],[1,5]],2,ink,white)
   line([[3,-38],[21,-22],[29,-3],[25,5],[4,7]],2,ink,red)
   line([[1,-38],[4,-54],[19,-49],[5,-45]],1,ink,gold)
  })
  c.save();c.translate(0,197)
  box(116,281,128,28,14,ink+'db')
  const count=at.filter(x=>x<=t).length
  for(let j=0;j<3;j++)star(143+j*18,295,8,count>j?gold:'#45637a')
  print(count+' / 3',210,300,13,white,37);c.restore()
 }
 {
  for(const top of [true,false]){
   const g=c.createLinearGradient(0,top?0:640,0,top?165:465)
   g.addColorStop(0,'#00182de8');g.addColorStop(1,'#00182d00');c.fillStyle=g;c.fillRect(0,0,360,640)
  }
 }
 box(19,35,44,22,7,gold);print('0'+(index+1),41,51,13,ink)
 print(overlay?'GAMEPLAY':tag,73,51,11,white,158,'left','Arial')
 print(overlay?'实录剪辑':'本地演示',338,51,11,white,75,'right')
 const flash=1-Math.min(1,Math.max(0,(t-[0,3,8,13][index])*4))
 group(180,116+flash*13,0,1-.06*flash,()=>{
  print(clips[index].copy,0,3,26,ink,324)
  print(clips[index].copy,0,0,26,white,324)
 })
 if(index===3){box(56,486,248,52,26,ink);box(56,481,248,52,26,gold)
   print(script.title,180,514,21,ink,215)}
 else print(script.title,180,551,17,white,285)
 box(36,576,288,4,2,'#ffffff51');box(36,576,Math.max(4,t*19.2),4,2,gold)
 c.restore()
}

const h264=['-an','-c:v','libx264','-threads','4','-preset','veryfast','-crf','19','-pix_fmt','yuv420p','-r','30']
export async function shots(plan,dir,sourceFile,notify){
 const paths=[],canvas=createCanvas(720,1280),c=canvas.getContext('2d')
 let offset=0
 if(sourceFile){
  const info=await probe(sourceFile)
  if(!info.streams.some(s=>s.codec_type==='video')||!(Number(info.format.duration)>=14.99))throw Error('请选择至少 15 秒的可读视频')
 }
 for(let i=0;i<4;i++){
  notify('渲染镜头 '+(i+1)+' / 4')
  const file=join(dir,'clip-'+i+'.mp4'), duration=plan.clips[i].duration
  if(sourceFile){
   const layer=join(dir,'layer-'+i+'.png')
   c.clearRect(0,0,720,1280);paint(c,plan,i,offset+1,true)
   fs.writeFileSync(layer,canvas.toBuffer('image/png'))
   await encode(['-ss',String(offset),'-i',sourceFile,'-i',layer,'-filter_complex',
     '[0:v]fps=30,scale=720:1280:force_original_aspect_ratio=decrease,pad=720:1280:(ow-iw)/2:(oh-ih)/2:color=0x10213a,setsar=1[v];[v][1:v]overlay=0:0[out]','-map','[out]','-t',String(duration),...h264,file])
  }else{
   await encode(['-f','rawvideo','-vcodec','rawvideo','-s','720x1280','-pix_fmt','rgba','-r','30','-i','pipe:0',...h264,file],async stream=>{
    for(let n=0;n<duration*30;n++){
      paint(c,plan,i,offset+n/30)
      if(!stream.write(Buffer.from(canvas.data())))await once(stream,'drain')
    }
   })
  }
  paths.push(file);offset+=duration
 }
 return paths
}
