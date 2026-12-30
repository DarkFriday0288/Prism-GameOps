import {fileURLToPath} from 'node:url'
import path from 'node:path'
import fs from 'node:fs'
import {spawn} from 'node:child_process'
export const root=fileURLToPath(new URL('../',import.meta.url))
export const here=(...args)=>path.resolve(root,...args)
export const ffmpeg=here('node_modules/@ffmpeg-installer/win32-x64/ffmpeg.exe')
export const ffprobe=here('node_modules/@ffprobe-installer/win32-x64/ffprobe.exe')
export const data=here('data/runs'), inbox=here('inbox')
const home=here('.cache/home'), tmp=here('.cache/tmp')
for(const dir of [home,tmp,inbox,data]) fs.mkdirSync(dir,{recursive:true})
Object.assign(process.env,{TMP:tmp,TEMP:tmp,TMPDIR:tmp,HOME:home,USERPROFILE:home,
  APPDATA:here(home,'AppData/Roaming'),LOCALAPPDATA:here(home,'AppData/Local'),
  XDG_CACHE_HOME:here('.cache'),PIP_CACHE_DIR:here('.cache/pip'),UV_CACHE_DIR:here('.cache/uv'),
  PYTHONDONTWRITEBYTECODE:'1',PYTHONNOUSERSITE:'1',PYTHONUTF8:'1',FFREPORT:undefined})
delete process.env.FFREPORT
export function inputs(){
  return fs.readdirSync(inbox,{withFileTypes:true}).filter(e=>e.isFile()&&/\.(mp4|mov|mkv|webm)$/i.test(e.name)).map(e=>e.name)
}
export function execMedia(exe,args,write=null){
  return new Promise((resolve,reject)=>{
    const p=spawn(exe,args,{cwd:root,windowsHide:true,stdio:[write?'pipe':'ignore','pipe','pipe']})
    let stderr='',stdout='',inputError
    const timeout=setTimeout(()=>p.kill(),180000)
    p.stderr.on('data',b=>stderr=(stderr+b).slice(-2200))
    p.stdout.on('data',b=>stdout+=b)
    p.once('error',reject)
    p.once('close',code=>{clearTimeout(timeout)
      if(code===0&&!inputError) resolve(stdout)
      else reject(new Error((stderr||inputError?.message||'编码器退出 '+code).trim()))})
    if(write){
      p.stdin.on('error',e=>{inputError=e})
      write(p.stdin).then(()=>p.stdin.end()).catch(e=>{inputError=e;p.kill()})
    }
  })
}
export const encode=(args,write)=>execMedia(ffmpeg,['-v','error','-nostdin','-y',...args],write)
export const probe=async f=>JSON.parse(await execMedia(ffprobe,['-v','error','-of','json','-show_streams','-show_format',f]))
export function save(file,v){
  const tmp=file+'.part'
  fs.writeFileSync(tmp,JSON.stringify(v,null,2))
  fs.renameSync(tmp,file)
}
