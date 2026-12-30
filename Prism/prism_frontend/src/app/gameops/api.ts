export const api = '/api/v1/gameops'
export const channel = {dy:'抖音', ks:'快手', sph:'视频号'}
export type Platform = keyof typeof channel
export interface Target { platform: Platform; account: string }
export interface Plan {
  title: string; source: string; variant: number; lines: string[] | null
  targets: Target[]; scheduled: number; budgetFen: number
}
export interface Job {
  id: string; config: Plan; stage: string; created: number; state: 'queued'|'waiting'|'running'|'failed'|'done'
  error?: string; media?: { bytes: number; sha256: string; frames: number; duration: number }
  posts: { platform: Platform; account: string; sha256: string; status: string }[]
  ad?: { simulated: true; actualSpendFen: number; status: string; promotionId: string; impressions: number
    clicks: number; conversions: number; spendFen: number; requests: {method: string; path: string; code: number}[] }
}
export type Dashboard = { local: true; jobs: Job[]; sources: string[]; stories: {name:string; copy:string[]}[] }
export type Material = {
  id:string; fileId:number; fileName:string; duplicate:boolean; success:boolean
  storageKey:string; sha256:string; bytes:number
}
export async function call<T>(path:string, body?:Plan|{id:string}): Promise<T> {
  const res = await fetch(api + '/' + path,{
    ...(body ? { method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(body) } : {}),
    cache:'no-store', signal:AbortSignal.timeout(30000)
  })
  const payload = await res.json().catch(()=>null)
  if(!res.ok || !payload) throw Error(typeof payload?.detail === 'string' ? payload.detail :
    payload?.detail?.[0]?.msg ?? '请求失败，请检查本机服务和任务参数')
  return payload
}
export function message(e:unknown) {return e instanceof Error?e.message:'服务暂时不可用'}
export function when(n:number) {
  return new Date(n).toLocaleString('zh-CN',{month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false})
}
export const yuan=(n:number)=>'¥'+(n/100).toFixed(2)
