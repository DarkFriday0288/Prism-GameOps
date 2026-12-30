// Reject missing credentials at the actual web origin. Never upload or send data.
import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import fs from 'node:fs'
import {fileURLToPath} from 'node:url'

const origin = 'http://127.0.0.1:17733'
const endpoint = origin+'/api/v1/gameops/ocean'
const log = {phase:'binary', sdkRejected:false, missingCredential:0, missingAction:0, localExports:0}
try {
  const binary = fileURLToPath(new URL('../ocean/ocean-connect.exe',import.meta.url))
  const result = spawnSync(binary, [], {windowsHide:true, timeout:6000, encoding:'utf8', input:'{}'})
  assert.equal(result.status,1)
  const failure = JSON.parse(result.stdout)
  assert.ok(failure.ok === false && failure.code === 400 && failure.uncertain === false)
  log.sdkRejected = true
  log.phase = 'web'
  const options = () => ({signal:AbortSignal.timeout(12000),redirect:'error',cache:'no-store'})
  const action = 'ocean-console'
  const body = JSON.stringify({id:'aa123456-1234-1234-1234-123456789abc',action:'inspect',
    advertiserId:'1', projectId:'2', name:'offline'})
  for(const marker of [false,true]) {
    const reply = await fetch(endpoint,{...options(),method:'POST',body,
      headers:{origin,'content-type':'application/json',...(marker?{'X-Prism-Action':action}:{})}})
    if (marker) log.missingCredential = reply.status
    else log.missingAction = reply.status
    assert.equal(reply.status,marker?400:403)
    assert.ok((await reply.json()).detail?.includes(marker?'访问令牌':'本机游戏投放页'))
  }
  log.phase = 'local exports'
  const r = await fetch(origin+'/api/v1/official-data/feishu-export/status',options())
  assert.equal(r.status,200)
  const {data} = await r.json()
  assert.ok(data.mode === 'local' && data.manual_sync?.requires_user_confirmation === true)
  log.localExports = data.exports.length
  assert.equal(log.localExports,4)
  log.phase = 'done'
} catch(e) {
  log.failure = e.name
  process.exitCode = 1
} finally {
  fs.writeFileSync(new URL('../data/prism-connectors-check.json',import.meta.url), JSON.stringify(log,null,2))
  console.log(JSON.stringify(log))
}
