import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'
import { shellVersion } from '../../scripts/ma-media-version.mjs'

const { assets, current, expected } = shellVersion()

test('every app file is available offline', () => {
  const files = readdirSync(new URL('../../public/ma-media/', import.meta.url))
  assert.deepEqual(assets.map(name => name || 'index.html').sort(), files.filter(name => !name.startsWith('.') && !name.endsWith('.zip')).sort())
})

test('the offline version follows the app files', () => {
  assert.equal(current, expected, 'Os ficheiros do MA Media mudaram. Corre `npm run ma-media:versao`.')
})

test('Mac installer is present but not pre-cached', () => {
  const file = 'ma-media-mac-0.5.zip'
  assert.ok(!assets.includes(file))
  const pack = readFileSync(new URL('../../public/ma-media/' + file, import.meta.url))
  assert.equal(pack.subarray(0,4).toString('hex'), '504b0304')
  assert.equal(createHash('sha256').update(pack).digest('hex'), '0d7d6582244ff37247c9df3d324384f047df17b72fefed81c073030c3a21d612')
})
