import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { dirname, join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'

import { chromium } from 'playwright'

const HOST = '127.0.0.1'
const PORT = 4175
const BASE_URL = `http://${HOST}:${PORT}`
const EMAIL = 'e2e.professor@example.test'
const TOKEN = 'e2e-browser-session-token'
const DEVICE_ID = 'e2e-unified-navigation-device'
const SUMMARY = 'Sumário E2E persistido após reload.'
const FIXED_NOW = '2026-09-21T09:30:00+01:00'

const root = join(
  dirname(fileURLToPath(import.meta.url)),
  '..',
  '..'
)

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

  await page.route('**/api/ma-professor/**', async route => {
    const request = route.request()
    const path = new URL(request.url()).pathname
    requests.push({ method: request.method(), path })

    if (path === '/api/ma-professor/access/account/verify') {
      return fulfilJson(route, {
        success: true,
        email: EMAIL,
        license
      })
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

async function waitForBrowserData(page, check, argument) {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const result = await page.evaluate(check, argument)
    if (result) return result
    await delay(50)
  }
  throw new Error('Os dados locais não ficaram disponíveis a tempo.')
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
  await waitText(page, '10385 — Expressão Dramática')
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
  await waitHeading(page, 'Está a começar a meio do ano?')
  await page.getByRole('button', { name: 'Compreendi. Entrar no Diário sem importar' }).click()
  await page.getByRole('button', { name: 'Importar histórico', exact: true }).waitFor()
}

async function summaryEditor(page) {
  const label = page.getByText('Sumário', { exact: true }).last()
  await label.waitFor({ state: 'visible' })
  const section = label.locator('xpath=ancestor::section[1]')
  const textarea = section.locator('textarea').first()
  await textarea.waitFor({ state: 'visible' })
  return { section, textarea }
}

async function assertSingleDailyWeek(page) {
  const daily = page.locator('.ma-professor-unified-daily')
  await daily.getByRole('button', { name: 'Semana anterior', exact: true }).first().waitFor()
  assert.equal(await daily.getByRole('button', { name: 'Semana anterior', exact: true }).count(), 1, 'only one weekly grid may be visible')
  assert.equal(await daily.getByRole('button', { name: 'Semana seguinte', exact: true }).count(), 1, 'weekly navigation must not be duplicated')
  for (const name of ['Desfazer', 'Refazer']) {
    const button = daily.getByRole('button', { name, exact: true })
    await button.waitFor()
    await button.getByText(name, { exact: true }).waitFor()
    const bounds = await button.boundingBox()
    const presentation = await button.evaluate(element => ({
      opacity: Number(getComputedStyle(element).opacity),
      viewportWidth: innerWidth
    }))
    assert.ok(bounds && bounds.height >= 40 && bounds.width >= 96, 'history buttons must have a readable label and a usable click target')
    assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= presentation.viewportWidth, 'history buttons must fit on desktop and mobile')
    assert.ok(presentation.opacity >= 0.75, 'history controls must remain legible when disabled')
  }
}

async function assertSubmissionShortcuts(page) {
  const search = page.getByLabel('Pesquisa', { exact: true })
  for (const [label, state] of [['Sem sumário', 'missing_summary'], ['Por submeter', 'pending'], ['Submetidos', 'submitted'], ['Total', '']]) {
    await search.fill('Filtro fictício sem correspondência')
    const card = page.getByRole('button', { name: new RegExp(`^${label} `) })
    await card.click()
    await page.waitForFunction(() => {
      const target = document.querySelector('h2[tabindex="-1"]')
      return target && document.activeElement === target &&
        [...document.querySelectorAll('button[aria-controls]')].every(button => !button.disabled)
    })
    assert.equal(await search.inputValue(), '')
    assert.equal(await page.getByRole('combobox', { name: /^Estado\b/ }).inputValue(), state)
    assert.equal(await card.getAttribute('aria-pressed'), 'true')
    const count = Number(await card.locator('span').nth(1).textContent())
    const results = page.getByRole('heading', { name: `${count} ${count === 1 ? 'aula encontrada' : 'aulas encontradas'}`, exact: true })
    const bounds = await results.boundingBox()
    assert.ok(bounds && bounds.y >= 0 && bounds.y < 900, `${label}: results must be on screen`)
  }
  const total = page.getByRole('button', { name: /^Total / })
  await total.focus()
  await total.press('Enter')
  assert.equal(await page.locator('h2[tabindex="-1"]').evaluate(node => node === document.activeElement), true)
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
const evidence = []
const destinations = [
  'Sumários / GIAE', 'Avaliações', 'Planificações',
  'Turmas e alunos', 'Faltas e recuperações', 'Horários',
  'Definições'
]

function primary(page) {
  return page.getByRole('navigation', { name: 'Navegação principal do MA-Professor', exact: true })
}

async function openDestination(page, label, width) {
  let navigation
  if (width < 1280) {
    await page.getByRole('button', { name: 'Abrir navegação completa do MA-Professor' }).click()
    navigation = page.getByRole('dialog', { name: 'Navegação completa do MA-Professor' })
  } else {
    navigation = page.getByRole('complementary', { name: 'Navegação completa do MA-Professor' })
  }
  await navigation.getByRole('button').filter({ hasText: label }).click()
}

async function assertSingleNavigation(page) {
  assert.equal(await page.getByRole('navigation', { name: 'Navegação do MA-Professor', exact: true }).count(), 0)
  assert.equal(await page.getByRole('navigation', { name: 'Navegação móvel do MA-Professor', exact: true }).count(), 0)
  assert.equal(await page.locator('button[title="Em breve"]').count(), 0)
}

try {
  await waitForVite(server)
  browser = await chromium.launch({ headless: true, executablePath: process.env.MA_PROFESSOR_CHROMIUM_PATH })
  const context = await browser.newContext({ locale: 'pt-PT', timezoneId: 'Europe/Lisbon', viewport: { width: 1366, height: 900 } })
  page = await context.newPage()
  await page.clock.setFixedTime(new Date(FIXED_NOW))
  page.setDefaultTimeout(20_000)
  page.on('pageerror', error => pageErrors.push(error.message))
  apiRequests = await installOfflineApi(page)

  await page.addInitScript(
    ({
      token,
      email,
      deviceId,
      storedLicense
    }) => {
      window.localStorage.setItem(
        'ma-professor-access-v1',
        JSON.stringify({
          token,
          email,
          deviceId,
          license:
            storedLicense
        })
      )
    },
    {
      token:
        TOKEN,
      email:
        EMAIL,
      deviceId:
        DEVICE_ID,
      storedLicense:
        license
    }
  )

  await page.goto(
    `${BASE_URL}/produtos/ma-professor`,
    {
      waitUntil:
        'domcontentloaded'
    }
  )

  await selectSchool(page)
  await openDestination(page, 'Definições', 1366)
  await page.getByRole('button', { name: /Segurança e recuperação/ }).click()
  await page.getByRole('button', { name: 'Escolher cópia do dispositivo' }).waitFor()
  await primary(page).getByRole('button', { name: 'Menu', exact: false }).click()
  await configureMinimumSetup(page)

  for (const width of [1366, 1024, 390]) {
    await page.setViewportSize({ width, height: 900 })
    await assertSingleDailyWeek(page)
    assert.equal(await page.getByRole('button', { name: 'Desfazer', exact: true }).isDisabled(), true)
    assert.equal(await page.getByRole('button', { name: 'Refazer', exact: true }).isDisabled(), true)
  }
  await page.setViewportSize({ width: 1366, height: 900 })

  const editor = await summaryEditor(page)
  await editor.textarea.fill(SUMMARY)
  await editor.section.getByRole('button', { name: 'Guardar', exact: true }).click()
  await waitText(page, 'Aula, sumário, faltas e avaliações guardados.')
  assert.equal((await persistedLesson(page)).matchCount, 1)
  evidence.push('onboarding, segurança em Definições antes da conclusão, sumário guardado')

  const historySummary = SUMMARY + ' Alteração para testar Desfazer e Refazer.'
  await editor.textarea.fill(historySummary)
  await editor.section.getByRole('button', { name: 'Guardar', exact: true }).click()
  await waitText(page, 'Aula, sumário, faltas e avaliações guardados.')
  for (const [action, expected] of [['Desfazer', SUMMARY], ['Refazer', historySummary], ['Desfazer', SUMMARY]]) {
    await page.getByRole('button', { name: action, exact: true }).click()
    await page.waitForFunction(expectedSummary =>
      [...document.querySelectorAll('textarea')].some(item => item.value === expectedSummary), expected)
    await waitForBrowserData(page, async expectedSummary => {
      const { openMAProfessorDatabase } = await import('/src/components/ma-professor/db.ts')
      return (await (await openMAProfessorDatabase()).lessons.toArray()).some(lesson => lesson.summary === expectedSummary)
    }, expected)
    await assertSingleDailyWeek(page)
  }
  assert.equal((await persistedLesson(page)).matchCount, 1)
  assert.equal((await persistedLesson(page)).duplicates, 1)
  evidence.push('grelha semanal única a 1366/1024/390px; Desfazer/Refazer visíveis, inativos sem histórico e reversão/refação do sumário na interface e na base local')

  // Complete the fixture after testing real onboarding; no production data or API is used.
  await page.evaluate(async () => {
    const { openMAProfessorDatabase } = await import('/src/components/ma-professor/db.ts')
    const db = await openMAProfessorDatabase()
    const year = (await db.academicYears.toArray()).find(item => item.active)
    const completedAt = new Date().toISOString()
    await db.academicYears.update(year.id, { setupCompletedAt: completedAt })
    await db.setupProgress.where('academicYearId').equals(year.id).modify({
      completedAt, currentStep: 'confirmation',
      completedSteps: ['academic_year', 'groups', 'subjects', 'modules', 'weekly_schedule', 'assessment_criteria', 'planifications', 'students', 'confirmation']
    })
  })
  await page.reload()
  assert.equal(await (await summaryEditor(page)).textarea.inputValue(), SUMMARY)

  // A pending lesson already has its planned number, without confirmed progress.
  const plannedNumber = page.locator('.ma-professor-unified-daily').getByText(/^Lição \d+(?:–\d+)? · prevista$/)
  await plannedNumber.waitFor({ state: 'visible' })
  const plannedLabel = await plannedNumber.innerText()
  assert.match(await plannedNumber.getAttribute('class'), /text-slate-400/)
  const originalNumberedLesson = await page.evaluate(async summary => {
    const { openMAProfessorDatabase } = await import('/src/components/ma-professor/db.ts')
    const { lessonRepository } = await import('/src/components/ma-professor/lessons/lessonRepository.ts')
    const db = await openMAProfessorDatabase()
    const lesson = (await db.lessons.toArray()).find(row => row.summary === summary)
    await lessonRepository.markGIAESubmittedExplicit(lesson.id, lesson.updatedAt)
    return lesson
  }, SUMMARY)
  await page.reload()
  const confirmedNumber = page.locator('.ma-professor-unified-daily').getByText(plannedLabel.replace(' · prevista', ''), { exact: true })
  await confirmedNumber.waitFor({ state: 'visible' })
  assert.match(await confirmedNumber.getAttribute('class'), /text-emerald-300/)
  await page.evaluate(async original => {
    const { openMAProfessorDatabase } = await import('/src/components/ma-professor/db.ts')
    await (await openMAProfessorDatabase()).lessons.put(original)
  }, originalNumberedLesson)
  await page.reload()
  await page.locator('.ma-professor-unified-daily').getByText(plannedLabel, { exact: true }).waitFor({ state: 'visible' })
  evidence.push('numeração prevista cinzenta, confirmação GIAE verde sem mudar o número, e regresso a pendente após reload')

  // A failed save must keep the Daily editor and its draft on screen.
  const draftEditor = await summaryEditor(page)
  const navigationDraft = SUMMARY + ' Alteração antes de navegar.'
  await draftEditor.textarea.fill(navigationDraft)
  await page.evaluate(async () => {
    const { dailyWorkspaceRepository } = await import('/src/components/ma-professor/daily/dailyWorkspaceRepository.ts')
    window.__originalSaveLesson = dailyWorkspaceRepository.saveLesson
    dailyWorkspaceRepository.saveLesson = async () => { throw new Error('Falha de gravação simulada no teste') }
  })
  page.once('dialog', dialog => dialog.dismiss())
  await openDestination(page, 'Sumários / GIAE', 1366)
  assert.equal(await draftEditor.textarea.inputValue(), navigationDraft)
  assert.equal(await primary(page).getByRole('button', { name: /Hoje/ }).getAttribute('aria-current'), 'page')
  await page.evaluate(async () => {
    const { dailyWorkspaceRepository } = await import('/src/components/ma-professor/daily/dailyWorkspaceRepository.ts')
    dailyWorkspaceRepository.saveLesson = window.__originalSaveLesson
    delete window.__originalSaveLesson
  })
  await openDestination(page, 'Sumários / GIAE', 1366)
  await page.getByRole('heading', { name: 'Sumários / GIAE', exact: true }).waitFor()
  const autoSaved = await page.evaluate(async expected => {
    const { openMAProfessorDatabase } = await import('/src/components/ma-professor/db.ts')
    const db = await openMAProfessorDatabase()
    return (await db.lessons.toArray()).some(lesson => lesson.summary === expected)
  }, navigationDraft)
  assert.equal(autoSaved, true)
  await primary(page).getByRole('button', { name: /Hoje/ }).click()
  const resetEditor = await summaryEditor(page)
  await resetEditor.textarea.fill(SUMMARY)
  await resetEditor.section.getByRole('button', { name: 'Guardar', exact: true }).click()
  await waitText(page, 'Aula, sumário, faltas e avaliações guardados.')
  await waitForBrowserData(page, async summary => {
    const { openMAProfessorDatabase } = await import('/src/components/ma-professor/db.ts')
    return (await (await openMAProfessorDatabase()).lessons.toArray()).some(item => item.summary === summary)
  }, SUMMARY)
  evidence.push('navegação bloqueada quando a gravação falha; gravação automática ao sair quando recupera')

  // Recover real Daily drafts from the backup warning, including another week on mobile.
  const localDraftSummary = 'Rascunho E2E da aula atual.'
  const futureDraftSummary = 'Rascunho E2E de outra semana.'
  const recoveryEditor = await summaryEditor(page)
  await recoveryEditor.textarea.fill(localDraftSummary)
  const recoveryDraft = await waitForBrowserData(page, async () => {
    const { listMAProfessorDailyDrafts } = await import('/src/components/ma-professor/daily/dailyDraftStorage.ts')
    return (await listMAProfessorDailyDrafts('e2e.professor@example.test')).find(item => item.lesson.summary === 'Rascunho E2E da aula atual.') || false
  })
  await recoveryEditor.textarea.fill(SUMMARY)
  await waitForBrowserData(page, async () => {
    const { countMAProfessorDailyDrafts } = await import('/src/components/ma-professor/daily/dailyDraftStorage.ts')
    return await countMAProfessorDailyDrafts('e2e.professor@example.test') === 0
  })
  await page.evaluate(async ({ draft, futureSummary }) => {
    const { openMAProfessorDatabase } = await import('/src/components/ma-professor/db.ts')
    const { saveMAProfessorDailyDraft } = await import('/src/components/ma-professor/daily/dailyDraftStorage.ts')
    const db = await openMAProfessorDatabase()
    const lesson = await db.lessons.get(draft.lessonId)
    await db.lessons.add({ ...lesson, id: 'backup-draft-other-week', date: '2026-09-29', origin: 'extra', scheduleSlotId: null })
    await saveMAProfessorDailyDraft(draft)
    const futureLesson = { ...draft.lesson, summary: futureSummary }
    await saveMAProfessorDailyDraft({ ...draft, lessonId: 'backup-draft-other-week', date: '2026-09-29', lesson: futureLesson,
      draftSignature: JSON.stringify({ ...JSON.parse(draft.draftSignature), lesson: futureLesson }) })
  }, { draft: recoveryDraft, futureSummary: futureDraftSummary })
  await page.setViewportSize({ width: 390, height: 900 })
  await openDestination(page, 'Definições', 390)
  await page.getByRole('button', { name: /Segurança e recuperação/ }).click()
  const cloudBackupPanel = page.locator('.ma-professor-cloud-backup-panel')
  const localBackupPanel = page.getByRole('heading', { name: 'Descarregar cópia de segurança para o seu dispositivo', exact: true }).locator('..')
  await cloudBackupPanel.getByText(/Existem 2 aulas com alterações por guardar/).waitFor()
  await localBackupPanel.getByText(/Existem 2 aulas com alterações por guardar/).waitFor()
  const futureDraftLink = cloudBackupPanel.getByRole('button', { name: /29\/09\/2026 .*11.º E.*Área de Expressões.*Abrir em Hoje/ })
  await futureDraftLink.click()
  await page.waitForFunction(expected => [...document.querySelectorAll('textarea')].some(item => item.value === expected), futureDraftSummary)
  const futureRecoveryEditor = await summaryEditor(page)
  assert.equal(await futureRecoveryEditor.textarea.inputValue(), futureDraftSummary)
  await futureRecoveryEditor.section.getByRole('button', { name: 'Guardar', exact: true }).click()
  await waitText(page, 'Aula, sumário, faltas e avaliações guardados.')
  await openDestination(page, 'Definições', 390)
  await page.getByRole('button', { name: /Segurança e recuperação/ }).click()
  await cloudBackupPanel.getByText(/Existe 1 aula com alterações por guardar/).waitFor()
  await localBackupPanel.getByText(/Existe 1 aula com alterações por guardar/).waitFor()
  assert.equal(await page.getByRole('button', { name: /29\/09\/2026 .*Abrir em Hoje/ }).count(), 0)
  await localBackupPanel.getByRole('button', { name: /21\/09\/2026 .*Abrir em Hoje/ }).click()
  await page.waitForFunction(expected => [...document.querySelectorAll('textarea')].some(item => item.value === expected), localDraftSummary)
  const currentRecoveryEditor = await summaryEditor(page)
  await currentRecoveryEditor.textarea.fill(SUMMARY)
  await waitForBrowserData(page, async () => {
    const { countMAProfessorDailyDrafts } = await import('/src/components/ma-professor/daily/dailyDraftStorage.ts')
    return await countMAProfessorDailyDrafts('e2e.professor@example.test') === 0
  })
  await page.evaluate(async () => {
    const { openMAProfessorDatabase } = await import('/src/components/ma-professor/db.ts')
    await (await openMAProfessorDatabase()).lessons.delete('backup-draft-other-week')
  })
  assert.equal((await persistedLesson(page)).matchCount, 1)
  evidence.push('avisos nas cópias online e local com data, hora, turma e disciplina; ligações de ambas recuperam a aula exata em mobile; guardar atualiza as duas listas')

  for (const width of [1366, 1024, 390]) {
    await page.setViewportSize({ width, height: 900 })
    for (const label of destinations) {
      await openDestination(page, label, width)
      const heading = label === 'Horários' ? 'Horário e calendário escolar' : label
      await page.getByRole('heading', { name: heading, exact: true }).first().waitFor()
      await assertSingleNavigation(page)
      if (label === 'Sumários / GIAE') {
        await page.getByRole('button', { name: 'Exportar sumários', exact: true }).waitFor()
        await assertSubmissionShortcuts(page)
      }
      if (label === 'Restaurar dados') await page.getByRole('button', { name: 'Escolher cópia do dispositivo' }).waitFor()
      if (width >= 1280) {
        const selected = page.getByRole('complementary', { name: 'Navegação completa do MA-Professor' }).getByRole('button').filter({ hasText: label })
        assert.equal(await selected.getAttribute('aria-current'), 'page')
      }
      await primary(page).getByRole('button', { name: 'Menu', exact: false }).click()
      await waitHeading(page, 'Tudo o que não precisa todos os dias.')
      // Cards and sidebar must open the same destination using the same state.
      await page.getByRole('main').getByRole('button', { name: label, exact: true }).click()
      await page.getByRole('heading', { name: heading, exact: true }).first().waitFor()
      await page.getByRole('button', { name: '← Menu', exact: true }).click()
      await waitHeading(page, 'Tudo o que não precisa todos os dias.')
    }
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1)
    assert.equal(overflow, false, `menu overflow at ${width}`)
    if (process.env.MA_NAVIGATION_SCREENSHOTS) {
      await page.screenshot({ path: `${process.env.MA_NAVIGATION_SCREENSHOTS}/navigation-${width}.png`, fullPage: true })
    }
    evidence.push(`todos os destinos pela barra lateral e pelo Menu: ${width}px`)
    console.log(evidence.at(-1))
  }

  // Restore is intentionally absent from standalone navigation and remains inside Settings.
  await page.setViewportSize({ width: 390, height: 900 })
  await page.getByRole('button', { name: 'Abrir navegação completa do MA-Professor' }).click()
  const mobileNavigation = page.getByRole('dialog', { name: 'Navegação completa do MA-Professor' })
  assert.equal(
    await mobileNavigation.getByRole('button').filter({ hasText: 'Restaurar dados' }).count(),
    0
  )
  await mobileNavigation.getByRole('button', { name: 'Fechar navegação' }).click()

  await openDestination(page, 'Definições', 390)
  await page.getByRole('button', { name: /Segurança e recuperação/ }).click()
  await page.getByRole('button', { name: 'Escolher cópia do dispositivo' }).waitFor()
  await page.getByRole('button', { name: /Perfil e regras/ }).click()
  await page.getByRole('button', { name: /Perfil e regras/ }).waitFor()
  await page.getByRole('button', { name: /Corrigir configuração inicial/ }).click()
  await waitHeading(page, 'Corrigir configuração')
  await page.getByRole('button', { name: '← Menu', exact: true }).click()
  await waitHeading(page, 'Tudo o que não precisa todos os dias.')
  evidence.push('Corrigir configuração inicial dentro de Definições, entre Pesquisa e Licença')

  await page.setViewportSize({ width: 1366, height: 900 })
  await primary(page).getByRole('button', { name: 'Calendário', exact: false }).click()
  await page.getByRole('button', { name: '+ Aula extra', exact: true }).click()
  const extra = page.getByRole('dialog', { name: 'Antecipar aula', exact: true })
  await extra.waitFor()
  // The default Monday time overlaps the existing lesson. Exercise the reported
  // regression on an actually empty Tuesday, outside this subject's timetable.
  await extra.locator('input[type="date"]').fill('2026-09-22')
  const beforeAnticipation = await page.evaluate(async () => {
    const { openMAProfessorDatabase } = await import('/src/components/ma-professor/db.ts')
    const db = await openMAProfessorDatabase()
    const lessons = await db.lessons.toArray()
    return {
      total: lessons.length,
      displaced: lessons.filter(item => Boolean(item.scheduleOriginalPosition)).length,
      extras: lessons.filter(item => item.origin === 'extra').length
    }
  })
  await extra.getByPlaceholder('Conteúdos, atividade ou trabalho previsto para a aula.').fill('Antecipação de navegação')
  page.once('dialog', dialog => dialog.dismiss())
  await extra.getByRole('button', { name: 'Fechar criação da aula extra' }).click()
  assert.equal(await extra.isVisible(), true, 'cancelled discard must retain the anticipation draft')
  await extra.getByRole('button', { name: 'Criar antecipação', exact: true }).click()
  await extra.waitFor({ state: 'hidden' })
  const afterAnticipation = await page.evaluate(async () => {
    const { openMAProfessorDatabase } = await import('/src/components/ma-professor/db.ts')
    const db = await openMAProfessorDatabase()
    const lessons = await db.lessons.toArray()
    return {
      total: lessons.length,
      displaced: lessons.filter(item => Boolean(item.scheduleOriginalPosition)).length,
      extras: lessons.filter(item => item.origin === 'extra').length
    }
  })
  assert.equal(afterAnticipation.total, beforeAnticipation.total)
  assert.equal(afterAnticipation.displaced, beforeAnticipation.displaced + 1)
  assert.equal(afterAnticipation.extras, beforeAnticipation.extras)
  evidence.push('antecipação no calendário único, proteção do rascunho e carga total invariável')

  await primary(page).getByRole('button', { name: 'Hoje', exact: false }).click()
  await page.getByText('Painel do ano letivo', { exact: true }).waitFor()
  const anticipatedId = await page.evaluate(async () => {
    const { openMAProfessorDatabase } = await import('/src/components/ma-professor/db.ts')
    return (await (await openMAProfessorDatabase()).lessons.toArray()).find(lesson => lesson.plannedActivity === 'Antecipação de navegação')?.id
  })
  assert.ok(anticipatedId)
  const anticipatedButton = page.locator(`[data-lesson-id="${anticipatedId}"]`)
  const moveTarget = page.locator('[data-lesson-cell="2026-09-23T09:00"]')
  await anticipatedButton.click({ button: 'right' })
  await page.getByRole('button', { name: 'Mover ou permutar', exact: true }).click()
  await moveTarget.click()
  const movePreview = page.getByRole('dialog', { name: 'Mover esta aula?', exact: true })
  await movePreview.waitFor()
  await movePreview.getByRole('button', { name: 'Cancelar', exact: true }).click()
  await movePreview.waitFor({ state: 'hidden' })
  await anticipatedButton.click({ button: 'right' })
  await page.getByRole('button', { name: 'Mover ou permutar', exact: true }).click()
  await moveTarget.click()
  await movePreview.getByRole('button', { name: 'Só desta vez', exact: true }).click()
  await movePreview.waitFor({ state: 'hidden' })
  const movedAnticipation = await page.evaluate(async id => {
    const { openMAProfessorDatabase } = await import('/src/components/ma-professor/db.ts')
    return (await openMAProfessorDatabase()).lessons.get(id)
  }, anticipatedId)
  assert.equal(movedAnticipation.date, '2026-09-23')
  assert.equal(movedAnticipation.startTime, '09:00')
  evidence.push('grelha real: clique direito, escolha de origem e destino, cancelamento sem gravação e movimento confirmado para uma célula vazia')
  assert.equal(
    await page.getByRole('complementary', { name: 'Navegação completa do MA-Professor' })
      .getByRole('button')
      .filter({ hasText: 'Visão geral' })
      .count(),
    0
  )
  assert.equal((await persistedLesson(page)).matchCount, 1)
  await page.reload()
  assert.equal((await persistedLesson(page)).matchCount, 1)

  // Exercise ACS through the real pupil editor and mixed daily grade grid.
  await page.evaluate(async summary => {
    const { openMAProfessorDatabase } = await import('/src/components/ma-professor/db.ts')
    const { maProfessorRepository } = await import('/src/components/ma-professor/repository.ts')
    const { assessmentCriteriaBatchRepository } = await import('/src/components/ma-professor/assessmentCriteriaBatchRepository.ts')
    const { dailyCriteriaGridRepository } = await import('/src/components/ma-professor/daily/dailyCriteriaGridRepository.ts')
    const db = await openMAProfessorDatabase()
    const lesson = (await db.lessons.toArray()).find(item => item.summary === summary)
    const assignment = await db.teachingAssignments.get(lesson.teachingAssignmentId)
    const pupils = await maProfessorRepository.saveStudentsForGroup(lesson.academicYearId, assignment.groupId, [
      { number: '1', name: 'Aluno geral E2E' }, { number: '2', name: 'Aluno ACS E2E' }
    ])
    const [general] = await assessmentCriteriaBatchRepository.createSubjectSchemes({ academicYearId: lesson.academicYearId,
      teachingAssignmentIds: [assignment.id], name: 'Gerais E2E', criteria: [
        { name: 'Conhecimentos', weightPercent: 60 }, { name: 'Participação', weightPercent: 20 }, { name: 'Autonomia', weightPercent: 20 }
      ] })
    await assessmentCriteriaBatchRepository.createSubjectSchemes({ academicYearId: lesson.academicYearId,
      teachingAssignmentIds: [assignment.id], name: 'ACS E2E', profile: 'acs', criteria: [
        { name: 'Interação', weightPercent: 70 }, { name: 'Envolvimento', weightPercent: 30 }
      ] })
    await dailyCriteriaGridRepository.saveLessonGrid({ lesson, summary, activity: 'Atividade E2E', rows: pupils.map(student => ({
      studentId: student.id, attendanceStatus: 'present', scores: Object.fromEntries(general.criteria.map((criterion, index) => [criterion.id, String([16, 12, 10][index])]))
    })) })
    const secondSubject = { ...(await db.subjects.get(assignment.subjectId)), id: 'acs-second-subject', name: 'Animação Sociocultural', shortName: 'AS', code: 'AS' }
    const secondAssignment = { ...assignment, id: 'acs-second-assignment', subjectId: secondSubject.id, displayName: 'AS · 11.º E' }
    const secondModule = { ...(await db.modules.get(lesson.moduleId)), id: 'acs-second-module', teachingAssignmentId: secondAssignment.id }
    const secondLesson = { ...lesson, id: 'acs-second-lesson', teachingAssignmentId: secondAssignment.id, moduleId: secondModule.id, summary: 'Sumário AS E2E', scheduleSlotId: null, origin: 'extra' }
    await db.subjects.add(secondSubject)
    await db.teachingAssignments.add(secondAssignment)
    await db.modules.add(secondModule)
    await db.lessons.add(secondLesson)
    // A segunda disciplina ativa também precisa de horário para a configuração
    // continuar operacional e permitir regressar a Hoje após guardar o aluno.
    const originalSlot = await db.weeklyScheduleSlots.where('teachingAssignmentId').equals(assignment.id).first()
    if (!originalSlot) throw new Error('the primary teaching assignment must have a schedule slot')
    await db.weeklyScheduleSlots.add({ ...originalSlot, id: 'acs-second-schedule',
      teachingAssignmentId: secondAssignment.id, weekday: 4 })
    const [secondCriteria] = await assessmentCriteriaBatchRepository.createSubjectSchemes({ academicYearId: lesson.academicYearId,
      teachingAssignmentIds: [secondAssignment.id], name: 'AS Gerais E2E', criteria: [{ name: 'Critério AS', weightPercent: 100 }] })
    await dailyCriteriaGridRepository.saveLessonGrid({ lesson: secondLesson, summary: secondLesson.summary, activity: '', rows: pupils.map(student => ({
      studentId: student.id, attendanceStatus: 'present', scores: { [secondCriteria.criteria[0].id]: '11' }
    })) })
    window.localStorage.setItem('ma-professor-e2e-acs-fixture', JSON.stringify({ yearId: lesson.academicYearId, assignmentId: assignment.id, moduleId: lesson.moduleId,
      secondAssignmentId: secondAssignment.id, secondModuleId: secondModule.id,
      pupilId: pupils[1].id, normalId: pupils[0].id, lessonId: lesson.id, date: lesson.date }))
  }, SUMMARY)
  await page.reload()
  await openDestination(page, 'Turmas e alunos', 1366)
  const pupilCard = page.locator('article').filter({ hasText: 'Aluno ACS E2E' })
  await pupilCard.getByRole('button', { name: 'Editar', exact: true }).click()
  const pupilEditor = page.locator('article').filter({ has: page.getByRole('group', { name: 'Critérios ACS por disciplina', exact: true }) })
  await pupilEditor.getByRole('checkbox', { name: 'Área de Expressões', exact: true }).check()
  assert.equal(await pupilEditor.getByRole('checkbox', { name: 'Animação Sociocultural', exact: true }).isChecked(), false)
  const confirmation = page.waitForEvent('dialog').then(async dialog => {
    const message = dialog.message()
    await dialog.dismiss()
    return message
  })
  await pupilEditor.getByRole('button', { name: 'Guardar', exact: true }).click()
  const confirmationMessage = await confirmation
  assert.match(confirmationMessage, /eliminar todas as avaliações/)
  assert.match(confirmationMessage, /UFCD\/UC\/módulo em curso/)
  assert.equal(await pupilEditor.isVisible(), true)
  const cancelledProfile = await page.evaluate(async () => {
    const { openMAProfessorDatabase } = await import('/src/components/ma-professor/db.ts')
    const fixture = JSON.parse(window.localStorage.getItem('ma-professor-e2e-acs-fixture'))
    return (await (await openMAProfessorDatabase()).students.get(fixture.pupilId)).assessmentProfilesByAssignment?.[fixture.assignmentId] ?? 'general'
  })
  assert.equal(cancelledProfile, 'general')
  // Saving produces a new snapshot timestamp, as it does with a running clock.
  await page.clock.setFixedTime(new Date('2026-09-21T09:30:01+01:00'))
  page.once('dialog', dialog => dialog.accept())
  await pupilEditor.getByRole('button', { name: 'Guardar', exact: true }).click()
  await page.getByText('Os dados de Aluno ACS E2E foram guardados.', { exact: true }).waitFor()
  await pupilEditor.waitFor({ state: 'hidden' })
  await page.waitForFunction(async () => {
    const { openMAProfessorDatabase } = await import('/src/components/ma-professor/db.ts')
    const fixture = JSON.parse(window.localStorage.getItem('ma-professor-e2e-acs-fixture'))
    return (await (await openMAProfessorDatabase()).students.get(fixture.pupilId))?.assessmentProfilesByAssignment?.[fixture.assignmentId] === 'acs'
  })
  const navigationDialogs = []
  const handleNavigationDialog = async dialog => {
    navigationDialogs.push(dialog.message())
    await dialog.accept()
  }
  page.on('dialog', handleNavigationDialog)
  await primary(page).getByRole('button', { name: 'Hoje', exact: false }).click()
  await page.getByText('Painel do ano letivo', { exact: true }).waitFor()
  page.off('dialog', handleNavigationDialog)
  assert.deepEqual(navigationDialogs, [], 'a saved ACS edit must not trigger an unsaved-work warning')
  const scheduledLesson = page.getByRole('button', { name: /11\.º E · AE.*10385.*Componente letiva/ }).first()
  await scheduledLesson.click()
  assert.equal(await (await summaryEditor(page)).textarea.inputValue(), SUMMARY)
  const details = page.getByRole('button', { name: /^(Detalhes|Ocultar detalhes)$/ })
  await details.waitFor()
  if (await details.textContent() === 'Detalhes') await details.click()
  const knowledge = page.getByLabel('Conhecimentos de Aluno geral E2E', { exact: true })
  await knowledge.waitFor()
  assert.equal(await knowledge.inputValue(), '16')
  assert.equal(await page.getByLabel('Conhecimentos de Aluno ACS E2E', { exact: true }).isDisabled(), true)
  assert.equal(await page.getByLabel('Interação de Aluno geral E2E', { exact: true }).isDisabled(), true)
  const interaction = page.getByLabel('Interação de Aluno ACS E2E', { exact: true })
  assert.equal(await interaction.inputValue(), '')
  await interaction.selectOption('18')
  await page.getByLabel('Envolvimento de Aluno ACS E2E', { exact: true }).selectOption('10')
  await (await summaryEditor(page)).section.getByRole('button', { name: 'Guardar', exact: true }).click()
  await waitText(page, 'Aula, sumário, faltas e avaliações guardados.')
  await page.waitForFunction(async () => {
    const { assessmentWorkspaceRepository } = await import('/src/components/ma-professor/assessments/assessmentWorkspaceRepository.ts')
    const fixture = JSON.parse(window.localStorage.getItem('ma-professor-e2e-acs-fixture'))
    const snapshot = await assessmentWorkspaceRepository.getWorkspace(fixture.yearId, { teachingAssignmentId: fixture.assignmentId, moduleId: fixture.moduleId })
    return snapshot.studentRows.find(row => row.student.id === fixture.pupilId)?.gradeSummary.provisionalAverage === 15.6 &&
      snapshot.studentRows.find(row => row.student.id === fixture.normalId)?.gradeSummary.provisionalAverage === 14
  })
  await page.reload()
  await primary(page).getByRole('button', { name: 'Hoje', exact: false }).waitFor()
  const reopenedAcsScore = await page.evaluate(async () => {
    const { dailyCriteriaGridRepository } = await import('/src/components/ma-professor/daily/dailyCriteriaGridRepository.ts')
    const fixture = JSON.parse(window.localStorage.getItem('ma-professor-e2e-acs-fixture'))
    const grid = await dailyCriteriaGridRepository.getLessonGrid(fixture.lessonId)
    const criterion = grid.criteria.find(item => item.name === 'Interação')
    return grid.scoresByStudentId[fixture.pupilId]?.[criterion.id]
  })
  assert.equal(reopenedAcsScore, 18, 'ACS score remains persisted after reopening the database')
  await primary(page).getByRole('button', { name: 'Hoje', exact: false }).click()
  await scheduledLesson.click()
  assert.equal(await (await summaryEditor(page)).textarea.inputValue(), SUMMARY)
  await details.waitFor()
  if (await details.textContent() === 'Detalhes') await details.click()
  await page.getByLabel('Interação de Aluno ACS E2E', { exact: true }).waitFor()
  await page.waitForFunction(() => document.querySelector('select[aria-label="Interação de Aluno ACS E2E"]')?.value === '18')
  assert.equal(await page.getByLabel('Interação de Aluno ACS E2E', { exact: true }).inputValue(), '18')
  await openDestination(page, 'Critérios', 1366)
  await page.getByLabel('Tipo de critérios').selectOption('acs')
  await page.getByText('Interação', { exact: true }).first().waitFor()
  await page.getByLabel('Tipo de critérios').selectOption('general')
  await page.getByText('Conhecimentos', { exact: true }).first().waitFor()
  assert.equal((await persistedLesson(page)).matchCount, 1)
  await openDestination(page, 'Turmas e alunos', 1366)
  await pupilCard.getByRole('button', { name: 'Editar', exact: true }).click()
  await pupilEditor.getByRole('checkbox', { name: 'Área de Expressões', exact: true }).uncheck()
  await page.clock.setFixedTime(new Date('2026-09-21T09:30:02+01:00'))
  page.once('dialog', dialog => { confirmationMessage = dialog.message(); return dialog.accept() })
  await pupilEditor.getByRole('button', { name: 'Guardar', exact: true }).click()
  await page.getByText('Os dados de Aluno ACS E2E foram guardados.', { exact: true }).waitFor()
  await pupilEditor.waitFor({ state: 'hidden' })
  assert.match(confirmationMessage, /critérios gerais/)
  await page.waitForFunction(async () => {
    const { assessmentWorkspaceRepository } = await import('/src/components/ma-professor/assessments/assessmentWorkspaceRepository.ts')
    const fixture = JSON.parse(window.localStorage.getItem('ma-professor-e2e-acs-fixture'))
    const own = await assessmentWorkspaceRepository.getWorkspace(fixture.yearId, { teachingAssignmentId: fixture.assignmentId, moduleId: fixture.moduleId })
    const other = await assessmentWorkspaceRepository.getWorkspace(fixture.yearId, { teachingAssignmentId: fixture.secondAssignmentId, moduleId: fixture.secondModuleId })
    return own.studentRows.find(row => row.student.id === fixture.pupilId)?.gradeSummary.provisionalAverage === null &&
      own.studentRows.find(row => row.student.id === fixture.normalId)?.gradeSummary.provisionalAverage === 14 &&
      other.studentRows.find(row => row.student.id === fixture.pupilId)?.gradeSummary.provisionalAverage === 11
  })
  evidence.push('ACS por disciplina, cancelamento e confirmação nos dois sentidos, grelha mista, cálculo, recarregamento e preservação da outra disciplina')

  // Undo each pupil draft, then a committed final grade, without losing another pupil's draft.
  // New assessments must follow the preceding ACS reset in the fixed test clock.
  await page.clock.setFixedTime(new Date('2026-09-21T09:30:03+01:00'))
  const gradeFixture = await page.evaluate(() => JSON.parse(window.localStorage.getItem('ma-professor-e2e-acs-fixture')))
  await page.evaluate(async fixture => {
    const { openMAProfessorDatabase } = await import('/src/components/ma-professor/db.ts')
    // Final grades only include lessons marked as submitted and counting toward progress.
    await (await openMAProfessorDatabase()).lessons.update(fixture.lessonId, { giaeStatus: 'submitted', countTowardProgress: true })
    const { assessmentWorkspaceRepository } = await import('/src/components/ma-professor/assessments/assessmentWorkspaceRepository.ts')
    const { assessmentAtomicPersistenceRepository } = await import('/src/components/ma-professor/assessmentAtomicPersistenceRepository.ts')
    const snapshot = await assessmentWorkspaceRepository.getWorkspace(fixture.yearId, {
      teachingAssignmentId: fixture.assignmentId, moduleId: fixture.moduleId
    })
    if (snapshot.criteria.length !== 3) throw new Error('The history fixture needs the three general criteria.')
    for (const [index, criterion] of snapshot.criteria.entries()) {
      await assessmentAtomicPersistenceRepository.createLessonAssessmentWithResults({
        lessonId: fixture.lessonId, criterionId: criterion.id,
        title: 'Avaliação E2E do histórico · ' + criterion.name, activityType: 'other', description: ''
      }, [fixture.normalId, fixture.pupilId].map(studentId => ({
        studentId, status: 'evaluated', score: [16, 12, 10][index], note: ''
      })))
    }
    const prepared = await assessmentWorkspaceRepository.getWorkspace(fixture.yearId, {
      teachingAssignmentId: fixture.assignmentId, moduleId: fixture.moduleId
    })
    if (!prepared.studentRows.every(row => row.gradeSummary.allActiveCriteriaAssessed)) {
      throw new Error('The history fixture must have complete assessments for both pupils.')
    }
  }, gradeFixture)
  // Direct fixture writes bypass the application's snapshot refresh events.
  await page.reload()
  await openDestination(page, 'Avaliações', 1366)
  await page.getByRole('heading', { name: 'Classificações por UFCD', exact: true }).waitFor()
  await page.getByRole('combobox', { name: /^Turma e disciplina\b/ }).selectOption(gradeFixture.assignmentId)
  await page.getByRole('combobox', { name: /^UFCD ou módulo\b/ }).selectOption(gradeFixture.moduleId)
  const finalA = page.getByLabel('Nível final de Aluno geral E2E', { exact: true })
  const finalB = page.getByLabel('Nível final de Aluno ACS E2E', { exact: true })
  await finalA.waitFor()
  await page.waitForFunction(() => document.querySelector('[aria-label="Nível final de Aluno geral E2E"]')?.disabled === false)
  const originalA = await finalA.inputValue()
  const originalB = await finalB.inputValue()
  await page.evaluate(async () => {
    const { maProfessorHistory } = await import('/src/components/ma-professor/history/sessionHistory.ts')
    maProfessorHistory.clear()
  })
  for (const width of [1366, 390]) {
    await page.setViewportSize({ width, height: 900 })
    for (const name of ['Desfazer', 'Refazer']) {
      const button = page.getByRole('button', { name, exact: true })
      const bounds = await button.boundingBox()
      assert.ok(bounds && bounds.height >= 40 && bounds.x >= 0 && bounds.x + bounds.width <= width)
    }
  }
  await page.setViewportSize({ width: 1366, height: 900 })
  await finalA.fill('17')
  await finalB.fill('13')
  await page.getByRole('button', { name: 'Desfazer', exact: true }).click()
  assert.equal(await finalB.inputValue(), originalB)
  assert.equal(await finalA.inputValue(), '17')
  await page.getByRole('button', { name: 'Refazer', exact: true }).click()
  assert.equal(await finalB.inputValue(), '13')
  await page.locator('article').filter({ has: page.getByRole('heading', { name: 'Aluno geral E2E', exact: true }) }).getByRole('button', { name: 'Guardar nota final', exact: true }).click()
  await page.getByText('A avaliação final de Aluno geral E2E foi guardada.', { exact: true }).waitFor()
  assert.equal(await finalB.inputValue(), '13')
  for (const [action, expected] of [['Desfazer', originalA], ['Refazer', '17']]) {
    await page.getByRole('button', { name: action, exact: true }).click()
    await page.waitForFunction(value => document.querySelector('[aria-label="Nível final de Aluno geral E2E"]')?.value === value, expected)
    assert.equal(await finalB.inputValue(), '13')
  }
  // Moving to another unit and then undoing returns to the affected unit.
  page.once('dialog', dialog => dialog.accept())
  await page.getByRole('combobox', { name: /^Turma e disciplina\b/ }).selectOption(gradeFixture.secondAssignmentId)
  await page.waitForFunction(id => document.querySelector('select') && [...document.querySelectorAll('select')].some(select => select.value === id), gradeFixture.secondModuleId)
  await page.getByRole('button', { name: 'Desfazer', exact: true }).click()
  await page.waitForFunction(value => document.querySelector('[aria-label="Nível final de Aluno geral E2E"]')?.value === value, originalA)
  assert.equal(await page.getByRole('combobox', { name: /^UFCD ou módulo\b/ }).inputValue(), gradeFixture.moduleId)
  await primary(page).getByRole('button', { name: /Hoje/ }).click()
  await page.getByRole('button', { name: 'Refazer', exact: true }).click()
  await page.getByRole('heading', { name: 'Classificações por UFCD', exact: true }).waitFor()
  await page.waitForFunction(() => document.querySelector('[aria-label="Nível final de Aluno geral E2E"]')?.value === '17')
  await page.reload()
  await openDestination(page, 'Avaliações', 1366)
  await page.getByRole('heading', { name: 'Classificações por UFCD', exact: true }).waitFor()
  await page.getByRole('combobox', { name: /^Turma e disciplina\b/ }).selectOption(gradeFixture.assignmentId)
  await page.getByRole('combobox', { name: /^UFCD ou módulo\b/ }).selectOption(gradeFixture.moduleId)
  await page.waitForFunction(() => document.querySelector('[aria-label="Nível final de Aluno geral E2E"]')?.value === '17')
  assert.equal(await finalB.inputValue(), originalB)
  evidence.push('Avaliações: Desfazer/Refazer por aluno antes/depois de guardar, rascunho de outro aluno preservado, botões a 1366/390px, regresso à UFCD após navegar e persistência após reload')
  assert.deepEqual(pageErrors, [])
  console.log('MA-Professor unified navigation: OK\n' + evidence.join('\n'))
} catch (error) {
  if (page) console.error('MA_NAVIGATION_DIAGNOSTIC=' + await diagnostic(page, apiRequests, pageErrors))
  console.error(server.logs())
  throw error
} finally {
  if (browser) await browser.close()
  await stopVite(server.child)
}
