import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { compare, mediaType, markCopies, repeatedBytes, signature } from '../../public/ma-media/scan.js'

const file = (id, content, lastModified = id, name = id + '.jpg') => {
  const f = new File([content], name, { lastModified })
  return { file: f, id, kind: mediaType(f) }
}
const run = (items, options) => compare(items, { signal: new AbortController().signal, ...options })
const read = name => readFileSync(new URL('../../public/' + name, import.meta.url), 'utf8')

test('media types, empty files, hidden files and Photos libraries', () => {
  for (const [name, expected] of [['a.HEIC','photo'], ['v.MOV','video'], ['m.m4a','audio'],
    ['.secret.jpg',undefined], ['x.svg',undefined], ['x.txt',undefined]]) {
    assert.equal(file(1, 'x', 5, name).kind, expected)
  }
  assert.equal(file(1,'').kind, undefined)
  assert.equal(mediaType({ size: 1, name: 'a.jpg', webkitRelativePath: 'D/a.photoslibrary/a.jpg' }), undefined)
})

test('equal length is insufficient, multiple exact groups, newest and changing the keeper', async () => {
  const items = ['cat','dog','cat','bag','dog','cat'].map((s,i) => file(i, s))
  const { exact, similar } = await run(items)
  assert.deepEqual(exact.map(group => group.map(x => x.id)), [[5,2,0],[4,1]])
  assert.deepEqual(similar, [])
  assert.equal(repeatedBytes(exact[0]), 6)
  assert.deepEqual([...markCopies(exact, new Map())], [2,0,1])
  assert.deepEqual([...markCopies(exact, new Map([[5,0],[4,999]]))], [5,2,1])
})

test('large videos compare in bounded slices and include the final byte', async () => {
  const data = new Uint8Array(65536 + 4 * 1024 * 1024 + 1)
  const movies = [file(1,data,1,'a.mov'),file(2,data,2,'b.mov')]
  data[data.length - 1] = 123
  movies.push(file(3,data,3,'c.mov'))
  for (const item of movies) {
    const source = item.file
    item.file = { size: source.size, lastModified: source.lastModified, slice(a,b) {
      assert.ok(b - a <= 2 * 1024 * 1024)
      return source.slice(a,b)
    }}
  }
  const { exact } = await run(movies)
  assert.deepEqual(exact.map(g => g.map(x => x.id)), [[2,1]])
})

test('a fingerprint identifies the content between comparisons, at every size', async () => {
  const print = async (...contents) => {
    const { exact, prints } = await run(contents.flatMap((x, i) => [file(2 * i, x), file(2 * i + 1, x)]))
    return exact.map(group => prints.get(group))
  }
  const big = new Uint8Array(65536 + 3 * 1024 * 1024), other = big.slice()
  other[70000] = 1
  assert.deepEqual(await print('cat'), await print('cat'))
  assert.deepEqual(await print(big), await print(big))
  assert.equal(new Set(await print('cat', 'dog', big, other)).size, 4)
})

test('a failed read never proves a match and does not discard other copies', async () => {
  const broken = file(0,'abc')
  broken.file = {size:3, slice() { throw new Error('unavailable') }}
  const { exact, unreadable } = await run([broken, file(2,'abc'), file(5,'abc')])
  assert.deepEqual([...unreadable], [0])
  assert.deepEqual(exact[0].map(x => x.id), [5,2])
})

test('visual matches are hints, exact copies excluded, unsupported previews reported', async () => {
  const items = [file(0,'a'),file(1,'a'),file(2,'bb'),file(3,'ccc'),file(4,'dddd')]
  const describe = async f => {
    if (f.size === 4) throw Error()
    const rgba = Uint8Array.from({ length: 576 }, (_,i) => ((i % 47) + f.size) * 4)
    return signature(rgba, f.size === 3 ? 2 : 1)
  }
  const { similar, exact, noPreview } = await run(items, { visual:true, describe })
  assert.deepEqual(similar.map(g => g.map(x => x.id)), [[2,1]])
  assert.deepEqual([...noPreview], [4])
  assert.deepEqual([...markCopies(exact,new Map())], [0])
})

test('stop during processing', async () => {
  const c = new AbortController()
  await assert.rejects(run([file(1,'x'),file(2,'x')], {
    signal:c.signal, report: () => c.abort()
  }), { name:'AbortError' })
})

test('page isolated from main routes, trackers and network APIs', () => {
  const html = read('ma-media/index.html')
  assert.match(html, /content="noindex,nofollow/)
  assert.match(html, /connect-src 'none'/)
  assert.doesNotMatch(html, /https?:|src="\/src|<form/)
  const scripts = ['app.js', 'scan.js', 'picks.js', 'manage.js'].map(name => read('ma-media/' + name)).join('')
  const network = /fetch\(|XMLHttpRequest|sendBeacon|WebSocket|indexedDB|sessionStorage|innerHTML|https?:\/\/(?!www.w3.org\/2000\/svg)/
  assert.doesNotMatch(scripts + read('ma-media/list.js'), network)
  // Only the review list is stored, and only by its own module.
  assert.doesNotMatch(scripts, /localStorage/)
  assert.doesNotMatch(read('sitemap.xml') + read('robots.txt'), /ma-media/i)
  for (const path of ['MACode', 'ProductsPage']) {
    assert.doesNotMatch(readFileSync(new URL('../../src/pages/' + path + '.tsx', import.meta.url),'utf8'), /ma[- ]media/i)
  }
  assert.match(read('_headers'), /\/ma-media\/\*\s+X-Robots-Tag: noindex/)
})

test('offline allowlist, cache isolation, readiness, no cached media or unrelated requests', async () => {
  const listeners = {}, stored = new Map(), deleted = [], origin = 'https://ma-code.test'
  const self = { location:{ origin }, clients:{ claim(){} }, skipWaiting(){},
    addEventListener:(name,cb) => { listeners[name] = cb } }
  const cache = {
    addAll(requests) {
      for (const req of requests) {
        assert.equal(req.opts.credentials, 'omit')
        assert.match(req.path, /^\/ma-media\//)
        const path = req.path === '/ma-media/' ? 'ma-media/index.html' : req.path.slice(1)
        stored.set(req.path, read(path))
      }
    },
    match: key => stored.get(key)
  }
  const caches = { open:() => cache, keys: () => ['ma-professor','ma-media-shell-old','ma-btc'], delete:key => deleted.push(key) }
  runInNewContext(read('ma-media-sw.js'), { self, caches, URL, Request:class {
    constructor(path,opts){ Object.assign(this,{path,opts}) }
  }})
  const runEvent = async (name, props = {}) => {
    let pending
    listeners[name]({ ...props, waitUntil:p => { pending = p }, respondWith:p => { pending = p } })
    return pending
  }
  await runEvent('install')
  await runEvent('activate')
  assert.deepEqual(deleted, ['ma-media-shell-old'])
  const get = (url,method='GET') => runEvent('fetch',{ request:{ url,method } })
  assert.equal(await get(origin+'/ma-media'), read('ma-media/index.html'))
  assert.equal(await get(origin+'/ma-media/app.js?test'), read('ma-media/app.js'))
  for (const path of ['/api/ma-professor/cloud-backup','/','/produtos/ma-professor','/ma-media/photo.jpg']) {
    assert.equal(await get(origin + path),undefined)
  }
  assert.equal(await get('https://example.org/ma-media/app.js'),undefined)
  assert.equal(await get(origin+'/ma-media/app.js','POST'),undefined)
  let ready
  const msg = { data:'ready', ports:[{ postMessage:v => {ready=v} }] }
  await runEvent('message',msg)
  assert.equal(ready,true)
  stored.delete('/ma-media/scan.js')
  await runEvent('message',msg)
  assert.equal(ready,false)
})

test('Mac transfer uses the exact same fingerprint across chunk boundaries', async () => {
  const { fingerprint } = await import('../../public/ma-media/scan.js')
  const signal = new AbortController().signal
  for (const length of [1,65536,65537,65536+2097152+1]) {
    const file = new File([new Uint8Array(length).fill(156)],'a.png')
    const identical = await compare([{id:'a',file},{id:'b',file}],{signal,visual:false})
    assert.equal(await fingerprint(file,signal),identical.prints.get(identical.exact[0]))
    await assert.rejects(fingerprint(file,AbortSignal.abort()), {name:'AbortError'})
  }
})
