// The offline copy of MA Media only updates when its cache name changes. This
// ties the name to the content of the files, so an installed app cannot stay
// on an old version. Run `npm run ma-media:versao` after changing any of them.
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

const root = new URL('../public/', import.meta.url)
const worker = new URL('ma-media-sw.js', root)
const pattern = /const version = '([^']*)'/

export function shellVersion() {
  const source = readFileSync(worker, 'utf8')
  const assets = [...source.match(/const assets = \[([^\]]*)\]/)[1].matchAll(/'([^']*)'/g)].map(m => m[1])
  const hash = createHash('sha256')
  for (const name of assets) {
    let body = readFileSync(new URL('ma-media/' + (name || 'index.html'), root))
    // The same version on every system, even if Git converts line endings.
    if (!name.endsWith('.png')) body = body.toString('utf8').replaceAll('\r\n', '\n')
    hash.update(name + '\n').update(body).update('\n')
  }
  return { assets, current: source.match(pattern)[1], expected: hash.digest('hex').slice(0, 12) }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { current, expected } = shellVersion()
  if (current !== expected) {
    writeFileSync(worker, readFileSync(worker, 'utf8').replace(pattern, `const version = '${expected}'`))
  }
  console.log(current === expected ? 'MA Media: versão já atualizada (' + expected + ').' : 'MA Media: versão ' + current + ' → ' + expected)
}
