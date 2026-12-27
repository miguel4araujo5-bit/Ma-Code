// What was selected and where each file came from. Pure functions, no DOM.
import { isClosed, mediaType } from './scan.js'

const folderOf = path => path.slice(0, Math.max(0, path.lastIndexOf('/')))
const append = (map, key, value) => map.has(key) ? map.get(key).push(value) : map.set(key, [value])
const extension = name => name.slice(name.lastIndexOf('.') + 1).toLowerCase()
// Small files that photo and video applications keep next to an original.
const sidecar = /\.(aae|xmp|thm|srt|lrv|json|dop|pp3)$/i

export const inLibrary = path => /\.photos?library(\/|$)/i.test(path)

// Reads a dropped folder. Hidden items and packages are listed but not opened.
export async function readFolder(folder, { signal, report = () => {} }) {
  const files = [], closed = []
  let failed = 0
  async function walk(entry) {
    signal.throwIfAborted()
    const path = entry.fullPath.replace(/^\//, '')
    if (!entry.isFile && isClosed(path + '/')) { closed.push(path); return }
    try {
      if (entry.isFile) {
        files.push({ file: await new Promise((resolve, reject) => entry.file(resolve, reject)), path })
        report(files.length)
        return
      }
      const reader = entry.createReader()
      for (;;) {
        const some = await new Promise((resolve, reject) => reader.readEntries(resolve, reject))
        if (!some.length) return
        await Promise.all(some.map(walk))
      }
    } catch (error) {
      if (signal.aborted) throw error
      failed++
    }
  }
  await walk(folder)
  signal.throwIfAborted()
  files.sort((a, b) => a.path < b.path ? -1 : 1)
  return { files, closed, failed }
}

// files: [{ file, path }]. A file dated after the picker opened is a copy the
// system made for this selection, so its date says nothing about the original.
export function readPick(files, { key, batch, photos = false, since = Infinity }) {
  const items = [], together = new Map()
  for (const { file, path: raw } of files) {
    // The same accented name can arrive in two Unicode forms on a Mac.
    const path = raw.normalize(), kind = mediaType(file, path)
    const name = path.slice(path.lastIndexOf('/') + 1)
    if (!kind && (!sidecar.test(name) || isClosed(path))) continue
    const item = kind && {
      file, kind, batch, photos, path, name, id: key + '-' + items.length,
      date: file.lastModified < since ? file.lastModified : 0
    }
    if (item) items.push(item)
    append(together, folderOf(path) + '/' + name.replace(/\.[^.]*$/, '').toLowerCase(), { name, size: file.size, item, file })
  }
  // One name with several extensions: Live Photo, RAW with JPEG, saved edits.
  for (const pair of together.values()) {
    if (new Set(pair.map(x => extension(x.name))).size < 2) continue
    for (const { item } of pair) if (item) item.pair = pair
  }
  return items
}

// When a previously selected photo is encountered inside a folder, keep the
// relationship with the MOV/RAW/edit even though the duplicate pick is dropped.
// Do not guess which photo owns an ambiguous set of companions.
export function linkConfirmed(replacements) {
  const touched = new Set()
  for (const pair of new Set([...replacements.keys()].map(x => x.pair).filter(Boolean))) {
    const related = new Set()
    let uncertain = false
    for (const member of pair) {
      if (!member.item) continue
      const matches = replacements.get(member.item)
      if (matches?.length === 1) member.item = matches[0]
      else if (matches) uncertain = true
      for (const item of matches || [member.item]) related.add(item)
    }
    const existing = new Set([...related].map(x => x.pair).filter(x => x && x !== pair))
    if (!uncertain && existing.size === 1) {
      const [old] = existing
      if (old.length === pair.length && pair.every(x => x.item && old.some(y => y.item === x.item))) continue
    }
    if (existing.size) uncertain = true
    for (const item of related) {
      if (uncertain) item.uncertain = true
      if (!item.pair) item.pair = pair
      touched.add(item.id)
    }
  }
  return touched
}

// Read only companions of exact matches. An unreadable, empty or unusually
// large edit cannot prove equivalence and stays out of bulk marking.
export async function checkEdits(groups, signal) {
  const edits = new Set()
  for (const group of groups) for (const item of group) {
    for (const member of item.pair || []) if (!member.item) edits.add(member)
  }
  for (const edit of edits) {
    signal.throwIfAborted()
    edit.digest = null
    if (!edit.size || edit.size > 4 * 1024 * 1024) continue
    try {
      const bytes = await edit.file.arrayBuffer()
      if (bytes.byteLength !== edit.size) continue
      const digest = await crypto.subtle.digest('SHA-256', bytes)
      edit.digest = new Uint8Array(digest).join('.')
    } catch { /* Leave this edit protected. */ }
  }
  signal.throwIfAborted()
}

// What goes together with a file, leaving out its own identical copies.
export const partners = (item, group = [item]) => (item.pair || []).filter(other =>
  extension(other.name) !== extension(item.name) && !group.includes(other.item))

// Copies that can go without splitting a pair: a whole pair goes only when
// another whole pair stays. The others are left for the user to decide.
export function safeCopies(groups, keeperOf) {
  const kept = new Map(), safe = new Set(), split = new Set()
  for (const group of groups) {
    const keeper = keeperOf(group)
    for (const item of group) kept.set(item, keeper)
  }
  for (const group of groups) for (const item of group) {
    const keeper = kept.get(item)
    if (item === keeper) continue
    const whole = !item.uncertain && !keeper.uncertain && partners(item, group).every(other =>
      keeper.pair?.some(x => other.item ?
        x.item && x.item !== other.item && x.item === kept.get(other.item) :
        !x.item && x.size === other.size && other.digest && x.digest === other.digest &&
          extension(x.name) === extension(other.name)))
    ;(whole ? safe : split).add(item.id)
  }
  // One member may have a different keeper or be outside the selected types.
  // Never mark just the other half of such a set.
  for (const [item, keeper] of kept) {
    if (!safe.has(item.id) || !item.pair || item.pair === keeper.pair) continue
    if (item.pair.some(x => x.item && !safe.has(x.item.id))) {
      for (const { item: mate } of item.pair) if (mate && safe.delete(mate.id)) split.add(mate.id)
    }
  }
  return { safe, split }
}

// The copy to keep: the user's choice, then the one that keeps a pair together,
// then the most recent. A copy already marked for review is never chosen.
export function chooseKeepers(groups, wanted, marked) {
  const keep = new Map(), kept = new Set()
  for (const group of groups) {
    const free = group.filter(item => !marked.has(item.id))
    const options = free.length ? free : group
    const size = item => partners(item, group).length
    const chosen = options.find(item => wanted.has(item.id)) || options.find(item => kept.has(item.pair)) ||
      options.reduce((best, item) => size(item) > size(best) ? item : best)
    if (chosen.pair) kept.add(chosen.pair)
    if (chosen !== group[0]) keep.set(group[0].id, chosen.id)
  }
  return keep
}

// The folder as shown on screen, under the name given to the selection.
export function placeOf({ batch, path }) {
  const folder = folderOf(path)
  return folder.includes('/') ? batch + folder.slice(folder.indexOf('/')) : batch
}

// A browser never tells where a file is. The same name and size, with one
// path ending in the other, is either the same file selected twice or a copy in
// another place. Only the user can tell. Each entry is about one pair of places,
// so that the question has a single true answer.
export function repeated(known, next) {
  const seen = new Map(), asks = new Map()
  const keyOf = item => item.file.size + '/' + item.name
  for (const item of known) append(seen, keyOf(item), item)
  for (const item of next) for (const old of seen.get(keyOf(item)) || []) {
    const a = item.path.split('/'), b = old.path.split('/'), shared = Math.min(a.length, b.length)
    if (a.slice(-shared).join('/') !== b.slice(-shared).join('/')) continue
    // Loose files, especially from Photos, may get a new date at each pick.
    if (shared > 1 && !item.photos && !old.photos && item.date && old.date && item.date !== old.date) continue
    // Two folders: from the first folder that both paths have in common.
    const folder = shared > 1 ? a.slice(0, 1 - shared).join('/') : ''
    const place = folder ? [old.batch, ...b.slice(1, b.length - shared + 1)].join('/') : old.batch
    // Otherwise, loose files against the folder that each one is in. All
    // selections from the photo library of a phone are one place.
    const from = folder || folderOf(item.path)
    const key = item.photos && old.photos ? 'photos' : from + '\n' + place
    if (!asks.has(key)) asks.set(key, { folder: Boolean(folder), from, places: new Set(), items: new Set(), matches: new Map() })
    append(asks.get(key).matches, item, old)
    asks.get(key).places.add(place)
    asks.get(key).items.add(item)
  }
  return [...asks.values()]
}
