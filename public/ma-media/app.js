import { compare, decodePhoto, repeatedBytes } from './scan.js'
import { checkEdits, chooseKeepers, inLibrary, linkConfirmed, partners, placeOf, readFolder, readPick, repeated, safeCopies } from './picks.js'
import { load, merge, pending, storageKey, store, toText } from './list.js'

const $ = id => document.getElementById(id)
const make = (tag, className = '', text = '') => {
  const el = document.createElement(tag)
  el.className = className
  el.textContent = text
  return el
}
const button = (text, fn, cls = 'outline') => {
  const el = make('button', cls, text)
  el.onclick = fn
  return el
}
const icons = {
  lock: 'M7 10V7a5 5 0 0 1 10 0v3M6 10h12a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2M12 14v3',
  help: 'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M9 9a3 3 0 1 1 5 2c-1 1-2 1-2 3M12 17v.1',
  image: 'M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2ZM3 17l6-6 5 5 2-2 5 5M16 8a1 1 0 1 0 0 .1Z',
  file: 'M6 2h8l5 5v15H5V2h1M14 2v6h5M9 13h6M9 17h4',
  folder: 'M3 19V5a2 2 0 0 1 2-2h5l2 3h7a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2ZM3 10h18',
  phone: 'M7 2h10a2 2 0 0 1 2 2v16a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2Zm4 16h2',
  shield: 'M12 2l8 3v6q0 7-8 11Q4 18 4 11V5ZM8 12l3 3 5-6',
  arrow: 'M4 12h16m-6-6 6 6-6 6',
  plus: 'M5 12h14M12 5v14',
  x: 'M6 6l12 12M18 6 6 18'
}
for (const el of document.querySelectorAll('[data-icon]')) {
  const ns = 'http://www.w3.org/2000/svg'
  const svg = document.createElementNS(ns, 'svg'), path = document.createElementNS(ns, 'path')
  svg.setAttribute('aria-hidden', 'true')
  svg.setAttribute('viewBox', '0 0 24 24')
  path.setAttribute('d', icons[el.dataset.icon])
  svg.append(path)
  el.append(svg)
}

const isPhone = /iPhone|iPod|iPad/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
const fmt = new Intl.NumberFormat('pt-PT', { maximumFractionDigits: 1 })
const dates = new Intl.DateTimeFormat('pt-PT', { dateStyle: 'short', timeStyle: 'short' })
function size(n) {
  let u = 0
  while (n >= 1000 && u < 4) { u++; n /= 1000 }
  return fmt.format(n) + ' ' + ['B','kB','MB','GB','TB'][u]
}
const count = n => n === 1 ? '1 ficheiro' : fmt.format(n) + ' ficheiros'
const date = item => item.date ? dates.format(item.date) : 'Sem data'
const labelOf = item => item.name + ' · ' + placeOf(item)
const batches = new Map()
let keep = new Map()
let items = [], results, tab, page, serial = 0, controller
let marked = new Set()
const newSession = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 6)
let list = load(), session = newSession(), saveError = ''
let remember = list.length > 0
const treated = new Set()
const expanded = new WeakMap()
let plan
const dialog = $('dialog')
let previewURL
function modal(title, elements, actions = []) {
  $('rememberBox').hidden = true
  $('dialogTitle').textContent = title
  $('detail').replaceChildren(...elements)
  $('choices').replaceChildren(...actions)
  if (!dialog.open) dialog.showModal()
  dialog.scrollTop = 0
}
// Resolves with the chosen value, or undefined when the dialog is closed.
const ask = (title, elements, choices) => new Promise(resolve => {
  let answer
  modal(title, elements, choices.map(([text, value, cls]) => button(text, () => { answer = value; dialog.close() }, cls)))
  dialog.addEventListener('close', () => resolve(answer), { once: true })
})
$('close').onclick = () => dialog.close()
dialog.onclose = () => {
  if (dialog.open) return
  $('detail').replaceChildren()
  $('choices').replaceChildren()
  if (previewURL) URL.revokeObjectURL(previewURL)
  previewURL = null
}
function help() {
  const text = value => make('p', '', value), title = value => make('h3', '', value)
  const phone = [
    title('No iPhone'),
    text('No Safari, escolhe Partilhar e depois Adicionar ao ecrã principal. Abre o ícone com internet uma vez e espera por “Pronto offline”. Se os dados do site forem limpos, volta a abri-lo com internet.'),
    text('A partir do iOS 18.4 podes escolher uma pasta inteira em Ficheiros. Em Fotografias, o sistema só disponibiliza os elementos que selecionares.')
  ], mac = [
    title('No Mac'),
    text('Arrasta pastas ou ficheiros para a janela. Para a abrir como aplicação, no Safari escolhe Ficheiro e depois Adicionar à Dock (macOS Sonoma ou posterior). No Chrome ou no Edge, usa o botão de instalar na barra de endereço.'),
    text('A fototeca da app Fotografias não pode ser aberta por uma página. Exporta primeiro as fotos para uma pasta.')
  ]
  modal('Usar o MA Media', [
    ...isPhone ? [...phone, ...mac] : [...mac, ...phone],
    title('Escolher e comparar'),
    text('Escolhe fotos, vídeos ou ficheiros, incluindo áudio. Podes juntar várias seleções. Se um ficheiro parecer repetido na seleção, a aplicação pergunta antes de o contar. O sistema pode converter algumas fotos ao selecioná-las.'),
    text('A aplicação compara o conteúdo recebido. Os grupos idênticos têm o mesmo tamanho e a mesma assinatura SHA-256 em todos os blocos. As fotos semelhantes são sugestões visuais para conferires.'),
    title('O que fica no dispositivo'),
    text('A aplicação fica disponível offline. A seleção e as pré-visualizações ficam apenas nesta sessão. A análise é local e o MA-CODE não recebe os teus ficheiros. O sistema pode precisar de internet para abrir um ficheiro do iCloud.'),
    text('Em «Rever lista», podes guardar a lista neste navegador ou exportá-la em .txt. A gravação local é opcional. Desativa-a para retirar a lista do armazenamento sem perder a revisão atual. A aplicação não move nem apaga originais.'),
    text('Antes de remover uma cópia, verifica se consegues abrir o exemplar a manter. Inclui os vídeos e os ficheiros de edição na seleção para ajudar a identificar conjuntos. Não é possível detetar um acompanhante que o sistema não entregou.')
  ])
}
$('help').onclick = $('install').onclick = help
if (isPhone && !navigator.standalone) $('install').lastChild.textContent = 'Adicionar ao ecrã principal'

async function offline() {
  const status = $('offline')
  status.textContent = 'Só nesta sessão'
  if (!('serviceWorker' in navigator)) return
  // The screen still runs the previous files when a newer worker takes over.
  const running = navigator.serviceWorker.controller
  navigator.serviceWorker.addEventListener('controllerchange', () => { if (running) $('update').hidden = false })
  try {
    const registration = await navigator.serviceWorker.register('/ma-media-sw.js', { scope: '/ma-media' })
    // Another app can have a registration at the origin root. Ask only ours.
    const worker = registration.installing || registration.waiting || registration.active
    if (!worker) return
    if (worker.state !== 'activated') {
      await new Promise((resolve, reject) => {
        worker.onstatechange = () => {
          if (worker.state === 'activated') resolve()
          if (worker.state === 'redundant') reject()
        }
        worker.onstatechange()
      })
    }
    const channel = new MessageChannel()
    channel.port1.onmessage = event => {
      if (event.data === true) {
        status.textContent = 'Pronto offline'
        status.classList.add('ready')
      }
      channel.port1.close()
    }
    worker.postMessage('ready', [channel.port2])
  } catch { /* Cache access can be disabled in a private tab. */ }
}
offline()
$('updateButton').onclick = () => {
  if (!batches.size && !list.length) { location.reload(); return }
  const status = !list.length ? '' : remember && !saveError ? ' A lista está guardada.' : ' Vais perder a lista que ainda não guardaste.'
  modal('Atualizar agora?', [make('p', '', 'A seleção atual será esquecida.' + status)], [
    button('Mais tarde', () => dialog.close()), button('Atualizar', () => location.reload(), 'primary')
  ])
}

function notify(message) {
  $('notice').hidden = !message
  $('notice').textContent = message
}
function screen(id) {
  for (const name of ['selection', 'results', 'progress']) $(name).hidden = name !== id
  $('welcome').hidden = id !== 'selection' || batches.size > 0
  refreshList()
  window.scrollTo(0, 0)
}
const selected = new Set()
const typeLabels = { photo: 'Todas as fotos', video: 'Todos os vídeos', audio: 'Todo o áudio' }
const supportsFolders = 'webkitdirectory' in $('folderInput')
$('folders').hidden = !supportsFolders

$('bulkHelp').onclick = () => {
  const lines = []
  if (supportsFolders) lines.push(
    make('h3', '', 'Pasta inteira'),
    make('p', '', 'Escolhe uma pasta. A aplicação inclui as fotos das subpastas. Para analisar só fotografias, deixa apenas “Todas as fotos” assinalado.')
  )
  if (isPhone) {
    lines.push(
      make('h3', '', 'Um álbum do iPhone'),
      make('p', '', 'Na app Fotografias, abre o álbum e toca em Selecionar e depois em Selecionar tudo, se disponível. Em Partilhar, escolhe Guardar em Ficheiros e cria uma pasta em “No meu iPhone”. Esta opção cria cópias e ocupa espaço.'),
      make('p', '', supportsFolders ? 'Volta ao MA Media, toca em Pasta inteira, entra nessa pasta e toca em Abrir. Escolhe só a pasta para evitar contar os originais e as cópias.' : 'Abre Ficheiros no MA Media e seleciona as cópias. O Safari a partir do iOS 18.4 permite escolher pastas.'),
      make('p', '', 'O Safari só entrega os elementos que autorizas. A página não consegue selecionar toda a fototeca por ti.')
    )
  }
  lines.push(make('h3', '', 'Várias seleções'),
    make('p', '', 'Podes juntar fotos e vídeos em várias vezes. “Todas as fotos” inclui as fotografias de todos os grupos adicionados. Se um ficheiro parecer repetido, a aplicação pergunta antes de o contar.'))
  const trigger = supportsFolders ? 'folders' : 'photos'
  modal('Selecionar todas as fotos', lines, [button(supportsFolders ? 'Pasta inteira' : 'Fotos e vídeos', () => {
    dialog.close()
    $(trigger).click()
  }, 'primary')])
}

// Each control acts on its full group, including files outside the visible list.
function select() {
  const available = [...batches.values()].flat()
  const groups = []
  function toggle(list, title, parent) {
    const box = document.createElement('input')
    box.type = 'checkbox'
    box.setAttribute('aria-label', title)
    groups.push({ list, box })
    box.onchange = () => {
      for (const { id } of list) {
        if (box.checked) selected.add(id)
        else selected.delete(id)
      }
      update()
    }
    parent.append(box)
  }
  function update() {
    for (const { list, box } of groups) {
      const active = list.reduce((n, x) => n + Number(selected.has(x.id)), 0)
      box.checked = active === list.length
      box.indeterminate = active > 0 && active < list.length
    }
    items = available.filter(x => selected.has(x.id))
    const n = items.length
    const photos = items.reduce((n,x) => n + Number(x.kind === 'photo'), 0)
    $('choiceTitle').textContent = available.length ? 'A tua seleção' : 'Escolhe o que queres analisar'
    $('clear').hidden = $('start').hidden = $('types').hidden = !available.length
    $('start').disabled = n < 2
    $('startLabel').textContent = n < 2 ? 'Analisar' : 'Analisar ' + (n === photos ? fmt.format(n) + ' fotos' : count(n))
    $('visual').disabled = available.length > 0 && photos < 2
    $('selectionHint').textContent = !available.length ?
      (supportsFolders ? 'A seleção de uma pasta inclui as subpastas. ' : '') +
        (isPhone ? 'Podes juntar várias seleções.' : 'Também podes arrastar pastas e ficheiros para aqui.') :
      fmt.format(n) + ' de ' + count(available.length) + (n < 2 ? '. Seleciona pelo menos dois.' : ' para analisar.')
  }
  results = null
  for (const name of ['list','actions','pages','batches','types']) $(name).replaceChildren()
  $('search').value = ''
  $('kind').value = 'all'
  $('order').value = 'recent'
  for (const [key, batch] of batches) {
    const line = make('div', 'batch')
    const name = make('label', 'batchName')
    if (batches.size > 1) toggle(batch, 'Incluir ' + batch[0].batch, name)
    const info = make('span', 'info', batch[0].batch)
    info.append(make('small', '', count(batch.length) + ' · ' + size(batch.reduce((n, x) => n + x.file.size, 0))))
    name.append(info)
    const remove = button('Retirar', () => {
      for (const x of batch) selected.delete(x.id)
      batches.delete(key)
      select()
    }, 'quiet')
    remove.setAttribute('aria-label', 'Retirar ' + batch[0].batch + ' da seleção')
    line.append(name, remove)
    $('batches').append(line)
  }
  for (const [kind,title] of Object.entries(typeLabels)) {
    const list = available.filter(x => x.kind === kind)
    if (!list.length) continue
    const option = make('label', 'type')
    toggle(list, title, option)
    option.append(title, make('span','',fmt.format(list.length)))
    $('types').append(option)
  }
  update()
  notify('')
  screen('selection')
}

const photoLibrary = 'Fotos e vídeos'
// Two folders can share a name, such as one on the Mac and its copy on a disk.
function unique(name) {
  const used = new Set([...batches.values()].map(batch => batch[0].batch))
  for (const group of list) for (const item of [group.keep, ...group.copies]) {
    used.add(item.place.split('/')[0])
  }
  let text = name
  for (let n = 2; used.has(text); n++) text = name + ' (' + n + ')'
  return text
}
function askRepeated({ folder, from, places, items: again }) {
  const one = again.size === 1, total = count(again.size)
  const where = [...places].map(place => '“' + place + '”').join(', ')
  if (folder) return ask('É a mesma pasta?', [
    make('p', '', '“' + from + '” parece já estar na seleção' + (where === '“' + from + '”' ? '' : ', em ' + where) + ': ' +
      total + (one ? ' tem' : ' têm') + ' o mesmo nome e tamanho.'),
    make('p', '', 'Se for a mesma, cada ficheiro apareceria como cópia de si próprio. Se for outra, por exemplo num disco externo, junta-a para comparar.')
  ], [['É outra pasta', 'other'], ['É a mesma pasta', 'same', 'primary']])
  const names = [...again].slice(0, 3).map(x => x.name).join(', ') + (again.size > 3 ? ' e mais ' + fmt.format(again.size - 3) : '')
  return ask(one ? 'É o mesmo ficheiro?' : 'São os mesmos ficheiros?', [
    make('p', '', total + (from ? ' de “' + from + '”' : '') + (one ? ' parece' : ' parecem') + ' já estar na seleção, em ' + where + ': ' + names + '.'),
    make('p', '', one ? 'Se for o mesmo, apareceria como cópia de si próprio. Se for outra cópia, junta-a para comparar.' :
      'Se forem os mesmos, apareceriam como cópias de si próprios. Se forem outras cópias, junta-as para comparar.')
  ], [[one ? 'É outra cópia' : 'São outras cópias', 'other'], [one ? 'É o mesmo' : 'São os mesmos', 'same', 'primary']])
}
// Adds one folder or a set of loose files, [{ file, path }], and tells what stayed out.
async function add(files, name, since) {
  const key = ++serial
  const folder = files[0].path.includes('/') ? files[0].path.normalize().split('/')[0] : ''
  let picked = readPick(files, { key, batch: unique(folder || name + ' ' + key), photos: isPhone && name === photoLibrary, since })
  // Hidden system files, such as .DS_Store, are not worth a message.
  const quiet = files.filter(({ path }) => inLibrary(path) || /(^|\/)\./.test(path)).length
  const result = { library: files.some(({ path }) => inLibrary(path)), skipped: files.length - picked.length - quiet }
  const gone = new Map()
  for (const question of repeated([...batches.values()].flat(), picked)) {
    for (const item of gone.keys()) question.items.delete(item)
    if (!question.items.size) continue
    const answer = await askRepeated(question)
    if (!answer) return { cancelled: true }
    if (answer === 'same') for (const item of question.items) gone.set(item, question.matches.get(item))
  }
  // Only commit links after every question, so Cancel never changes earlier picks.
  const changed = linkConfirmed(gone)
  if (changed.size) {
    for (const id of changed) marked.delete(id)
    list = list.map(group => group.session !== session ? group : {
      ...group, copies: group.copies.filter(x => !changed.has(x.id))
    }).filter(group => group.copies.length)
    persist()
  }
  picked = picked.filter(item => !gone.has(item))
  if (picked.length) {
    batches.set(key, picked)
    for (const { id } of picked) selected.add(id)
    select()
  }
  return { ...result, again: gone.size }
}
function tell(results, more = '') {
  const sum = name => results.reduce((n, result) => n + (result[name] || 0), 0)
  const again = sum('again'), skipped = sum('skipped'), failed = sum('failed')
  notify([
    results.some(x => x.cancelled) && (results.length > 1 ? 'Uma das pastas não foi acrescentada.' : 'Nada foi acrescentado à seleção.'),
    again && count(again) + (again === 1 ? ' já estava na seleção e não foi contado outra vez.' : ' já estavam na seleção e não foram contados outra vez.'),
    results.some(x => x.library) && 'A fototeca da app Fotografias ficou de fora: exporta primeiro as fotos para uma pasta.',
    skipped && count(skipped) + ' fora da seleção. Só são aceites fotos, vídeos e áudio com conteúdo.',
    failed && 'Não foi possível abrir ' + fmt.format(failed) + (failed === 1 ? ' item.' : ' itens.'), more
  ].filter(Boolean).join(' '))
}
let opened
for (const [trigger, id, name] of [
  ['photos', 'mediaInput', photoLibrary], ['files', 'fileInput', 'Ficheiros'], ['folders', 'folderInput', 'Ficheiros']
]) {
  const input = $(id)
  $(trigger).onclick = () => { opened = Date.now(); input.click() }
  input.onchange = async () => {
    const files = Array.from(input.files, file => ({ file, path: file.webkitRelativePath || file.name }))
    input.value = ''
    if (!files.length || controller) return
    const loose = trigger === 'folders' && !files.some(({ path }) => path.includes('/'))
    tell([await add(files, name, opened)], loose ? 'O sistema entregou ficheiros soltos em vez de uma pasta.' : '')
  }
}

// Files and folders dropped on the window. Without this, the browser would open
// the file in place of the application.
const target = $('selection')
let dragged, dragTimer
const hasFiles = event => event.dataTransfer?.types.includes('Files')
function dragging(on) {
  clearTimeout(dragTimer)
  target.classList.toggle('dragging', on)
  if (on) dragTimer = setTimeout(() => { dragging(false); dragged = undefined }, 500)
}
for (const type of ['dragenter', 'dragover']) document.addEventListener(type, event => {
  if (!hasFiles(event)) return
  event.preventDefault()
  const ready = !target.hidden && !dialog.open
  event.dataTransfer.dropEffect = ready ? 'copy' : 'none'
  if (ready) { dragged ??= Date.now(); dragging(true) }
})
document.addEventListener('drop', async event => {
  if (!hasFiles(event)) return
  event.preventDefault()
  const since = dragged
  dragged = undefined
  dragging(false)
  if (target.hidden || dialog.open || controller) return
  // The list is only valid during the event: take everything before waiting.
  const entries = Array.from(event.dataTransfer.items, item => ({ entry: item.webkitGetAsEntry?.(), file: item.getAsFile() }))
  const loose = entries.filter(({ entry, file }) => file && !entry?.isDirectory).map(({ file }) => ({ file, path: file.name }))
  const folders = entries.filter(({ entry }) => entry?.isDirectory).map(({ entry }) => entry)
  const picks = loose.length ? [{ files: loose }] : []
  let cancelled
  try {
    if (folders.length) keepAwake(true)
    for (const folder of folders) {
      controller = new AbortController()
      $('phase').textContent = 'A abrir “' + folder.name + '”'
      $('meter').removeAttribute('value')
      $('progressText').textContent = ''
      screen('progress')
      picks.push(await readFolder(folder, { signal: controller.signal, report: n => { $('progressText').textContent = count(n) } }))
    }
  } catch {
    cancelled = true
    picks.length = 0
  } finally {
    controller = null
    keepAwake(false)
    screen('selection')
  }
  const results = []
  for (const { files, closed = [], failed } of picks) {
    const result = files.length ? await add(files, 'Ficheiros arrastados', since) : {}
    results.push({ ...result, failed, library: result.library || closed.some(inLibrary) })
  }
  tell(results, cancelled ? 'Leitura cancelada. Nada foi acrescentado à seleção.' : !entries.length ? 'Não foi possível ler o que largaste. Usa os botões.' :
    picks.length && picks.every(x => !x.files.length && !x.failed && !x.closed.length) ? 'A pasta não tem ficheiros.' : '')
})
select()
$('clear').onclick = $('reset').onclick = () => {
  const left = pending(list)
  modal('Limpar sessão?', [
    make('p', '', 'A seleção será esquecida. Os originais ficam intactos.'),
    ...list.length ? [make('p', '', left ? 'A lista de revisão tem ' + count(left) + ' por tratar.' : 'A lista de revisão está toda tratada.')] : []
  ], [
    button('Cancelar', () => dialog.close()),
    ...list.length ? [button('Apagar também a lista', () => resetSession(true))] : [],
    button(list.length ? 'Limpar e manter a lista' : 'Limpar sessão', () => resetSession(false), 'primary')
  ])
}
function resetSession(forget) {
  // Finish resetting before the picker can deliver another selection. The
  // native close event is queued and may otherwise run after a new change.
  selected.clear()
  batches.clear()
  marked.clear()
  keep.clear()
  treated.clear()
  plan = null
  serial = 0
  session = newSession()
  if (forget) clearReview()
  select()
  dialog.close()
}
$('back').onclick = () => screen('selection')
// A phone that locks its screen stops the comparison.
let lock
async function keepAwake(on) {
  try {
    if (!on) { await lock?.release(); lock = null; return }
    lock = await navigator.wakeLock?.request('screen')
    if (!controller) await keepAwake(false)
  } catch { /* Older system or low battery: the note on screen still applies. */ }
}
document.addEventListener('visibilitychange', () => { if (controller && !document.hidden) keepAwake(true) })
$('cancel').onclick = () => controller?.abort()
$('start').onclick = async () => {
  if (items.length < 2 || controller) return
  screen('progress')
  controller = new AbortController()
  keepAwake(true)
  let lastText
  function report(phase, done, total) {
    const percent = total ? Math.floor(done / total * 100) : 100
    const text = phase === 'exact' ? 'A comparar ficheiros' : 'A procurar fotos semelhantes'
    const value = phase === 'exact' ? percent + ' %' : done + ' de ' + total
    if (lastText === text + value) return
    lastText = text + value
    $('phase').textContent = text
    $('meter').value = percent
    $('progressText').textContent = value
  }
  try {
    const data = await compare(items, { signal: controller.signal, visual: !$('visual').disabled && $('visual').checked, report })
    await checkEdits(data.exact, controller.signal)
    results = data
    carryMarks()
    showResults()
    save()
  } catch (error) {
    screen('selection')
    notify(error.name === 'AbortError' ? 'Comparação cancelada. A seleção foi mantida.' :
      'Não foi possível terminar. Verifica se os ficheiros estão disponíveis neste dispositivo e tenta com uma seleção menor.')
  } finally { controller = null; keepAwake(false) }
}

const keeperOf = group => group.find(x => x.id === keep.get(group[0].id)) || group[0]
// Reassess all groups, because a photo and its video can have separate keepers.
// The same plan is used by individual checkboxes, bulk marking and the export.
function recheck() {
  const groups = results.exact
  const { safe, split } = safeCopies(groups, keeperOf)
  const linked = new Map()
  for (const group of groups) {
    const keeper = keeperOf(group)
    if (treated.has(keeper.id)) {
      for (const item of group) safe.delete(item.id)
    }
    for (const item of group) {
      if (!item.pair || item.pair === keeper.pair) continue
      const members = item.pair.filter(x => x.item).map(x => x.item.id)
      if (members.length > 1) linked.set(item.id, members)
    }
  }
  for (const [id, ids] of linked) {
    if (ids.some(mate => !safe.has(mate))) {
      if (safe.delete(id)) split.add(id)
    }
    if (ids.some(mate => !marked.has(mate))) marked.delete(id)
  }
  for (const id of marked) if (!safe.has(id)) marked.delete(id)
  plan = { safe, split, linked }
}
// Marks survive a new comparison with more files. What stays is never a marked copy.
function carryMarks() {
  const old = marked, listed = list.filter(group => group.session === session).map(group => group.keep.id)
  marked = new Set()
  keep = chooseKeepers(results.exact, new Set([...keep.values(), ...listed]), new Set([...old, ...treated]))
  for (const group of results.exact) {
    const keeper = keeperOf(group)
    for (const item of group) if (old.has(item.id) && item !== keeper) marked.add(item.id)
  }
  recheck()
}
function save(decision) {
  const entry = item => ({ id: item.id, name: item.name, place: placeOf(item), size: item.file.size, date: item.date })
  list = merge(list, session, results.exact.map(group => {
    const keeper = keeperOf(group)
    marked.delete(keeper.id)
    return {
      id: results.prints.get(group), keep: entry(keeper), decided: decision === group,
      copies: group.filter(x => marked.has(x.id)).map(entry), members: group.map(x => x.id)
    }
  }))
  persist()
}
function persist() {
  if (remember) {
    saveError = store(list) ? '' : 'Não foi possível atualizar a lista guardada. A versão anterior pode estar desatualizada.'
  }
  refreshList()
}
function clearReview() {
  list = []
  persist()
  if (!saveError) remember = false
  refreshList()
}
$('remember').onchange = () => {
  if ($('remember').checked) {
    remember = true
    persist()
  } else {
    saveError = store([]) ? '' : 'Não foi possível remover a lista guardada. Tenta novamente.'
    remember = Boolean(saveError)
    refreshList()
  }
}
function refreshList() {
  const left = pending(list)
  $('review').hidden = (!list.length && !saveError) || !$('progress').hidden
  $('marked').textContent = left ? count(left) + ' para rever' : list.length ? 'Lista toda tratada' : 'Lista vazia'
  $('listNote').className = saveError ? 'warn' : ''
  $('listNote').textContent = saveError || (remember ? 'Guardada neste dispositivo' : 'Só nesta sessão')
  $('remember').checked = remember
  $('saveError').textContent = saveError
  $('saveError').hidden = !saveError
}
addEventListener('storage', event => {
  if (!remember || (event.key && event.key !== storageKey)) return
  list = load()
  remember = list.length > 0
  saveError = ''
  marked.clear()
  refreshList()
  if ($('detail').querySelector('.task')) dialog.close()
  if (results && !$('results').hidden) draw()
})

function showResults() {
  const { exact, similar, unreadable, noPreview, visual } = results
  const copies = exact.reduce((n, g) => n + g.length - 1, 0)
  $('totals').replaceChildren()
  for (const [number, text] of [
    [fmt.format(items.length), 'Selecionados'], [fmt.format(copies), copies === 1 ? 'Cópia extra' : 'Cópias extra'],
    [size(exact.reduce((n, g) => n + repeatedBytes(g), 0)), 'Repetidos']
  ]) {
    const block = make('div')
    block.append(make('strong', '', number), make('small', '', text))
    $('totals').append(block)
  }
  const warnings = []
  if (unreadable.size) warnings.push('Falha de leitura em ' + count(unreadable.size) + '.')
  if (noPreview.size) warnings.push('Sem comparação visual em ' + count(noPreview.size) + '.')
  $('issues').textContent = warnings.join(' ')
  $('issues').hidden = !warnings.length
  document.querySelector('[data-tab="similar"]').disabled = !visual
  screen('results')
  openTab(!exact.length && similar.length ? 'similar' : 'exact')
  $('resultsTitle').focus({ preventScroll: true })
}
function openTab(next) {
  tab = next
  page = 0
  for (const b of document.querySelectorAll('[data-tab]')) b.setAttribute('aria-pressed', String(b.dataset.tab === tab))
  $('filters').hidden = tab !== 'all'
  draw()
}
for (const b of document.querySelectorAll('[data-tab]')) b.onclick = () => openTab(b.dataset.tab)
for (const id of ['search','kind','order']) $(id).oninput = () => { page = 0; draw() }

// Decode thumbnails sequentially. A change of page discards the old queue.
let thumbnailJob = Promise.resolve()
function thumbnail(item, width) {
  const frame = make('span', 'thumb', { video: 'Vídeo', audio: 'Áudio', photo: 'Foto' }[item.kind])
  if (item.kind === 'photo') {
    thumbnailJob = thumbnailJob.then(async () => {
      if (!frame.isConnected) return
      try {
        const { canvas } = await decodePhoto(item.file, width)
        if (frame.isConnected) frame.replaceChildren(canvas)
        else canvas.width = canvas.height = 0
      } catch { frame.textContent = 'Sem imagem' }
    })
  }
  return frame
}
// With a pair of similar photos, the second takes the place of the first, so any
// difference between them stands out.
let wantedPreview
async function preview(item, pair = []) {
  wantedPreview = item
  const { file, kind } = item
  const info = make('p', 'info', labelOf(item) + ' · ' + size(file.size) + ' · ' + date(item))
  const el = make(kind === 'photo' ? 'img' : kind, 'preview')
  const url = URL.createObjectURL(file)
  if (kind === 'photo') {
    el.alt = item.name
    el.onload = () => info.append(' · ' + el.naturalWidth + ' × ' + el.naturalHeight)
  } else { el.controls = true; el.playsInline = true; el.preload = 'metadata' }
  let view = el
  el.onerror = () => {
    view = make('p', 'hint', 'Este formato não tem pré-visualização disponível neste navegador.')
    el.replaceWith(view)
  }
  el.src = url
  const other = pair.find(x => x !== item)
  if (dialog.open && previewURL) {
    await el.decode?.().catch(() => {})
    if (!dialog.open || wantedPreview !== item) { URL.revokeObjectURL(url); return }
    URL.revokeObjectURL(previewURL)
  }
  previewURL = url
  const swap = other && button('Ver a outra foto', () => preview(other, pair), 'primary')
  modal('Pré-visualização', [view, info], other ? [swap] : [])
  swap?.focus({ preventScroll: true })
}
dialog.onkeydown = event => {
  if (/^Arrow(Left|Right)$/.test(event.key) && !event.target.controls && previewURL) $('choices').querySelector('button')?.click()
}
function row(item, group = [item], newest = false) {
  const line = make('div', 'item')
  const show = button('', () => preview(item, tab === 'similar' ? group : []), 'show')
  const details = make('span', 'info')
  details.append(make('strong', '', item.name), make('small', '', placeOf(item)),
    make('small', '', size(item.file.size) + ' · ' + date(item) + (newest ? ' · Mais recente' : '')))
  const pair = partners(item, group).map(x => x.name)
  if (pair.length) details.append(make('small', '', 'Faz par com ' + pair.join(', ')))
  if (results.unreadable.has(item.id)) details.append(make('small', 'warn', 'Falha de leitura'))
  if (results.noPreview.has(item.id)) details.append(make('small', 'warn', 'Sem comparação visual'))
  show.append(thumbnail(item, tab === 'similar' ? 480 : 144), details)
  show.setAttribute('aria-label', 'Pré-visualizar ' + labelOf(item))
  line.append(show)
  return line
}
function exactControl(group, item, line) {
  const key = group[0].id
  const keeper = keeperOf(group).id
  const active = keeper === item.id
  const change = button(active ? 'Manter' : 'Escolher', async () => {
    const verify = treated.has(item.id)
    if (verify) {
      const ok = await ask('Ainda tens este ficheiro?', [
        make('p', 'info', labelOf(item)),
        make('p', '', 'Já o assinalaste como tratado. Confirma que ainda existe e abre corretamente antes de o escolheres para manter.')
      ], [['Cancelar'], ['Confirmei que existe', true, 'primary']])
      if (!ok) return
      treated.delete(item.id)
    }
    if (active && !verify) { save(group); return }
    const full = group.every(x => x.id === keeper || marked.has(x.id))
    if (full && !verify && !treated.has(keeper)) marked.add(keeper)
    marked.delete(item.id)
    keep.set(key, item.id)
    recheck()
    save(group)
    draw()
    document.getElementById('keep-' + item.id)?.focus({ preventScroll: true })
  }, active ? 'keeper' : 'outline')
  change.id = 'keep-' + item.id
  change.setAttribute('aria-pressed', String(active))
  change.setAttribute('aria-label', 'Manter ' + labelOf(item))
  const controls = make('div', 'controls')
  controls.append(change)
  if (active && treated.has(item.id)) change.textContent = 'Confirmar'
  if (!active && !plan.safe.has(item.id)) {
    controls.append(make('small', 'protected', plan.split.has(item.id) ? 'Conjunto protegido' : 'Confirma o original'))
  } else if (!active) {
    const label = make('label', 'check')
    const input = document.createElement('input')
    input.type = 'checkbox'
    input.checked = marked.has(item.id)
    input.onchange = () => {
      for (const id of plan.linked.get(item.id) || [item.id]) {
        if (input.checked) marked.add(id)
        else marked.delete(id)
      }
      save()
      if (plan.linked.has(item.id)) draw()
    }
    label.append(input, plan.linked.has(item.id) ? 'Rever par' : 'Rever')
    controls.append(label)
  }
  line.append(controls)
}

function draw() {
  $('actions').replaceChildren()
  $('list').replaceChildren()
  $('pages').replaceChildren()
  const exact = tab === 'exact'
  const all = tab === 'all'
  let rows
  if (all) {
    const q = $('search').value.trim().toLocaleLowerCase('pt-PT')
    const filter = $('kind').value
    rows = items.filter(x => (filter === 'all' || x.kind === filter) && x.path.toLocaleLowerCase('pt-PT').includes(q))
    const value = $('order').value === 'size' ? x => x.file.size : x => x.date
    rows.sort((a,b) => value(b) - value(a))
  } else rows = results[tab]
  if (!rows.length) {
    const empty = make('div', 'empty')
    empty.append(make('h3', '', all ? 'Sem resultados' : exact ? 'Sem duplicados idênticos' : 'Sem fotos semelhantes'))
    empty.append(make('p', '', all ? 'Experimenta outro nome ou tipo de ficheiro.' : 'Consulta os ficheiros em “Todos” ou acrescenta mais à seleção.'))
    $('list').append(empty)
  } else if (exact) {
    const { safe, split } = plan
    const left = [...split].filter(id => !marked.has(id)).length
    $('actions').append(make('p', 'hint', left && [...safe].every(id => marked.has(id)) ?
      count(left) + (left === 1 ? ' ficou por marcar porque faz' : ' ficaram por marcar porque fazem') +
        ' parte de um conjunto (Live Photo, RAW ou edição). Confere os ficheiros associados.' :
      'Escolhe uma cópia para manter em cada grupo. Marca as restantes para rever.'),
      button('Marcar todas as cópias', () => {
        // The file to keep may have changed since this was drawn.
        for (const id of plan.safe) marked.add(id)
        save()
        draw()
      }))
  } else if (!all) {
    $('actions').append(make('p', 'hint', 'Parecidas, mas com conteúdo diferente. Toca numa foto para a ampliar.'))
  }
  $('list').className = tab
  const limit = all ? 24 : isPhone ? 6 : 12
  const start = page * limit
  rows.slice(start, start + limit).forEach((group, i) => {
    if (all) { $('list').append(row(group)); return }
    const box = make('article')
    const heading = make('div', 'heading')
    heading.append(make('h3', '', (exact ? 'Grupo ' : 'Par ') + (start + i + 1)))
    if (exact) heading.append(make('small', '', size(repeatedBytes(group)) + ' em cópias'))
    box.append(heading)
    const more = button('Ver mais neste grupo', addRows, 'quiet')
    let index = 0
    function addRows() {
      more.remove()
      const end = Math.min(Math.max(index + 12, expanded.get(group) || 0), group.length)
      expanded.set(group, end)
      for (; index < end; index++) {
        const item = group[index]
        const line = row(item, group, index === 0 && group[1].date > 0 && item.date > group[1].date)
        if (exact) exactControl(group, item, line)
        box.append(line)
      }
      if (index < group.length) box.append(more)
    }
    addRows()
    $('list').append(box)
  })
  const pages = Math.ceil(rows.length / limit)
  if (pages > 1) {
    const jump = n => {
      page += n
      draw()
      $('actions').scrollIntoView({ block: 'start' })
    }
    const before = button('Anterior', () => jump(-1)), after = button('Seguinte', () => jump(1))
    before.disabled = page === 0
    after.disabled = page === pages - 1
    $('pages').append(before, make('span', '', (page+1) + ' / ' + pages), after)
  }
}

const describe = x => x.name + ' · ' + x.place + ' · ' + size(x.size) + ' · ' + date(x)
const listFile = () => new File([toText(list, describe)], 'MA-Media-revisao.txt', { type: 'text/plain' })
function shareList() {
  navigator.share({ files: [listFile()] }).catch(error => { if (error.name !== 'AbortError') saveFile() })
}
function saveFile() {
  const link = document.createElement('a')
  const file = listFile()
  const url = URL.createObjectURL(file)
  link.href = url
  link.download = file.name
  document.body.append(link)
  link.click()
  link.remove()
  setTimeout(() => URL.revokeObjectURL(url), 30000)
}
async function forgetList() {
  if (await ask('Apagar a lista?', [make('p', '', 'Só a lista é apagada. Os ficheiros ficam como estão.')],
    [['Cancelar'], ['Apagar lista', true, 'primary']])) {
    marked.clear()
    clearReview()
    if (results) draw()
    refreshList()
  }
}
function taskRow(copy, current) {
  const line = make('label', 'check task')
  const input = document.createElement('input')
  input.type = 'checkbox'
  input.checked = copy.done
  input.onchange = () => {
    copy.done = input.checked
    if (current) {
      if (copy.done) treated.add(copy.id)
      else treated.delete(copy.id)
    }
    persist()
    title()
  }
  const details = make('span', 'info')
  details.append(make('strong', '', copy.name), make('small', '', copy.place), make('small', '', size(copy.size) + ' · ' + date(copy)))
  line.append(input, details)
  return line
}
const title = () => {
  const left = pending(list)
  $('dialogTitle').textContent = left ? 'Rever ' + count(left) : 'Lista toda tratada'
}
$('reviewButton').onclick = () => {
  const box = make('div')
  const more = button('Ver mais', addGroups, 'quiet')
  let index = 0
  function addGroups() {
    more.remove()
    for (const end = Math.min(index + 40, list.length); index < end; index++) {
      const { keep: kept, copies, session: source } = list[index]
      const group = make('div', 'group')
      group.append(make('p', 'info', 'Manter · ' + kept.name + ' · ' + kept.place), ...copies.map(copy => taskRow(copy, source === session)))
      box.append(group)
    }
    if (index < list.length) box.append(more)
  }
  addGroups()
  modal('', [make('p', '', 'Confirma que a cópia a manter ainda existe e abre corretamente. Assinala aqui o que já verificaste. O MA Media não apaga ficheiros.'), box], [
    button('Apagar lista', forgetList),
    ...navigator.canShare?.({ files: [listFile()] }) ? [button('Partilhar', shareList)] : [],
    button('Guardar lista (.txt)', saveFile, 'primary')
  ])
  $('rememberBox').hidden = false
  title()
}
