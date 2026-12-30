import fs from 'node:fs'
import {createHash} from 'node:crypto'
import {stripTypeScriptTypes} from 'node:module'
import {here} from './paths.mjs'

// Extract only the reviewed pure prompt builder. Importing the complete module
// would start the vendor database and load remote AI transports.
async function builder(){
  const source=fs.readFileSync(here('vendor/Game-Ad-Creative-Automation/server/src/agents/video-generator.ts'),'utf8').replaceAll('\r\n','\n')
  if(createHash('sha256').update(source).digest('hex')!=='2e88493941eebd010e1bdd03ae6c3831a7e6aad57bcd605e849866fe52766f61')
    throw new Error('游戏素材工坊版本变化，请先核对视频生成模块')
  const start=source.indexOf('export function assembleVideoPrompt(')
  const fn=source.slice(start,source.indexOf('\n}',start)+2)
  const js=stripTypeScriptTypes(fn)
  return (await import('data:text/javascript;base64,'+Buffer.from(js).toString('base64'))).assembleVideoPrompt
}
const buildPrompt=await builder()
export const stories=[
 {name:'海上补给',tag:'CARGO RUN',tone:'紧张，明亮',copy:['一艘小船，能撑多久？','先捞物资，再往前开','满载了，朝灯塔出发！','下一站，由你掌舵'],art:['蓝色海面，单桅小船驶入礁石水道','转舵靠近漂浮木箱，收集三份补给','货舱装满，驶向红白灯塔','船停靠岛屿，镜头拉远']},
 {name:'暮色领航',tag:'DUSK VOYAGE',tone:'好奇，温暖',copy:['天黑前，能找到港口吗？','沿着星光，穿过礁石','看，是灯塔的信号！','换你来领航'],art:['暮色中小船寻找港口','转舵绕开两侧的礁岛，点亮三颗星','远处灯塔亮起，船转向灯光','星光围住帆船，靠岸收尾']},
 {name:'珊瑚航线',tag:'REEF QUEST',tone:'轻快，清新',copy:['哪条水道能穿过珊瑚礁？','小心，向左转！','航标收齐，找到出口','新航线，等你发现'],art:['翡翠色的珊瑚礁水域，弯曲水道','帆船沿水道转弯，收集航标','在浅滩间航行，远方出现岛屿','小船平稳驶入港湾']}
]
export function storyboard({title, variant, source, lines}){
  const story=stories[variant]
  const captions=lines || (source?['这一局，你会怎么选？','关键就在这一步','看看最后的结果','换你来试试']:story.copy)
  const clips=captions.map((copy,i)=>({copy,time:['0-3秒','3-8秒','8-13秒','13-15秒'][i],
    duration:[3,5,5,2][i],visual:(source?'自有录屏，保留实际画面':story.art[i])+'，字幕「'+copy+'」',audio:'原创合成音轨'}))
  const script={title,tone:story.tone,creativeDirection:source?'录屏解说':story.name,hook:clips[0],gameplayScenes:clips.slice(1,3),cta:clips[3]}
  const prompt=buildPrompt(script,{})
  return {engine:'Game-Ad-Creative-Automation/assembleVideoPrompt',generation:'offline-template',source,variant,tag:story.tag,script,clips,prompt:prompt.text}
}
