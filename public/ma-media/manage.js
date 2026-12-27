import { isClosed, compare } from './scan.js'

// Only handles returned by the directory picker in this session can be used.
// Never reconstruct a target from a label, a text export or a saved list.
export async function readDirectory(root, signal, report) {
  const files = [], closed = []
  let failed = 0
  async function walk(parent, path) {
    signal.throwIfAborted()
    if (isClosed(path + '/')) { closed.push(path); return }
    for await (const entry of parent.values()) {
      signal.throwIfAborted()
      const child = path + '/' + entry.name
      try {
        if (entry.kind === 'directory') await walk(entry, child)
        else if (!isClosed(child)) {
          files.push({ file: await entry.getFile(), path: child, access: { parent, entry } })
          report(files.length)
        }
      } catch (error) {
        signal.throwIfAborted()
        failed++
      }
    }
  }
  await walk(root, root.name)
  signal.throwIfAborted()
  return { files, closed, failed }
}

async function current(item) {
  const { parent, entry } = item.access
  const handle = await parent.getFileHandle(entry.name)
  if (!await handle.isSameEntry(entry)) throw new Error('changed')
  const file = await handle.getFile()
  if (file.size !== item.file.size || file.lastModified !== item.file.lastModified) throw new Error('changed')
  return { handle, file }
}

// Both originals must still match what the user saw, including for non-identical photos.
export async function removeOne(item, keep, signal, digest) {
  if (!item.access || !keep.access || item.pair || item.uncertain || item === keep) throw new Error('protected')
  const { parent, entry } = item.access
  if (await parent.requestPermission({ mode: 'readwrite' }) !== 'granted') throw new Error('permission')
  const [a, b] = await Promise.all([current(item), current(keep)])
  if (await a.handle.isSameEntry(b.handle)) throw new Error('same')
  const checks = digest ? [[a,b]] : [[item,a],[keep,b]]
  for (const pair of checks) {
    const result = await compare(pair, { signal, visual: false })
    if (result.exact.length !== 1 || (digest && result.prints.get(result.exact[0]) !== digest)) throw new Error('changed')
  }
  // An edit or a Live Photo companion may have appeared since the scan.
  const stem = name => name.normalize().toLowerCase().replace(/\.[^.]*$/, '')
  for await (const sibling of parent.values()) {
    if (sibling.name !== entry.name && stem(sibling.name) === stem(entry.name)) throw new Error('protected')
  }
  await current(keep)
  await current(item)
  signal.throwIfAborted()
  await parent.removeEntry(entry.name, { recursive: false })
}
