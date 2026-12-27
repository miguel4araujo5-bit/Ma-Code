import assert from 'node:assert/strict'
import test from 'node:test'

const appURL = new URL('../../public/ma-media/app.js',import.meta.url)

// Só as operações necessárias para testar os eventos de seleção e de revisão.
// Sem renderização, rede, seletor nativo, descodificação ou cache do navegador.
class Control extends EventTarget {
  constructor(tag) {
    super()
    this.tag = tag
    this.children = []
    this.className = ''
    this.dataset = {}
    this.textContent = ''
  }
  append(...nodes) {
    for (const node of nodes) {
      if (node instanceof Control) {
        node.parent = this
        this.children.push(node)
      } else this.textContent += String(node)
    }
  }
  replaceChildren(...nodes) {
    this.children = []
    this.textContent = ''
    this.append(...nodes)
  }
  remove() {
    if (this.parent) this.parent.children = this.parent.children.filter(child => child !== this)
  }
  matches(selector) {
    return selector.startsWith('.') ? this.className.split(' ').includes(selector.slice(1)) : selector === this.tag
  }
  closest(selector) {
    return this.matches(selector) ? this : this.parent?.closest(selector)
  }
  querySelectorAll(selector) {
    return this.children.flatMap(child => [
      ...(child.matches(selector) ? [child] : []), ...child.querySelectorAll(selector)
    ])
  }
  querySelector(selector) { return this.querySelectorAll(selector)[0] }
  setAttribute(key, value) { this[key] = value }
  focus() {}
  showModal() { this.open = true }
  close() {
    this.open = false
    this.onclose?.()
    this.dispatchEvent(new Event('close'))
  }
  click() {
    if (this.type === 'checkbox') {
      this.checked = !this.checked
      return this.onchange()
    }
    return this.onclick()
  }
}

let serial = 0
async function openApp(memory = new Map(), remember = true) {
  const dom = new Map()
  const element = id => {
    if (!dom.has(id)) dom.set(id, new Control(id))
    return dom.get(id)
  }
  const first = (id, selector) => element(id).querySelector(selector)
  const all = (id, selector) => element(id).querySelectorAll(selector)
  const action = (id, name) => {
    const button = all(id, 'button').find(b => b.textContent === name)
    assert.ok(button, 'Falta o botão «' + name + '» em ' + id)
    return button.click()
  }
  globalThis.window = { scrollTo() {} }
  globalThis.addEventListener = () => {}
  globalThis.document = {
    getElementById: element, querySelectorAll: () => [], querySelector: element,
    createElement: tag => new Control(tag), addEventListener() {}
  }
  globalThis.localStorage = {
    getItem: key => memory.get(key) ?? null,
    setItem: (key, value) => memory.set(key, value),
    removeItem: key => memory.delete(key)
  }
  await import(appURL.href + '?test=' + (++serial))
  // Explicitly opt in for the cross-session tests. The default is tested separately.
  if (remember && !element('remember').checked) {
    element('remember').checked = true
    element('remember').onchange()
  }
  const add = async (files, date = 1000, answer) => {
    const input = element(Object.keys(files)[0].includes('/') ? 'folderInput' : 'fileInput')
    input.files = Object.entries(files).map(([path, content]) => {
      const file = new File([content], path.split('/').pop(), { lastModified: date })
      Object.defineProperty(file, 'webkitRelativePath', { value: path.includes('/') ? path : '' })
      return file
    })
    const task = input.onchange()
    if (answer) {
      assert.ok(element('dialog').open)
      action('choices', answer)
    }
    await task
  }
  const list = () => JSON.parse(memory.get('ma-media-lista') || '[]')
  const scan = async () => {
    assert.equal(element('start').disabled, false)
    await element('start').click()
    assert.equal(element('results').hidden, false)
  }
  const bulk = () => action('actions', 'Marcar todas as cópias')
  const back = () => element('back').click()
  const choose = () => action('list', 'Escolher')
  const keep = () => all('list', '.item').find(x => x.querySelector('.keeper')).querySelector('strong').textContent
  return { element, first, all, add, list, scan, bulk, back, choose, keep }
}

const live = { 'Fotos/IMG_1.HEIC': 'image', 'Fotos/IMG_1.MOV': 'video' }
const extra = { 'Disco/copia.HEIC': 'image' }
const identical = { 'A/antiga.jpg': 'imagem', 'A/nova.jpg': 'imagem' }

async function phoneApp(t) {
  t.mock.getter(globalThis, 'navigator', () => ({ userAgent: 'iPhone', standalone: true }))
  const app = await openApp(new Map(), false)
  for (const id of ['photosOnlyInput', 'mediaInput']) app.element(id).onclick = () => {}
  return app
}

test('iPhone · a espera, o cancelamento e a seleção vazia preservam a seleção anterior', async t => {
  const app = await phoneApp(t)
  await app.add(identical)
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const input = app.element('photosOnlyInput'), notice = app.element('notice')
  app.element('photosOnly').click()
  t.mock.timers.tick(1000)
  assert.equal(notice.hidden, true)
  t.mock.timers.tick(2000)
  assert.match(notice.textContent, /espera pela contagem/)
  input.dispatchEvent(new Event('cancel'))
  assert.match(notice.textContent, /Não recebemos ficheiros/)
  app.element('photosOnly').click()
  input.files = []
  await input.onchange()
  t.mock.timers.tick(3000)
  assert.match(notice.textContent, /Não recebemos ficheiros/)
  input.files = [new File([], 'vazia.jpg')]
  await input.onchange()
  assert.match(notice.textContent, /Não recebemos fotos/)
  assert.equal(app.element('startLabel').textContent, 'Analisar 2 fotos')
  app.element('photosOnly').click()
  input.files = [new File(['foo'], 'outra.heic')]
  await input.onchange()
  t.mock.timers.tick(3000)
  assert.equal(notice.hidden, true)
  assert.equal(app.element('startLabel').textContent, 'Analisar 3 fotos')
})

test('iPhone · só fotos exclui vídeos e preserva a ligação a um MOV entregue com a imagem', async t => {
  const app = await phoneApp(t)
  const input = app.element('photosOnlyInput')
  app.element('photosOnly').click()
  input.files = [new File(['image'], 'A.HEIC'), new File(['clip'], 'A.MOV'),
    new File(['clip'], 'outra.jpg', { type: 'video/mp4' }), new File(['image'], 'copia.HEIC')]
  await input.onchange()
  assert.equal(app.element('startLabel').textContent, 'Analisar 2 fotos')
  assert.match(app.element('notice').textContent, /só entram fotos/)
  await app.scan()
  app.bulk()
  assert.equal(app.keep(), 'A.HEIC')
  assert.equal(app.first('totals','strong').textContent, '2')
})

test('iPhone · o aviso de conversão só aparece ao receber vídeos da Fototeca', async t => {
  const app = await phoneApp(t)
  const input = app.element('mediaInput')
  await app.add({ 'filme.mov': 'a' })
  assert.equal(app.element('notice').hidden, true)
  for (const name of ['uma.jpeg', 'outro.mov']) {
    app.element('photos').click()
    input.files = [new File(['foo'], name)]
    await input.onchange()
    assert.equal(app.element('notice').textContent.includes('converter vídeos'), name.endsWith('.mov'))
  }
})

test('C1 · A mesma subpasta não é contada duas vezes após confirmação', async () => {
  const a = await openApp()
  await a.add({ 'Fotos/2024/IMG_1.HEIC': 'image', 'Fotos/2024/IMG_1.MOV': 'video' })
  await a.add({ '2024/IMG_1.HEIC': 'image', '2024/IMG_1.MOV': 'video' }, 1000, 'É a mesma pasta')
  await a.scan()
  assert.equal(a.all('list', 'article').length, 0)
  assert.equal(a.first('totals', 'strong').textContent, '2')
})

test('C2 · Uma fotografia solta repetida e confirmada não gera uma cópia', async () => {
  const a = await openApp()
  await a.add({ 'a.jpg': 'image', 'b.jpg': 'other' })
  await a.add({ 'a.jpg': 'image' }, 1000, 'É o mesmo')
  await a.scan()
  assert.equal(a.first('totals', 'strong').textContent, '2')
  assert.equal(a.all('list', 'article').length, 0)
})

test('C3 · Duas pastas homónimas identificadas como distintas são comparadas', async () => {
  const a = await openApp()
  const files = { 'Fotos/a.jpg': 'image', 'Fotos/b.jpg': 'other' }
  await a.add(files)
  await a.add(files, 1000, 'É outra pasta')
  await a.scan()
  a.bulk()
  assert.equal(a.first('totals', 'strong').textContent, '4')
  assert.equal(a.list().length, 2)
  assert.ok(a.list().every(g => g.copies.length === 1 && g.copies[0].place !== g.keep.place))
})

test('C4 · A Live Photo fica completa com a pasta escolhida de uma vez', async () => {
  const a = await openApp()
  await a.add(live)
  await a.add(extra, 2000)
  await a.scan()
  a.bulk()
  assert.equal(a.keep(), 'IMG_1.HEIC')
  assert.deepEqual(a.list()[0].copies.map(c => c.name), ['copia.HEIC'])
})

test('R1 · Após reabertura, a decisão atual e a lista não se contradizem', async () => {
  const memory = new Map()
  const a = await openApp(memory)
  await a.add(identical)
  await a.scan()
  a.bulk()
  assert.equal(a.list()[0].copies[0].name, 'nova.jpg')
  const b = await openApp(memory)
  await b.add(identical)
  await b.scan()
  b.choose()
  assert.equal(b.keep(), 'nova.jpg')
  assert.ok(!b.list().some(g => g.copies.some(c => c.name === b.keep() && !c.done)),
    b.keep() + ' continua marcada para rever na lista antiga.')
})

test('R2 · Uma cópia já tratada não passa a ser a única a manter sem confirmação', async () => {
  const a = await openApp()
  await a.add(identical)
  await a.scan()
  a.bulk()
  const before = a.list()[0]
  a.element('reviewButton').click()
  a.first('detail', 'input').click()
  a.element('close').click()
  assert.equal(a.list()[0].copies[0].done, true)
  a.choose()
  const after = a.list()[0]
  assert.ok(!after || after.keep.id !== before.copies[0].id ||
    !after.copies.some(c => c.id === before.keep.id && !c.done),
  'A cópia tratada passou a ser a única a manter, e a anterior ficou marcada para rever.')
})

test('R3 · Trocar a cópia a manter não marca isoladamente a imagem de uma Live Photo', async () => {
  const a = await openApp()
  await a.add(live)
  await a.add(extra, 2000)
  await a.scan()
  a.bulk()
  assert.equal(a.keep(), 'IMG_1.HEIC')
  a.choose()
  assert.ok(!a.list().some(g => g.copies.some(c => c.name === 'IMG_1.HEIC')),
    'O HEIC foi marcado ao trocar de cópia.')
})

test('R4 · Uma imagem escolhida antes da pasta fica protegida junto do vídeo', async () => {
  const a = await openApp()
  await a.add({ 'IMG_1.HEIC': 'image' })
  await a.add(live, 1000, 'É o mesmo')
  await a.add(extra, 2000)
  await a.scan()
  assert.equal(a.first('totals', 'strong').textContent, '3')
  a.bulk()
  assert.ok(!a.list().some(g => g.copies.some(c => c.name === 'IMG_1.HEIC')),
    'A imagem da Live Photo foi marcada isoladamente.')
})

test('R5 · Uma edição diferente com igual tamanho fica fora da marcação em lote', async () => {
  const a = await openApp()
  await a.add({ 'A/IMG_1.jpg': 'image', 'A/IMG_1.AAE': 'edit 1' })
  await a.add({ 'B/IMG_1.jpg': 'image', 'B/IMG_1.AAE': 'edit 2' }, 2000)
  await a.scan()
  assert.equal(a.all('list', 'article').length, 1)
  a.bulk()
  assert.deepEqual(a.list().flatMap(g => g.copies.map(c => c.place)), [])
})

test('R6 · Duas pastas homónimas selecionadas sucessivamente ficam distinguíveis', async () => {
  const a = await openApp()
  const files = { 'Fotos/a.jpg': 'image' }
  await a.add({ 'Mac/a.jpg': 'image' }, 2000)
  await a.add(files)
  await a.scan()
  a.bulk()
  a.back()
  a.all('batches', 'button')[1].click()
  await a.add(files)
  await a.scan()
  a.bulk()
  const names = a.list()[0].copies.map(c => c.place + '/' + c.name)
  assert.equal(new Set(names).size, names.length, JSON.stringify(names))
})

test('R7 · Preferência proposta por data conhecida face a uma cópia temporária', async () => {
  const { readPick, chooseKeepers } = await import(new URL('picks.js', appURL))
  const { compare } = await import(new URL('scan.js', appURL))
  function pick(key, name, date) {
    const file = new File(['image'], name, { lastModified: date })
    return readPick([{ path: name, file }], { key, batch: 'Lote ' + key, since: 2000 })
  }
  const files = [...pick(1, 'original.jpg', 1000), ...pick(2, 'temporaria.jpg', 3000)]
  const { exact } = await compare(files, { visual: false, signal: new AbortController().signal })
  assert.equal(files[1].date, 0)
  const choice = chooseKeepers(exact, new Set(), new Set())
  const stay = exact[0].find(x => x.id === choice.get(exact[0][0].id)) || exact[0][0]
  assert.equal(stay.name, 'original.jpg')
})

test('Repeated loose photo still asks when neither timestamp is the picker time', async () => {
  const app = await openApp()
  await app.add({ 'IMG_9001.HEIC':'photo', 'outro.jpg':'other' }, 1000)
  await app.add({ 'IMG_9001.HEIC':'photo' }, 1800, 'É o mesmo')
  await app.scan()
  assert.equal(app.first('totals','strong').textContent,'2')
  assert.equal(app.all('list','article').length,0)
})

test('Opt-in retains only the list, opting out preserves the open review and clears the next visit', async () => {
  const memory = new Map()
  const app = await openApp(memory,false)
  await app.add(identical)
  await app.scan()
  app.bulk()
  assert.equal(memory.size,0)
  assert.equal(app.element('review').hidden,false)
  app.element('reviewButton').click()
  const remember = app.element('remember')
  assert.equal(remember.checked,false)
  remember.checked = true
  remember.onchange()
  assert.equal(memory.size,1)
  const saved = app.list()
  assert.equal(saved.length,1)
  assert.ok(!JSON.stringify(saved).includes('imagem'))
  remember.checked = false
  remember.onchange()
  assert.equal(memory.size,0)
  assert.equal(app.element('review').hidden,false)
  const other = await openApp(memory,false)
  assert.equal(other.element('review').hidden,true)
})

test('Changing keeper after treating a copy requires confirmation. Even then the old keeper is unmarked.', async () => {
  const app = await openApp()
  await app.add(identical)
  await app.scan()
  app.bulk()
  app.element('reviewButton').click()
  app.first('detail','input').click()
  app.element('close').click()
  const before = app.keep()
  const task = app.choose()
  assert.equal(app.element('dialog').open,true)
  assert.equal(app.keep(),before)
  app.all('choices','button').at(-1).click()
  await task
  assert.notEqual(app.keep(),before)
  assert.deepEqual(app.list(),[])
})

test('A matched pair can be reviewed together, changing the keeper of one withdraws both marks', async () => {
  const app = await openApp()
  await app.add(live)
  await app.add({'Other/IMG_1.HEIC':'image','Other/IMG_1.MOV':'video'})
  await app.scan()
  app.first('list','input').click()
  assert.equal(app.list().length,2)
  app.choose()
  assert.deepEqual(app.list(),[])
  app.bulk()
  assert.deepEqual(app.list(),[])
})

test('The review survives storage denial in memory, with a visible warning', async () => {
  const app = await openApp(new Map(),false)
  await app.add(identical)
  await app.scan()
  app.bulk()
  app.element('reviewButton').click()
  globalThis.localStorage.setItem = () => { throw new Error('quota') }
  app.element('remember').checked = true
  app.element('remember').onchange()
  assert.equal(app.element('saveError').hidden,false)
  assert.ok(app.first('detail','input'))
  assert.equal(app.element('review').hidden,false)
})

test('Reset is complete before a delayed close event and leaves the next pick intact', async () => {
  const app = await openApp(new Map(),false)
  await app.add(identical)
  await app.scan()
  app.bulk()
  app.element('reset').click()
  const dialog = app.element('dialog')
  const close = dialog.close.bind(dialog)
  dialog.close = () => { dialog.open = false }
  app.all('choices','button').at(-1).click()
  assert.equal(app.element('welcome').hidden,false)
  assert.equal(app.element('start').hidden,true)
  await app.add({'New/a.jpg':'first','New/b.jpg':'other'})
  close()
  await Promise.resolve()
  await app.scan()
  assert.equal(app.first('totals','strong').textContent,'2')
  assert.equal(app.all('list','article').length,0)
  assert.equal(app.element('review').hidden,false)
})
