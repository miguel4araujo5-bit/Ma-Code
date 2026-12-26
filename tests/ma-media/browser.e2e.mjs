// Run with Playwright and Chromium installed. Uses a temporary origin, real
// service workers and synthetic data only. No calls to production or to an API.
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { readFileSync } from 'node:fs'
import { extname } from 'node:path'
import { chromium, devices } from 'playwright'

const read = path => readFileSync(new URL('../../public' + path, import.meta.url))
const headers = read('/_headers').toString().split('/ma-media/*')[1].split('/ma-media-sw.js')[0]
const csp = headers.match(/Content-Security-Policy: (.*)/)[1]
const swCsp = read('/_headers').toString().split('/ma-media-sw.js')[1].match(/Content-Security-Policy: (.*)/)[1]
const types = { '.html':'text/html', '.css':'text/css', '.js':'text/javascript', '.webmanifest':'application/manifest+json',
  '.svg':'image/svg+xml', '.png':'image/png' }
const requests = []
const server = createServer((req, res) => {
  requests.push(req.method + ' ' + req.url)
  if (req.url === '/ma-media') { res.writeHead(307,{location:'/ma-media/'}); res.end(); return }
  const path = req.url === '/ma-media/' ? '/ma-media/index.html' : req.url
  if (req.method !== 'GET' || !/^\/ma-media(\/[-a-z0-9]+\.[a-z]+|-sw\.js)$/.test(path)) {
    res.writeHead(404); res.end(); return
  }
  try {
    const body = read(path)
    res.writeHead(200, { 'Content-Type': types[extname(path)], 'Cache-Control':'no-cache, no-transform',
      'Content-Security-Policy': path.endsWith('-sw.js') ? swCsp : csp })
    res.end(body)
  } catch { res.writeHead(404); res.end() }
})
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
const base = 'http://127.0.0.1:' + server.address().port
let browser
try {
  browser = await chromium.launch()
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
      assert.equal(await page.locator('#folders').isVisible(), !phone)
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
      await page.getByText('Marcar todas as cópias').click()
      await page.locator('article button.outline').click()
      assert.equal(await page.locator('.item .check input:checked').count(),1)
      await page.click('#reviewButton')
      assert.match(await page.locator('pre').textContent(),/Manter .*teste-0.png/)
      await page.click('#close')
      await page.click('[data-tab=similar]')
      assert.equal(await page.locator('article').count(),1)
      assert.equal(await page.locator('article input').count(),0)
      await page.locator('article .show').first().click()
      await page.waitForFunction(() => document.querySelector('.preview')?.naturalWidth > 0)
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
      assert.equal(await page.evaluate(async () => (await (await caches.open('ma-professor-test')).match('/professor-check')).text()),'intact')
      await page.locator('#fileInput').setInputFiles(['a','b'].map(name => ({ name:name+'.mp4',mimeType:'video/mp4',buffer:Buffer.from('sample') })))
      await page.click('#start')
      await page.locator('article .keeper').waitFor()
      await page.click('#reset')
      await page.click('#choices .primary')
      assert.equal(await page.locator('#start').isVisible(),false)
      assert.deepEqual(errors,[])
      assert.deepEqual(requests.slice(before),[])
      console.log('MA Media offline + storage isolation OK at width',width)
    } catch (error) {
      console.error(width, requests.slice(-24), errors, (await page.locator('body').innerText()).slice(0,800))
      throw error
    } finally { await context.close() }
  }
} finally {
  await browser?.close()
  server.close()
}
