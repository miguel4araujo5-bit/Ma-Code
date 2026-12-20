import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'

import { chromium } from 'playwright'
import { createCloudBackupWorkerHarness } from './cloud-backup-worker-harness.mjs'

import initOpaque, {
  createServerRegistrationResponse,
  createServerSetup,
  finishServerLogin,
  startServerLogin
} from '../../worker/vendor/ma-professor-opaque/opaque.js'

const HOST = '127.0.0.1'
const PORT = 4173
const BASE_URL = `http://${HOST}:${PORT}`
const EMAIL = 'e2e.professor@example.test'
const TOKEN = 'e2e-browser-session-token'
const ACTIVATION_PASSWORD = 'MP-E2E-ACTIVATE'
const PERSONAL_PASSWORD = 'E2E-personal-password-12B!'
const SUMMARY = 'Sumário E2E persistido após reload.'
const FIXED_NOW = '2026-09-21T09:30:00+01:00'

const root = join(
  dirname(fileURLToPath(import.meta.url)),
  '..',
  '..'
)

await initOpaque({
  module_or_path:
    await readFile(
      join(
        root,
        'worker',
        'vendor',
        'ma-professor-opaque',
        'opaque_bg.wasm'
      )
    )
})

const opaqueServerSetup =
  createServerSetup()

const cloudWorker = await createCloudBackupWorkerHarness(EMAIL, TOKEN)

const license = {
  email: EMAIL,
  plan: 'beta_30_days',
  status: 'active',
  validFrom: '2026-01-01T00:00:00.000Z',
  validUntil: '2099-12-31T23:59:59.999Z',
  daysRemaining: 9999,
  renewalRequestedAt: null
}

function startVite() {
  const child = spawn(
    process.execPath,
    [
      join(root, 'node_modules', 'vite', 'bin', 'vite.js'),
      '--host', HOST,
      '--port', String(PORT),
      '--strictPort'
    ],
    {
      cwd: root,
      env: { ...process.env, BROWSER: 'none' },
      stdio: ['ignore', 'pipe', 'pipe']
    }
  )

  let output = ''
  const capture = chunk => {
    output += chunk.toString()
    if (output.length > 20_000) output = output.slice(-20_000)
  }
  child.stdout.on('data', capture)
  child.stderr.on('data', capture)

  return { child, logs: () => output }
}

async function waitForVite(server) {
  for (let attempt = 0; attempt < 80; attempt += 1) {
    if (server.child.exitCode !== null) {
      throw new Error(`Vite terminou antes de iniciar.\n${server.logs()}`)
    }

    try {
      const response = await fetch(`${BASE_URL}/`)
      if (response.ok) return
    } catch {
      // Ainda a iniciar.
    }

    await delay(250)
  }

  throw new Error(`Vite não ficou disponível.\n${server.logs()}`)
}

async function stopVite(child) {
  if (child.exitCode !== null) return
  child.kill('SIGTERM')
  await Promise.race([
    new Promise(resolve => child.once('exit', resolve)),
    delay(1500)
  ])
  if (child.exitCode === null) child.kill('SIGKILL')
}

function fulfilJson(route, body, status = 200) {
  return route.fulfill({
    status,
    contentType: 'application/json; charset=utf-8',
    body: JSON.stringify(body)
  })
}

async function installOfflineApi(page) {
  const requests = []
  let activated = false
  let activeToken = TOKEN
  let opaqueLoginSequence = 0
  let registrationRecord = null
  let pendingEnrollment = null
  let pendingLogin = null

  await page.route('**/api/ma-professor/**', async route => {
    const request = route.request()
    const path = new URL(request.url()).pathname

    let body = {}

    if (
      request.method() === 'POST' &&
      request.postData()
    ) {
      try {
        body = request.postDataJSON()
      } catch {
        body = {}
      }
    }

    const bodyKeys =
      body &&
      typeof body === 'object' &&
      !Array.isArray(body)
        ? Object.keys(body)
        : []

    requests.push({
      method:
        request.method(),
      path,
      bodyKeys,
      plan: body.plan,
      requestedPlan: body.requestedPlan
    })

    for (
      const forbiddenKey of [
        'password',
        'accountPassword',
        'personalPassword'
      ]
    ) {
      assert.equal(
        bodyKeys.includes(
          forbiddenKey
        ),
        false,
        `O browser não pode enviar ${forbiddenKey} para ${path}.`
      )
    }

    if (
      path ===
        '/api/ma-professor/access/request' ||
      path === '/api/ma-professor/access/status'
    ) {
      if (path.endsWith('/request')) assert.equal(body.email, EMAIL)
      else assert.equal(body.token, activeToken)

      return fulfilJson(route, {
        success: true,
        request: {
          email:
            EMAIL,
          status:
            'pending',
          requestedAt:
            '2026-09-01T00:00:00.000Z',
          approvedAt:
            null,
          rejectedAt:
            null,
          activatedAt:
            null
        },
        canActivate:
          false,
        message: path.endsWith('/status')
          ? 'O seu pedido está em análise. Quando for aprovado, receberá por email as instruções para ativar o acesso às ferramentas.'
          : 'Pedido recebido.'
      })
    }

    if (
      path ===
        '/api/ma-professor/access/opaque/enroll/start'
    ) {
      assert.equal(
        body.email,
        EMAIL
      )
      if (body.accountRequest) {
        assert.equal(body.activationPassword, undefined)
        assert.equal(body.termsVersion, '2026-09-22')
      } else {
        assert.equal(body.activationPassword, ACTIVATION_PASSWORD)
        if (registrationRecord) return fulfilJson(route, { success: false, message: 'Já registada.' }, 409)
      }
      assert.equal(
        typeof body.registrationRequest,
        'string'
      )

      const started =
        createServerRegistrationResponse({
          serverSetup:
            opaqueServerSetup,
          userIdentifier:
            EMAIL,
          registrationRequest:
            body.registrationRequest
        })

      pendingEnrollment = {
        id:
          'e2e-enrollment',
        email:
          body.email,
        deviceId:
          body.deviceId
      }

      return fulfilJson(route, {
        success:
          true,
        enrollmentId:
          pendingEnrollment.id,
        registrationResponse:
          started.registrationResponse,
        expiresAt:
          '2099-12-31T23:59:59.999Z'
      })
    }

    if (
      path ===
        '/api/ma-professor/access/opaque/enroll/finish'
    ) {
      assert.ok(
        pendingEnrollment,
        'O finish de enrollment exige um start válido.'
      )
      assert.equal(
        body.enrollmentId,
        pendingEnrollment.id
      )
      assert.equal(
        body.email,
        pendingEnrollment.email
      )
      assert.equal(
        body.deviceId,
        pendingEnrollment.deviceId
      )
      assert.equal(
        typeof body.registrationRecord,
        'string'
      )

      registrationRecord =
        body.registrationRecord
      pendingEnrollment =
        null

      return fulfilJson(route, {
        success:
          true,
        message:
          'Registo OPAQUE concluído.'
      })
    }

    if (
      path ===
        '/api/ma-professor/access/activate'
    ) {
      assert.ok(
        registrationRecord,
        'A ativação só pode acontecer depois do enrollment OPAQUE. Sequência observada: ' +
          requests
            .map(item => item.path)
            .join(' -> ')
      )
      assert.equal(
        body.email,
        EMAIL
      )
      assert.equal(
        body.activationPassword,
        ACTIVATION_PASSWORD
      )

      activated = true
      if (body.activationOnly !== true) {
        activeToken = TOKEN
        cloudWorker.setToken(activeToken)
      }

      return fulfilJson(route, {
        success:
          true,
        ...(body.activationOnly === true ? {} : { token: activeToken }),
        email:
          EMAIL,
        license
      })
    }

    if (
      path ===
        '/api/ma-professor/access/opaque/login/start'
    ) {
      assert.ok(
        registrationRecord,
        'O login OPAQUE exige um registration record.'
      )
      assert.equal(
        body.email,
        EMAIL
      )
      assert.equal(
        typeof body.startLoginRequest,
        'string'
      )

      const started =
        startServerLogin({
          serverSetup:
            opaqueServerSetup,
          userIdentifier:
            EMAIL,
          registrationRecord,
          startLoginRequest:
            body.startLoginRequest
        })

      pendingLogin = {
        id:
          'e2e-login',
        email:
          body.email,
        deviceId:
          body.deviceId,
        serverLoginState:
          started.serverLoginState
      }

      return fulfilJson(route, {
        success:
          true,
        loginId:
          pendingLogin.id,
        loginResponse:
          started.loginResponse,
        expiresAt:
          '2099-12-31T23:59:59.999Z'
      })
    }

    if (
      path ===
        '/api/ma-professor/access/opaque/login/finish'
    ) {
      assert.ok(
        pendingLogin,
        'O finish de login exige um start válido.'
      )
      assert.equal(
        body.loginId,
        pendingLogin.id
      )
      assert.equal(
        body.email,
        pendingLogin.email
      )
      assert.equal(
        body.deviceId,
        pendingLogin.deviceId
      )

      finishServerLogin({
        serverLoginState:
          pendingLogin.serverLoginState,
        finishLoginRequest:
          body.finishLoginRequest
      })

      pendingLogin =
        null

      opaqueLoginSequence += 1
      activeToken =
        `${TOKEN}-opaque-${opaqueLoginSequence}`
      cloudWorker.setToken(
        activeToken
      )

      return fulfilJson(route, {
        success:
          true,
        token:
          activeToken,
        email:
          EMAIL,
        license: activated ? license : null
      })
    }

    if (
      path ===
        '/api/ma-professor/access/account/verify'
    ) {
      if (
        body.token !== activeToken
      ) {
        return fulfilJson(
          route,
          {
            success: false,
            message:
              'A sessão da conta já não é válida.'
          },
          401
        )
      }

      return fulfilJson(route, {
        success: true,
        email: EMAIL,
        license: activated ? license : null
      })
    }

    if (path === '/api/ma-professor/access/renew') {
      assert.equal(body.token, activeToken)
      return fulfilJson(route, { success: true, license, message: 'Pedido de renovação registado.' })
    }

    if (path.startsWith('/api/ma-professor/cloud-backup/')) {
      const response = await cloudWorker.handle(new Request(`https://ma-code.pt${path}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'https://ma-code.pt' }, body: JSON.stringify(body)
      }))
      return route.fulfill({ status: response.status, contentType: 'application/json', body: await response.text() })
    }

    if (path === '/api/ma-professor/sync/status') {
      return fulfilJson(route, {
        success: true,
        databaseReady: true,
        profileExists: false,
        serverRevision: 0,
        cryptoVersion: null,
        updatedAt: null
      })
    }

    if (
      path === '/api/ma-professor/access/operational-state' ||
      path === '/api/ma-professor/access/logout'
    ) {
      return fulfilJson(route, { success: true })
    }

    return fulfilJson(route, {
      success: true,
      request: {
        email: EMAIL,
        status: 'approved',
        requestedAt: '2026-09-01T00:00:00.000Z',
        approvedAt: '2026-09-01T00:00:00.000Z',
        rejectedAt: null,
        activatedAt: '2026-09-01T00:00:00.000Z'
      },
      canActivate: true,
      message: 'Resposta E2E local.'
    })
  })

  return requests
}

async function waitHeading(page, name) {
  await page.getByRole('heading', { name, exact: true }).waitFor({
    state: 'visible'
  })
}

async function waitText(page, text) {
  await page.getByText(text, { exact: true }).last().waitFor({
    state: 'visible'
  })
}

async function selectSchool(page) {
  await waitHeading(page, 'Em que escola leciona?')
  await page.getByRole('button', { name: /S\. Bento — Vizela/ }).click()
  await page.getByRole('heading', { name: /Vamos preparar o essencial/ }).waitFor({
    state: 'visible'
  })
}

async function configureMinimumSetup(page) {
  await page.getByRole('button', {
    name: 'Configuração avançada / editar manualmente',
    exact: true
  }).click()

  await waitHeading(page, 'Que turmas leciona?')
  await page.getByRole('button', { name: '11.º', exact: true }).click()
  await page.getByRole('button', { name: 'E', exact: true }).click()
  await page.getByRole('button', { name: 'Adicionar turma', exact: true }).click()
  await waitText(page, 'Turma adicionada.')
  await page.getByRole('button', {
    name: 'Continuar para as disciplinas',
    exact: true
  }).click()

  await waitHeading(page, 'Que disciplinas leciona?')
  await page.getByRole('button', { name: 'Área de Expressões', exact: true }).click()
  await page.getByRole('button', { name: 'Adicionar disciplina', exact: true }).click()
  await waitText(page, 'Disciplina adicionada.')
  await page.getByRole('button', {
    name: 'Continuar para UFCD / módulos',
    exact: true
  }).click()

  await waitHeading(page, 'UFCD / módulos')
  await page.getByPlaceholder('10389').fill('10385')
  await page.getByPlaceholder('Nome da UFCD ou módulo').fill('Expressão Dramática')
  await page.getByPlaceholder('25').fill('50')
  await page.getByRole('button', {
    name: 'Adicionar UFCD / módulo',
    exact: true
  }).click()
  await page.getByText('10385 — Expressão Dramática', { exact: true }).last().waitFor({ state: 'visible', timeout: 20_000 })
  await page.getByRole('button', {
    name: 'Continuar para o horário semanal',
    exact: true
  }).click()

  await waitHeading(page, 'Horário semanal')
  await page.getByLabel('Turma e disciplina').selectOption({
    label: 'AE · 11.º E'
  })
  await page.getByRole('button', { name: 'Segunda-feira', exact: true }).click()
  await page.getByRole('button', { name: 'Adicionar ao horário', exact: true }).click()
  await waitText(page, 'Bloco de horário adicionado com sucesso.')

  const openToday = page.getByRole('button', {
    name: 'Abrir aula de hoje',
    exact: true
  })
  await openToday.waitFor({ state: 'visible' })
  await openToday.click()
  // The first professional year has earlier lessons. Deferring must keep Today available.
  await waitHeading(page, 'Está a começar a meio do ano?')
  await page.getByRole('button', {name:'Compreendi. Entrar no Diário sem importar'}).click()
  await page.getByRole('button', {name:'Importar histórico', exact:true}).waitFor({state:'visible'})
  await summaryEditor(page)
}

async function summaryEditor(page) {
  const label = page.getByText('Sumário', { exact: true }).last()
  await label.waitFor({ state: 'visible' })
  const section = label.locator('xpath=ancestor::section[1]')
  const textarea = section.locator('textarea').first()
  await textarea.waitFor({ state: 'visible' })
  return { section, textarea }
}

async function persistedLesson(page) {
  return page.evaluate(async expectedSummary => {
    const { openMAProfessorDatabase } = await import(
      '/src/components/ma-professor/db.ts'
    )
    const database = await openMAProfessorDatabase()
    const lessons = await database.lessons.toArray()
    const matches = lessons.filter(lesson => lesson.summary === expectedSummary)
    const lesson = matches[0] ?? null
    const duplicates = lesson
      ? lessons.filter(candidate =>
          candidate.date === lesson.date &&
          candidate.scheduleSlotId === lesson.scheduleSlotId &&
          candidate.teachingAssignmentId === lesson.teachingAssignmentId
        ).length
      : 0

    return {
      matchCount: matches.length,
      duplicates,
      lesson: lesson
        ? {
            date: lesson.date,
            status: lesson.status,
            origin: lesson.origin,
            scheduleSlotId: lesson.scheduleSlotId,
            summary: lesson.summary
          }
        : null
    }
  }, SUMMARY)
}

async function checkPaymentDialog(page, amount, width) {
  const dialog = page.getByRole('dialog')
  await dialog.waitFor({ state: 'visible' })
  await dialog.getByText(amount, { exact: true }).waitFor({ state: 'visible' })
  await dialog.getByText('936 840 619', { exact: true }).waitFor({ state: 'visible' })
  assert.match(await dialog.innerText(), /confirmação por\s+email/)
  assert.match(await dialog.innerText(), /ativação é feita manualmente/)
  assert.equal(await dialog.locator('img[src="/mbway.svg"]').evaluate(image => image.complete && image.naturalWidth > 0), true)
  const bounds = await dialog.boundingBox()
  assert.ok(bounds && bounds.x >= 0 && bounds.x + bounds.width <= width && bounds.y >= 0 && bounds.y + bounds.height <= 900)
  if (process.env.MA_ACCESS_SCREENSHOTS) {
    await page.screenshot({ path: `/tmp/ma-access-mbway-${width}.png` })
  }
  await dialog.getByRole('button', { name: 'OK', exact: true }).click()
}

async function diagnostic(page, apiRequests, pageErrors) {
  let body = '<body indisponível>'
  try {
    body = (await page.locator('body').innerText()).slice(0, 8000)
  } catch {
    // Mantém o fallback.
  }

  return JSON.stringify({
    url: page.url(),
    body,
    apiRequests,
    pageErrors
  }, null, 2)
}

const server = startVite()
let browser
let page
let apiRequests = []
const pageErrors = []

try {
  await waitForVite(server)

  browser = await chromium.launch({ headless: true, ...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {}) })
  const context = await browser.newContext({
    locale: 'pt-PT',
    timezoneId: 'Europe/Lisbon'
  })
  page = await context.newPage()
  await page.clock.setFixedTime(new Date(FIXED_NOW))
  page.setDefaultTimeout(20_000)
  page.setDefaultNavigationTimeout(30_000)
  page.on('pageerror', error => pageErrors.push(error.message))
  apiRequests = await installOfflineApi(page)

  await page.goto(
    `${BASE_URL}/produtos/ma-professor`,
    {
      waitUntil:
        'domcontentloaded'
    }
  )

  await page
    .getByRole(
      'button',
      {
        name:
          'Pedir acesso gratuito',
        exact:
          true
      }
    )
    .first()
    .click()

  await waitHeading(
    page,
    'Pedir acesso'
  )

  await page
    .getByLabel(
      'Email',
      {
        exact:
          true
      }
    )
    .fill(
      EMAIL
    )

  await page
    .getByLabel(
      'Criar password',
      {
        exact:
          true
      }
    )
    .fill(
      PERSONAL_PASSWORD
    )

  await page
    .getByLabel(
      'Confirmar password',
      {
        exact:
          true
      }
    )
    .fill(
      PERSONAL_PASSWORD
    )

  await page
    .getByLabel(
      'Guardei a minha password num local seguro',
      {
        exact:
          true
      }
    )
    .check()

  await page
    .getByLabel(
      'Li a Informação de privacidade e aceito os Termos do MA-Professor',
      {
        exact:
          true
      }
    )
    .check()

  await page
    .getByRole(
      'button',
      {
        name:
          'Pedir acesso',
        exact:
          true
      }
    )
    .click()

  await waitHeading(
    page,
    'O pedido foi registado'
  )

  await page.getByRole('button', { name: 'Entrar na minha conta', exact: true }).click()
  await page.getByLabel('Password pessoal', { exact: true }).fill(PERSONAL_PASSWORD)
  await page.getByRole('button', { name: 'Entrar', exact: true }).click()
  await waitHeading(page, 'Bem-vindo ao MA-Professor')
  await waitHeading(page, 'Quer abolir a espera?')
  await waitText(page, 'Pagamento por MB WAY')
  assert.equal(await page.getByRole('button', { name: 'Guardar', exact: true }).count(), 0)
  await page.reload({ waitUntil: 'domcontentloaded' })
  await waitHeading(page, 'Bem-vindo ao MA-Professor')
  for (const width of [1366, 390]) {
    await page.setViewportSize({ width, height: 900 })
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
    if (process.env.MA_ACCESS_SCREENSHOTS) {
      await page.screenshot({ path: `/tmp/ma-welcome-${width}.png`, fullPage: true })
    }
    await page.locator('img[src="/mbway.svg"]').evaluate(image => {
      if (!image.complete || image.naturalWidth === 0) throw new Error('O logótipo MB WAY deve estar carregado.')
    })
    for (const [label, amount] of [['Selecionar 30 dias', '3,49 €'], ['Selecionar ano letivo', '15 €']]) {
      await page.getByRole('button').filter({ hasText: label }).click()
      await checkPaymentDialog(page, amount, width)
    }
  }
  await page.setViewportSize({ width: 1366, height: 900 })
  assert.deepEqual(apiRequests.filter(item => item.plan).map(item => item.plan), ['paid_30_days', 'school_year', 'paid_30_days', 'school_year'])

  // Each account state keeps its own next step; a failed status request must
  // never look like a pending or approved application.
  const statusUrl = '**/api/ma-professor/access/status'
  for (const scenario of [
    { status: 'approved', canActivate: true, message: 'O seu pedido foi aprovado. Utilize a senha recebida por email para ativar o acesso às ferramentas.', label: 'Pedido aprovado' },
    { status: 'approved', canActivate: false, message: 'O seu pedido foi aprovado. Aguarde o email da MA-CODE com a senha para ativar o acesso às ferramentas.', label: 'Pedido aprovado' },
    { status: 'rejected', message: '', label: 'Pedido não aprovado' },
    { status: null, message: '', label: 'Estado do pedido por confirmar' }
  ]) {
    await page.route(statusUrl, route => fulfilJson(route, scenario.status
      ? { success: true, request: { email: EMAIL, status: scenario.status }, canActivate: scenario.canActivate ?? false, message: scenario.message }
      : { success: false, message: 'Serviço temporariamente indisponível.' }, scenario.status ? 200 : 503))
    await page.getByRole('button', { name: 'Verificar novamente', exact: true }).click()
    await waitText(page, scenario.label)
    if (scenario.message) await waitText(page, scenario.message)
    if (scenario.status === 'rejected') {
      await waitText(page, 'O seu pedido não foi aprovado. Contacte a MA-CODE se pretender esclarecer ou voltar a solicitar acesso.')
      assert.equal(await page.getByRole('button').filter({ hasText: 'Selecionar 30 dias' }).count(), 0)
    }
    if (!scenario.status) await waitText(page, 'Utilize “Verificar novamente” para consultar o estado do seu pedido.')
    if (scenario.status !== 'approved') {
      assert.equal(await page.getByText('Pode acompanhar o estado do pedido nesta página ou consultar abaixo as opções de Apoio Fundador.', { exact: true }).count(), 0)
    }
    await page.unroute(statusUrl)
  }
  await page.getByRole('button', { name: 'Verificar novamente', exact: true }).click()
  await waitText(page, 'Pedido em análise')

  await page.getByRole('button', { name: 'Terminar sessão', exact: true }).click()
  await page.getByRole('button', { name: 'Já tenho acesso', exact: true }).first().waitFor({ state: 'visible' })

  const activationUrl =
    `${BASE_URL}/produtos/ma-professor?acesso=ativar&email=${encodeURIComponent(EMAIL)}` +
    `#senha=${encodeURIComponent(ACTIVATION_PASSWORD)}`
  await page.goto(activationUrl, { waitUntil: 'domcontentloaded' })
  await page.waitForFunction(() =>
    !window.location.search.includes('acesso=ativar') &&
    !window.location.search.includes('email=') &&
    !window.location.hash.includes('senha=')
  )

  const cleanUrl = new URL(page.url())
  assert.equal(cleanUrl.searchParams.has('acesso'), false)
  assert.equal(cleanUrl.searchParams.has('email'), false)
  assert.equal(cleanUrl.hash, '')

  await waitHeading(
    page,
    'Acesso ativado'
  )

  assert.equal(await page.locator('input').count(), 0)
  assert.equal(await page.evaluate(() => window.localStorage.getItem('ma-professor-access-v1')), null)
  await page.getByRole('button', { name: 'Entrar', exact: true }).click()
  await waitHeading(page, 'Aceder à sua conta MA-Professor')
  assert.equal(await page.getByLabel('Email', { exact: true }).inputValue(), EMAIL)
  assert.equal(await page.locator('input[type=password]').count(), 1)

  await page
    .getByLabel(
      'Password pessoal',
      {
        exact:
          true
      }
    )
    .fill(
      PERSONAL_PASSWORD
    )

  await page
    .getByRole(
      'button',
      {
        name:
          'Entrar',
        exact:
          true
      }
    )
    .click()

  await selectSchool(page)
  await configureMinimumSetup(page)

  // Exercise planification in the actual Today screen with fictitious local data.
  const planificationLessonId = await page.evaluate(async () => {
    const {maProfessorDb} = await import('/src/components/ma-professor/db.ts')
    const {dailyWorkspaceRepository} = await import('/src/components/ma-professor/daily/dailyWorkspaceRepository.ts')
    const year = (await maProfessorDb.academicYears.toArray()).find(year => year.active)
    const workspace = await dailyWorkspaceRepository.getDateWorkspace(year.id, '2026-09-21')
    const lesson = workspace.selectedLesson.context.lessonRow.lesson
    const audit = {createdAt:'2026-09-21T08:00:00.000Z',updatedAt:'2026-09-21T08:00:00.000Z'}
    await maProfessorDb.planifications.add({id:'e2e-daily-planification',academicYearId:year.id,teachingAssignmentId:lesson.teachingAssignmentId,moduleId:lesson.moduleId,title:'Planificação E2E',description:'',active:true,...audit})
    await maProfessorDb.planificationItems.bulkAdd([1,2,3].map(n => ({id:`e2e-daily-item-${n}`,planificationId:'e2e-daily-planification',order:n,content:`Conteúdo E2E ${n}`,activity:`Atividade E2E ${n}`,objectives:'',suggestedSummary:`Sugestão E2E ${n}`,status:'planned',usedLessonId:null,usedAt:null,...audit})))
    return lesson.id
  })
  // Refresh the lesson context without clearing the OPAQUE key held only in memory.
  const dailyDate = page.locator('input[type="date"]').first()
  await dailyDate.fill('2026-09-22')
  await page.waitForFunction(() => {
    const input = document.querySelector('input[type="date"]')
    return input?.value === '2026-09-22' && !input.disabled
  })
  await dailyDate.fill('2026-09-21')
  const editor = await summaryEditor(page)
  const planificationControls = editor.section.getByRole('group', {name:'Planificação do sumário'})
  const ghost = editor.textarea.locator('..').locator('[aria-hidden="true"]')
  await ghost.filter({hasText:'Sugestão E2E 1'}).waitFor({state:'visible'})
  assert.equal(await editor.textarea.inputValue(), '')

  await planificationControls.getByRole('button', {name:'Item seguinte da planificação',exact:true}).click()
  assert.equal(await ghost.textContent(), 'Sugestão E2E 2')
  assert.equal(await editor.textarea.inputValue(), '')
  await planificationControls.getByRole('button', {name:'Item anterior da planificação',exact:true}).click()
  await editor.textarea.fill('Texto já escrito.')
  await planificationControls.getByRole('button', {name:'Adicionar',exact:true}).click()
  assert.equal(await editor.textarea.inputValue(), 'Texto já escrito.\nSugestão E2E 1')
  assert.equal(await ghost.textContent(), 'Sugestão E2E 2')
  await planificationControls.getByRole('button', {name:'Adicionar',exact:true}).click()
  assert.equal(await editor.textarea.inputValue(), 'Texto já escrito.\nSugestão E2E 1\nSugestão E2E 2')
  assert.equal(await ghost.textContent(), 'Sugestão E2E 3')
  const unconsumed = await page.evaluate(async () => {
    const {maProfessorDb} = await import('/src/components/ma-professor/db.ts')
    return (await maProfessorDb.planificationItems.where('planificationId').equals('e2e-daily-planification').toArray()).every(item => item.status==='planned'&&!item.usedLessonId)
  })
  assert.equal(unconsumed, true, 'Adding and browsing must not consume planification before saving')
  for (const viewport of [{width:390,height:844},{width:1280,height:720}]) {
    await page.setViewportSize(viewport)
    const geometry = await planificationControls.evaluate(group => {
      const rect=group.getBoundingClientRect()
      const section=group.closest('section')
      const field=section.querySelector('textarea')
      const textarea=field.getBoundingClientRect()
      return {left:rect.left,right:rect.right,bottom:rect.bottom,editorTop:textarea.top,viewport:window.innerWidth}
    })
    assert.ok(geometry.left>=0 && geometry.right<=geometry.viewport, 'All planification controls must fit at mobile and desktop widths')
    assert.ok(geometry.bottom<=geometry.editorTop, 'Planification must remain above the summary')
    const lessonHeader = editor.section.locator('xpath=ancestor::article[1]').locator('header').first()
    const blockButton = lessonHeader.getByRole('button',{name:'Bloquear Aula',exact:true})
    const optionsButton = lessonHeader.getByRole('button',{name:'Mais opções',exact:true})
    assert.equal(await blockButton.isVisible(),true)
    const blockBounds = await blockButton.boundingBox()
    const optionsBounds = await optionsButton.boundingBox()
    assert.ok(blockBounds && optionsBounds && blockBounds.y + blockBounds.height <= optionsBounds.y, 'Block lesson must be above More options')
    assert.ok(blockBounds.x >= 0 && blockBounds.x + blockBounds.width <= viewport.width, 'Block lesson must fit on mobile and desktop')
    assert.equal(await editor.section.getByRole('button',{name:'Bloquear Aula',exact:true}).count(),0)
    await optionsButton.click()
    for (const placeholder of ['Atividade prevista para esta aula','Observações que não fazem parte do sumário']) {
      const field=page.getByPlaceholder(placeholder,{exact:true})
      const size=await field.evaluate(node=>{
        const rect=node.getBoundingClientRect()
        return {height:rect.height,expected:18*parseFloat(getComputedStyle(document.documentElement).fontSize),left:rect.left,right:rect.right,viewport:innerWidth}
      })
      assert.ok(Math.abs(size.height-size.expected)<=1, `${placeholder}: the less frequent field must have its enlarged fixed height`)
      assert.ok(size.left>=0 && size.right<=size.viewport, 'Activity and private note must fit at desktop and mobile widths')
    }
    await lessonHeader.getByRole('button', {name:'Fechar opções',exact:true}).click()
  }
  await editor.textarea.fill(SUMMARY)
  await editor.section.getByRole('button', {
    name: 'Guardar',
    exact: true
  }).click()
  await waitText(page, 'Aula, sumário, faltas e avaliações guardados.')

  const first = await persistedLesson(page)
  assert.equal(first.matchCount, 1)
  assert.equal(first.duplicates, 1)
  assert.equal(first.lesson?.date, '2026-09-21')
  assert.equal(first.lesson?.status, 'taught')
  assert.equal(first.lesson?.origin, 'scheduled')
  assert.ok(first.lesson?.scheduleSlotId)
  const planificationSaved = await page.evaluate(async lessonId => {
    const {maProfessorDb} = await import('/src/components/ma-professor/db.ts')
    return {lesson:await maProfessorDb.lessons.get(lessonId),items:await maProfessorDb.planificationItems.where('planificationId').equals('e2e-daily-planification').sortBy('order')}
  }, planificationLessonId)
  assert.deepEqual(planificationSaved.lesson.planificationItemIds,['e2e-daily-item-1','e2e-daily-item-2'])
  assert.deepEqual(planificationSaved.items.map(item=>[item.status,item.usedLessonId]),[['used',planificationLessonId],['used',planificationLessonId],['planned',null]])

  // Undo/redo acts on the complete saved lesson and returns to its date.
  for (const viewport of [{width:390,height:844},{width:1280,height:720}]) {
    await page.setViewportSize(viewport)
    for (const name of ['Desfazer','Refazer']) {
      const bounds=await page.getByRole('button',{name,exact:true}).boundingBox()
      assert.ok(bounds && bounds.x>=0 && bounds.x+bounds.width<=viewport.width, 'History controls fit on mobile and desktop')
    }
  }
  await page.getByRole('button',{name:'Desfazer',exact:true}).click()
  await page.waitForFunction(()=>document.querySelector('textarea[aria-label="Sumário da aula"]')?.value==='')
  const undone=await page.evaluate(async id=>{
    const {maProfessorDb}=await import('/src/components/ma-professor/db.ts')
    return {lesson:await maProfessorDb.lessons.get(id),items:await maProfessorDb.planificationItems.where('planificationId').equals('e2e-daily-planification').toArray()}
  },planificationLessonId)
  assert.deepEqual(undone.lesson.planificationItemIds,[])
  assert.ok(undone.items.every(item=>item.status==='planned' && !item.usedLessonId))
  await page.getByRole('button',{name:'Refazer',exact:true}).click()
  await page.waitForFunction(summary=>document.querySelector('textarea[aria-label="Sumário da aula"]')?.value===summary,SUMMARY)
  const nativeShortcut=await page.evaluate(()=>{
    const event=new KeyboardEvent('keydown',{key:'z',ctrlKey:true,bubbles:true,cancelable:true})
    document.querySelector('textarea[aria-label="Sumário da aula"]').dispatchEvent(event)
    return event.defaultPrevented
  })
  assert.equal(nativeShortcut,false,'History must preserve native text editing shortcuts')
  await dailyDate.fill('2026-09-22')
  await page.waitForFunction(()=>document.querySelector('input[type="date"]')?.value==='2026-09-22'&&!document.querySelector('input[type="date"]')?.disabled)
  await page.locator('body').click({position:{x:1,y:1}})
  await page.keyboard.press('Control+z')
  await page.waitForFunction(()=>document.querySelector('input[type="date"]')?.value==='2026-09-21'&&document.querySelector('textarea[aria-label="Sumário da aula"]')?.value==='')
  await page.keyboard.press('Control+y')
  await page.waitForFunction(summary=>document.querySelector('textarea[aria-label="Sumário da aula"]')?.value===summary,SUMMARY)

  // Blocking is reversible after reopening and preserves the saved lesson and related records.
  const readBlockSnapshot = () => page.evaluate(async lessonId => {
    const {maProfessorDb} = await import('/src/components/ma-professor/db.ts')
    return {
      lesson: await maProfessorDb.lessons.get(lessonId),
      attendance: await maProfessorDb.lessonAttendance.where('lessonId').equals(lessonId).toArray(),
      assessments: await maProfessorDb.lessonAssessments.where('lessonId').equals(lessonId).toArray(),
      items: await maProfessorDb.planificationItems.where('planificationId').equals('e2e-daily-planification').sortBy('order')
    }
  }, planificationLessonId)
  const beforeBlock = await readBlockSnapshot()
  await page.getByRole('button',{name:'Bloquear Aula',exact:true}).click()
  await waitText(page, 'Aula bloqueada. Este tempo não conta para o progresso.')
  const blocked = await readBlockSnapshot()
  assert.equal(blocked.lesson.id, beforeBlock.lesson.id)
  assert.equal(blocked.lesson.status, 'cancelled')
  assert.equal(blocked.lesson.countTowardProgress, false)
  assert.equal(blocked.lesson.summary, SUMMARY)
  assert.deepEqual(blocked.attendance, beforeBlock.attendance)
  assert.deepEqual(blocked.assessments, beforeBlock.assessments)

  const officialNumberField = page.getByLabel('N.º de lição no GIAE', { exact: true })
  assert.equal(await officialNumberField.count(), 0)
  await page.getByRole('button', { name: 'Mais opções', exact: true }).click()
  await officialNumberField.fill('93')
  await page.getByRole('button', { name: 'Guardar aula', exact: true }).click()
  await waitText(page, 'Lição 93 no programa oficial.')
  const numberedBlock = await readBlockSnapshot()
  assert.deepEqual(numberedBlock.lesson, {
    ...blocked.lesson, giaeLessonNumber: 93, updatedAt: numberedBlock.lesson.updatedAt
  })
  assert.deepEqual(numberedBlock.attendance, blocked.attendance)
  assert.deepEqual(numberedBlock.assessments, blocked.assessments)
  await dailyDate.fill('2026-09-22')
  await page.waitForFunction(() => {
    const input = document.querySelector('input[type="date"]')
    return input?.value === '2026-09-22' && !input.disabled
  })
  await dailyDate.fill('2026-09-21')
  await page.getByRole('button',{name:'Desbloquear Aula',exact:true}).click()
  await waitText(page, 'Aula desbloqueada. A previsão será recalculada.')
  const afterUnblock = await readBlockSnapshot()
  assert.deepEqual(
    { ...afterUnblock.lesson, updatedAt: beforeBlock.lesson.updatedAt },
    { ...beforeBlock.lesson, giaeLessonNumber: 93 }
  )
  assert.deepEqual(afterUnblock.attendance,beforeBlock.attendance)
  assert.deepEqual(afterUnblock.assessments,beforeBlock.assessments)
  assert.deepEqual(afterUnblock.items.map(item=>[item.id,item.status,item.usedLessonId]),beforeBlock.items.map(item=>[item.id,item.status,item.usedLessonId]))
  const restoredLesson = await persistedLesson(page)
  assert.equal(restoredLesson.matchCount, 1)
  assert.equal(restoredLesson.duplicates, 1)

  // A real new account has no D1 profile. Its first backup must be born v3.
  const protectedCopy = await page.evaluate(async () => {
    const storage = await import('/src/components/ma-professor/access/accessStorage.ts')
    const service = await import('/src/components/ma-professor/sync/cloudBackupService.ts')
    const repository = await import('/src/components/ma-professor/settings/backupRepository.ts')
    const trust = await import('/src/components/ma-professor/sync/cloudBackupTrust.ts')
    const preference = await import('/src/components/ma-professor/sync/cloudBackupPreference.ts')
    const session = storage.readMAProfessorAccessSession()
    const result = await service.uploadAndVerifyCompatibleMAProfessorCloudBackup(session, await repository.createMAProfessorBackup())
    preference.writeCloudBackupPreference(session, 'enabled')
    trust.writeMAProfessorCloudBackupTrust(session, result)
    return await service.inspectMAProfessorCloudBackup(session)
  })
  assert.equal(protectedCopy.cryptoVersion, 3)
  assert.equal(protectedCopy.backup.found, true)
  cloudWorker.advance(30_000)
  await page.clock.fastForward(30_000)

  // Simulate the cloud session becoming invalid before the password is
  // confirmed again. Reauthentication must rotate the token and recover.
  cloudWorker.setToken(
    'expired-before-reauthentication'
  )

  await page.reload({ waitUntil: 'domcontentloaded' })

  // Password confirmation belongs inside Segurança e recuperação, never as a global bar over the product.
  assert.equal(
    await page.getByRole('complementary', { name: 'Confirmar password para cópias online' }).count(),
    0
  )

  await page
    .getByRole('complementary', { name: 'Navegação completa do MA-Professor' })
    .getByRole('button')
    .filter({ hasText: 'Definições' })
    .click()

  await page
    .getByRole('button', { name: /Segurança e recuperação/ })
    .click()

  const unlock = page.getByRole('complementary', { name: 'Confirmar password para cópias online' })
  await unlock.waitFor({ state: 'visible' })
  const cloudPanel = page.getByRole('heading', {
    name: 'Fazer cópia de segurança para a nuvem', exact: true
  }).locator('..')
  const prepareBackupButton = page.getByRole('button', {
    name: 'Guardar cópia online', exact: true
  })
  const uploadPreparedBackupButton = page.getByRole('button', {
    name: 'Confirmar e enviar para a nuvem', exact: true
  })
  const backupPreview = cloudPanel.getByRole('group', { name: 'Dados que vão ser enviados', exact: true })
  const uploadConfirmation = backupPreview.getByRole('checkbox', {
    name: 'Confirmo o envio dos dados apresentados e a substituição da cópia online anterior.', exact: true
  })
  const countCloudWrites = () => apiRequests.filter(item =>
    item.path.startsWith('/api/ma-professor/cloud-backup/') && /\/(push-v3|initialize-v3)$/.test(item.path)
  ).length
  const beforeUnlockWrites = countCloudWrites()
  const readCloudSession = () => page.evaluate(async () => {
    const storage = await import('/src/components/ma-professor/access/accessStorage.ts')
    const preference = await import('/src/components/ma-professor/sync/cloudBackupPreference.ts')
    const session = storage.readMAProfessorAccessSession()
    return { token: session.token, keyAvailable: Boolean(storage.readMAProfessorOpaqueExportKey(session.email)),
      preference: preference.readCloudBackupPreference(session) }
  })
  const beforeUnlock = await readCloudSession()
  assert.equal(beforeUnlock.keyAvailable, false)
  assert.equal(await prepareBackupButton.count(), 0)
  assert.equal(await unlock.getByLabel('Password pessoal').getAttribute('autocomplete'), 'current-password')
  assert.equal(await unlock.locator('input[name=username]').getAttribute('autocomplete'), 'username')
  assert.equal(
    await cloudPanel.getByRole('button', { name: 'Desativar lembretes de cópia', exact: true }).count(),
    0,
    'Os controlos online não devem aparecer antes da confirmação da password.'
  )
  assert.equal(
    await cloudPanel.getByRole('button', { name: 'Ativar lembretes de cópia', exact: true }).count(),
    0,
    'A ativação automática só fica disponível depois da confirmação da password.'
  )

  // Both stages of password confirmation must recover from a silent connection.
  await page.clock.install({ time: new Date(FIXED_NOW) })
  for (const stage of ['start', 'finish']) {
    const routePattern = `**/api/ma-professor/access/opaque/login/${stage}`
    let releaseRequest
    let signalStarted
    const requestStarted = new Promise(resolve => { signalStarted = resolve })
    const stalledRequest = async route => {
      await new Promise(resolve => { releaseRequest = resolve; signalStarted() })
      await route.abort('timedout').catch(() => {})
    }
    await page.route(routePattern, stalledRequest)
    await unlock.getByLabel('Password pessoal').fill(PERSONAL_PASSWORD)
    await unlock.getByRole('button', { name: 'Confirmar password', exact: true }).click()
    await requestStarted
    assert.equal(await unlock.getByRole('button', { name: 'A confirmar…', exact: true }).isEnabled(), false)
    await page.clock.fastForward(30_000)
    await unlock.getByRole('alert').filter({ hasText: 'demorou demasiado' }).waitFor({ state: 'visible' })
    assert.equal(await unlock.getByRole('button', { name: 'Confirmar password', exact: true }).isEnabled(), true)
    assert.equal((await readCloudSession()).token, beforeUnlock.token)
    assert.equal((await readCloudSession()).keyAvailable, false)
    assert.deepEqual(await persistedLesson(page), first)
    if (stage === 'start' && process.env.MA_PROFESSOR_PASSWORD_SCREENSHOTS) {
      for (const width of [1366, 390]) {
        await page.setViewportSize({ width, height: 900 })
        await cloudPanel.screenshot({ path: join(process.env.MA_PROFESSOR_PASSWORD_SCREENSHOTS, `ma-professor-password-${width}.png`) })
      }
      await page.setViewportSize({ width: 1366, height: 900 })
    }
    releaseRequest()
    await page.unroute(routePattern, stalledRequest)
    await page.clock.resume()
  }

  await unlock.getByLabel('Password pessoal').fill('Wrong-password-123!')
  await unlock.getByRole('button', { name: 'Confirmar password', exact: true }).click()
  await unlock.getByRole('alert').waitFor({ state: 'visible' })
  assert.equal(await unlock.getByLabel('Password pessoal').inputValue(), '')
  assert.equal((await readCloudSession()).token, beforeUnlock.token, 'A wrong password must preserve the existing session.')
  assert.deepEqual(await persistedLesson(page), first, 'A failed confirmation must preserve the saved lesson.')

  // Keep an old-session request in flight until the new password is confirmed.
  const statusRoute = '**/api/ma-professor/cloud-backup/status'
  let releaseOldStatus
  let oldStatusReceived
  const oldStatusStarted = new Promise(resolve => { oldStatusReceived = resolve })
  const holdOldStatus = async route => {
    if (route.request().postDataJSON().token !== beforeUnlock.token) return route.fallback()
    await new Promise(resolve => { releaseOldStatus = resolve; oldStatusReceived() })
    return fulfilJson(route, { success: false, message: 'A sessão já não é válida.' }, 401)
  }
  await page.route(statusRoute, holdOldStatus)
  await page.evaluate(async () => {
    const storage = await import('/src/components/ma-professor/access/accessStorage.ts')
    const service = await import('/src/components/ma-professor/sync/cloudBackupService.ts')
    window.__lateCloudStatus = service.inspectMAProfessorCloudBackup(storage.readMAProfessorAccessSession())
      .catch(error => error.name)
  })
  await Promise.race([
    oldStatusStarted,
    delay(20_000, null, { ref: false }).then(() => { throw new Error('The old-session status request did not start.') })
  ])
  // A password manager may fill the native field without updating React state.
  // The real backup Worker must keep a temporary access-service failure from relocking the panel.
  cloudWorker.setAccessStatus(503)
  await unlock.getByLabel('Password pessoal').evaluate((input, password) => {
    input.value = password
  }, PERSONAL_PASSWORD)
  await unlock.getByRole('button', { name: 'Confirmar password', exact: true }).click()
  await unlock.waitFor({ state: 'hidden' })

  assert.notEqual(
    (await readCloudSession()).token,
    beforeUnlock.token,
    'OPAQUE reauthentication must rotate the account session token.'
  )
  assert.equal((await readCloudSession()).preference, 'enabled', 'A confirmação da password não pode alterar a escolha anterior.')
  await backupPreview.waitFor({ state: 'visible' })
  assert.equal(await uploadPreparedBackupButton.isEnabled(), false)
  assert.equal(await uploadConfirmation.isChecked(), false)
  assert.equal(countCloudWrites(), beforeUnlockWrites, 'A confirmação da password e a preparação do quadro não podem enviar uma cópia.')
  await cloudPanel.getByRole('status').filter({ hasText: 'Password confirmada.' }).waitFor({ state: 'visible' })
  await cloudPanel.getByRole('alert').filter({ hasText: 'Serviço de acesso temporariamente indisponível.' }).waitFor({ state: 'visible' })
  assert.equal((await readCloudSession()).keyAvailable, true)
  assert.deepEqual(await persistedLesson(page), first)
  cloudWorker.setAccessStatus(200)
  await cloudPanel.getByRole('button', { name: 'Desativar lembretes de cópia', exact: true }).click()
  assert.equal((await readCloudSession()).preference, 'disabled')
  releaseOldStatus()
  assert.equal(await page.evaluate(() => window.__lateCloudStatus), 'MAProfessorCloudBackupAuthenticationRequiredError')
  await page.unroute(statusRoute, holdOldStatus)
  assert.equal(await unlock.count(), 0, 'A late 401 must not relock the new session.')
  const recoveredStatus = await page.evaluate(async () => {
    const storage = await import('/src/components/ma-professor/access/accessStorage.ts')
    const service = await import('/src/components/ma-professor/sync/cloudBackupService.ts')
    return service.inspectMAProfessorCloudBackup(storage.readMAProfessorAccessSession())
  })
  assert.equal(recoveredStatus.backup.found, true)
  assert.equal(await unlock.count(), 0, 'Access-service recovery must not require leaving Segurança or entering the password again.')
  assert.equal(await uploadPreparedBackupButton.isEnabled(), false)

  // The password opens the complete local preview, without an extra preparation click.
  const displayedCounts = await backupPreview.locator('tbody tr').evaluateAll(rows =>
    Object.fromEntries(rows.map(row => [row.querySelector('th').textContent, Number(row.querySelector('td').textContent)]))
  )
  const expectedCounts = await page.evaluate(async () => {
    const { createMAProfessorBackup } = await import('/src/components/ma-professor/settings/backupRepository.ts')
    const { data } = await createMAProfessorBackup()
    return {
      'Perfis do professor': data.teacherProfiles.length,
      'Anos letivos': data.academicYears.length,
      Turmas: data.groups.length,
      Disciplinas: data.subjects.length,
      'Atribuições letivas': data.teachingAssignments.length,
      'UFCD / módulos': data.modules.length,
      Alunos: data.students.length,
      'Tempos de horário': data.weeklyScheduleSlots.length,
      'Eventos do calendário': data.schoolCalendarEvents.length,
      'Atividades do PAA': data.paaActivities.length,
      'Lembretes semanais': data.weeklyScheduleSlots.filter(slot => slot.summaryReminderText?.trim()).length,
      Planificações: data.planifications.length,
      'Itens de planificação': data.planificationItems.length,
      Critérios: data.assessmentCriteria.length,
      'Grelhas de avaliação': data.assessmentSchemes.length,
      Aulas: data.lessons.length,
      Sumários: data.lessons.filter(lesson => lesson.summary.trim()).length,
      Faltas: data.lessonAttendance.filter(item => item.status === 'absent').length,
      'Registos de assiduidade': data.lessonAttendance.length,
      'Sugestões de sumários': data.summarySuggestions.length,
      Avaliações: data.lessonAssessments.length,
      'Resultados / notas': data.assessmentResults.length,
      'Notas finais': data.moduleFinalGrades.filter(grade => grade.finalGrade !== null || grade.qualitativeFinalGrade != null || grade.descriptiveAssessment?.trim()).length,
      'Registos de notas finais': data.moduleFinalGrades.length,
      Recuperações: data.learningRecoveries.length,
      Definições: data.settings.length,
      'Configuração inicial': data.setupProgress.length
    }
  })
  assert.deepEqual(displayedCounts, expectedCounts)
  assert.ok(displayedCounts.Sumários > 0)
  assert.match(await backupPreview.innerText(), /substituirá a cópia online atual/)

  // Checking, cancelling and refreshing are local operations; each new preview needs fresh consent.
  await uploadConfirmation.check()
  assert.equal(await uploadPreparedBackupButton.isEnabled(), true)
  await backupPreview.getByRole('button', { name: 'Cancelar', exact: true }).click()
  await prepareBackupButton.waitFor({ state: 'visible' })
  assert.equal(await backupPreview.count(), 0)
  assert.equal(countCloudWrites(), beforeUnlockWrites)
  await prepareBackupButton.click()
  await backupPreview.waitFor({ state: 'visible' })
  assert.equal(await uploadConfirmation.isChecked(), false)
  assert.equal(await uploadPreparedBackupButton.isEnabled(), false)
  await uploadConfirmation.check()
  await backupPreview.getByRole('button', { name: 'Atualizar pré-visualização', exact: true }).click()
  assert.equal(await uploadConfirmation.isChecked(), false)
  assert.equal(await uploadPreparedBackupButton.isEnabled(), false)
  assert.equal(countCloudWrites(), beforeUnlockWrites)

  if (process.env.MA_PROFESSOR_PREVIEW_SCREENSHOTS) {
    for (const theme of ['light', 'dark']) {
      if (await page.locator('.ma-professor-product').getAttribute('data-theme') !== theme) {
        await page.getByRole('button', { name: `Ativar modo ${theme === 'light' ? 'claro' : 'escuro'}`, exact: true }).click()
      }
      for (const width of [1366, 390]) {
        await page.setViewportSize({ width, height: 900 })
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
        await cloudPanel.screenshot({ path: join(process.env.MA_PROFESSOR_PREVIEW_SCREENSHOTS, `ma-professor-cloud-preview-${theme}-${width}.png`) })
      }
    }
    await page.setViewportSize({ width: 1366, height: 900 })
    await page.getByRole('button', { name: 'Ativar modo claro', exact: true }).click()
  }

  // A later local edit must never silently change the snapshot the professor reviewed.
  await page.evaluate(async () => {
    const { maProfessorDb } = await import('/src/components/ma-professor/db.ts')
    const lesson = (await maProfessorDb.lessons.toArray()).find(item => item.summary)
    await maProfessorDb.lessons.update(lesson.id, { notes: 'Alteração posterior ao quadro.' })
  })
  await uploadConfirmation.check()
  assert.equal(await uploadPreparedBackupButton.isEnabled(), true)

  // A temporary status failure must not claim the existing backup is absent or disable retry.
  const unavailableStatus = route => fulfilJson(route, { message: 'Serviço temporariamente indisponível.' }, 503)
  await page.route(statusRoute, unavailableStatus)
  await uploadPreparedBackupButton.click()
  await cloudPanel.getByRole('alert').filter({ hasText: 'Serviço temporariamente indisponível.' }).waitFor({ state: 'visible' })
  await cloudPanel.getByText(/Cópia no servidor:\s*por confirmar/).waitFor({ state: 'visible' })
  assert.match(await cloudPanel.innerText(), /por confirmar/)
  assert.doesNotMatch(await cloudPanel.innerText(), /sem cópia online/)
  assert.equal(await uploadPreparedBackupButton.isEnabled(), false)
  assert.equal(await uploadConfirmation.isChecked(), false)
  assert.equal(countCloudWrites(), beforeUnlockWrites)
  await page.unroute(statusRoute, unavailableStatus)
  await uploadConfirmation.check()
  await uploadPreparedBackupButton.click()
  await page.getByText(
    /Cópia de segurança cifrada, enviada e confirmada no servidor como revisão \d+\./
  ).waitFor({ state: 'visible' })
  assert.equal(countCloudWrites(), beforeUnlockWrites + 1, 'Apenas a confirmação final deve criar uma nova cópia online.')
  assert.equal(
    await page.getByText('A sessão já não é válida.', { exact: true }).count(),
    0
  )

  const restoredCopy = await page.evaluate(async () => {
    const storage = await import('/src/components/ma-professor/access/accessStorage.ts')
    const service = await import('/src/components/ma-professor/sync/cloudBackupService.ts')
    const trust = await import('/src/components/ma-professor/sync/cloudBackupTrust.ts')
    const session = storage.readMAProfessorAccessSession()
    const remote = await service.downloadCompatibleMAProfessorCloudBackup(session)
    return { summary: remote.backup.data.lessons.find(lesson => lesson.summary)?.summary,
      notes: remote.backup.data.lessons.find(lesson => lesson.summary)?.notes,
      dirtyAt: trust.readMAProfessorCloudBackupTrust(session).dirtyAt,
      secretPersisted: JSON.stringify({ ...localStorage, ...sessionStorage }).includes(storage.readMAProfessorOpaqueExportKey(session.email)) }
  })
  assert.equal(restoredCopy.summary, SUMMARY)
  assert.equal(restoredCopy.notes, '', 'A cópia enviada deve corresponder ao quadro preparado, preservando o snapshot apresentado.')
  assert.ok(restoredCopy.dirtyAt, 'As alterações posteriores ao quadro têm de continuar pendentes depois do envio.')
  assert.match(await cloudPanel.innerText(), /Há alterações posteriores ao quadro que ainda não estão nesta cópia\./)
  assert.equal(restoredCopy.secretPersisted, false)
  await page.evaluate(async () => {
    const { maProfessorDb } = await import('/src/components/ma-professor/db.ts')
    const lesson = (await maProfessorDb.lessons.toArray()).find(item => item.summary)
    if (lesson.notes !== 'Alteração posterior ao quadro.') throw new Error('O envio alterou os dados locais.')
    await maProfessorDb.lessons.update(lesson.id, { notes: '' })
  })
  const afterReload = await persistedLesson(page)
  assert.equal(afterReload.matchCount, 1)
  assert.equal(afterReload.duplicates, 1)
  assert.equal(afterReload.lesson?.summary, SUMMARY)
  assert.equal(afterReload.lesson?.status, 'taught')

  await cloudPanel.getByRole('button', { name: 'Ativar lembretes de cópia', exact: true }).click()
  assert.equal((await readCloudSession()).preference, 'enabled')
  await cloudPanel.getByRole('button', { name: 'Desativar lembretes de cópia', exact: true }).click()
  assert.equal((await readCloudSession()).preference, 'disabled')

  // Deleting online data leaves the local database, reminders and OPAQUE profile unchanged.
  const deletionBaseline = await page.evaluate(async () => {
    const storage = await import('/src/components/ma-professor/access/accessStorage.ts')
    const service = await import('/src/components/ma-professor/sync/cloudBackupService.ts')
    const repository = await import('/src/components/ma-professor/settings/backupRepository.ts')
    const preference = await import('/src/components/ma-professor/sync/cloudBackupPreference.ts')
    const session = storage.readMAProfessorAccessSession()
    preference.writeCloudBackupPreference(session, 'enabled')
    return { data: (await repository.createMAProfessorBackup()).data, protection: (await service.inspectMAProfessorCloudBackup(session)).protection }
  })
  await cloudPanel.getByRole('button', {name:'Eliminar cópia online',exact:true}).click()
  const deletion = page.getByRole('dialog', {name:'Eliminar cópia online',exact:true})
  const deleteButton = deletion.getByRole('button', {name:'Eliminar definitivamente',exact:true})
  assert.equal(await deleteButton.isEnabled(),false)
  await deletion.getByLabel('Escreva APAGAR para confirmar.').fill('apagar')
  assert.equal(await deleteButton.isEnabled(),false)
  await deletion.getByLabel('Escreva APAGAR para confirmar.').fill('APAGAR')
  await deleteButton.click()
  await cloudPanel.getByRole('status').filter({hasText:'Cópia online eliminada.'}).waitFor({state:'visible'})
  assert.equal((await readCloudSession()).preference,'enabled')
  const afterDeletion = await page.evaluate(async () => {
    const storage = await import('/src/components/ma-professor/access/accessStorage.ts')
    const service = await import('/src/components/ma-professor/sync/cloudBackupService.ts')
    const repository = await import('/src/components/ma-professor/settings/backupRepository.ts')
    const session = storage.readMAProfessorAccessSession()
    return { data: (await repository.createMAProfessorBackup()).data, status: await service.inspectMAProfessorCloudBackup(session) }
  })
  assert.deepEqual(afterDeletion.data,deletionBaseline.data)
  assert.equal(afterDeletion.status.backup.found,false)
  assert.deepEqual(afterDeletion.status.protection,deletionBaseline.protection)
  cloudWorker.advance(30_000)
  await page.clock.fastForward(30_000)
  await prepareBackupButton.click()
  await uploadConfirmation.check()
  await uploadPreparedBackupButton.click()
  await cloudPanel.getByRole('status').filter({hasText:'Cópia de segurança cifrada, enviada e confirmada'}).waitFor({state:'visible'})
  await cloudPanel.getByRole('button', {name:'Desativar lembretes de cópia',exact:true}).click()

  // Scheduled prompts read no cloud data and never upload before final confirmation.
  await page.clock.setSystemTime(new Date('2026-09-21T12:18:30+01:00'))
  await page.evaluate(async () => {
    const storage = await import('/src/components/ma-professor/access/accessStorage.ts')
    const preference = await import('/src/components/ma-professor/sync/cloudBackupPreference.ts')
    const trust = await import('/src/components/ma-professor/sync/cloudBackupTrust.ts')
    const session = storage.readMAProfessorAccessSession()
    trust.writeMAProfessorCloudBackupTrust(session, { ...trust.readMAProfessorCloudBackupTrust(session), dirtyAt: new Date().toISOString() })
    preference.writeCloudBackupPreference(session, 'enabled')
  })
  const countCloudRequests = () => apiRequests.filter(item => item.path.startsWith('/api/ma-professor/cloud-backup/')).length
  const beforeReminder = countCloudRequests()
  await page.clock.fastForward(30_000)
  const reminder = page.getByRole('dialog', { name: 'Tem alterações por guardar. Deseja guardar o seu progresso?', exact: true })
  await reminder.waitFor({state:'visible'})
  assert.equal(countCloudRequests(),beforeReminder)
  assert.deepEqual(await reminder.getByRole('button').allTextContents(),['Guardar agora','Agora não'])
  for (const width of [1366,390]) {
    await page.setViewportSize({width,height:900})
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth <= innerWidth),true)
    assert.equal(await reminder.getByRole('button',{name:'Agora não',exact:true}).isVisible(),true)
  }
  await page.setViewportSize({width:1366,height:900})
  await reminder.getByRole('button',{name:'Agora não',exact:true}).click()
  await page.clock.fastForward(60_000)
  assert.equal(await reminder.count(),0)
  assert.equal(countCloudRequests(),beforeReminder)
  await page.clock.fastForward(279*60_000)
  await reminder.waitFor({state:'visible'})
  await reminder.getByRole('button',{name:'Guardar agora',exact:true}).click()
  const reminderPreview=reminder.getByRole('group',{name:'Dados que vão ser enviados',exact:true})
  await reminderPreview.waitFor({state:'visible'})
  assert.equal(countCloudRequests(),beforeReminder)
  cloudWorker.advance(30_000)
  await reminderPreview.getByRole('checkbox').check()
  await reminderPreview.getByRole('button',{name:'Confirmar e enviar para a nuvem',exact:true}).click()
  await page.getByRole('status').filter({hasText:'Cópia online guardada e verificada.'}).waitFor({state:'visible'})
  assert.equal(await reminder.count(),0)
  assert.ok(countCloudRequests()>beforeReminder)
  await cloudPanel.getByRole('button',{name:'Desativar lembretes de cópia',exact:true}).click()
  await page.clock.fastForward(30_000)
  cloudWorker.advance(30_000)

  // Reopening must lose only the memory key and preserve the explicit choice.
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.getByRole('complementary', { name: 'Navegação completa do MA-Professor' })
    .getByRole('button').filter({ hasText: 'Definições' }).click()
  await page.getByRole('button', { name: /Segurança e recuperação/ }).click()
  await unlock.waitFor({ state: 'visible' })
  const beforeSecondUnlock = await readCloudSession()
  assert.equal(beforeSecondUnlock.keyAvailable, false)
  assert.equal(beforeSecondUnlock.preference, 'disabled')
  await unlock.getByLabel('Password pessoal').fill(PERSONAL_PASSWORD)
  await unlock.getByRole('button', { name: 'Confirmar password', exact: true }).click()
  await unlock.waitFor({ state: 'hidden' })
  assert.notEqual((await readCloudSession()).token, beforeSecondUnlock.token)
  assert.equal((await readCloudSession()).preference, 'disabled')
  await backupPreview.waitFor({ state: 'visible' })
  assert.equal(await uploadPreparedBackupButton.isEnabled(), false)
  await backupPreview.getByRole('button', { name: 'Cancelar', exact: true }).click()
  assert.equal(await page.getByText('A sessão já não é válida.', { exact: true }).count(), 0)
  assert.deepEqual(await persistedLesson(page), afterReload)

  // Another tab may replace persisted credentials before this mounted tab catches up.
  // Its genuine 401 must still open confirmation for the session used by its controls.
  const otherTabToken = 'session-from-another-tab'
  await page.evaluate(async token => {
    const storage = await import('/src/components/ma-professor/access/accessStorage.ts')
    storage.saveMAProfessorAccessSession({ ...storage.readMAProfessorAccessSession(), token })
  }, otherTabToken)
  cloudWorker.setToken(otherTabToken)
  await prepareBackupButton.click()
  await cloudPanel.getByText('Dados que vão ser enviados', { exact: true }).waitFor({ state: 'visible' })
  await uploadConfirmation.check()
  await uploadPreparedBackupButton.click()
  await unlock.waitFor({ state: 'visible' })
  await unlock.getByLabel('Password pessoal').fill(PERSONAL_PASSWORD)
  await unlock.getByRole('button', { name: 'Confirmar password', exact: true }).click()
  await unlock.waitFor({ state: 'hidden' })
  assert.equal(await uploadPreparedBackupButton.isEnabled(), false)
  assert.equal(await uploadConfirmation.isChecked(), false)
  assert.equal((await readCloudSession()).preference, 'disabled')
  await cloudPanel.getByRole('status').filter({ hasText: 'Reveja o quadro e confirme o envio da cópia preparada.' }).waitFor({ state: 'visible' })
  assert.deepEqual(await persistedLesson(page), afterReload)

  // An unchanged preview, reviewed again after reauthentication, can become fully saved.
  await uploadConfirmation.check()
  await uploadPreparedBackupButton.click()
  await page.getByText(/Cópia de segurança cifrada, enviada e confirmada no servidor como revisão \d+\./).waitFor({ state: 'visible' })
  const finalTrust = await page.evaluate(async () => {
    const storage = await import('/src/components/ma-professor/access/accessStorage.ts')
    const trust = await import('/src/components/ma-professor/sync/cloudBackupTrust.ts')
    return trust.readMAProfessorCloudBackupTrust(storage.readMAProfessorAccessSession())
  })
  assert.equal(finalTrust.dirtyAt, null, 'Quando os dados atuais coincidem com o quadro enviado, a cópia fica atualizada.')
  assert.deepEqual(await persistedLesson(page), afterReload)

  await page.evaluate(async () => {
    const {
      clearMAProfessorStoredAccess,
      readMAProfessorStoredAccess
    } = await import(
      '/src/components/ma-professor/access/accessStorage.ts'
    )

    const {
      logoutMAProfessorAccess
    } = await import(
      '/src/components/ma-professor/access/accessApi.ts'
    )

    const stored =
      readMAProfessorStoredAccess()

    if (!stored) {
      throw new Error(
        'A sessão E2E devia existir antes do logout.'
      )
    }

    await logoutMAProfessorAccess(
      stored.token,
      stored.deviceId
    )

    clearMAProfessorStoredAccess()
  })

  await page.reload({
    waitUntil:
      'domcontentloaded'
  })

  await page
    .getByRole(
      'button',
      {
        name:
          'Já tenho acesso',
        exact:
          true
      }
    )
    .first()
    .click()

  await waitHeading(
    page,
    'Aceder à sua conta MA-Professor'
  )

  await page
    .getByLabel(
      'Email',
      {
        exact:
          true
      }
    )
    .fill(
      EMAIL
    )

  await page
    .getByLabel(
      'Password pessoal',
      {
        exact:
          true
      }
    )
    .fill(
      PERSONAL_PASSWORD
    )

  await page
    .getByRole(
      'button',
      {
        name:
          'Entrar',
        exact:
          true
      }
    )
    .click()

  await page.waitForFunction(
    () =>
      Boolean(
        window.localStorage.getItem(
          'ma-professor-access-v1'
        )
      )
  )

  const afterOpaqueLogin =
    await persistedLesson(
      page
    )

  assert.equal(
    afterOpaqueLogin.matchCount,
    1
  )
  assert.equal(
    afterOpaqueLogin.duplicates,
    1
  )
  assert.equal(
    afterOpaqueLogin.lesson?.summary,
    SUMMARY
  )

  await page.getByRole('complementary', { name: 'Navegação completa do MA-Professor' })
    .getByRole('button').filter({ hasText: 'Definições' }).click()
  await page.getByRole('button', { name: 'Licença Acesso, validade e renovação', exact: true }).click()
  await waitHeading(page, 'Escolha o período de acesso')
  for (const width of [1366, 390]) {
    await page.setViewportSize({ width, height: 900 })
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
    await page.getByRole('button').filter({ hasText: 'Continuar gratuitamente' }).click()
    await waitHeading(page, 'Pedido de acesso gratuito enviado')
    await page.getByRole('dialog').getByRole('button', { name: 'OK', exact: true }).click()
    for (const [label, amount] of [['Apoio Fundador · 30 dias', '3,49 €'], ['Apoio Fundador · Ano letivo', '15 €']]) {
      await page.getByRole('button').filter({ hasText: label }).click()
      await checkPaymentDialog(page, amount, width)
    }
  }
  assert.deepEqual(apiRequests.filter(item => item.requestedPlan).map(item => item.requestedPlan), [
    'courtesy_30_days', 'paid_30_days', 'school_year',
    'courtesy_30_days', 'paid_30_days', 'school_year'
  ])

  assert.ok(apiRequests.some(item =>
    item.path === '/api/ma-professor/access/request'
  ))
  assert.ok(apiRequests.some(item =>
    item.path === '/api/ma-professor/access/opaque/enroll/start'
  ))
  assert.ok(apiRequests.some(item =>
    item.path === '/api/ma-professor/access/opaque/enroll/finish'
  ))
  assert.ok(apiRequests.some(item =>
    item.path === '/api/ma-professor/access/activate'
  ))
  assert.ok(apiRequests.some(item =>
    item.path === '/api/ma-professor/access/logout'
  ))
  assert.ok(apiRequests.some(item =>
    item.path === '/api/ma-professor/access/opaque/login/start'
  ))
  assert.ok(apiRequests.some(item =>
    item.path === '/api/ma-professor/access/opaque/login/finish'
  ))
  assert.ok(apiRequests.some(item =>
    item.path === '/api/ma-professor/access/account/verify'
  ))
  assert.deepEqual(pageErrors, [])

  console.log('MA-Professor browser critical path: OK')
} catch (error) {
  if (page) {
    console.error(
      'MA_PROFESSOR_E2E_DIAGNOSTIC=' +
      await diagnostic(page, apiRequests, pageErrors)
    )
  }
  console.error(server.logs())
  throw error
} finally {
  if (browser) await browser.close()
  await stopVite(server.child)
  cloudWorker.close()
}
