// Only an explicit opt-in lets the list outlive the page. Never persist a
// File, thumbnail or Object URL. Only fields enumerated by parse are accepted.
export const storageKey = 'ma-media-lista'

const text = value => typeof value === 'string' ? value.slice(0, 2000) : ''
const number = value => Number.isFinite(value) && value > 0 ? value : 0
const entry = item => ({
  id: text(item?.id), name: text(item?.name), place: text(item?.place),
  size: number(item?.size), date: number(item?.date), done: item?.done === true
})

function clean(list) {
  if (!Array.isArray(list)) return []
  return list.map(group => ({
    id: text(group?.id), session: text(group?.session), keep: entry(group?.keep),
    copies: Array.isArray(group?.copies) ? group.copies.map(entry).filter(copy => copy.name) : []
  })).filter(group => group.id && group.keep.name && group.copies.length)
}
export function parse(saved) {
  try { return clean(JSON.parse(saved)) } catch { return [] }
}
export function load() {
  try { return parse(localStorage.getItem(storageKey)) } catch { return [] }
}
export function store(list) {
  try {
    if (list.length) localStorage.setItem(storageKey, JSON.stringify(clean(list)))
    else localStorage.removeItem(storageKey)
    return true
  } catch { return false /* Private tab or no space left. */ }
}

// One group per content. A new explicit decision supersedes the old review.
// `screen` has every group on screen: the file to keep, the marked copies and
// the identifiers of all its members.
export function merge(list, session, screen) {
  const old = new Map(list.map(group => [group.id, group]))
  const result = []
  for (const { id, keep, copies, members, decided } of screen) {
    const before = old.get(id)
    const mine = before?.session === session
    const done = new Set(mine ? before.copies.filter(copy => copy.done).map(copy => copy.id) : [])
    // Copies marked earlier and since taken out of the selection, such as those
    // of another disk. Certain only in this session and beside the same file.
    const away = mine && before.keep.id === keep.id ? before.copies.filter(copy => !members.includes(copy.id)) : []
    const all = [...copies, ...away].map(copy => ({ ...copy, done: done.has(copy.id) }))
    if (all.length) result.push({ id, session, keep, copies: all })
    // Merely scanning again preserves the earlier list. Choosing a new keeper
    // must also revoke a contradictory old instruction when no marks remain.
    if (all.length || mine || decided) old.delete(id)
  }
  return [...result, ...old.values()]
}

export const pending = list => list.reduce((n, group) => n + group.copies.filter(copy => !copy.done).length, 0)

export function toText(list, describe) {
  const lines = ['MA Media · Lista de revisão', 'Confirma que a cópia a manter ainda existe e abre corretamente. A aplicação não apaga originais.']
  for (const [i, { keep, copies }] of list.entries()) {
    lines.push('', 'Grupo ' + (i + 1), 'Manter · ' + describe(keep))
    for (const copy of copies) lines.push((copy.done ? 'Tratado · ' : 'Rever · ') + describe(copy))
  }
  return lines.join('\n')
}
