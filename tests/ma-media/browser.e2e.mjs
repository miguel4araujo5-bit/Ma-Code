// Run with Playwright and Chromium installed. Uses a temporary origin, real
// service workers and synthetic data only. No calls to production or to an API.
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, extname, join } from 'node:path'
import { tmpdir } from 'node:os'
import { chromium, devices } from 'playwright'

const read = path => readFileSync(new URL('../../public' + path, import.meta.url))
const headers = read('/_headers').toString().split('/ma-media/*')[1].split('/ma-media-sw.js')[0]
const csp = headers.match(/Content-Security-Policy: (.*)/)[1]
const swCsp = read('/_headers').toString().split('/ma-media-sw.js')[1].match(/Content-Security-Policy: (.*)/)[1]
const types = { '.html':'text/html', '.css':'text/css', '.js':'text/javascript', '.webmanifest':'application/manifest+json',
  '.svg':'image/svg+xml', '.png':'image/png' }
const requests = []
let release = ''
const server = createServer((req, res) => {
  // Chromium may revalidate the service worker after navigation, even with
  // page networking disabled. Distinguish its script check from app requests.
  const workerCheck = req.headers['service-worker'] === 'script' &&
    req.method === 'GET' && req.url === '/ma-media-sw.js'
  requests.push(workerCheck ? 'worker script check' : req.method + ' ' + req.url)
  if (req.url === '/ma-media') { res.writeHead(307,{location:'/ma-media/'}); res.end(); return }
  const path = req.url === '/ma-media/' ? '/ma-media/index.html' : req.url
  if (req.method !== 'GET' || !/^\/ma-media(\/[-a-z0-9]+\.[a-z]+|-sw\.js)$/.test(path)) {
    res.writeHead(404); res.end(); return
  }
  try {
    let body = read(path)
    if (release && path.endsWith('-sw.js')) body = body.toString().replace("const version = '", '$&' + release)
    if (release && path.endsWith('index.html')) body = body.toString().replace('</title>', ' ' + release + '$&')
    res.writeHead(200, { 'Content-Type': types[extname(path)], 'Cache-Control':'no-cache, no-transform',
      'Content-Security-Policy': path.endsWith('-sw.js') ? swCsp : csp })
    res.end(body)
  } catch { res.writeHead(404); res.end() }
})
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
const base = 'http://127.0.0.1:' + server.address().port
const folder = mkdtempSync(join(tmpdir(),'ma-media-'))
// Fictional places: Fotos, with 2024 inside, copies of it on two disks and an iPhone folder.
const places = mkdtempSync(join(tmpdir(),'ma-media-'))
for (const [name, body] of [
  ['Fotos/capa.mp4','capa'],['Fotos/2024/praia.mp4','praia'],['Fotos/2024/serra.mp4','serra'],
  // A Live Photo, a lone copy of its photo and the same photo with a saved edit.
  ['iPhone/Live/IMG_1.HEIC','foto'],['iPhone/Live/IMG_1.MOV','video'],['iPhone/Soltas/copia.heic','foto'],
  ['iPhone/Editadas/IMG_1.HEIC','foto'],['iPhone/Editadas/IMG_1.AAE','edit'],
  ['Imagens/lago.jpg','lago'],['Imagens/.DS_Store','x'],['Imagens/Fototeca.photoslibrary/originals/A1.heic','foto']
]) {
  mkdirSync(dirname(join(places,name)),{recursive:true})
  writeFileSync(join(places,name),body)
}
mkdirSync(join(places,'Vazia'))
cpSync(join(places,'Fotos'),join(places,'Disco/Fotos'),{recursive:true,preserveTimestamps:true})
cpSync(join(places,'Fotos'),join(places,'Outro disco/Fotos'),{recursive:true})
let browser
try {
  mkdirSync(join(folder,'outra pasta'))
  for (const name of ['cópia.png','outra pasta/foto.png']) writeFileSync(join(folder,name),read('/ma-media/icon-180.png'))
  for (const name of ['filme.mov','notas.txt','som.mp3']) writeFileSync(join(folder,name),'sample')
  // Accented file names need a UTF-8 locale on Linux.
  browser = await chromium.launch({ env:{ ...process.env,LC_ALL:'C.UTF-8' } })
  for (const width of [430, 390, 320, 1360]) {
    const phone = width < 600
    const context = await browser.newContext({
      ...(phone ? devices['iPhone 13'] : {}), viewport:{width, height:phone ? 844 : 900}, locale:'pt-PT'
    })
    const page = await context.newPage()
    const errors = []
    page.setDefaultTimeout(9000)
    page.on('pageerror', e => errors.push(String(e)))
    page.on('console', m => { if (m.type() === 'error') console.error('MA Media:',m.text()) })
    context.on('request', r => {
      if (/^https?:/.test(r.url()) && (!r.url().startsWith(base + '/ma-media') || r.method() !== 'GET')) {
        errors.push('Unexpected request: ' + r.method() + ' ' + r.url())
      }
    })
    const checkLayout = async stage => {
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)
      assert.ok(overflow <= 1, stage + ' overflow at width ' + width + ': ' + overflow)
    }
    try {
      await page.goto(base + '/ma-media')
      await page.getByText('Pronto offline', {exact:true}).waitFor()
      await checkLayout('home')
      assert.equal(await page.locator('#folders').isVisible(), true)
      assert.equal(await page.locator('#mediaInput').evaluate(el => el.multiple),true)
      assert.equal(await page.locator('#mediaInput').getAttribute('accept'),'image/*,video/*')
      assert.equal(await page.locator('#photosOnly').isVisible(),phone)
      assert.equal(await page.locator('#gesture').isVisible(),phone)
      if (phone) assert.match(await page.locator('#gesture').innerText(),/deslizar o dedo/)
      assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).colorScheme),'dark')
      await page.click('#bulkHelp')
      await page.getByRole('dialog',{name:phone ? 'Selecionar várias fotos' : 'Selecionar todas as fotos'}).waitFor()
      if (phone) assert.match(await page.locator('#detail').innerText(),/No meu iPhone/)
      await checkLayout('help')
      await page.click('#close')
      const isolated = await page.evaluate(async () => {
        const other = await caches.open('ma-professor-test')
        await other.put('/professor-check', new Response('intact'))
        return !(await navigator.serviceWorker.getRegistration('/produtos/ma-professor'))
      })
      assert.equal(isolated,true)
      const before = requests.length
      await page.evaluate(async () => {
        const canvas = document.createElement('canvas')
        canvas.width = canvas.height = 120
        const ctx = canvas.getContext('2d')
        const photo = async shade => {
          ctx.fillStyle = '#274432'; ctx.fillRect(0,0,120,120)
          ctx.fillStyle = shade; ctx.fillRect(0,0,80,120)
          return new Promise(resolve => canvas.toBlob(resolve))
        }
        const original = await photo('#eed699')
        const other = await photo('#eed69a')
        const set = new DataTransfer()
        for (const [i,blob] of [original, original, other].entries()) {
          set.items.add(new File([blob], 'teste-' + i + '.png', {type:'image/png',lastModified: 1000 + i}))
        }
        const input = document.querySelector('#mediaInput')
        input.files = set.files
        input.dispatchEvent(new Event('change'))
      })
      await page.click('#start')
      await page.locator('article .keeper').waitFor()
      await checkLayout('matches')
      assert.equal(await page.locator('article').count(),1)
      assert.equal(await page.locator('.item .check input:checked').count(),0)
      assert.match(await page.locator('.item').first().textContent(),/teste-1.png/)
      if (phone) {
        assert.equal(await page.locator('#manage').isVisible(),false)
        // Photos deletes them all at once. No button promises what Safari cannot do.
        assert.match(await page.locator('#phoneDelete').innerText(),/Duplicados[^]*Selecionar tudo[^]*Combinar/)
        assert.match(await page.locator('#phoneDelete').innerText(),/podem ser diferentes/)
        assert.equal(await page.locator('#deleteMarked').isVisible(),false)
        assert.equal(await page.locator('article .danger').innerText(),'Como apagar')
        await page.locator('article .danger').click()
        assert.equal(await page.getByRole('button',{name:'Executar atalho'}).isVisible(),false)
        assert.equal(await page.getByRole('button',{name:'Executar atalho'}).count(),0)
        await page.getByRole('button',{name:'Cancelar'}).waitFor()
        await checkLayout('iPhone removal')
        await page.click('#close')
        await page.click('[data-tab=similar]')
        await page.locator('.item',{hasText:'teste-2.png'}).locator('.danger').click()
        await page.getByText('São fotos diferentes.',{exact:false}).waitFor()
        assert.equal(await page.getByRole('button',{name:'Executar atalho'}).count(),0)
        await page.getByRole('button',{name:'Cancelar'}).waitFor()
        await page.click('#close')
        assert.equal(await page.locator('#phoneDelete').isVisible(),false)
        await page.click('[data-tab=exact]')
        assert.equal(await page.locator('#totals strong').first().textContent(),'3')
      }
      await page.getByText('Marcar todas as cópias').click()
      await page.locator('article button.outline').click()
      assert.equal(await page.locator('.item .check input:checked').count(),1)
      await page.click('#reviewButton')
      assert.match(await page.locator('#detail').textContent(),/Manter .*teste-0.png/)
      assert.equal(await page.locator('#remember').isChecked(),false)
      assert.equal(await page.evaluate(() => localStorage.length),0)
      await page.check('#remember')
      assert.equal(await page.evaluate(() => JSON.parse(localStorage['ma-media-lista']).length),1)
      await page.uncheck('#remember')
      assert.equal(await page.evaluate(() => localStorage.length),0)
      assert.match(await page.locator('#detail').textContent(),/Manter .*teste-0.png/)
      await page.check('#remember')
      await checkLayout('review')
      await page.click('#close')
      await page.click('[data-tab=similar]')
      assert.equal(await page.locator('article').count(),1)
      assert.equal(await page.locator('article input').count(),0)
      await page.locator('article .show').first().click()
      const shown = () => page.locator('.preview').getAttribute('alt')
      await page.waitForFunction(() => document.querySelector('.preview')?.naturalWidth > 0)
      assert.match(await page.locator('#detail .info').textContent(),/120 × 120/)
      const first = await shown()
      await page.getByText('Ver a outra foto').click()
      await page.waitForFunction(alt => document.querySelector('.preview').alt !== alt, first)
      if (phone) assert.ok(await page.locator('#choices .danger').isVisible())
      await page.keyboard.press('ArrowRight')
      await page.waitForFunction(alt => document.querySelector('.preview').alt === alt, first)
      await checkLayout('preview')
      await page.click('#close')
      await page.click('[data-tab=all]')
      await page.fill('#search','teste-2')
      assert.equal(await page.locator('.item').count(),1)
      await checkLayout('filters')
      assert.deepEqual(requests.slice(before),[])
      await context.setOffline(true)
      await page.goto(base + '/ma-media/')
      await page.getByText('Pronto offline', {exact:true}).waitFor()
      assert.equal(await page.locator('#start').isVisible(),false)
      assert.equal(await page.locator('#marked').textContent(),'1 ficheiro para rever')
      await checkLayout('saved list')
      assert.equal(await page.evaluate(async () => (await (await caches.open('ma-professor-test')).match('/professor-check')).text()),'intact')
      await page.locator('#fileInput').setInputFiles(['a','b'].map(name => ({ name:name+'.mp4',mimeType:'video/mp4',buffer:Buffer.from('sample') })))
      await page.click('#start')
      await page.locator('article .keeper').waitFor()
      await page.click('#reset')
      await page.click('#choices .primary')
      await page.locator('#welcome').waitFor()
      assert.equal(await page.locator('#start').isVisible(),false)
      // A folder, a nested folder and an extra selection, all offline.
      await page.locator('#folderInput').setInputFiles(folder)
      const photos = page.getByRole('checkbox',{name:'Todas as fotos'})
      await photos.waitFor()
      assert.equal(await photos.isChecked(),true)
      assert.equal(await page.locator('#startLabel').innerText(),'Analisar 4 ficheiros')
      assert.match(await page.locator('#notice').innerText(),/1 ficheiro fora/)
      await page.getByRole('checkbox',{name:'Todos os vídeos'}).uncheck()
      await page.getByRole('checkbox',{name:'Todo o áudio'}).uncheck()
      assert.equal(await page.locator('#startLabel').innerText(),'Analisar 2 fotos')
      await page.evaluate(() => {
        const transfer = new DataTransfer()
        transfer.items.add(new File(['sample'],'extra.heic',{type:'image/heic'}))
        document.querySelector('#selection').dispatchEvent(new DragEvent('drop',{bubbles:true,dataTransfer:transfer}))
      })
      assert.equal(await page.locator('#startLabel').innerText(),'Analisar 3 fotos')
      await page.locator('#batches input').last().uncheck()
      assert.equal(await photos.evaluate(el => el.indeterminate),true)
      await photos.check()
      await photos.uncheck()
      assert.equal(await page.locator('#start').isDisabled(),true)
      assert.equal(await page.locator('#visual').isDisabled(),true)
      await photos.check()
      assert.equal(await page.locator('#startLabel').innerText(),'Analisar 3 fotos')
      await checkLayout('selection')
      await page.uncheck('#visual')
      await page.click('#start')
      await page.locator('article .keeper').waitFor()
      assert.equal(await page.locator('#totals strong').first().textContent(),'3')
      assert.equal(await page.locator('#totals strong').nth(1).textContent(),'1')
      await page.click('#back')
      await page.locator('#batches button').first().click()
      assert.equal(await page.locator('#start').isDisabled(),true)
      assert.equal(await page.locator('#types input').count(),1)
      // A phone hands over a new temporary copy, dated now, on every selection.
      const photoFiles = ['IMG_1.jpeg','IMG_2.jpeg'].map(name => ({ name,mimeType:'image/jpeg',buffer:Buffer.from(name) }))
      const gallery = async (files, only = false) => {
        const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.click(only ? '#photosOnly' : '#photos')])
        assert.ok(chooser.isMultiple())
        assert.equal(await chooser.element().getAttribute('accept'),only ? 'image/*' : 'image/*,video/*')
        await chooser.setFiles(files)
      }
      await page.click('#clear')
      await page.click('#choices .primary')
      await page.locator('#welcome').waitFor()
      await gallery(photoFiles)
      // A pick from the other button is still from the same library.
      await gallery(photoFiles.slice(1),phone)
      await page.getByText('1 ficheiro parece já estar na seleção').waitFor()
      await checkLayout('question')
      await page.getByRole('button',{name:'É o mesmo'}).click()
      await page.getByText('1 ficheiro já estava na seleção').waitFor()
      assert.equal(await page.locator('#startLabel').innerText(),'Analisar 2 fotos')
      await page.click('#start')
      await page.getByText('Sem duplicados idênticos').waitFor()
      await page.click('[data-tab=all]')
      assert.match(await page.locator('.item').first().textContent(),/Fotos e vídeos 1.*Sem data/)
      if (phone) {
        await page.click('#back')
        const video = { name:'clip.mov',mimeType:'video/quicktime',buffer:Buffer.from('v') }
        // accept is a hint. If a picker returns a movie as well, exclude it.
        await gallery([{ ...photoFiles[0], name:'extra.jpeg' }, video],true)
        await page.getByText('Analisar 3 fotos').waitFor()
        assert.match(await page.locator('#notice').innerText(),/só entram fotos/)
        assert.equal(await page.getByRole('checkbox',{name:'Todos os vídeos'}).count(),0)
        await page.locator('#photosOnlyInput').dispatchEvent('change')
        await page.getByText('Não recebemos ficheiros da Fototeca').waitFor()
        assert.equal(await page.locator('#startLabel').innerText(),'Analisar 3 fotos')
        await gallery([video])
        await page.getByText('O iPhone pode converter vídeos').waitFor()
        assert.equal(await page.locator('#startLabel').innerText(),'Analisar 4 ficheiros')
        await checkLayout('photo picker and video notice')
      }
      assert.deepEqual(errors,[])
      assert.deepEqual(requests.slice(before).filter(x => x !== 'worker script check'),[])
      console.log('MA Media offline + all photos + nested folders + storage isolation OK at width',width)
    } catch (error) {
      console.error(width, requests.slice(-24), errors, (await page.locator('body').innerText()).slice(0,800))
      throw error
    } finally { await context.close() }
  }

  // Simulate the files delivered by iOS. Exercise a large selection and
  // several small ones, including a similar pair across different picks.
  {
    const context = await browser.newContext({...devices['iPhone 13'], locale:'pt-PT'})
    const page = await context.newPage()
    page.setDefaultTimeout(9000)
    await page.goto(base + '/ma-media/')
    await page.getByText('Pronto offline',{exact:true}).waitFor()
    await context.setOffline(true)
    const photos = await page.evaluate(async () => {
      const canvas = document.createElement('canvas')
      canvas.width=canvas.height=96
      const ctx=canvas.getContext('2d')
      return Array.from({length:32}, (_,i) => {
        ctx.fillStyle='rgb('+(39+i)+',51,53)'; ctx.fillRect(0,0,96,96)
        if (i===0 || i===31) {
          ctx.fillStyle='#273335'; ctx.fillRect(0,0,96,96)
          ctx.fillStyle=i===31 ? '#eed69a' : '#eed699'
          ctx.fillRect(0,0,68,96)
        }
        return canvas.toDataURL().split(',')[1]
      })
    })
    const add = async (start,end) => {
      const [picker]=await Promise.all([page.waitForEvent('filechooser'),page.click('#photosOnly')])
      await picker.setFiles(photos.slice(start,end).map((data,i)=>({
        name:'imagem-'+(i+start)+'.png',mimeType:'image/png',buffer:Buffer.from(data,'base64')
      })))
      await page.getByText('Analisar '+end+' fotos',{exact:true}).waitFor()
    }
    await add(0,32)
    await page.click('#clear')
    await page.click('#choices .primary')
    for (const [a,b] of [[0,10],[10,20],[20,22],[22,32]]) await add(a,b)
    assert.match(await page.locator('#pickCounts').textContent(),/Último grupo \(10\).*32 ficheiros/)
    await page.click('#pickScope')
    assert.equal(await page.locator('#startLabel').innerText(),'Analisar 10 fotos')
    await page.click('#pickScope')
    await page.click('#start')
    await page.locator('#results').waitFor()
    assert.equal(await page.locator('#totals strong').first().innerText(),'32')
    await page.click('[data-tab=similar]')
    const pair = page.locator('article',{hasText:'imagem-31.png'})
    assert.equal(await pair.locator('.danger').count(),2)
    await pair.locator('.show').first().click()
    await page.locator('#choices .danger').click()
    await page.getByRole('dialog',{name:'Apagar no iPhone'}).waitFor()
    assert.equal(await page.locator('.decision b').count(),2)
    await page.getByRole('button',{name:'Cancelar'}).click()
    await context.close()
    console.log('MA Media 32 photos, last pick, cross-batch comparison and deletion dialog OK')
  }

  // Selecting the same place twice must never look like a copy of itself.
  for (const width of [390, 1360]) {
    const context = await browser.newContext({ viewport:{width,height:840}, locale:'pt-PT' })
    // A device that can keep its screen on and share files.
    await context.addInitScript(() => {
      window.calls = []
      Object.defineProperty(navigator, 'wakeLock', { value:{ request:async () => {
        calls.push('on')
        return { release:async () => { calls.push('off') } }
      } } })
      navigator.canShare = data => data.files.length === 1
      navigator.share = async data => { calls.push(data.files[0].name, (await data.files[0].text()).split('\n')[0]) }
    })
    const page = await context.newPage()
    const errors = []
    page.setDefaultTimeout(9000)
    page.on('pageerror', e => errors.push(String(e)))
    await page.goto(base + '/ma-media/')
    const choose = path => page.setInputFiles('#folderInput', join(places, path))
    const label = () => page.locator('#startLabel').innerText()
    const fits = async () => assert.ok(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth) <= 1)
    await choose('Fotos')
    assert.equal(await page.locator('#dialog').isVisible(),false)
    await choose('Fotos/2024')
    await page.getByText('“2024” parece já estar na seleção, em “Fotos/2024”').waitFor()
    await fits()
    await page.keyboard.press('Escape')
    await page.getByText('Nada foi acrescentado').waitFor()
    assert.equal(await label(),'Analisar 3 ficheiros')
    await choose('Fotos/2024')
    await page.getByRole('button',{name:'É a mesma pasta'}).click()
    await page.getByText('2 ficheiros já estavam na seleção').waitFor()
    assert.equal(await label(),'Analisar 3 ficheiros')
    await page.click('#start')
    await page.getByText('Sem duplicados idênticos').waitFor()
    await page.waitForFunction(() => calls.join() === 'on,off')
    await page.click('#back')
    // A question also covers files that were left out with a filter.
    await page.getByRole('checkbox',{name:'Todos os vídeos'}).uncheck()
    await choose('Disco/Fotos')
    await page.getByRole('button',{name:'É outra pasta'}).click()
    await page.getByRole('checkbox',{name:'Todos os vídeos'}).check()
    assert.equal(await label(),'Analisar 6 ficheiros')
    assert.deepEqual(await page.locator('.batch .info').evaluateAll(x => x.map(n => n.firstChild.textContent)),['Fotos','Fotos (2)'])
    await page.click('#start')
    await page.locator('article').nth(2).waitFor()
    assert.match(await page.locator('article').first().textContent(),/Fotos \(2\)/)
    console.log('MA Media repeated selection OK at width',width)

    // The review list survives more files, a closed application and a cleared session.
    const left = () => page.locator('#marked').textContent()
    assert.equal(await page.locator('#review').isVisible(),false)
    // Another copy to keep, chosen before marking them all.
    const [first] = await page.locator('article').all()
    const other = await first.locator('.item:not(:has(.keeper)) small').first().textContent()
    await first.getByText('Escolher').click()
    await page.getByText('Marcar todas as cópias').click()
    assert.equal(await first.locator('.item:has(.keeper) small').first().textContent(),other)
    await page.click('#reviewButton')
    await page.check('#remember')
    await page.click('#close')
    const listed = await page.evaluate(() => JSON.parse(localStorage['ma-media-lista']))
    assert.ok(listed.every(x => x.copies.length === 1 && x.copies[0].id !== x.keep.id))
    assert.ok(listed.some(x => x.keep.place === other))
    assert.equal(await left(),'3 ficheiros para rever')
    await page.click('#back')
    await page.setInputFiles('#fileInput', { name:'serra-3.mp4',mimeType:'video/mp4',buffer:Buffer.from('serra') })
    await page.click('#start')
    await page.locator('article').nth(2).waitFor()
    assert.equal(await page.locator('.item .check input:checked').count(),3)
    await page.click('#reviewButton')
    await page.locator('.task input').first().check()
    assert.equal(await page.locator('#dialogTitle').textContent(),'Rever 2 ficheiros')
    await page.evaluate(() => { calls.length = 0 })
    await page.getByRole('button',{name:'Partilhar'}).click()
    await page.waitForFunction(() => calls.join() === 'MA-Media-revisao.txt,MA Media · Lista de revisão')
    const [saved] = await Promise.all([page.waitForEvent('download'), page.getByText('Guardar lista (.txt)').click()])
    assert.equal(saved.suggestedFilename(),'MA-Media-revisao.txt')
    const text = readFileSync(await saved.path(),'utf8')
    assert.equal(text.match(/^Manter · /gm).length,3)
    assert.equal(text.match(/^(Rever|Tratado) · /gm).length,3)
    await page.reload()
    assert.equal(await left(),'2 ficheiros para rever')
    assert.equal(await page.locator('#start').isVisible(),false)
    await page.click('#reviewButton')
    assert.deepEqual(await page.locator('.task input').evaluateAll(x => x.map(n => n.checked)),[true,false,false])
    await fits()
    await page.getByRole('button',{name:'Apagar lista'}).click()
    await page.getByRole('button',{name:'Cancelar'}).click()
    assert.equal(await left(),'2 ficheiros para rever')
    await choose('Fotos')
    await page.click('#clear')
    await page.getByRole('button',{name:'Limpar e manter a lista'}).click()
    await page.locator('#start').waitFor({state:'hidden'})
    assert.equal(await left(),'2 ficheiros para rever')
    await page.click('#reviewButton')
    await page.getByRole('button',{name:'Apagar lista'}).click()
    await page.locator('#choices .primary').click()
    await page.locator('#review').waitFor({state:'hidden'})
    assert.equal(await page.evaluate(() => localStorage.length),0)

    // Photos against one disk, then against another: both stay on the list.
    await choose('Fotos')
    await choose('Disco/Fotos')
    await page.getByRole('button',{name:'É outra pasta'}).click()
    await page.click('#start')
    await page.getByText('Marcar todas as cópias').click()
    await page.click('#back')
    await page.getByRole('button',{name:'Retirar Fotos (2) da seleção'}).click()
    await choose('Outro disco')
    await page.getByRole('button',{name:'É outra pasta'}).click()
    await page.click('#start')
    await page.locator('article').nth(2).waitFor()
    assert.equal(await left(),'3 ficheiros para rever')
    assert.equal(await page.locator('.item .check input:checked').count(),0)
    assert.deepEqual(await page.locator('.item:has(.keeper) small:first-of-type').evaluateAll(x => [...new Set(x.map(n => n.textContent.split('/')[0]))]),['Fotos'])
    await page.getByText('Marcar todas as cópias').click()
    assert.equal(await left(),'6 ficheiros para rever')
    await page.click('#reset')
    await page.getByRole('button',{name:'Apagar também a lista'}).click()
    await page.locator('#review').waitFor({state:'hidden'})

    // A copy that belongs to a pair is never marked in bulk.
    await choose('iPhone')
    await page.click('#start')
    await page.locator('article').waitFor()
    assert.match(await page.locator('.item',{hasText:'iPhone/Live'}).textContent(),/Faz par com IMG_1.MOV/)
    await page.getByText('Marcar todas as cópias').click()
    await page.getByText('1 ficheiro ficou por marcar').waitFor()
    assert.match(await page.locator('.item',{has:page.locator('.keeper')}).textContent(),/Faz par com/)
    assert.match(await page.locator('.item',{has:page.locator('input:checked')}).textContent(),/copia.heic/)
    await fits()
    assert.deepEqual(errors,[])
    await context.close()
    console.log('MA Media saved list and pairs OK at width',width)
  }

  // An old review must never overrule an explicit new keeper after reopening.
  {
    const context = await browser.newContext({ viewport:{width:390,height:844}, locale:'pt-PT' })
    const page = await context.newPage()
    page.setDefaultTimeout(9000)
    await page.goto(base + '/ma-media/')
    await page.getByText('Pronto offline', {exact:true}).waitFor()
    await context.setOffline(true)
    const scan = async () => {
      await page.setInputFiles('#fileInput', ['first','second'].map(name => ({
        name:name+'.mp4',mimeType:'video/mp4',buffer:Buffer.from('content')
      })))
      await page.click('#start')
      await page.locator('article .keeper').waitFor()
    }
    await scan()
    await page.getByText('Marcar todas as cópias').click()
    await page.click('#reviewButton')
    await page.check('#remember')
    await page.reload()
    await scan()
    await page.getByText('Escolher',{exact:true}).click()
    assert.equal(await page.locator('#review').isVisible(),false)
    assert.equal(await page.evaluate(() => localStorage.getItem('ma-media-lista')),null)
    await page.getByText('Marcar todas as cópias').click()
    await page.click('#reviewButton')
    await page.check('.task input')
    await page.click('#close')
    await page.getByText('Escolher',{exact:true}).click()
    await page.getByText('Ainda tens este ficheiro?').waitFor()
    await page.getByText('Confirmei que existe').click()
    await page.locator('#review').waitFor({state:'hidden'})
    assert.equal(await page.locator('article input:checked').count(),0)
    await context.close()
    console.log('MA Media re-open + explicit decisions + treated copies OK')
  }

  // Real folders and files dropped on the window, as from the Finder.
  {
    const context = await browser.newContext({ locale:'pt-PT' })
    const page = await context.newPage()
    const errors = []
    page.setDefaultTimeout(9000)
    page.on('pageerror', e => errors.push(String(e)))
    await page.goto(base + '/ma-media/')
    const input = await context.newCDPSession(page)
    const active = () => page.waitForFunction(() => document.querySelector('#selection').className === 'dragging')
    const drag = async (type, ...paths) => input.send('Input.dispatchDragEvent', { type, x:300, y:300,
      data:{ items:[], files:paths.map(path => join(places, path)), dragOperationsMask:1 } })
    const drop = async (...paths) => {
      await drag('dragEnter', ...paths)
      await drag('dragOver', ...paths)
      if (await page.locator('#selection').isVisible()) await active()
      await drag('drop', ...paths)
    }
    const label = () => page.locator('#startLabel').innerText()
    await drag('dragEnter','Fotos')
    await active()
    await page.waitForFunction(() => !document.querySelector('#selection').className)
    await drop('Fotos','iPhone/Soltas/copia.heic')
    await page.getByText('Analisar 4 ficheiros').waitFor()
    assert.deepEqual(await page.locator('.batch .info').evaluateAll(x => x.map(n => n.firstChild.textContent)),['Ficheiros arrastados 1','Fotos'])
    assert.equal(await page.locator('#notice').isVisible(),false)
    // The same folder and one inside it: a question for each, before anything is added.
    await drop('Fotos','Fotos/2024')
    await page.getByRole('button',{name:'É a mesma pasta'}).click()
    await page.getByText('“2024” parece já estar na seleção').waitFor()
    await page.getByRole('button',{name:'É a mesma pasta'}).click()
    await page.getByText('5 ficheiros já estavam na seleção').waitFor()
    // The library of the Photos application is never opened. Hidden files get no message.
    await drop('Imagens')
    await page.getByText('A fototeca da app Fotografias ficou de fora').waitFor()
    assert.doesNotMatch(await page.locator('#notice').innerText(),/fora da seleção/)
    assert.equal(await label(),'Analisar 5 ficheiros')
    await drop('Vazia')
    await page.getByText('A pasta não tem ficheiros').waitFor()
    // During results nothing is added, and the page never opens the file itself.
    await page.click('#start')
    await page.locator('#results').waitFor()
    await drop('iPhone')
    assert.equal(await page.locator('#results').isVisible(),true)
    assert.match(page.url(),/ma-media\/$/)
    await page.click('#back')
    assert.equal(await label(),'Analisar 5 ficheiros')
    assert.deepEqual(errors,[])
    await context.close()
    console.log('MA Media drag and drop OK')
  }

  // Real file and directory handles in an isolated browser sandbox. No user files.
  {
    const context = await browser.newContext({locale:'pt-PT'})
    const page = await context.newPage()
    page.setDefaultTimeout(7000)
    await page.goto(base + '/ma-media/')
    await page.getByText('Pronto offline', {exact:true}).waitFor()
    await page.evaluate(async () => {
      const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle('Ensaio',{create:true})
      window.showDirectoryPicker = async () => dir
      const canvas = document.createElement('canvas')
      canvas.width = canvas.height = 120
      const ctx = canvas.getContext('2d')
      for (const [name,colour] of [['A.png','#eed699'],['B.png','#eed699'],['C.png','#eed69a']]) {
        ctx.fillStyle='#274432'; ctx.fillRect(0,0,120,120)
        ctx.fillStyle=colour; ctx.fillRect(0,0,80,120)
        const writer = await (await dir.getFileHandle(name,{create:true})).createWritable()
        await writer.write(await new Promise(resolve=>canvas.toBlob(resolve)))
        await writer.close()
      }
    })
    const names = () => page.evaluate(async () => {
      const dir = await window.showDirectoryPicker(), files=[]
      for await(const name of dir.keys()) files.push(name)
      return files.sort()
    })
    await page.click('#manage')
    await page.click('#start')
    await page.locator('article .keeper').waitFor()
    const kept = await page.locator('.item:has(.keeper) strong').innerText()
    await page.locator('article .danger').click()
    await page.getByRole('button',{name:'Cancelar'}).click()
    assert.equal((await names()).length,3)
    for (const similar of [true,false]) {
      if (similar) {
        await page.click('[data-tab=similar]')
        await page.locator('.item',{hasText:'C.png'}).locator('.danger').click()
        await page.getByText('São fotos diferentes.',{exact:false}).waitFor()
      } else await page.locator('article .danger').click()
      await page.getByRole('button',{name:'Apagar este ficheiro'}).click()
      await page.getByText('Ficheiro apagado',{exact:true}).waitFor()
      await page.getByRole('button',{name:'Continuar'}).click()
      assert.deepEqual(await names(),similar ? ['A.png','B.png'] : [kept])
    }
    assert.equal(await page.locator('#start').isDisabled(),true)
    await context.close()
    console.log('MA Media explicit removal of similar and exact photos in an isolated directory OK')
  }

  // All marked copies go with one confirmation. Whatever changed stays.
  {
    const context = await browser.newContext({locale:'pt-PT'})
    const page = await context.newPage(), errors = []
    page.setDefaultTimeout(9000)
    page.on('pageerror',e=>errors.push(e.message))
    await page.goto(base + '/ma-media/')
    await page.getByText('Pronto offline', {exact:true}).waitFor()
    await page.evaluate(async () => {
      const root = await (await navigator.storage.getDirectory()).getDirectoryHandle('Lote',{create:true})
      window.showDirectoryPicker = async () => root
      window.write = async (path, text) => {
        const parts = path.split('/'), name = parts.pop()
        let dir = root
        for (const part of parts) dir = await dir.getDirectoryHandle(part,{create:true})
        const writer = await (await dir.getFileHandle(name,{create:true})).createWritable()
        await writer.write(text)
        await writer.close()
      }
      window.tree = async (dir = root, path = '') => {
        const out = []
        for await (const entry of dir.values()) {
          if (entry.kind === 'directory') out.push(...await tree(entry,path + entry.name + '/'))
          else out.push(path + entry.name)
        }
        return out.sort()
      }
      for (let i = 0; i < 6; i++) for (const place of ['', 'Disco/', 'Disco/Antigas/']) await write(place + 'foto-' + i + '.jpg','conteúdo ' + i)
      await write('unica.jpg','só há uma')
      // A Live Photo and its copy are never split by a batch.
      for (const place of ['', 'Disco/']) for (const name of ['IMG_1.HEIC','IMG_1.MOV']) await write(place + name,'par ' + name)
    })
    const label = '#deleteMarked'
    await page.uncheck('#visual')
    await page.click('#manage')
    await page.click('#start')
    await page.locator('article .keeper').first().waitFor()
    assert.equal(await page.locator(label).isVisible(),false)
    await page.getByText('Marcar todas as cópias').click()
    assert.equal(await page.locator(label).innerText(),'Apagar 12 cópias…')
    // The count follows each box.
    await page.locator('.item .check input:checked').first().uncheck()
    assert.equal(await page.locator(label).innerText(),'Apagar 11 cópias…')
    await page.click(label)
    assert.match(await page.locator('#detail').innerText(),/não passa pelo Lixo/)
    assert.match(await page.locator('#detail').innerText(),/2 ficheiros marcados ficam na lista/)
    await page.getByRole('button',{name:'Cancelar'}).click()
    assert.equal((await page.evaluate(() => tree())).length,23)
    // One copy and one file to keep change after the comparison.
    const kept = await page.evaluate(() => [...document.querySelectorAll('.item:has(.keeper)')].map(x => x.textContent))
    await page.evaluate(async () => { await write('Disco/foto-5.jpg','editada'); await write('Disco/Antigas/foto-5.jpg','editada') })
    await page.click(label)
    await page.getByRole('button',{name:'Apagar 11 cópias'}).last().click()
    await page.getByText('por apagar.',{exact:false}).waitFor()
    assert.match(await page.locator('#detail').innerText(),/1 cópia ficou por apagar/)
    const left = await page.evaluate(() => tree())
    for (let i = 0; i < 6; i++) assert.ok(left.some(path => path.endsWith('foto-' + i + '.jpg')),'foto-' + i)
    assert.ok(left.includes('foto-5.jpg') && left.includes('Disco/foto-5.jpg') && left.includes('Disco/Antigas/foto-5.jpg'))
    assert.ok(left.includes('unica.jpg') && left.filter(path => /IMG_1/.test(path)).length === 4)
    assert.ok(left.length < 23 && kept.length)
    await page.getByRole('button',{name:'Continuar'}).click()
    await page.locator('#results').waitFor()
    assert.deepEqual(errors,[])
    await context.close()
    console.log('MA Media batch removal with one confirmation OK')
  }

  // Safari on macOS has no writable directory handles. The Mac launcher
  // comes before selection and can only ask for a folder. Web review never downloads a plan.
  {
    const context=await browser.newContext({locale:'pt-PT',userAgent:'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/18.4 Safari/605.1.15'})
    await context.addInitScript(()=>{Object.defineProperty(window,'showDirectoryPicker',{value:undefined})})
    const page=await context.newPage(), errors=[]
    page.setDefaultTimeout(9000)
    page.on('pageerror',e=>errors.push(e.message))
    const downloads=[]
    page.on('download',d=>downloads.push(d))
    await page.goto(base+'/ma-media/')
    await page.locator('#macStart').waitFor()
    assert.equal(await page.locator('#selection').isVisible(),false)
    assert.equal(await page.locator('#review').isVisible(),false)
    assert.equal(await page.locator('#openMac').getAttribute('href'),'macode-media://pastas')
    // Do not launch external programs during browser tests.
    await page.locator('#openMac').evaluate(a=>a.addEventListener('click',e=>e.preventDefault()))
    await page.click('#openMac')
    await page.locator('#macFallback').waitFor()
    await page.click('#readOnly')
    await page.locator('#macNote').waitFor()
    await page.click('#macBack')
    await page.click('#readOnly')
    assert.equal(await page.locator('#macStart').isVisible(),false)
    assert.equal(await page.locator('#toMac').count(),0)
    await page.evaluate(async()=>{
      const canvas=document.createElement('canvas'), ctx=canvas.getContext('2d')
      canvas.width=canvas.height=100
      const data=new DataTransfer()
      for(const i of [6,7,8]) {
        ctx.fillStyle='#274432';ctx.fillRect(0,0,100,100)
        ctx.fillStyle=i===8?'#eed69a':'#eed699';ctx.fillRect(0,0,70,100)
        const blob=await new Promise(resolve=>canvas.toBlob(resolve))
        const file=new File([blob],'reo-home.PNG',{type:'image/png',lastModified:i*1000})
        Object.defineProperty(file,'webkitRelativePath',{value:'Downloads/Ma-Code-main-'+i+'/public/projetos/'+file.name})
        data.items.add(file)
      }
      const input=document.getElementById('folderInput')
      input.files=data.files
      input.dispatchEvent(new Event('change'))
    })
    await page.click('#start')
    await page.getByText('Marcar todas para rever').click()
    assert.equal(await page.locator('#marked').innerText(),'1 ficheiro para rever')
    await page.click('[data-tab=similar]')
    const choose=page.locator('.similar .item',{hasText:'Ma-Code-main-8/'}).locator('.danger')
    await choose.click()
    assert.equal(await page.locator('#marked').innerText(),'2 ficheiros para rever')
    await page.click('#reviewButton')
    assert.equal(await page.locator('#dialogTitle').innerText(),'Rever 2 ficheiros')
    assert.match(await page.locator('#detail').innerText(),/Ma-Code-main-8/)
    await page.click('#close')
    assert.deepEqual(downloads,[])
    assert.equal(await page.locator('#exportMac').isVisible(),false)
    // A legacy plan can only be exported explicitly, separately from the review.
    await page.click('#macExport summary')
    await page.click('#exportMac')
    await page.getByRole('button',{name:'Cancelar'}).click()
    assert.deepEqual(downloads,[])
    await page.click('#exportMac')
    const [download]=await Promise.all([page.waitForEvent('download'),page.getByText('Guardar .mamedia').click()])
    assert.equal(download.suggestedFilename(),'MA-Media.mamedia')
    const doc=JSON.parse(readFileSync(await download.path(),'utf8'))
    assert.equal(doc.format,'ma-media-1')
    assert.deepEqual(doc.pairs.map(p=>p.kind),['exact','similar'])
    const [same,close]=doc.pairs
    assert.equal(same.a.path,'Downloads/Ma-Code-main-7/public/projetos/reo-home.PNG')
    assert.equal(same.b.path,'Downloads/Ma-Code-main-6/public/projetos/reo-home.PNG')
    assert.equal(same.a.hash,same.b.hash)
    assert.equal(close.a.hash,same.a.hash)
    assert.notEqual(close.b.hash,close.a.hash)
    assert.deepEqual(Object.keys(close.b).sort(),['hash','path','size'])
    assert.equal(downloads.length,1)
    await page.click('#reset')
    await page.getByRole('button',{name:'Apagar também a lista'}).click()
    await page.locator('#macStart').waitFor()
    assert.equal(await page.locator('#selection').isVisible(),false)
    assert.deepEqual(errors,[])
    await context.close()
    console.log('MA Media macOS launcher, read-only review without downloads and separate optional export OK')
  }

  // Someone who already opened the application gets the next version.
  {
    const context = await browser.newContext({ locale:'pt-PT' })
    const page = await context.newPage()
    page.setDefaultTimeout(9000)
    await page.goto(base + '/ma-media/')
    await page.getByText('Pronto offline', {exact:true}).waitFor()
    assert.equal(await page.locator('#update').isVisible(),false)
    release = 'nova'
    await page.goto(base + '/ma-media/')
    await page.locator('#updateButton').waitFor()
    assert.doesNotMatch(await page.title(),/nova/)
    await page.setInputFiles('#fileInput', { name:'a.mp4',mimeType:'video/mp4',buffer:Buffer.from('sample') })
    await page.click('#updateButton')
    await page.click('#choices .primary')
    await page.waitForFunction(() => document.title.endsWith('nova'))
    assert.equal(await page.locator('#update').isVisible(),false)
    await context.close()
    release = ''
    console.log('MA Media update notice OK')
  }
} finally {
  await browser?.close()
  server.close()
  for (const path of [folder,places]) rmSync(path,{recursive:true,force:true})
}
