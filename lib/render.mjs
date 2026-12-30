import {shots} from './art.mjs'
import {storyboard} from './creative.mjs'
import {mix} from './mix.mjs'
import {save,encode,probe,ffmpeg,ffprobe,inbox} from './paths.mjs'
import {join} from 'node:path'
import fs from 'node:fs'
import {createHash} from 'node:crypto'

export function score(variant){
 const rate=44100,buf=Buffer.alloc(15*rate*2),scale=[0,2,4,7,9,12,14,16]
 const steps=[0,2,4,3,2,4,5,3,1,3,5,6,4,2,3,1]
 const pitch=n=>220*Math.pow(2,(n+variant*2)/12)
 const note=(f,t,d)=>Math.sin(2*Math.PI*f*t)*Math.exp(-d*t)*Math.min(t*170,1)
 for(let i=0;i<rate*15;i++){
   const t=i/rate,step=Math.floor(t*4),q=t%0.25,beat=t%0.5
   const n=scale[steps[(step+4*variant)%16]],base=pitch([0,5,9,7][Math.floor(t/2)%4])
   const tone=.24*note(pitch(n)*2,q,10)+.05*note(pitch(n)*4,q,14)+.19*note(base/2,beat,5)
   const kick=.18*Math.sin(6.28*(54*beat-3*Math.exp(-25*beat)))*Math.exp(-11*beat)
   let bell=0
   for(const m of [3.65,5.52,7.36,13])if(t>=m&&t<m+.55)bell+=.18*note(pitch(26),t-m,7)+.09*note(pitch(33),t-m,9)
   buf.writeInt16LE(Math.round(28000*(tone+kick+bell)*Math.min(1,t*6,(15-t)*2)),2*i)
 }
 return buf
}

export async function render(config,dir,notice=()=>{}){
 fs.mkdirSync(dir,{recursive:true})
 const plan=storyboard(config)
 save(join(dir,'story.json'),plan)
 const files=await shots(plan,dir,config.source?join(inbox,config.source):null,notice)
 notice('MoneyPrinterTurbo 合成')
 const output=join(dir,'silent.mp4')
 const assembly=await mix({files,output,ffmpeg,ffprobe,outDir:dir})
 if(assembly.frames!==450)throw Error('成片长度有误，请检查录屏时长')
 notice('添加音轨并检查成片')
 const file=join(dir,'video.mp4')
 await encode(['-i',output,'-f','s16le','-ar','44100','-ac','1','-i','pipe:0','-map','0:v:0','-map','1:a:0','-c:v','copy','-c:a','aac','-b:a','96k','-movflags','+faststart',file],
   async stream=>{stream.write(score(config.variant))})
 const streams=(await probe(file)).streams
 const video=streams.find(s=>s.codec_type==='video')
 if(video?.codec_name!=='h264'||Number(video.nb_frames)!==450||video.width!==720||video.height!==1280||!streams.some(s=>s.codec_name==='aac'))
   throw Error('视频或音轨不符合要求，已停止分发')
 await encode(['-ss','1.4','-i',file,'-frames:v','1','-vf','scale=360:640','-q:v','2',join(dir,'poster.jpg')])
 const result={creative:plan.engine,assembly,bytes:fs.statSync(file).size,
   sha256:createHash('sha256').update(fs.readFileSync(file)).digest('hex'),duration:15,width:720,height:1280,frames:450,audio:'aac'}
 save(join(dir,'media.json'),result)
 return result
}
