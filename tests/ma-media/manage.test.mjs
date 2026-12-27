import assert from 'node:assert/strict'
import test from 'node:test'
import { readDirectory, removeOne } from '../../public/ma-media/manage.js'
import { readPick } from '../../public/ma-media/picks.js'

async function directory() {
  const files = new Map(), removed = []
  const parent = {
    name:'Fotos', values:() => files.values(), getFileHandle:name => files.get(name),
    requestPermission:() => 'granted', removeEntry:(name, options) => removed.push([name, options])
  }
  function put(name, text) {
    const file = new File([text], name, {lastModified:123})
    const entry = {name, kind:'file', getFile:() => file, isSameEntry:other => entry === other}
    files.set(name, entry)
  }
  put('A.jpg','photo')
  put('B.jpg','photo')
  files.set('Library.photoslibrary', {name:'Library.photoslibrary',kind:'directory'})
  const {signal} = new AbortController()
  const scan = await readDirectory(parent,signal,()=>{})
  assert.equal(scan.failed,0)
  assert.deepEqual(scan.closed,['Fotos/Library.photoslibrary'])
  const [a,b] = readPick(scan.files,{key:1,batch:'Fotos'})
  return {a,b,parent,removed,files,put,signal}
}

test('Apaga apenas o ficheiro confirmado e nunca uma pasta com conteúdo',async () => {
  const {a,b,removed,signal} = await directory()
  await removeOne(a,b,signal)
  assert.deepEqual(removed,[['A.jpg',{recursive:false}]])
})

test('Permissão recusada, mesma origem, alteração ou perda de um original impedem a eliminação',async () => {
  for (const alter of [
    d=>{d.parent.requestPermission=()=> 'denied'},
    d=>{d.b.access=d.a.access},
    d=>{d.a.pair=[{}]},
    d=>{d.put('A.AAE','edit')},
    d=>{d.files.delete('B.jpg')},
    d=>{d.files.delete('A.jpg')},
    d=>{d.b.access.entry.getFile=()=> new File(['other'],'B.jpg',{lastModified:123})},
    d=>{d.a.access.entry.getFile=()=> new File(['other'],'A.jpg',{lastModified:123})},
    d=>{d.signal=AbortSignal.abort()}
  ]) {
    const d = await directory()
    alter(d)
    await assert.rejects(removeOne(d.a,d.b,d.signal))
    assert.deepEqual(d.removed,[])
  }
})

test('Não apaga se os dois exemplares já não tiverem a assinatura da análise',async () => {
  const d = await directory()
  await assert.rejects(removeOne(d.a,d.b,d.signal,'outro conteúdo'),/changed/)
  assert.deepEqual(d.removed,[])
})
