import test from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync } from 'node:fs'
import { shellVersion } from '../../scripts/ma-media-version.mjs'

const { assets, current, expected } = shellVersion()

test('every app file is available offline', () => {
  const files = readdirSync(new URL('../../public/ma-media/', import.meta.url))
  assert.deepEqual(assets.map(name => name || 'index.html').sort(), files.filter(name => !name.startsWith('.')).sort())
})

test('the offline version follows the app files', () => {
  assert.equal(current, expected, 'Os ficheiros do MA Media mudaram. Corre `npm run ma-media:versao`.')
})
