import { compare, decodePhoto, repeatedBytes, fingerprint } from './scan.js'
import { checkEdits, chooseKeepers, inLibrary, linkConfirmed, partners, placeOf, readFolder, readPick, repeated, safeCopies } from './picks.js'
import { load, merge, pending, storageKey, store, toText } from './list.js'
import { readDirectory, removeOne } from './manage.js'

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
  stack: 'M9 3h10a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H9a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2ZM7 14l5-5 4 4 2-2 3 3M16 7h.01M3 7v12a2 2 0 0 0 2 2h12',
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
const macReader = !isPhone && /Macintosh|MacIntel/.test(navigator.userAgent + navigator.platform) &&
  typeof window.showDirectoryPicker !== 'function'
const similarMarks = new Map()
$('macNote').hidden = !macReader
// The only app link is fixed, before selection. No paths, marks or actions
// that change a file may be carried in the URL.
function macStart(show) {
  if (!macReader) return
  $('macStart').hidden = !show
  $('selection').hidden = show
  $('macFallback').hidden = true
  refreshList()
}
$('macBack').onclick = () => macStart(true)
$('openMac').onclick = () => { $('macFallback').hidden = false }
$('readOnly').onclick = () => {
  macStart(false)
  $(supportsFolders ? 'folders' : 'photos').focus()
}
const fmt = new Intl.NumberFormat('pt-PT', { maximumFractionDigits: 1 })
const dates = new Intl.DateTimeFormat('pt-PT', { dateStyle: 'short', timeStyle: 'short' })
function size(n) {
  let u = 0
  while (n >= 1000 && u < 4) { u++; n /= 1000 }
  return fmt.format(n) + ' ' + ['B','kB','MB','GB','TB'][u]
}
const count = n => n === 1 ? '1 ficheiro' : fmt.format(n) + ' ficheiros'
const copies = n => n === 1 ? '1 cópia' : fmt.format(n) + ' cópias'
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
    text('Em “Escolher só fotos”, o seletor pede imagens. Para incluir vídeos, usa “Fotos e vídeos”. O MA Media só recebe o que escolheres. A partir do iOS 18.4 podes escolher uma pasta inteira em Ficheiros.'),
    text('Depois de confirmares, espera pela contagem. O iPhone pode demorar a preparar os ficheiros e converter vídeos. Se precisares de comparar os originais, escolhe-os em Ficheiros.')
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
    text('Em «Rever lista», podes guardar a lista neste navegador ou exportá-la em .txt. A gravação local é opcional. Desativa-a para retirar a lista do armazenamento sem perder a revisão atual.'),
    title('Apagar uma foto'),
    ...(macReader ? [text('Para apagar em lote, abre a aplicação MA Media no Mac e escolhe «Pastas do Mac». Marca as cópias, confere o que fica e confirma no aviso do Mac. O Safari só permite analisar.')] : []),
    text('No iPhone, a eliminação é feita em Fotografias ou por um atalho que configures. No computador, usa “Abrir pasta com opção de apagar” num navegador compatível. A eliminação pode ser definitiva. Marcar para revisão nunca apaga ficheiros.'),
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

let deliveryTimer
function notify(message) {
  clearTimeout(deliveryTimer)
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
if (isPhone) {
  $('photosOnly').hidden = $('gesture').hidden = false
  $('photos').className = 'outline'
  $('bulkLabel').textContent = 'Mais opções de seleção'
  for (const id of ['photosOnly', 'photos']) $(id).setAttribute('aria-describedby', 'gesture')
}

$('bulkHelp').onclick = () => {
  const lines = []
  if (isPhone) lines.push(
    make('h3', '', 'Na Fototeca'),
    make('p', '', 'Toca em “Escolher só fotos” ou “Fotos e vídeos” e escolhe Fototeca, se te for pedido. Experimenta deslizar sobre várias fotos. Se o gesto não funcionar, toca nas que queres incluir.'),
    make('p', '', 'Confirma uma vez e espera pela contagem. Se uma foto estiver no iCloud, o iPhone pode precisar de internet. Enquanto a Fototeca estiver aberta, o MA Media ainda não tem acesso aos ficheiros.'),
    make('h3', '', 'Se a Fototeca demorar'),
    make('p', '', 'Experimenta grupos de 10. Toca em “Juntar mais fotos” após cada grupo. No fim, analisa tudo em conjunto para comparar também fotos de grupos diferentes. Se já tens os originais em Ficheiros, usa “Pasta inteira” para evitar a Fototeca.'),
    make('p', '', 'Uma Live Photo pode chegar sem o vídeo. Para proteger o conjunto, inclui a imagem, o vídeo e os ficheiros de edição na mesma pasta.')
  )
  if (supportsFolders) lines.push(
    make('h3', '', 'Pasta inteira'),
    make('p', '', 'Escolhe uma pasta. A aplicação inclui as fotos das subpastas. Para analisar só fotografias, deixa apenas “Todas as fotos” assinalado.')
  )
  if (isPhone) {
    lines.push(
      make('h3', '', 'Um álbum do iPhone'),
      make('p', '', 'Na app Fotografias, abre o álbum e toca em Selecionar e depois em Selecionar tudo, se disponível. Em Partilhar, escolhe Guardar em Ficheiros e cria uma pasta em “No meu iPhone”. Esta opção cria cópias e ocupa espaço.'),
      make('p', '', supportsFolders ? 'Volta ao MA Media, toca em Pasta inteira, entra nessa pasta e toca em Abrir. Escolhe só a pasta para evitar contar os originais e as cópias.' : 'Abre Ficheiros no MA Media e seleciona as cópias. O Safari a partir do iOS 18.4 permite escolher pastas.')
    )
  }
  lines.push(make('h3', '', 'Várias seleções'),
    make('p', '', 'Podes juntar fotos e vídeos em várias vezes. “Todas as fotos” inclui as fotografias de todos os grupos adicionados. Se um ficheiro parecer repetido, a aplicação pergunta antes de o contar.'))
  const trigger = isPhone ? 'photosOnly' : supportsFolders ? 'folders' : 'photos'
  modal(isPhone ? 'Selecionar várias fotos' : 'Selecionar todas as fotos', lines, [button($(trigger).textContent, () => {
    dialog.close()
    $(trigger).click()
  }, 'primary')])
}

// Each control acts on its full group, including files outside the visible list.
function select() {
  const available = [...batches.values()].flat()
  const last = [...batches.values()].at(-1)
  const several = isPhone && batches.size > 1
  $('pickSummary').hidden = !several
  $('photosLabel').textContent = available.length ? 'Juntar mais fotos' : 'Escolher só fotos'
  if (several) {
    $('pickCounts').textContent = 'Último grupo (' + last.length + ') · ' + count(available.length) + ' no total'
    $('pickScope').onclick = () => {
      const onlyLast = items.length === last.length && last.every(x => selected.has(x.id))
      selected.clear()
      for (const item of onlyLast ? available : last) selected.add(item.id)
      update()
    }
  } else $('pickScope').onclick = null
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
    if (several) $('pickScope').textContent = n === last.length && last.every(x => selected.has(x.id)) ?
      'Incluir todos os grupos (' + available.length + ')' : 'Usar só o último grupo (' + last.length + ')'
    const photos = items.reduce((n,x) => n + Number(x.kind === 'photo'), 0)
    $('macBack').hidden = !macReader || available.length > 0
    $('choiceTitle').textContent = available.length ? 'A tua seleção' : 'Escolhe o que queres analisar'
    $('clear').hidden = $('start').hidden = $('types').hidden = !available.length
    $('start').disabled = n < 2
    $('startLabel').textContent = n < 2 ? 'Analisar' : 'Analisar ' + (n === photos ? fmt.format(n) + ' fotos' : count(n))
    $('visual').disabled = available.length > 0 && photos < 2
    $('selectionHint').textContent = available.length ?
      fmt.format(n) + ' de ' + count(available.length) + (n < 2 ? '. Seleciona pelo menos dois.' : ' para analisar.') :
      isPhone ? '' : (supportsFolders ? 'A seleção de uma pasta inclui as subpastas. ' : '') + 'Também podes arrastar pastas e ficheiros para aqui.'
  }
  results = null
  similarMarks.clear()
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
  if (several) $('batches').scrollTop = $('batches').scrollHeight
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
const justPhotos = 'Só fotos'
const fromGallery = name => isPhone && (name === photoLibrary || name === justPhotos)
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
  const gallery = fromGallery(name)
  let picked = readPick(files, { key, batch: unique(folder || name + ' ' + key), photos: gallery, since })
  // The picker can ignore accept. Identify companions before filtering so
  // even a MOV left out of this scan can protect its Live Photo.
  if (name === justPhotos) picked = picked.filter(item => item.kind === 'photo' && !/^(video|audio)\//i.test(item.file.type))
  if (!picked.length && gallery) return { empty: true }
  // Hidden system files, such as .DS_Store, are not worth a message.
  const quiet = files.filter(({ path }) => inLibrary(path) || /(^|\/)\./.test(path)).length
  const result = { library: files.some(({ path }) => inLibrary(path)), skipped: files.length - picked.length - quiet, only: name === justPhotos }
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
  return { ...result, again: gone.size, video: gallery && picked.some(item => item.kind === 'video') }
}
function tell(results, more = '') {
  const sum = name => results.reduce((n, result) => n + (result[name] || 0), 0)
  const again = sum('again'), skipped = sum('skipped'), failed = sum('failed')
  notify([
    results.some(x => x.cancelled) && (results.length > 1 ? 'Uma das pastas não foi acrescentada.' : 'Nada foi acrescentado à seleção.'),
    again && count(again) + (again === 1 ? ' já estava na seleção e não foi contado outra vez.' : ' já estavam na seleção e não foram contados outra vez.'),
    results.some(x => x.library) && 'A fototeca da app Fotografias ficou de fora: exporta primeiro as fotos para uma pasta.',
    skipped && count(skipped) + ' fora da seleção. ' + (results.some(x => x.only) ?
      'Nesta opção só entram fotos com conteúdo.' : 'Só são aceites fotos, vídeos e áudio com conteúdo.'),
    results.some(x => x.video) && 'O iPhone pode converter vídeos. Comparamos as versões recebidas. Para comparar os originais, escolhe-os em Ficheiros.',
    failed && 'Não foi possível abrir ' + fmt.format(failed) + (failed === 1 ? ' item.' : ' itens.'), more
  ].filter(Boolean).join(' '))
}
const emptyGallery = 'Não recebemos ficheiros da Fototeca. Se confirmaste a seleção, experimenta um grupo de 10 fotos.'
for (const [trigger, id, name] of [
  ['photosOnly', 'photosOnlyInput', justPhotos], ['photos', 'mediaInput', photoLibrary],
  ['files', 'fileInput', 'Ficheiros'], ['folders', 'folderInput', 'Ficheiros']
]) {
  const input = $(id)
  const gallery = fromGallery(name)
  let opened
  $(trigger).onclick = () => {
    opened = Date.now()
    clearTimeout(deliveryTimer)
    // iOS exposes no progress events while the system picker prepares files.
    // Keep the advice conditional, since the user may still be choosing.
    if (gallery) deliveryTimer = setTimeout(() => {
      if (!$('selection').hidden) notify('O iPhone pode demorar a preparar a seleção. Se já confirmaste, espera pela contagem antes de voltares a escolher.')
    }, 2500)
    input.click()
  }
  if (gallery) input.addEventListener('cancel', () => notify(emptyGallery))
  input.onchange = async () => {
    clearTimeout(deliveryTimer)
    const files = Array.from(input.files, file => ({ file, path: file.webkitRelativePath || file.name }))
    input.value = ''
    if (controller) return
    if (!files.length) {
      if (gallery) notify(emptyGallery)
      return
    }
    notify('')
    const loose = trigger === 'folders' && !files.some(({ path }) => path.includes('/'))
    const result = await add(files, name, opened)
    if (result.empty) return notify(name === justPhotos ? 'Não recebemos fotos que seja possível analisar. Experimenta escolher outras fotos.' :
      'Não recebemos fotos ou vídeos que seja possível analisar. Verifica se estão disponíveis neste dispositivo.')
    tell([result], loose ? 'O sistema entregou ficheiros soltos em vez de uma pasta.' : '')
  }
}

// Files and folders dropped on the window. Without this, the browser would open
// the file in place of the application.
const target = $('selection')
$('manage').hidden = isPhone || typeof window.showDirectoryPicker !== 'function'
if (!$('manage').hidden) $('photos').className = 'outline'
$('manage').onclick = async () => {
  if (controller) return
  let result
  try {
    const root = await window.showDirectoryPicker({ mode: 'read' })
    controller = new AbortController()
    $('phase').textContent = 'A abrir “' + root.name + '”'
    $('meter').removeAttribute('value')
    $('progressText').textContent = ''
    screen('progress')
    result = await readDirectory(root, controller.signal, n => { $('progressText').textContent = count(n) })
  } catch (err) {
    if (controller) screen('selection')
    if (err.name !== 'AbortError') notify('Não foi possível abrir a pasta. Tenta outra pasta ou usa “Pasta inteira” só para leitura.')
    return
  } finally { controller = null }
  screen('selection')
  const { files, closed, failed } = result
  const added = files.length ? await add(files, 'Pasta') : {}
  tell([{ ...added, library: closed.some(inLibrary), failed }], !files.length && !closed.length && !failed ? 'A pasta está vazia.' : '')
}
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
macStart(true)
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
  macStart(true)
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
    similarMarks.clear()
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
  const reviewing = macReader && results && !$('results').hidden
  const left = pending(list) + (reviewing ? similarMarks.size : 0)
  const transfer = reviewing && macChoices().length
  $('macExport').hidden = !transfer
  if (!transfer) $('macExport').open = false
  const ready = deletable().length
  $('deleteMarked').hidden = !ready
  $('deleteMarked').textContent = 'Apagar ' + copies(ready) + '…'
  $('reviewButton').hidden = !left && !list.length && !saveError
  $('review').hidden = (!left && !list.length && !saveError) || !$('progress').hidden || (macReader && !$('macStart').hidden)
  $('marked').textContent = left ? count(left) + ' para rever' : list.length ? 'Lista toda tratada' : 'Lista vazia'
  $('listNote').className = saveError ? 'warn' : ''
  $('listNote').textContent = saveError || (reviewing ? 'Safari · Só leitura' :
    remember ? 'Guardada neste dispositivo' : 'Só nesta sessão')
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
  const warnings = macReader ? ['Só análise no Safari. As marcações servem para revisão.'] : []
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
  modal('Pré-visualização', [view, info], other ? [swap, removeButton(item, other)] : [])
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
    if (item.kind === 'photo' && !macReader) controls.append(removeButton(item, keeperOf(group), group))
  }
  line.append(controls)
}

// Only choices made on files still open in this scan are eligible. The saved
// text review is never a source of filesystem authority or deletion choices.
function macChoices() {
  const pairs = []
  for (const group of results.exact) {
    const a = keeperOf(group)
    if (treated.has(a.id)) continue
    for (const b of group) if (b !== a && marked.has(b.id) && plan.safe.has(b.id) &&
      !treated.has(b.id) && !b.pair && !b.uncertain) {
      pairs.push({a,b,kind:'exact',hash:results.prints.get(group)})
    }
  }
  const targets = new Set(pairs.map(p => p.b))
  for (const [b,a] of similarMarks) {
    if (!targets.has(a) && !treated.has(a.id) && !treated.has(b.id)) pairs.push({a,b,kind:'similar'})
  }
  return pairs
}
function macChoiceButton(item, kept) {
  const active = similarMarks.get(item) === kept
  const control = button(active ? 'Desmarcar' : 'Marcar para rever', () => {
    if (active) similarMarks.delete(item)
    else {
      if (item.pair || item.uncertain || treated.has(item.id) || treated.has(kept.id) ||
          marked.has(kept.id) || results.exact.some(g => g.includes(item)) ||
          similarMarks.has(kept) || [...similarMarks.values()].includes(item)) {
        modal('Mantém esta foto', [make('p', '', 'Verifica as cópias idênticas, os ficheiros associados e as escolhas anteriores. Esta foto não pode ser marcada neste par.')])
        return
      }
      similarMarks.set(item, kept)
    }
    if (dialog.open) dialog.close()
    draw()
    refreshList()
  }, 'danger')
  control.setAttribute('aria-pressed', String(active))
  control.setAttribute('aria-label', control.textContent + ' · ' + labelOf(item))
  return control
}
$('exportMac').onclick = () => {
  const choices = macChoices()
  if (!choices.length || controller) return
  const similar = choices.filter(p => p.kind === 'similar').length
  const savePlan = button('Guardar .mamedia', async () => {
    if (controller) return
    const task = new AbortController()
    controller = task
    savePlan.disabled = true
    const cache = new Map()
    async function describeFile(x, digest) {
      if (!cache.has(x)) cache.set(x, {
        path:x.path, size:x.file.size, hash:digest || await fingerprint(x.file,task.signal)
      })
      return cache.get(x)
    }
    const cancel = () => task.abort()
    dialog.addEventListener('close', cancel, {once:true})
    try {
      const pairs = []
      for (const {a,b,kind,hash} of choices) {
        task.signal.throwIfAborted()
        savePlan.textContent = 'A preparar ' + (pairs.length+1) + ' de ' + choices.length
        pairs.push({kind,a:await describeFile(a,hash),b:await describeFile(b,hash)})
      }
      task.signal.throwIfAborted()
      if (!dialog.open) return
      const file = new File([JSON.stringify({format:'ma-media-1',pairs})], 'MA-Media.mamedia', {type:'application/octet-stream'})
      download(file)
      dialog.close()
    } catch {
      if (dialog.open) modal('Seleção por guardar', [make('p', '', 'Não foi possível confirmar todos os ficheiros. As marcações continuam aqui.')])
    } finally {
      dialog.removeEventListener('close',cancel)
      controller = null
    }
  }, 'primary')
  modal('Exportar uma cópia da seleção?', [
    make('p', '', count(choices.length) + ' para rever na aplicação MA Media para Mac. ' +
      (similar ? 'Inclui ' + count(similar) + ' de pares semelhantes, escolhidos por ti.' : 'Só inclui cópias idênticas.')),
    make('p', '', 'O ficheiro .mamedia inclui caminhos relativos, tamanhos e assinaturas. Mantém-no privado. As fotografias ficam onde estão.')
  ], [button('Cancelar', () => dialog.close()),savePlan])
}

function removeButton(item, kept, group) {
  if (macReader && !group) return macChoiceButton(item, kept)
  const phone = isPhone && item.photos
  const direct = Boolean(item.access && kept.access)
  const label = direct ? 'Apagar…' : 'Como apagar'
  const control = button(label, () => {
    if (previewURL) {
      wantedPreview = null
      URL.revokeObjectURL(previewURL)
      previewURL = null
    }
    const cancel = button('Cancelar', () => dialog.close())
    const message = text => make('p', '', text)
    if (item.pair || item.uncertain || treated.has(item.id) || treated.has(kept.id) || marked.has(kept.id)) {
      modal('Rever o conjunto', [message('Há ficheiros associados ou uma escolha anterior por confirmar. Confere os originais antes de apagar.')], [cancel])
      return
    }
    if (!group && results.exact.some(g => g.includes(item))) {
      modal('Esta foto também tem cópias idênticas', [message('Escolhe primeiro o exemplar a manter no grupo de idênticos.')],
        [cancel, button('Ver idênticos', () => { dialog.close(); openTab('exact') }, 'primary')])
      return
    }
    const pair = make('div', 'decision')
    for (const x of [item, kept]) {
      const card = make('div')
      card.append(make('strong', '', x === item ? 'A apagar' : 'A manter'), thumbnail(x, 420),
        make('b', '', x.name), make('small', '', placeOf(x)), make('small', '', size(x.file.size) + ' · ' + date(x)))
      pair.append(card)
    }
    const content = [pair]
    if (!group) content.unshift(message('São fotos diferentes. Podes perder uma imagem única. Confere ambas antes de decidir.'))
    if (phone) {
      content.push(message('O Safari não pode apagar da Fototeca. Abre a app Fotografias, confirma a imagem e o nome em ⓘ e toca no Lixo. Se tiveres dúvidas, cancela.'))
      if (group) content.push(message('Para apagar todas as repetidas de uma vez, usa o álbum Duplicados, em Coleções.'))
      const setup = make('details'), steps = make('ol')
      for (const step of [
        'Na app Atalhos, cria um atalho chamado “MA Media Rever”.',
        'Adiciona “Encontrar fotografias”. Filtra pelo nome que contém a variável “Entrada do atalho”.',
        'Adiciona “Selecionar da lista” com seleção múltipla desligada e depois “Vista rápida”.',
        'Adiciona “Mostrar aviso” com a opção de cancelar. Por fim, em “Apagar fotografias”, usa apenas o elemento selecionado na lista.'
      ]) steps.append(make('li', '', step))
      setup.append(make('summary', '', 'Usar um atalho (opcional)'), steps,
        message('Se já criaste “MA Media Rever”, podes executar o atalho com o nome sem extensão. Escolhe uma foto e confirma no iPhone. O resultado não é comunicado a esta página.'))
      content.push(setup)
      const stem = item.name.replace(/\.[^.]+$/, '')
      const actions = [cancel]
      if (stem.trim() && navigator.clipboard?.writeText) {
        const copy = button('Copiar nome', async () => {
          try { await navigator.clipboard.writeText(stem); copy.textContent = 'Nome copiado' }
          catch { copy.textContent = 'Mantém o dedo sobre o nome para copiar' }
        }, 'primary')
        actions.push(copy)
      }
      if (stem.trim()) setup.append(button('Executar atalho', () => {
        location.href = 'shortcuts://run-shortcut?name=MA%20Media%20Rever&input=text&text=' + encodeURIComponent(stem)
      }))
      modal('Apagar no iPhone', content, actions)
      return
    }
    if (!direct) {
      content.push(message(isPhone ? 'Abre a pasta na app Ficheiros e confirma o ficheiro antes de o apagar. Apagar uma cópia exportada não apaga a fotografia da Fototeca.' :
        'Esta seleção é só de leitura. Para apagar aqui, abre as duas fotos com “Abrir pasta com opção de apagar” no Chrome ou Edge para computador. Também podes usar o Finder ou o Explorador de Ficheiros.'))
      modal('Como apagar', content, [cancel, button('Voltar à seleção', () => { dialog.close(); screen('selection') })])
      return
    }
    content.push(message('A eliminação pode ser definitiva, sem passar pelo Lixo. Se a pasta estiver sincronizada, a alteração pode chegar aos outros dispositivos.'))
    const confirm = button('Apagar este ficheiro', () => deleteFiles([{ item, kept, group }]), 'danger')
    modal('Apagar um ficheiro?', content, [cancel, confirm])
    cancel.focus()
  }, 'danger')
  control.setAttribute('aria-label', label + ' ' + labelOf(item))
  return control
}

const reasons = { permission: 'Sem permissão para apagar.', same: 'As duas seleções apontam para o mesmo ficheiro.',
  protected: 'Foi encontrado um ficheiro associado.', AbortError: 'Operação cancelada.' }
const reason = error => reasons[error.name] || reasons[error.message] || 'Não foi possível confirmar os ficheiros. Volta a analisar a pasta.'

// Marked copies in folders opened with permission, each with the file that stays.
function deletable() {
  if (!results || $('results').hidden) return []
  const jobs = []
  for (const group of results.exact) {
    const kept = keeperOf(group)
    if (!kept.access || treated.has(kept.id) || marked.has(kept.id)) continue
    for (const item of group) if (item !== kept && item.access && marked.has(item.id) && plan.safe.has(item.id) &&
      !item.pair && !item.uncertain && !treated.has(item.id)) jobs.push({ item, kept, group })
  }
  return jobs
}
$('deleteMarked').onclick = () => {
  const jobs = deletable()
  if (!jobs.length || controller) return
  const text = (value, cls = '') => make('p', cls, value), left = marked.size - jobs.length
  const cancel = button('Cancelar', () => dialog.close())
  const all = make('details'), names = make('ol')
  names.id = 'names'
  for (const { item } of jobs.slice(0, 500)) names.append(make('li', '', labelOf(item)))
  if (jobs.length > 500) names.append(make('li', '', 'e mais ' + fmt.format(jobs.length - 500)))
  all.append(make('summary', '', 'Ver o que vai ser apagado'), names)
  modal('Apagar ' + copies(jobs.length) + '?', [
    text('Libertas ' + size(jobs.reduce((n, { item }) => n + item.file.size, 0)) + '. De cada grupo fica o exemplar que tens em “Manter”.'),
    text('Antes de cada eliminação, a aplicação confirma que a cópia e esse exemplar ainda são iguais. Se algo mudou, não apaga.'),
    text('A eliminação é definitiva e não passa pelo Lixo. Se a pasta estiver sincronizada, a alteração chega aos outros dispositivos.', 'warn'),
    ...left > 0 ? [text(count(left) + (left === 1 ? ' marcado fica na lista, porque faz parte de um conjunto ou foi aberto só para leitura.' :
      ' marcados ficam na lista, porque fazem parte de um conjunto ou foram abertos só para leitura.'))] : [],
    all
  ], [cancel, button('Apagar ' + copies(jobs.length), () => deleteFiles(jobs), 'danger')])
  cancel.focus()
}

// Every copy is checked against the file that stays right before it goes.
async function deleteFiles(jobs) {
  if (controller || !dialog.open || !jobs.length) return
  const present = new Set(items)
  if (!jobs.every(({ item, kept, group }) => present.has(item) && present.has(kept) &&
    (!group || (keeperOf(group) === kept && plan.safe.has(item.id))))) return
  const several = jobs.length > 1, prints = results.prints
  const gone = [], failed = [], refused = new Set()
  const task = controller = new AbortController()
  dialog.close()
  screen('progress')
  $('phase').textContent = several ? 'A apagar' : 'A confirmar os dois ficheiros'
  $('meter').removeAttribute('value')
  $('progressText').textContent = ''
  try {
    if (several) {
      keepAwake(true)
      // Ask for every opened folder at once, while the click still counts.
      const folders = new Map(jobs.map(({ item }) => [item.batch, item.access.parent]))
      await Promise.all([...folders.values()].map(folder => folder.requestPermission({ mode: 'readwrite' }).catch(() => {})))
    }
    for (const job of jobs) {
      if (task.signal.aborted) break
      if (several) {
        const done = gone.length + failed.length
        $('meter').value = Math.floor(done / jobs.length * 100)
        $('progressText').textContent = fmt.format(done + 1) + ' de ' + fmt.format(jobs.length)
      }
      try {
        if (refused.has(job.item.batch)) throw new Error('permission')
        await removeOne(job.item, job.kept, task.signal, job.group && prints.get(job.group))
        gone.push(job)
      } catch (error) {
        if (task.signal.aborted && several) break
        if (error.message === 'permission') refused.add(job.item.batch)
        failed.push({ ...job, error })
      }
    }
  } finally { controller = null; keepAwake(false) }
  if (!gone.length) {
    screen('results')
    if (failed.length) modal('Não foi possível apagar', [...new Set(failed.map(({ error }) => reason(error)))].map(value => make('p', '', value)))
    return
  }
  const out = new Set(gone.map(({ item }) => item))
  for (const { id } of out) { selected.delete(id); marked.delete(id) }
  for (const [key, batch] of batches) {
    const rest = batch.filter(x => !out.has(x))
    if (rest.length) batches.set(key, rest)
    else batches.delete(key)
  }
  for (const { item, kept, group } of gone) {
    if (!group) continue
    list = list.flatMap(g => {
      if (g.id !== prints.get(group)) return [g]
      if (g.session !== session || g.keep.id !== kept.id) return []
      const rest = g.copies.filter(copy => copy.id !== item.id)
      return rest.length ? [{ ...g, copies: rest }] : []
    })
    keep.set(kept.id, kept.id)
  }
  if (gone.some(({ group }) => group)) persist()
  select()
  if (items.length >= 2) await $('start').onclick()
  const next = button('Continuar', () => dialog.close(), 'primary')
  if (!several) return modal('Ficheiro apagado', [make('p', 'info', labelOf(gone[0].item))], [next])
  const left = jobs.length - gone.length
  modal(copies(gone.length) + (gone.length === 1 ? ' apagada' : ' apagadas'), [
    make('p', '', 'Libertaste ' + size(gone.reduce((n, { item }) => n + item.file.size, 0)) + '.'),
    ...left ? [make('p', 'warn', copies(left) + (left === 1 ? ' ficou' : ' ficaram') + ' por apagar.')] : [],
    ...[...new Set(failed.map(({ error }) => reason(error)))].map(value => make('p', '', value))
  ], [next])
}

function draw() {
  $('actions').replaceChildren()
  $('list').replaceChildren()
  $('pages').replaceChildren()
  const exact = tab === 'exact'
  const all = tab === 'all'
  $('phoneDelete').hidden = !(exact && results.exact.some(group => group.some(item => item.photos)))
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
      macReader ? 'Escolhe o exemplar a manter e marca as cópias para consulta.' :
      'Escolhe uma cópia para manter em cada grupo. Marca as restantes para rever.'),
      button(macReader ? 'Marcar todas para rever' : 'Marcar todas as cópias', () => {
        // The file to keep may have changed since this was drawn.
        if (macReader) {
          for (const group of results.exact) for (const item of group) {
            if (plan.safe.has(item.id) && !item.pair && !item.uncertain && !treated.has(item.id)) marked.add(item.id)
          }
        } else for (const id of plan.safe) marked.add(id)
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
        else line.append(removeButton(item, group.find(x => x !== item)))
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
  download(listFile())
}
function download(file) {
  const link = document.createElement('a')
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
  const left = pending(list) + (macReader && results && !$('results').hidden ? similarMarks.size : 0)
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
  if (macReader && results && !$('results').hidden) {
    for (const [b, a] of similarMarks) {
      const line = make('div', 'group')
      line.append(make('p', 'info', 'Semelhantes · Manter ' + labelOf(a)), make('strong', 'info', 'Rever · ' + labelOf(b)),
        button('Desmarcar', () => { similarMarks.delete(b); dialog.close(); draw(); refreshList() }, 'quiet'))
      box.append(line)
    }
  }
  modal('', [make('p', '', macReader ? 'Só leitura. As fotos semelhantes ficam nesta sessão. A lista guardada inclui apenas cópias idênticas.' : 'Assinala aqui o que já verificaste. A lista não apaga ficheiros. Para apagar, usa o botão junto à foto nos resultados.'), box], [
    ...list.length ? [button('Apagar lista', forgetList),
      ...navigator.canShare?.({ files: [listFile()] }) ? [button('Partilhar', shareList)] : [],
      button('Guardar lista (.txt)', saveFile, 'primary')] : []
  ])
  $('rememberBox').hidden = !list.length
  title()
}
