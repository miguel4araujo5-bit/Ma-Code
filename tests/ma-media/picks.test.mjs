import test from 'node:test'
import assert from 'node:assert/strict'
import { checkEdits, chooseKeepers, partners, placeOf, readFolder, readPick, repeated, safeCopies } from '../../public/ma-media/picks.js'

const pick = (batch, paths, { size = 5, date = 1000, ...options } = {}) => readPick(
  paths.map(path => ({ path, file: new File(['x'.repeat(size)], path.split('/').pop(), { lastModified: date }) })), { key: batch, batch, ...options })
const names = asks => asks.flatMap(ask => [...ask.items].map(x => x.path))

test('names, places and files left out', () => {
  const items = pick('Fotos (2)', ['Fotos/a.jpg', 'Fotos/2024/Verão/b.mov', 'Fotos/notas.txt', 'Fotos/.oculto.jpg'])
  assert.deepEqual(items.map(x => [x.id, x.name, placeOf(x)]),
    [['Fotos (2)-0', 'a.jpg', 'Fotos (2)'], ['Fotos (2)-1', 'b.mov', 'Fotos (2)/2024/Verão']])
  assert.equal(placeOf(pick('Ficheiros 3', ['c.jpg'])[0]), 'Ficheiros 3')
})

test('the same folder, a folder inside it and the folder around it', () => {
  const all = ['Fotos/capa.jpg', 'Fotos/2024/a.jpg', 'Fotos/2024/b.jpg']
  const inside = ['2024/a.jpg', '2024/b.jpg']
  assert.deepEqual(names(repeated(pick('A', all), pick('B', all))), all)
  assert.deepEqual(names(repeated(pick('A', all), pick('B', inside))), inside)
  assert.deepEqual(names(repeated(pick('A', inside), pick('B', all))), all.slice(1))
  assert.deepEqual(names(repeated(pick('A', ['Fotos/2024/a.jpg']), pick('B', ['a.jpg']))), ['a.jpg'])
})

test('each question is about one pair of places', () => {
  const mac = pick('Fotos', ['Fotos/2024/a.jpg']), disk = pick('Fotos (2)', ['Fotos/2024/a.jpg'])
  const loose = pick('Ficheiros 3', ['a.jpg']), whole = ['Disco/Fotos/2024/a.jpg', 'Disco/Antigas/Fotos/2024/a.jpg']
  const asks = (known, next) => repeated(known, next).map(x => [x.from, ...x.places].join(' = '))
  assert.deepEqual(asks([...mac, ...disk], pick('Disco', whole)),
    ['Disco/Fotos = Fotos', 'Disco/Fotos = Fotos (2)', 'Disco/Antigas/Fotos = Fotos', 'Disco/Antigas/Fotos = Fotos (2)'])
  assert.deepEqual(asks(disk, pick('2024', ['2024/a.jpg'])), ['2024 = Fotos (2)/2024'])
  assert.deepEqual(asks([...mac, ...loose], pick('Ficheiros 4', ['a.jpg'])), [' = Fotos', ' = Ficheiros 3'])
  assert.deepEqual(asks(loose, pick('Disco', whole)), ['Disco/Fotos/2024 = Ficheiros 3', 'Disco/Antigas/Fotos/2024 = Ficheiros 3'])
  const phone = n => pick('Fotos e vídeos ' + n, ['a.jpg'], { photos: true })
  assert.deepEqual(asks([...phone(1), ...phone(2)], phone(3)), [' = Fotos e vídeos 1 = Fotos e vídeos 2'])
})

test('with true answers every file counts once and none is missed', () => {
  let random = 5
  const next = n => (random = (random * 48271) % 2147483647) % n
  const base = ['a.jpg', '2024/b.jpg', '2024/c.jpg']
  const roots = ['Mac/Fotos', 'Mac/Fotos/2024', 'Disco', 'Disco/Fotos', 'Disco/Backup', 'Disco/Fotos/2024', 'Disco/Backup/Fotos']
  for (let round = 0; round < 2000; round++) {
    const world = ['Mac/Fotos', 'Disco/Fotos', 'Disco/Backup/Fotos', 'Disco/Backup/2024'].flatMap(root => next(3) ? base.filter(() => next(4)).map(x => root + '/' + x) : [])
    const batches = {}, reached = new Set()
    let selection = []
    for (let n = 1; n < 5; n++) {
      const root = roots[next(roots.length)], above = root.slice(0, root.lastIndexOf('/') + 1)
      const files = world.filter(path => path.startsWith(root + '/'))
      for (const path of files) reached.add(path)
      batches['L' + n] = root
      // Same name and size everywhere, as in a backup that keeps the dates.
      let picked = pick('L' + n, files.map(path => path.slice(above.length)))
      for (const { from, places, items } of repeated(selection, picked)) {
        const [batch, ...inside] = [...places][0].split('/')
        if (above + from === [batches[batch], ...inside].join('/')) picked = picked.filter(x => !items.has(x))
      }
      selection = [...selection, ...picked.map(x => Object.assign(x, { real: above + x.path }))]
    }
    assert.deepEqual(selection.map(x => x.real).sort(), [...reached].sort(), 'round ' + round)
  }
})

test('real copies elsewhere are compared without a question', () => {
  const fotos = pick('Fotos', ['Fotos/2024/a.jpg'])
  assert.equal(repeated(fotos, pick('Disco', ['Disco/2024/a.jpg'])).length, 0)
  assert.equal(repeated(fotos, pick('B', ['2024/a (1).jpg'])).length, 0)
  assert.equal(repeated(fotos, pick('B', ['2024/a.jpg'], { size: 6 })).length, 0)
  assert.equal(repeated(pick('A', ['Fotos/xa.jpg']), pick('B', ['a.jpg'])).length, 0)
})

test('a new date alone cannot prove a subfolder is a different copy', () => {
  const fotos = pick('Fotos', ['Fotos/2024/a.jpg'])
  assert.equal(repeated(fotos, pick('B', ['2024/a.jpg'], { date: 2000 })).length, 1)
})

test('photos that the system copies for each selection have no known date', () => {
  const first = pick('Fotos e vídeos 1', ['IMG_1.jpeg'], { date: 5000, since: 4000 })
  const later = pick('Fotos e vídeos 2', ['IMG_1.jpeg', 'IMG_2.jpeg'], { date: 9000, since: 8000 })
  assert.equal(first[0].date, 0)
  assert.deepEqual(names(repeated(first, later)), ['IMG_1.jpeg'])
  assert.equal(pick('A', ['a.jpg'], { date: 3999, since: 4000 })[0].date, 3999)
})

test('accented names match in both Unicode forms', () => {
  const composed = 'Férias/avó.jpg'.normalize('NFC'), split = composed.normalize('NFD')
  assert.notEqual(composed, split)
  assert.deepEqual(names(repeated(pick('A', [composed]), pick('B', [split]))), [composed])
})

// Builds the exact groups that a comparison would give, newest first.
const compared = (...picks) => {
  const byContent = new Map()
  for (const item of picks.flat()) {
    const key = item.content
    if (!byContent.has(key)) byContent.set(key, [])
    byContent.get(key).push(item)
  }
  return [...byContent.values()].filter(group => group.length > 1).map(group => group.sort((a, b) => b.date - a.date))
}
// files: { path: content } where a sidecar has its size as content.
const from = (batch, files, date = 1000) => {
  const items = readPick(Object.entries(files).map(([path, content]) => ({ path, file: new File(
    ['x'.repeat(typeof content === 'number' ? content : 5)], path.split('/').pop(), { lastModified: date }) })), { key: batch, batch })
  for (const item of items) item.content = files[item.path]
  return items
}
const decide = groups => {
  const keep = chooseKeepers(groups, new Set(), new Set())
  const keeperOf = group => group.find(x => x.id === keep.get(group[0].id)) || group[0]
  const { safe, split } = safeCopies(groups, keeperOf)
  const paths = ids => groups.flat().filter(x => ids.has(x.id)).map(x => x.path).sort()
  return { stay: groups.map(group => keeperOf(group).path).sort(), go: paths(safe), ask: paths(split), keeperOf, safe }
}

test('a lone copy goes and the Live Photo stays, even when it is older', () => {
  const live = from('A', { 'Fotos/IMG_1.HEIC': 'foto', 'Fotos/IMG_1.MOV': 'video' }, 1000)
  const { stay, go, ask } = decide(compared(live, from('B', { 'Disco/copia.HEIC': 'foto' }, 9000)))
  assert.deepEqual([stay, go, ask], [['Fotos/IMG_1.HEIC'], ['Disco/copia.HEIC'], []])
  assert.deepEqual(partners(live[0]).map(x => x.name), ['IMG_1.MOV'])
})

test('a whole pair goes when another whole pair stays', async () => {
  const mac = { 'Fotos/IMG_1.HEIC': 'foto', 'Fotos/IMG_1.MOV': 'video', 'Fotos/IMG_1.AAE': 3 }
  const disk = { 'Disco/img_1.heic': 'foto', 'Disco/img_1.mov': 'video', 'Disco/img_1.aae': 3 }
  const both = [from('A', mac), from('B', disk)]
  both[1][0].date = 9000
  const groups = compared(...both)
  assert.deepEqual(decide(groups).go, []) // Same size is not proof.
  await checkEdits(groups,new AbortController().signal)
  const plan = decide(groups)
  assert.deepEqual([plan.stay, plan.go, plan.ask], [['Disco/img_1.heic', 'Disco/img_1.mov'], ['Fotos/IMG_1.HEIC', 'Fotos/IMG_1.MOV'], []])
  // With another edit beside it, only the user can choose.
  const edited = decide(compared(from('A', mac), from('B', { ...disk, 'Disco/img_1.aae': 4 })))
  assert.deepEqual([edited.go, edited.ask], [[], ['Disco/img_1.heic', 'Disco/img_1.mov']])
  // The fuller set stays.
  const { stay, ask } = decide(compared(from('B', { 'Disco/img_1.heic': 'foto', 'Disco/img_1.mov': 'video' }, 9000), from('A', mac)))
  assert.deepEqual([stay, ask], [['Fotos/IMG_1.HEIC', 'Fotos/IMG_1.MOV'], []])
})

test('after another comparison, a marked copy is never the one to keep', () => {
  const live = from('A', { 'Fotos/IMG_1.HEIC': 'foto', 'Fotos/IMG_1.MOV': 'video' }, 9000)
  const [group] = compared(live, from('B', { 'Disco/a.heic': 'foto', 'Disco/b.heic': 'foto' }))
  const kept = (wanted, marked) => chooseKeepers([group], new Set(wanted), new Set(marked)).get(group[0].id) ?? group[0].id
  assert.equal(kept([], []), 'A-0')
  assert.equal(kept([], ['A-0']), 'B-0')
  assert.equal(kept(['B-1'], ['A-0']), 'B-1')
  assert.equal(kept(['B-1'], ['B-1']), 'A-0')
  assert.equal(kept([], ['A-0', 'B-0', 'B-1']), 'A-0')
})

test('names that repeat without a pair are ordinary copies', () => {
  const same = from('A', { 'Fotos/a.jpg': 'foto', 'Fotos/a.jpeg': 'foto' })
  const [group] = compared(same)
  assert.deepEqual(partners(group[0], group), [])
  assert.deepEqual(decide([group]).go.length, 1)
  assert.equal(from('A', { 'Fotos/a.jpg': 'foto', 'Fotos/2024/a.mov': 'video' })[0].pair, undefined)
})

test('marking every safe copy never leaves half a pair', () => {
  let random = 11
  const next = n => (random = (random * 48271) % 2147483647) % n
  for (let round = 0; round < 1500; round++) {
    const picks = Array.from({ length: 2 + next(3) }, (_, i) => {
      const files = {}
      for (let n = 0; n < 2; n++) {
        const path = 'P' + i + '/' + n
        files[path + '.heic'] = 'foto' + next(2)
        if (next(3)) files[path + '.mov'] = 'video' + next(2)
        if (!next(3)) files[path + '.aae'] = 1 + next(2)
      }
      return from('P' + i, files, 1000 + next(5))
    })
    const groups = compared(...picks), { safe, keeperOf } = decide(groups)
    for (const group of groups) assert.ok(!safe.has(keeperOf(group).id))
    for (const item of picks.flat()) {
      if (!safe.has(item.id)) continue
      const mates = partners(item).filter(x => x.item)
      assert.ok(mates.every(x => safe.has(x.item.id)), 'half a pair in round ' + round)
      const stays = keeperOf(groups.find(group => group.includes(item)))
      for (const { item: mate } of mates) {
        assert.ok(stays.pair.some(x => x.item?.content === mate.content && !safe.has(x.item.id)), 'no whole pair left in round ' + round)
      }
    }
  }
})

test('a dropped folder is read to the end, in order, and packages stay closed', async () => {
  const file = (fullPath, broken) => ({ isFile: true, fullPath,
    file: (resolve, reject) => broken ? reject(new Error('unavailable')) : resolve(new File(['x'], fullPath.split('/').pop())) })
  const folder = (fullPath, ...inside) => ({ isFile: false, fullPath, createReader: () => {
    const rest = [...inside]
    // Browsers deliver long folders in parts and end with an empty one.
    return { readEntries: resolve => resolve(rest.splice(0, 2)) }
  } })
  const never = { isFile: false, fullPath: '/Fotos/Fototeca.photoslibrary', createReader() { throw new Error('opened') } }
  const tree = folder('/Fotos', file('/Fotos/c.jpg'), file('/Fotos/b.jpg'), never, file('/Fotos/x.jpg', true),
    folder('/Fotos/2024', file('/Fotos/2024/a.jpg')), folder('/Fotos/vazia'))
  const seen = []
  const { files, closed, failed } = await readFolder(tree, { signal: new AbortController().signal, report: n => seen.push(n) })
  assert.deepEqual(files.map(x => x.path), ['Fotos/2024/a.jpg', 'Fotos/b.jpg', 'Fotos/c.jpg'])
  assert.deepEqual([closed, failed, seen], [['Fotos/Fototeca.photoslibrary'], 1, [1, 2, 3]])

  const stop = new AbortController()
  await assert.rejects(readFolder(tree, { signal: stop.signal, report: () => stop.abort() }), { name: 'AbortError' })
})

test('a failed sidecar read protects both the image and the video', async () => {
  const pair = label => from(label, { 'IMG.heic':'photo','IMG.mov':'video','IMG.aae':4 })
  const first = pair('A'), other = pair('B')
  const groups = compared(first,other)
  const edit = first[0].pair.find(x => !x.item)
  edit.file = { arrayBuffer() { throw Error('offline') } }
  await checkEdits(groups, new AbortController().signal)
  assert.deepEqual(decide(groups).go,[])
})

test('phone photos with changed non-temporary dates need a confirmation', () => {
  const first = pick('Fotos e vídeos 1', ['foto.heic'], { photos:true,date:1000 })
  const next = pick('Fotos e vídeos 2', ['foto.heic'], { photos:true,date:2900 })
  assert.deepEqual(names(repeated(first,next)), ['foto.heic'])
})
