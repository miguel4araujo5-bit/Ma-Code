import { compare, decodePhoto, markCopies, mediaType, repeatedBytes } from './scan.js'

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
const date = file => file.lastModified ? dates.format(file.lastModified) : 'Sem data'
const pathOf = item => item.file.webkitRelativePath || item.file.name
const labelOf = item => item.batch + ' · ' + pathOf(item)
const batches = new Map()
const keep = new Map()
let items = [], results, tab, page, serial = 0, controller
let marked = new Set()
const dialog = $('dialog')
let previewURL
function modal(title, elements, actions = []) {
  $('dialogTitle').textContent = title
  $('detail').replaceChildren(...elements)
  $('choices').replaceChildren(...actions)
  if (!dialog.open) dialog.showModal()
  dialog.scrollTop = 0
}
$('close').onclick = () => dialog.close()
dialog.onclose = () => {
  $('detail').replaceChildren()
  $('choices').replaceChildren()
  if (previewURL) URL.revokeObjectURL(previewURL)
  previewURL = null
}
function help() {
  modal('Usar o MA Media', [
    make('h3', '', 'No iPhone'),
    make('p', '', 'No Safari, escolhe Partilhar e depois Adicionar ao ecrã principal. Abre o ícone com internet uma vez e espera por “Pronto offline”. Se os dados do site forem limpos, volta a abri-lo com internet.'),
    make('h3', '', 'Escolher e comparar'),
    make('p', '', 'Escolhe fotos, vídeos ou ficheiros, incluindo áudio. Podes juntar várias seleções. Evita escolher duas vezes o mesmo ficheiro. O sistema pode converter algumas fotos ao selecioná-las.'),
    make('p', '', 'A aplicação compara o conteúdo recebido. Os grupos idênticos têm o mesmo tamanho e a mesma assinatura SHA-256 em todos os blocos. As fotos semelhantes são sugestões visuais para conferires.'),
    make('h3', '', 'O que fica no dispositivo'),
    make('p', '', 'Apenas a aplicação fica guardada para uso offline. Os ficheiros e resultados ficam nesta sessão. Não há envio para o MA-CODE. Um ficheiro do iCloud ou de outro serviço pode precisar de internet para ser aberto pelo sistema.'),
    make('p', '', 'Podes guardar uma lista de revisão no dispositivo. Nenhum original é movido ou apagado. Confirma as cópias na app Fotos ou Ficheiros antes de decidir o que fazer.')
  ])
}
$('help').onclick = $('install').onclick = help
if (isPhone && !navigator.standalone) $('install').lastChild.textContent = 'Adicionar ao ecrã principal'

async function offline() {
  const status = $('offline')
  status.textContent = 'Só nesta sessão'
  if (!('serviceWorker' in navigator)) return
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

function notify(message) {
  $('notice').hidden = !message
  $('notice').textContent = message
}
function screen(id) {
  for (const name of ['selection', 'results', 'progress']) $(name).hidden = name !== id
  $('welcome').hidden = id !== 'selection' || batches.size > 0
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
    make('p', '', 'Podes juntar fotos e vídeos em várias vezes. “Todas as fotos” inclui as fotografias de todos os grupos adicionados. Evita escolher duas vezes o mesmo ficheiro.'))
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
      (supportsFolders ? 'A seleção de uma pasta inclui as subpastas. Também podes arrastar ficheiros para aqui.' : 'Podes juntar várias seleções ou arrastar os ficheiros para aqui.') :
      fmt.format(n) + ' de ' + count(available.length) + (n < 2 ? '. Seleciona pelo menos dois.' : ' para analisar.')
  }
  results = null
  marked.clear()
  keep.clear()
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

function include(files, name) {
  if (!files.length || controller) return
  const key = ++serial
  const folder = files[0].webkitRelativePath?.split('/')[0]
  const batch = (folder || name) + ' · ' + key
  const valid = []
  for (const file of files) {
    const kind = mediaType(file)
    if (!kind) continue
    const id = key + '-' + valid.length
    valid.push({ file, kind, batch, id })
    selected.add(id)
  }
  if (valid.length) {
    batches.set(key, valid)
    select()
  }
  const skipped = files.length - valid.length
  if (skipped) notify(count(skipped) + ' fora da seleção. Só são aceites fotos, vídeos e áudio com conteúdo.')
}

for (const [trigger, id, name] of [
  ['photos', 'mediaInput', 'Fotos e vídeos'], ['files', 'fileInput', 'Ficheiros'], ['folders', 'folderInput', 'Pasta']
]) {
  const input = $(id)
  $(trigger).onclick = () => input.click()
  input.onchange = () => {
    const files = Array.from(input.files)
    input.value = ''
    include(files, name)
  }
}
const target = $('selection')
document.addEventListener('dragover', e => {
  if (!Array.from(e.dataTransfer.types).includes('Files')) return
  e.preventDefault()
  if (!target.hidden && !dialog.open) target.classList.add('dragging')
})
document.addEventListener('dragleave', e => {
  if (!e.relatedTarget) target.classList.remove('dragging')
})
document.addEventListener('drop', e => {
  e.preventDefault()
  target.classList.remove('dragging')
  if (target.hidden || dialog.open) return
  if (Array.from(e.dataTransfer.items).some(x => x.webkitGetAsEntry?.()?.isDirectory)) {
    notify('Para incluir as subpastas, usa o botão Pasta inteira.')
    return
  }
  include(Array.from(e.dataTransfer.files), 'Ficheiros arrastados')
})
select()
$('clear').onclick = $('reset').onclick = () => {
  modal('Limpar sessão?', [make('p', '', 'A seleção e a lista de revisão serão esquecidas. Os originais ficam intactos.')], [
    button('Cancelar', () => dialog.close()),
    button('Limpar sessão', () => {
      dialog.close()
      selected.clear()
      batches.clear()
      serial = 0
      select()
    }, 'primary')
  ])
}
$('back').onclick = () => screen('selection')
$('cancel').onclick = () => controller?.abort()
$('start').onclick = async () => {
  if (items.length < 2 || controller) return
  screen('progress')
  controller = new AbortController()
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
    results = data
    marked.clear()
    keep.clear()
    showResults()
  } catch (error) {
    screen('selection')
    notify(error.name === 'AbortError' ? 'Comparação cancelada. A seleção foi mantida.' :
      'Não foi possível terminar. Verifica se os ficheiros estão disponíveis neste dispositivo e tenta com uma seleção menor.')
  } finally { controller = null }
}

function showResults() {
  const { exact, similar, unreadable, noPreview, visual } = results
  const copies = exact.reduce((n, g) => n + g.length - 1, 0)
  $('totals').replaceChildren()
  for (const [number, text] of [
    [items.length, 'Selecionados'], [copies, copies === 1 ? 'Cópia extra' : 'Cópias extra'],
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
function thumbnail(item) {
  const frame = make('span', 'thumb', { video: 'Vídeo', audio: 'Áudio', photo: 'Foto' }[item.kind])
  if (item.kind === 'photo') {
    thumbnailJob = thumbnailJob.then(async () => {
      if (!frame.isConnected) return
      try {
        const { canvas } = await decodePhoto(item.file, 144)
        if (frame.isConnected) frame.replaceChildren(canvas)
        else canvas.width = canvas.height = 0
      } catch { frame.textContent = 'Sem imagem' }
    })
  }
  return frame
}
function preview(item) {
  const { file, kind } = item
  const info = make('p', 'info', labelOf(item) + ' · ' + size(file.size) + ' · ' + date(file))
  const el = make(kind === 'photo' ? 'img' : kind, 'preview')
  if (kind === 'photo') el.alt = file.name
  else { el.controls = true; el.playsInline = true; el.preload = 'metadata' }
  el.onerror = () => el.replaceWith(make('p', 'hint', 'Este formato não tem pré-visualização disponível neste navegador.'))
  previewURL = URL.createObjectURL(file)
  el.src = previewURL
  modal('Pré-visualização', [el, info])
}
function row(item, newest = false) {
  const line = make('div', 'item')
  const show = button('', () => preview(item), 'show')
  const details = make('span', 'info')
  details.append(make('strong', '', pathOf(item)), make('small', '', item.batch + ' · ' + size(item.file.size)),
    make('small', '', date(item.file) + (newest ? ' · Mais recente' : '')))
  if (results.unreadable.has(item.id)) details.append(make('small', 'warn', 'Falha de leitura'))
  if (results.noPreview.has(item.id)) details.append(make('small', 'warn', 'Sem comparação visual'))
  show.append(thumbnail(item), details)
  show.setAttribute('aria-label', 'Pré-visualizar ' + labelOf(item))
  line.append(show)
  return line
}
function refreshMarked() {
  $('review').hidden = !marked.size
  $('marked').textContent = count(marked.size) + ' para rever'
}
function exactControl(group, item, line) {
  const key = group[0].id
  const keeper = keep.get(key) || key
  const active = keeper === item.id
  const change = button(active ? 'Manter' : 'Escolher', () => {
    if (active) return
    const full = group.every(x => x.id === keeper || marked.has(x.id))
    if (full) marked.add(keeper)
    marked.delete(item.id)
    keep.set(key, item.id)
    // Refresh the group in place, including any extra rows already shown.
    const box = line.closest('article')
    for (const [index, row] of box.querySelectorAll('.item').entries()) {
      row.querySelector('.controls').remove()
      exactControl(group, group[index], row)
    }
    refreshMarked()
    line.querySelector('.keeper').focus({ preventScroll: true })
  }, active ? 'keeper' : 'outline')
  change.setAttribute('aria-pressed', String(active))
  change.setAttribute('aria-label', 'Manter ' + labelOf(item))
  const controls = make('div', 'controls')
  controls.append(change)
  if (!active) {
    const label = make('label', 'check')
    const input = document.createElement('input')
    input.type = 'checkbox'
    input.checked = marked.has(item.id)
    input.onchange = () => {
      if (input.checked) marked.add(item.id)
      else marked.delete(item.id)
      refreshMarked()
    }
    label.append(input, 'Rever')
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
    rows = items.filter(x => (filter === 'all' || x.kind === filter) && pathOf(x).toLocaleLowerCase('pt-PT').includes(q))
    const sort = $('order').value === 'size' ? 'size' : 'lastModified'
    rows.sort((a,b) => b.file[sort] - a.file[sort])
  } else rows = results[tab]
  if (!rows.length) {
    const empty = make('div', 'empty')
    empty.append(make('h3', '', all ? 'Sem resultados' : exact ? 'Sem duplicados idênticos' : 'Sem fotos semelhantes'))
    empty.append(make('p', '', all ? 'Experimenta outro nome ou tipo de ficheiro.' : 'Consulta os ficheiros em “Todos” ou acrescenta mais à seleção.'))
    $('list').append(empty)
  } else if (exact) {
    $('actions').append(make('p', 'hint', 'Escolhe uma cópia para manter em cada grupo. Marca as restantes para rever.'),
      button('Marcar todas as cópias', () => { marked = markCopies(rows, keep); draw() }))
  } else if (!all) {
    $('actions').append(make('p', 'hint', 'Parecidas, mas com conteúdo diferente. Toca numa foto para a ampliar.'))
  }
  const limit = all ? 24 : 6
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
      const end = Math.min(index + 12, group.length)
      for (; index < end; index++) {
        const item = group[index]
        const line = row(item, index === 0 && item.file.lastModified > group[1].file.lastModified)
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
  refreshMarked()
}

$('reviewButton').onclick = () => {
  const intro = make('p', '', 'A lista serve para conferires as cópias em Fotos, Ficheiros ou no Finder. A aplicação não apaga originais.')
  const lines = ['MA Media · Lista de revisão', intro.textContent]
  for (const [i, group] of results.exact.entries()) {
    const selected = group.filter(x => marked.has(x.id))
    if (!selected.length) continue
    const chosen = group.find(x => x.id === keep.get(group[0].id)) || group[0]
    lines.push('', 'Grupo ' + (i+1), 'Manter · ' + labelOf(chosen))
    for (const item of selected) lines.push('Rever · ' + labelOf(item) + ' · ' + date(item.file))
  }
  const report = lines.join('\n')
  const download = button('Guardar lista (.txt)', () => {
    const link = document.createElement('a')
    const url = URL.createObjectURL(new Blob([report], { type: 'text/plain;charset=utf-8' }))
    link.href = url
    link.download = 'MA-Media-revisao.txt'
    document.body.append(link)
    link.click()
    link.remove()
    setTimeout(() => URL.revokeObjectURL(url), 30000)
  }, 'primary')
  modal('Rever ' + count(marked.size), [intro, make('pre', '', lines.slice(2).join('\n').trim())], [
    button('Desmarcar tudo', () => { marked.clear(); dialog.close(); draw() }), download
  ])
}
