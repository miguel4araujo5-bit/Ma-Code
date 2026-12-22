// Only Workers Builds runs this gate. GitHub Actions must never wait for itself.
import { setTimeout as sleep } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'

const repo = 'https://api.github.com/repos/miguel4araujo5-bit/Ma-Code'
const workflows = new Map([
  [277977095, '.github/workflows/deploy.yml'],
  [383364243, '.github/workflows/ma-professor-validation.yml']
])

async function read(path) {
  const response = await fetch(repo + path, {
    headers: { 'User-Agent': 'Ma-Code-production-check', 'Cache-Control': 'no-cache' },
    signal: AbortSignal.timeout(15000), redirect: 'error'
  })
  if (!response.ok) {
    const error = new Error('GitHub HTTP ' + response.status)
    error.status = response.status
    throw error
  }
  return response.json()
}

export async function verify(env, get = read, wait = sleep) {
  if (env.WORKERS_CI !== '1') return
  const branch = env.WORKERS_CI_BRANCH
  if (!branch) throw new Error('Missing Workers branch')
  if (branch !== 'main') return
  const sha = env.WORKERS_CI_COMMIT_SHA
  if (!/^[a-f0-9]{40}$/.test(sha)) throw new Error('Missing or invalid production SHA')

  // One extra read per build, including the final branch check. No retries for
  // access, quota, malformed JSON, failed jobs or a different main revision.
  let retried = false
  async function readState(path) {
    try {
      return await get(path)
    } catch (error) {
      const transient = error instanceof TypeError || error?.name === 'TimeoutError' ||
        [408, 500, 502, 503, 504].includes(error?.status)
      if (!transient || retried) throw error
      retried = true
      await wait(3000)
      return get(path)
    }
  }

  // Bound build time and public API usage. Never fall back to another revision.
  for (let attempt = 0; attempt < 10; attempt++) {
    if (attempt) await wait(60000)
    const { workflow_runs: runs } = await readState('/actions/runs?event=push&branch=main&head_sha=' + sha)
    let ready = true
    for (const [id, path] of workflows) {
      const matches = runs.filter(r => r.workflow_id === id && r.path === path &&
        r.event === 'push' && r.head_branch === 'main' && r.head_sha === sha)
      if (!matches.length) ready = false
      for (const run of matches) {
        if (run.status !== 'completed') ready = false
        else if (run.conclusion !== 'success') throw new Error(path + ' failed: ' + run.conclusion)
      }
    }
    if (ready) {
      const head = await readState('/branches/main')
      if (head.commit.sha !== sha) throw new Error('Superseded production revision')
      console.log('Both GitHub workflows passed for main', sha)
      return
    }
    console.log('Waiting for main validation', sha)
  }
  throw new Error('Required GitHub validation missing or incomplete')
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await verify(process.env)
}
