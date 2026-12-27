// Only File references chosen in this tab. No paths are opened and no originals are changed.
const extensions = {
  photo: /^(jpe?g|jpe|jfif|png|heic|heif|avif|gif|webp|bmp|tiff?|jxl|dng|raw|cr[23]|nef|nrw|raf|arw|srf|sr2|orf|rw2|rwl|pef|x3f|3fr|fff|mos|mrw|kdc|mef|iiq|srw|psd)$/i,
  video: /^(mov|mp4|m4v|3gp|3g2|avi|mkv|mpg|mpeg|webm|m2ts|mts|ts|vob|mod|tod|wmv|flv|ogv|mxf|dv)$/i,
  audio: /^(wav|aiff?|alac|flac|m4[ab]|mp3|aac|ogg|opus|wma|caf|amr|mid|midi|aifc)$/i
}

// Hidden items and packages, including the library of the Photos application.
export const isClosed = path => /(^|\/)(\.|[^/]+\.(photoslibrary|photolibrary|app|bundle)\/)/i.test(path)

export function mediaType(file, path = file.webkitRelativePath || file.name) {
  if (!file.size || isClosed(path)) return
  const ext = file.name.split('.').pop()
  if (/^svgz?$/i.test(ext) || file.type === 'image/svg+xml') return
  for (const [type, pattern] of Object.entries(extensions)) {
    if (pattern.test(ext)) return type
  }
  return { image: 'photo', video: 'video', audio: 'audio' }[file.type.split('/')[0]]
}

function append(map, key, value) {
  if (!map.has(key)) map.set(key, [])
  map.get(key).push(value)
}

const hex = buffer => Array.from(new Uint8Array(buffer), n => n.toString(16).padStart(2, '0')).join('')
const nextBlock = (start, size) => Math.min(size, start + (start === 0 ? 65536 : 2 * 1024 * 1024))
const combine = async (previous, hash) => previous ?
  hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(previous + hash))) : hash

// The desktop reader verifies this same fingerprint against its own catalog.
export async function fingerprint(file, signal) {
  let print
  for (let start = 0; start < file.size;) {
    signal.throwIfAborted()
    const end = nextBlock(start, file.size)
    const bytes = await file.slice(start, end).arrayBuffer()
    if (bytes.byteLength !== end - start) throw new Error('Leitura incompleta')
    print = await combine(print, hex(await crypto.subtle.digest('SHA-256', bytes)))
    start = end
  }
  return print
}
const pause = () => new Promise(resolve => setTimeout(resolve, 0))
// Zero denotes an unknown date. A temporary iOS copy must not win by its import time.
const newest = (a, b) => (b.date ?? b.file.lastModified) - (a.date ?? a.file.lastModified)
export const repeatedBytes = group => group[0].file.size * (group.length - 1)

export function markCopies(groups, keep) {
  const ids = new Set()
  for (const group of groups) {
    const chosen = group.find(item => item.id === keep.get(group[0].id)) || group[0]
    for (const item of group) if (item !== chosen) ids.add(item.id)
  }
  return ids
}

// Refine equal-size groups using corresponding slices. Never read a whole video
// into memory. Each surviving pair matched every slice, including the last byte.
// `prints` receives a fingerprint of the whole content for each group. The saved
// review list relies on it: other slice sizes would give other fingerprints.
async function exactGroups(items, signal, report, unreadable, prints) {
  const bySize = new Map()
  for (const item of items) append(bySize, item.file.size, item)
  let total = 0, done = 0
  const work = [], result = []
  for (const [size, group] of bySize) {
    if (group.length > 1) {
      total += size * group.length
      work.push({ group, start: 0, size })
    }
  }
  report('exact', 0, total)
  while (work.length) {
    const { group, start, size, print } = work.pop()
    const end = nextBlock(start, size)
    const matches = new Map()
    for (const item of group) {
      signal.throwIfAborted()
      try {
        const bytes = await item.file.slice(start, end).arrayBuffer()
        if (bytes.byteLength !== end - start) throw new Error('Leitura incompleta')
        const hash = await crypto.subtle.digest('SHA-256', bytes)
        append(matches, hex(hash), item)
      } catch {
        unreadable.add(item.id)
        done += size - end
      }
      done += end - start
      report('exact', done, total)
    }
    for (const [hash, group] of matches) {
      if (group.length < 2) { done += size - end; continue }
      const whole = await combine(print, hash)
      if (end === size) {
        result.push(group.sort(newest))
        prints.set(group, whole)
      } else work.push({ group, start: end, size, print: whole })
    }
  }
  return result.sort((a, b) => repeatedBytes(b) - repeatedBytes(a))
}

// Small colour and contrast samples. Similarity is a review suggestion only.
const side = 12
export function signature(rgba, aspect) {
  const pixels = new Uint8Array(side * side * 3)
  let sum = 0, sum2 = 0
  for (let i = 0, j = 0; i < rgba.length; i += 4) {
    const light = (rgba[i] + 2 * rgba[i+1] + rgba[i+2]) / 4
    sum += light
    sum2 += light * light
    pixels[j++] = rgba[i]
    pixels[j++] = rgba[i+1]
    pixels[j++] = rgba[i+2]
  }
  const mean = sum / (side * side)
  const contrast = Math.sqrt(Math.max(0, sum2 / (side * side) - mean * mean))
  return { pixels, aspect, mean, contrast }
}

export function distance(a, b) {
  const delta = a.mean - b.mean
  if (Math.abs(delta) > 25 || Math.min(a.contrast, b.contrast) < 6 ||
      Math.abs(a.contrast - b.contrast) > 22 || Math.abs(Math.log(a.aspect / b.aspect)) > 0.12) return Infinity
  let sum = 0
  const limit = a.pixels.length * 16 * 16
  for (let i = 0; i < a.pixels.length; i++) {
    const d = a.pixels[i] - b.pixels[i] - delta
    sum += d * d
    if (sum > limit) return Infinity
  }
  return sum / a.pixels.length
}

export async function decodePhoto(file, width) {
  let image, url
  try {
    if (typeof createImageBitmap === 'function') {
      try { image = await createImageBitmap(file, { resizeWidth: width, resizeQuality: 'high' }) }
      catch { /* Safari may decode a format only in an image element. */ }
    }
    if (!image) {
      image = new Image()
      url = URL.createObjectURL(file)
      image.src = url
      await image.decode()
    }
    const w = image.naturalWidth || image.width, h = image.naturalHeight || image.height
    if (!w || !h) throw new Error('Dimensões indisponíveis')
    const canvas = document.createElement('canvas')
    const scale = Math.min(1, width / Math.max(w, h))
    canvas.width = Math.max(1, Math.round(w * scale))
    canvas.height = Math.max(1, Math.round(h * scale))
    const ctx = canvas.getContext('2d')
    ctx.fillStyle = 'white'
    ctx.fillRect(0, 0, canvas.width, canvas.height)
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height)
    return { canvas, aspect: w / h }
  } finally {
    if (url) URL.revokeObjectURL(url)
    image?.close?.()
  }
}

export async function readSignature(file) {
  const { canvas, aspect } = await decodePhoto(file, 192)
  const sample = document.createElement('canvas')
  sample.width = sample.height = side
  const ctx = sample.getContext('2d')
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(canvas, 0, 0, side, side)
  canvas.width = canvas.height = 0
  const sig = signature(ctx.getImageData(0, 0, side, side).data, aspect)
  sample.width = sample.height = 0
  return sig
}

export async function compare(items, { visual, signal, report = () => {}, describe = readSignature }) {
  if (!globalThis.crypto?.subtle) throw new Error('Comparação indisponível')
  const unreadable = new Set(), noPreview = new Set(), prints = new Map()
  const exact = await exactGroups(items, signal, report, unreadable, prints)
  const similar = []
  if (visual) {
    // Compare one representative per exact group. Keep the best earlier match
    // per photo so even an album full of near matches uses linear storage.
    const redundant = markCopies(exact, new Map())
    const photos = items.filter(x => x.kind === 'photo' && !redundant.has(x.id) && !unreadable.has(x.id))
    const seen = []
    let lastYield = performance.now()
    for (const [i, item] of photos.entries()) {
      signal.throwIfAborted()
      report('similar', i, photos.length)
      let sig
      try { sig = await describe(item.file) }
      catch { noPreview.add(item.id); continue }
      let closest, best = Infinity
      for (let j = 0; j < seen.length; j++) {
        // Check responsiveness in blocks, without a timer per block on big albums.
        if (j % 2048 === 0 && performance.now() - lastYield >= 12) {
          await pause()
          signal.throwIfAborted()
          lastYield = performance.now()
        }
        const d = distance(sig, seen[j].sig)
        if (d < best) { best = d; closest = seen[j].item }
      }
      if (closest) similar.push([closest, item].sort(newest))
      seen.push({ item, sig })
      report('similar', i + 1, photos.length)
    }
  }
  signal.throwIfAborted()
  return { exact, similar, unreadable, noPreview, visual, prints }
}
