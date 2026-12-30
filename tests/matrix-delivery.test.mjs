import test from 'node:test'
import assert from 'node:assert/strict'
import {parseSubmission} from '../Prism/prism_frontend/src/app/publish/matrix/submission.ts'

test('unconfirmed jobs retain the ID and instruct the user not to submit twice', () => {
  const data={success_count:0,failed_count:0,tasks:[{task_id:'publish_batch_1234_5_fixture',file_id:5,account_id:'fixture',platform:4,status:'unconfirmed'}]}
  const parse=()=>parseSubmission({success:true,data},['5'],new Map([['fixture',4]]))
  assert.throws(parse,/待确认.*publish_batch_1234_5_fixture.*不要重复提交/)
  data.tasks[0].task_id='https://fixture.invalid/'
  assert.throws(parse,/未能确认任务回执/)
})
