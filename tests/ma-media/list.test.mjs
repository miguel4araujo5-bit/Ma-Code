import test from 'node:test'
import assert from 'node:assert/strict'
import { load, merge, parse, pending, store, storageKey, toText } from '../../public/ma-media/list.js'

const item = (id, place = 'Fotos') => ({ id, name: id + '.jpg', place, size: 5, date: 1000 })
const group = (id, keep, ...copies) => ({ id, keep: item(keep), copies: copies.map(x => item(x)), members: [keep, ...copies] })
const ids = list => list.map(({ id, keep, copies }) => [id, keep.id, ...copies.map(copy => copy.id)].join(' '))

test('marks follow the screen during one session', () => {
  let list = merge([], 's1', [group('x', 'a', 'b', 'c'), group('y', 'd', 'e'), group('z', 'f')])
  assert.deepEqual(ids(list), ['x a b c', 'y d e'])
  list[0].copies[1].done = true
  assert.equal(pending(list), 2)
  list = merge(list, 's1', [group('x', 'b', 'a', 'c'), { ...group('y', 'd'), members: ['d', 'e'] }, group('z', 'f', 'g')])
  assert.deepEqual(ids(list), ['x b a c', 'z f g'])
  assert.deepEqual(list[0].copies.map(copy => copy.done), [false, true])
})

test('one disk after another: copies marked before stay on the list', () => {
  // Photos with disk A, all marked. Then disk B takes the place of A.
  let list = merge([], 's1', [group('x', 'mac', 'a')])
  list[0].copies[0].done = true
  list = merge(list, 's1', [{ ...group('x', 'mac'), members: ['mac', 'b'] }])
  assert.deepEqual(ids(list), ['x mac a'])
  list = merge(list, 's1', [group('x', 'mac', 'b')])
  assert.deepEqual(ids(list), ['x mac b a'])
  assert.deepEqual(list[0].copies.map(copy => copy.done), [false, true])
  // Another file to keep, or another day: only the latest choice is certain.
  assert.deepEqual(ids(merge(list, 's1', [group('x', 'b', 'mac')])), ['x b mac'])
  assert.deepEqual(ids(merge(list, 's2', [group('x', 'mac', 'c')])), ['x mac c'])
})

test('an earlier list stays until the same content is marked again', () => {
  const earlier = merge([], 's1', [group('x', 'a', 'b'), group('y', 'd', 'e')])
  assert.deepEqual(ids(merge(earlier, 's2', [{ ...group('x', 'b'), members: ['a', 'b'] }, group('z', 'f')])), ['x a b', 'y d e'])
  assert.deepEqual(ids(merge(earlier, 's2', [group('x', 'b', 'a')])), ['x b a', 'y d e'])
})

test('no sequence of choices asks to remove every copy', () => {
  let list = [], random = 7
  const next = n => (random = (random * 48271) % 2147483647) % n
  for (let round = 0; round < 400; round++) {
    const screen = ['x', 'y', 'z'].filter(() => next(4)).map(id => {
      const files = [0, 1, 2, 3].map(n => id + n).sort(() => next(3) - 1).slice(0, 2 + next(3))
      return { ...group(id, files[0], ...files.slice(1).filter(() => next(2))), members: files }
    })
    list = merge(list, 's' + (round >> 2), screen)
    assert.equal(new Set(list.map(x => x.id)).size, list.length)
    for (const { keep, copies } of list) assert.ok(copies.length && !copies.some(copy => copy.id === keep.id))
  }
})

test('stored text has only the fields of the list', () => {
  const memory = new Map()
  globalThis.localStorage = {
    getItem: key => memory.get(key) ?? null, setItem: (key, value) => memory.set(key, value), removeItem: key => memory.delete(key)
  }
  try {
    const list = merge([], 's1', [group('x', 'a', 'b')])
    assert.equal(store(list), true)
    assert.deepEqual([...memory.keys()], [storageKey])
    const keys = new Set()
    JSON.parse(memory.get(storageKey), (key, value) => { if (Number.isNaN(Number(key))) keys.add(key); return value })
    assert.deepEqual([...keys].sort(), ['', 'copies', 'date', 'done', 'id', 'keep', 'name', 'place', 'session', 'size'].filter(Boolean).sort())
    assert.deepEqual(ids(load()), ids(list))
    store([])
    assert.equal(memory.size, 0)
    globalThis.localStorage = { get getItem() { throw new Error('blocked') }, get setItem() { throw new Error('blocked') } }
    assert.equal(store(list), false)
    assert.deepEqual(load(), [])
  } finally { delete globalThis.localStorage }
})

test('damaged or foreign data never breaks the application', () => {
  for (const saved of [null, '', '{', '{}', 'null', '[null]', '[{"id":"x"}]', '[{"id":"x","keep":{"name":"a"},"copies":"b"}]',
    '[{"id":"x","keep":{"name":"a"},"copies":[{"name":5}]}]']) assert.deepEqual(parse(saved), [])
  const [kept] = parse('[{"id":"x","extra":1,"keep":{"name":"a","size":-4},"copies":[{"name":"b","done":"yes","date":"2"}]}]')
  assert.deepEqual(kept, { id: 'x', session: '', keep: { id: '', name: 'a', place: '', size: 0, date: 0, done: false },
    copies: [{ id: '', name: 'b', place: '', size: 0, date: 0, done: false }] })
})

test('the text says what to keep, review and what is done', () => {
  const list = merge([], 's1', [group('x', 'a', 'b', 'c')])
  list[0].copies[0].done = true
  assert.equal(toText(list, x => x.name + ' · ' + x.place).split('\n').slice(3).join('|'),
    'Grupo 1|Manter · a.jpg · Fotos|Tratado · b.jpg · Fotos|Rever · c.jpg · Fotos')
})
