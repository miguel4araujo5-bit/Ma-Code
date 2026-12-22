import test from 'node:test'
import assert from 'node:assert/strict'
import { verify } from '../../scripts/verify-production.mjs'

const sha = 'a'.repeat(40)
const env = { WORKERS_CI: '1', WORKERS_CI_BRANCH: 'main', WORKERS_CI_COMMIT_SHA: sha }
const ok = [[277977095, 'deploy'], [383364243, 'ma-professor-validation']].map(([workflow_id, file]) => ({
  workflow_id, path: '.github/workflows/' + file + '.yml', event: 'push',
  head_branch: 'main', head_sha: sha, status: 'completed', conclusion: 'success'
}))
const check = (runs, head = sha) => verify(env, async path => path === '/branches/main'
  ? {commit: {sha: head}} : {workflow_runs: runs}, async () => {})

test('skip local, Actions and preview builds without requests', async () => {
  for (const data of [{}, {GITHUB_ACTIONS:'true'}, {...env, WORKERS_CI_BRANCH:'feature'}])
    await verify(data, assert.fail)
})
test('production requires both successful push workflows for current main', async () => {
  await check(ok)
  await assert.rejects(check(ok, 'b'.repeat(40)), /Superseded/)
  for (const conclusion of ['failure','cancelled','skipped','timed_out',null])
    await assert.rejects(check([ok[0], {...ok[1], conclusion}]), /failed/)
  for (const diff of [{head_sha:'old'}, {head_branch:'fork'}, {event:'pull_request'},
    {workflow_id:1}, {path:'other'}, {status:'in_progress'}])
    await assert.rejects(check([ok[0], {...ok[1], ...diff}]), /incomplete/)
})
test('missing metadata and unavailable GitHub block production', async () => {
  await assert.rejects(verify({...env, WORKERS_CI_BRANCH:''}), /branch/)
  await assert.rejects(verify({...env, WORKERS_CI_COMMIT_SHA:''}), /SHA/)
  await assert.rejects(verify(env, async () => { throw Error('offline') }), /offline/)
})
test('waits only until both validations pass', async () => {
  let waits = 0
  await verify(env, async path => path === '/branches/main' ? {commit:{sha}} :
    {workflow_runs: waits ? ok : [ok[0]]}, async () => waits++)
  assert.equal(waits, 1)
})
test('one transient retry per build, with the same SHA, including the final main check', async () => {
  for (const failAt of [1, 2]) {
    const paths = [], delays = []
    await verify(env, async path => {
      paths.push(path)
      if (paths.length === failAt) throw new TypeError('fetch failed')
      return path === '/branches/main' ? {commit:{sha}} : {workflow_runs:ok}
    }, async delay => delays.push(delay))
    assert.deepEqual(delays, [3000])
    assert.equal(paths[failAt - 1], paths[failAt])
    assert.equal(paths.at(-1), '/branches/main')
  }
  let calls = 0
  await assert.rejects(verify(env, async () => {
    calls++
    if (calls === 2) return {workflow_runs:ok}
    throw Object.assign(new Error('unavailable'), {status:503})
  }, async () => {}), /unavailable/)
  assert.equal(calls,3)
  for (const status of [401,403,429]) {
    await assert.rejects(verify(env, async () => { throw Object.assign(new Error('stop'),{status}) }, assert.fail), /stop/)
  }
})
