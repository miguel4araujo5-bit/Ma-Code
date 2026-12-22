// MA-Professor · F1 · 22/12/2026 · referência 967e0fc7
// Colocar em tests/ma-professor/ e executar a partir da raiz do projeto
// node --test tests/ma-professor/daily-preserve-exempt.test.mjs
// Testa o contrato de gravação do Diário. A interface React não é montada.
// A base Dexie existe apenas em memória neste processo, sem contas nem serviços externos.
import assert from 'node:assert/strict'
import { test, after } from 'node:test'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { build } from 'esbuild'
import { JSDOM } from 'jsdom'
import 'fake-indexeddb/auto'

const root = fileURLToPath(new URL('../../', import.meta.url))
const temp = mkdtempSync(join(root, 'node_modules', '.daily-exempt-'))
const entry = join(temp, 'runtime.cjs')
const dom = new JSDOM('', { url: 'https://ensaio.invalid/' })
globalThis.window = dom.window
for (const key of ['document', 'CustomEvent', 'HTMLElement', 'Node', 'Element']) {
  globalThis[key] = dom.window[key]
}
Object.defineProperty(window, 'indexedDB', { value: globalThis.indexedDB })
after(() => {
  dom.window.close()
  rmSync(temp, { recursive: true, force: true })
})

await build({
  stdin: {
    resolveDir: join(root, 'src/components/ma-professor'),
    contents: [
      "export { maProfessorDb as db } from './db'",
      "export { assessmentRepository as registerRepository } from './assessments/assessmentRepository'",
      "export { default as Editor } from './assessments/DailyLessonAssessmentSection'",
      "export { assessmentCriteriaBatchRepository as schemes } from './assessmentCriteriaBatchRepository'",
      "export { dailyWorkspaceRepository as daily } from './daily/dailyWorkspaceRepository'",
      "export { dailyCriteriaGridRepository as grid } from './daily/dailyCriteriaGridRepository'",
      "export { assessmentWorkspaceRepository as grades } from './assessments/assessmentWorkspaceRepository'",
      "export { maProfessorHistory as history } from './history/sessionHistory'",
      "export { giaeExplicitSubmissionRepository as giae } from './giaeExplicitSubmissionRepository'",
      "export { getUfcdGradeDifference } from './assessments/ufcdGradeReview'"
    ].join('\n')
  },
  bundle: true, jsx: 'automatic', platform: 'node', format: 'cjs', packages: 'external', outfile: entry
})
const { db, schemes, daily, grid, grades, history, giae, getUfcdGradeDifference, Editor, registerRepository } = createRequire(import.meta.url)(entry)
after(() => db.close())

const stamp = '2026-09-10T12:00:00.000Z'
const audit = { createdAt: stamp, updatedAt: stamp }
const base = { ...audit, active: true, academicYearId: 'year' }
const ids = ['A', 'B']

async function prepare(criterionCount, exemptStudents) {
  history.clear()
  await db.delete()
  await db.open()
  await db.academicYears.add({
    ...audit, id: 'year', active: true, name: '2026/2027',
    startDate: '2026-09-01', endDate: '2027-08-31', setupCompletedAt: stamp
  })
  await db.groups.add({ ...base, id: 'g', name: '10.º A', educationType: 'professional', gradeLevel: '10', courseName: 'Ensaio' })
  await db.subjects.add({ ...base, id: 's', name: 'Teste', shortName: 'TEST', code: 'TEST' })
  await db.teachingAssignments.add({ ...base, id: 'a', groupId: 'g', subjectId: 's', displayName: 'Teste' })
  await db.modules.add({
    ...base, id: 'u', teachingAssignmentId: 'a', code: '123', name: 'UFCD 123',
    plannedPeriods: 60, order: 1, plannedStartDate: null, plannedEndDate: null
  })
  await db.students.bulkAdd(ids.map((id, i) => ({
    ...base, id, number: String(i + 1), name: 'Estudante ' + id, usesAcs: false, groupId: 'g', notes: ''
  })))
  const [scheme] = await schemes.createSubjectSchemes({
    academicYearId: 'year', teachingAssignmentIds: ['a'], name: 'Geral',
    criteria: Array.from({ length: criterionCount }, (_, i) => ({ name: 'C' + i, weightPercent: 100 / criterionCount }))
  })
  for (const id of ['1', '2']) {
    const lesson = {
      ...base, id, teachingAssignmentId: 'a', moduleId: 'u', origin: 'extra', scheduleSlotId: null,
      periodCount: 1, status: 'taught', date: id === '1' ? '2026-10-12' : '2026-10-13',
      startTime: '09:00', endTime: '09:50', countTowardProgress: true, summary: 'Anterior ' + id,
      summarySource: 'manual', planificationItemIds: [], notes: '', plannedActivity: '',
      giaeStatus: 'submitted', giaeSubmittedAt: stamp
    }
    await db.lessons.add(lesson)
    await grid.saveLessonGrid({
      lesson, summary: lesson.summary, activity: 'Atividade',
      rows: ids.map(studentId => ({
        studentId, attendanceStatus: 'present',
        scores: Object.fromEntries(scheme.criteria.map(c => [c.id, '16']))
      }))
    })
  }
  const activities = await db.lessonAssessments.where('lessonId').equals('2').toArray()
  const activity = activities.find(a => a.criterionId === scheme.criteria[0].id)
  const results = await db.assessmentResults.where('assessmentId').equals(activity.id).toArray()
  for (const result of results.filter(r => exemptStudents.includes(r.studentId))) {
    await db.assessmentResults.update(result.id, { status: 'exempt', score: 10, note: 'Dispensa histórica' })
  }
  return activity
}

async function gradeState() {
  const snapshot = await grades.getWorkspace('year', { teachingAssignmentId: 'a', moduleId: 'u' })
  const { gradeSummary: row } = snapshot.studentRows.find(r => r.student.id === 'A')
  return [row.provisionalAverage, row.suggestedGrade, row.confirmedFinalGrade]
}

async function historicalRecords() {
  return (await db.assessmentResults.toArray()).filter(r => r.status === 'exempt').sort((a,b) => a.id.localeCompare(b.id))
}

async function saveSummary(peerScore) {
  const context = await daily.getLessonWorkspace('year', '2')
  const lesson = context.context.lessonRow.lesson
  const snapshot = await grid.getLessonGrid('2')
  const summary = 'Sumário corrigido'
  const students = context.students.map(row => ({
    studentId: row.student.id, attendanceStatus: row.attendanceStatus,
    attendanceCode: row.attendanceCode, attendanceNote: row.attendanceNote,
    assessmentStatus: 'not_evaluated', assessmentScore: null, assessmentNote: ''
  }))
  const rows = students.map(({ studentId, attendanceStatus }) => {
    const scores = Object.fromEntries(snapshot.criteria.map(c => [
      c.id, String(snapshot.scoresByStudentId[studentId]?.[c.id] ?? '')
    ]))
    if (studentId === 'B' && peerScore !== undefined) scores[snapshot.criteria[0].id] = String(peerScore)
    return { studentId, attendanceStatus, expectedAssessmentResetAt: '', scores }
  })
  // O Diário envia a grelha quando existem células preenchidas. Não há pedido para limpar a avaliação.
  const enabled = rows.some(row => Object.values(row.scores).some(value => value.trim() !== ''))
  await daily.saveLesson({
    ...lesson, lessonId: '2', summary, students,
    assessment: { mode: 'none', assessmentId: null, title: '', criterionId: '', activityType: 'other', description: '' }
  }, enabled ? { clear: false, activity: snapshot.activity, summary, rows } : undefined)
  assert.equal((await db.lessons.get('2')).summary, summary)
}

test('F1 · mudar apenas o sumário preserva a dispensa, a média e a nota confirmada após reabrir', async () => {
  await prepare(1, ['A'])
  await grades.saveModuleFinalGrade({ moduleId: 'u', studentId: 'A', finalGrade: 13 })
  assert.deepEqual(await gradeState(), [13, 13, 13])
  const before = await historicalRecords()
  assert.equal(before.length, 1)
  await saveSummary()
  db.close()
  await db.open()
  assert.deepEqual(await historicalRecords(), before)
  const pending = await db.lessons.get('2')
  assert.equal(pending.giaeStatus, 'pending')
  // Only lesson 1 counts until the revised summary is submitted again.
  assert.deepEqual(await gradeState(), [16, 16, 13])
  const snapshot = await grades.getWorkspace('year', { teachingAssignmentId: 'a', moduleId: 'u' })
  const student = snapshot.studentRows.find(r => r.student.id === 'A')
  assert.equal(getUfcdGradeDifference(snapshot, student).followedSuggestion, false)
  await giae.markSubmitted({ lessonId: '2', expectedUpdatedAt: pending.updatedAt })
  assert.deepEqual(await gradeState(), [13, 13, 13], 'A nova submissão repõe a média sem perder a dispensa')
  assert.deepEqual(await historicalRecords(), before)
})

test('F1 · um critério só com dispensas sobrevive quando outro critério tem notas', async () => {
  const activity = await prepare(2, ['A', 'B'])
  const before = await historicalRecords()
  assert.equal(before.length, 2)
  await saveSummary()
  assert.ok(await db.lessonAssessments.get(activity.id), 'A atividade que contém as dispensas desapareceu')
  assert.deepEqual(await historicalRecords(), before)
})

test('F1 · alterar a nota de B preserva o registo histórico de A sem alterar o seu valor ou comentário', async () => {
  const activity = await prepare(1, ['A'])
  const before = await historicalRecords()
  await saveSummary(19)
  const rows = await db.assessmentResults.where('assessmentId').equals(activity.id).toArray()
  assert.equal(rows.find(row => row.studentId === 'B')?.score, 19)
  assert.deepEqual(await historicalRecords(), before)
})

test('Controlo · só existem dispensas em toda a grelha', async () => {
  await prepare(1, ['A', 'B'])
  const before = await historicalRecords()
  await saveSummary()
  assert.deepEqual(await historicalRecords(), before)
})

test('Controlo · Desfazer repõe o sumário e as dispensas dentro da mesma sessão', async () => {
  await prepare(1, ['A'])
  const before = await historicalRecords()
  await saveSummary()
  assert.equal(history.getState().undoLabel, 'Guardar aula')
  assert.equal(await history.undo(), true)
  assert.equal((await db.lessons.get('2')).summary, 'Anterior 2')
  assert.deepEqual(await historicalRecords(), before)
  assert.deepEqual(await gradeState(), [13, 13, null])
})

test('F3 · abrir classificações, trocar durante a leitura, repetir um erro e preservar dispensas anteriores', async () => {
  const { act, createElement } = await import('react')
  const { createRoot } = await import('react-dom/client')
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  const activity = await prepare(2, ['A'])
  const original = registerRepository.getAssessmentRegister
  const deferred = Promise.withResolvers()
  let calls = 0
  registerRepository.getAssessmentRegister = async function (id) {
    calls++
    if (calls === 1) await deferred.promise
    if (calls === 2) throw new Error('Erro simulado')
    return original.call(this, id)
  }
  const button = label => [...container.querySelectorAll('button')].find(b => b.textContent.includes(label))
  const wait = async predicate => {
    for (let i=0; i<150; i++) {
      if (predicate()) return
      await act(async () => new Promise(resolve => setTimeout(resolve, 10)))
    }
    assert.fail(container.textContent)
  }
  const click = async el => act(async () => el.click())
  const previous = globalThis.IS_REACT_ACT_ENVIRONMENT
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  try {
    await act(async () => root.render(createElement(Editor, {lessonId:'2',lessonStatus:'taught',moduleChanged:false,disabled:false})))
    await wait(() => calls === 1)
    const tabs = [...container.querySelectorAll('button')].filter(b => b.textContent.includes('Registo diário'))
    assert.equal(tabs.length, 2)
    await click(tabs[1])
    await wait(() => button('Tentar novamente'))
    await click(button('Tentar novamente'))
    await wait(() => container.querySelector('input[data-quick-grade-input]'))
    await act(async () => { deferred.resolve(); await new Promise(resolve => setTimeout(resolve, 25)) })
    assert.equal(calls, 3)
    await click(tabs[0])
    await wait(() => calls === 4 && container.querySelector('input[data-quick-grade-input]'))
    const exemptTab = tabs.find(b => b.textContent.includes(activity.title))
    await click(exemptTab)
    await wait(() => container.querySelector('option[value="exempt"]'))
    assert.equal(container.querySelectorAll('option[value="exempt"]').length, 1)
    assert.equal(container.querySelector('[aria-label="Nota de Estudante B"]').value, '16')
    await click(button('Outra avaliação'))
    assert.equal(container.querySelectorAll('option[value="exempt"]').length, 0)
  } finally {
    deferred.resolve()
    registerRepository.getAssessmentRegister = original
    await act(async () => root.unmount())
    globalThis.IS_REACT_ACT_ENVIRONMENT = previous
    container.remove()
  }
})
