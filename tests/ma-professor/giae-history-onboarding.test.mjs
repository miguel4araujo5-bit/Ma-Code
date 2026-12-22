import assert from 'node:assert/strict'
import { after, beforeEach, test } from 'node:test'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { build } from 'esbuild'
import 'fake-indexeddb/auto'
import * as XLSX from 'xlsx'

globalThis.window = { indexedDB: globalThis.indexedDB }
await mkdir(resolve('node_modules/.tmp'), { recursive: true })
const temporary = await mkdtemp(resolve('node_modules/.tmp/giae-history-'))
const outfile = resolve(temporary, 'runtime.mjs')
await build({ stdin: { contents: `
  export * from './src/components/ma-professor/db'
  export * from './src/components/ma-professor/giae/history/giaeHistory'
  export * from './src/components/ma-professor/giae/history/giaeHistoryRepository'
  export * from './src/components/ma-professor/lessons/ufcdProgress'
  export * from './src/components/ma-professor/giae/history/reconcileHistory'
  export * from './src/components/ma-professor/giae/history/readGiaeExcel'
  export * from './src/components/ma-professor/history/sessionHistory'
  export * from './src/components/ma-professor/settings/backupRepository'
  export * from './src/components/ma-professor/lessons/scheduledLessonReconciliation'
`, resolveDir: process.cwd(), loader: 'ts' }, bundle: true, platform: 'node',
  format: 'esm', packages: 'external', outfile })
const api = await import(pathToFileURL(outfile).href)
const db = api.maProfessorDb
const stamp = '2026-11-01T12:00:00Z'
const audit = { createdAt: stamp, updatedAt: stamp }
const today = '2026-11-26'
const year = { ...audit, id: 'y', name: '2026/2027', setupCompletedAt: stamp, active: true, startDate: '2026-09-01', endDate: '2027-08-31', giaeHistoryImport: 'pending' }
const group = { ...audit, id: 'g', academicYearId: 'y', name: '10.º Z', educationType: 'professional', active: true }
const subject = { ...audit, id: 's', academicYearId: 'y', code: 'TESTE', shortName: 'TESTE', name: 'Área fictícia', active: true }
const assignment = { ...audit, id: 'a', academicYearId: 'y', groupId: 'g', subjectId: 's', active: true }
const module = { ...audit, id: 'm', academicYearId: 'y', teachingAssignmentId: 'a', code: '33', name: 'Unidade fictícia', plannedPeriods: 60, active: true }
const student = { ...audit, id: 'p', academicYearId: 'y', groupId: 'g', number: '5', name: 'Aluno de teste', processNumber: '2222', active: true }
const slot = { ...audit, id: 't', academicYearId: 'y', teachingAssignmentId: 'a', weekday: 3, startTime: '13:20', endTime: '14:10', periodCount: 1, active: true, validFrom: '2026-09-01', validUntil: '2027-08-31' }
const snapshot = { academicYear: year, groups: [group], subjects: [subject], teachingAssignments: [assignment], modules: [module], students: [student], weeklyScheduleSlots: [slot] }
const row = (changes = {}) => ({
  page: 4, group: '10º Z', subject: 'TESTE', unit: 'UC00033', date: '2026-11-18',
  start: '13:20', end: '14:10', valid: true, teacherId: 'f001', teacher: 'Rita Vale',
  number: '89', summary: 'Sumário fictício', attendance: [], unreadAttendance: false, ...changes
})
const book = (...rows) => ({ name: 'Livro de ponto fictício.pdf', hash: 'synthetic', rows, students: [] })
const prepare = (books, name = 'Rita Gomes Vale') => api.prepareGiaeHistory(books, name, snapshot, today)
const draft = (changes = {}) => ({
  ...audit, id: 'initial', academicYearId: 'y', teachingAssignmentId: 'a', moduleId: 'm',
  scheduleSlotId: 't', origin: 'scheduled', date: '2026-11-18', startTime: '13:20', endTime: '14:10',
  status: 'planned', periodCount: 1, countTowardProgress: true, plannedActivity: '', summary: '',
  summarySource: 'manual', planificationItemIds: [], giaeStatus: 'pending', giaeSubmittedAt: null, notes: '',
  ...changes
})

beforeEach(async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-11-26T12:00:00Z') })
  api.maProfessorHistory.clear()
  await db.open()
  await db.transaction('rw', db.tables, async () => { for (const table of db.tables) await table.clear() })
  await Promise.all([
    db.academicYears.put(year), db.groups.put(group), db.subjects.put(subject),
    db.teachingAssignments.put(assignment), db.modules.put(module), db.students.put(student),
    db.weeklyScheduleSlots.put(slot)
  ])
})
after(async () => { db.close(); await rm(temporary, { recursive: true, force: true }) })

test('uses the official teacher code even with another teacher in the same class and time', () => {
  const result = prepare([book(row(), row({ teacherId: 'f002', teacher: 'Outro Professor', summary: 'Sumário alheio' }),
    row({ teacherId: '', teacher: '' }), row({ date: today }), row({ number: '0' }))])
  assert.equal(result.entries.length, 1)
  assert.equal(result.entries[0].lesson.summary, 'Sumário fictício')
  assert.equal(result.entries[0].lesson.scheduleSlotId, 't')
  assert.equal(result.issues.length, 2)
  assert.equal(prepare([book(row(), row({ teacherId: 'f002' }))]).teacher, null)
  assert.equal(prepare([book(row())], ' ').teacher, null)
  assert.equal(api.hasEarlierProfessionalLessons(snapshot, today), true)
  assert.equal(api.hasEarlierProfessionalLessons(snapshot, year.startDate), false)
})

async function save(entries, choices = {}) {
  const review = await api.reviewGiaeHistory('y', entries)
  return api.saveGiaeHistory('y', entries, review.version, choices)
}

test('stores submitted, blocked and off-schedule classes, attendance and continued numbering', async () => {
  await db.lessons.put(draft())
  await api.deferGiaeHistory('y')
  assert.equal((await db.academicYears.get('y')).giaeHistoryImport, 'deferred')
  const result = prepare([book(
    row({ attendance: [{ number: '5', process: '2222', code: 'FI' }] }),
    row({ date: '2026-11-19', number: '', summary: 'Atividade não contabilizada' }),
    row({ date: '2026-11-20', start: '09:30', end: '10:20', number: '90' })
  )])
  const review = await api.reviewGiaeHistory('y', result.entries)
  const choices = Object.fromEntries(review.blocks.map(b => [b.key, true]))
  const cancelled = review.blocks.flatMap(b => b.plans).find(p => p.entry.lesson.status === 'cancelled')
  choices[cancelled.key + '/confirm'] = true
  assert.equal((await save(result.entries, choices)).saved, 3)
  const lessons = await db.lessons.toArray()
  const submitted = await db.lessons.get('initial')
  const blocked = lessons.find(lesson => lesson.date === '2026-11-19')
  const moved = lessons.find(lesson => lesson.date === '2026-11-20')
  assert.equal(submitted.giaeStatus, 'submitted')
  assert.equal(blocked.status, 'cancelled')
  assert.equal(blocked.countTowardProgress, false)
  assert.equal(blocked.summary, 'Atividade não contabilizada')
  assert.equal(moved.origin, 'extra')
  assert.equal(moved.startTime, '09:30')
  assert.equal(api.getLessonNumbering(blocked, lessons).lessonNumber, null)
  assert.equal(submitted.giaeLessonNumber, 89)
  assert.equal(submitted.giaeSubmittedAt, null)
  assert.equal(api.getLessonNumbering(submitted, lessons).lessonNumber, '1')
  assert.equal(api.getLessonNumbering(draft({ date: today }), lessons).possibleGIAELessonNumber, '91')
  assert.equal(api.buildUfcdModuleProgress([module], lessons)[0].periodsTaught, 2)
  assert.equal((await db.lessonAttendance.where('lessonId').equals('initial').first()).code, 'FI')
  assert.equal((await db.academicYears.get('y')).giaeHistoryImport, 'completed')
  assert.equal((await save(result.entries, choices)).saved, 0)
  assert.equal(await db.lessons.count(), 3)
  assert.equal(await api.maProfessorHistory.undo(), true)
  assert.deepEqual(await db.lessons.toArray(), [draft()])
  assert.equal(await db.lessonAttendance.count(), 0)
  await api.maProfessorHistory.redo()
  assert.equal(await db.lessons.count(), 3)
})

test('requires a current conflict decision and does not modify the database on an invalid review', async () => {
  await db.lessons.put(draft({ summary: 'Sumário guardado' }))
  const { entries } = prepare([book(row(), row({ date: '2026-11-17' }))])
  const review = await api.reviewGiaeHistory('y', entries)
  assert.equal(review.blocks.flatMap(b => b.plans).filter(p => p.textConflict).length, 1)
  await db.lessons.update('initial', {notes: 'Alteração posterior'})
  await assert.rejects(api.saveGiaeHistory('y', entries, review.version, {}), /desde a revisão/)
  assert.equal(await db.lessons.count(), 1)
  const other = review.blocks.find(b => b.plans[0].entry.row.date === '2026-11-17')
  await save(entries, { [other.key]: true })
  assert.equal(await db.lessons.count(), 2)
  assert.equal((await db.lessons.get('initial')).summary, 'Sumário guardado')
})

test('collapses identical entries and excludes conflicting versions of the same lesson', () => {
  const { entries } = prepare([book(row()), book(row()), book(row({ date: '2026-11-19' })), book(row({ date: '2026-11-19', summary: 'Outro texto' }))])
  const result = api.selectUniqueHistoryEntries(entries)
  assert.equal(result.entries.length, 1)
  assert.equal(result.divergent, 1)
})

test('reads shifted Excel columns, merged and repeated headers, aliases and optional numbering across books', () => {
  const wb = XLSX.utils.book_new()
  const sheet = XLSX.utils.aoa_to_sheet([
    ['Relatório'], [], ['', 'Disciplina', 'Disciplina', 'Hora', '', 'Atividades Desenvolvidas', '', 'Faltas', 'Docente'],
    ['', '18-11-2026\n\n10º Z\nAFIC\nUC00033', '', '13:20\n...\n14:10', '', 'Encerramento da atividade. Visita ao museu.', '', '5-2222(FJ)', '(f001)\nRita Vale'],
    ['', '19-11-2026\n10º Z\nAFIC\nUC00033\nLição n.º 4', '', '13:20\n...\n14:10', '', 'Aula não lecionada. Visita de estudo.', '', '', '(f001)\nRita Vale']
  ])
  sheet['!merges'] = [XLSX.utils.decode_range('B4:C4'), XLSX.utils.decode_range('F4:G4')]
  XLSX.utils.book_append_sheet(wb, sheet, 'Relatório')
  const parsed = api.readGiaeExcel(XLSX.write(wb, { type: 'array', bookType: 'xlsx' }))
  const {entries} = prepare([{ ...book(), ...parsed }, book(row({ date: '2026-11-20', summary: 'Sem efeito' }))])
  assert.equal(entries.length, 3)
  assert.deepEqual(entries.map(e => e.lesson.countTowardProgress), [true, false, false])
  assert.equal(entries[0].lesson.giaeLessonNumber, null)
  assert.equal(entries[1].lesson.giaeLessonNumber, 4)
  assert.equal(entries[0].attendance[0].code, 'FJ')
  assert.equal(prepare([book(row({subject:'PAP'}))]).entries.length, 0)
  assert.equal(prepare([book(row({date: '2026-12-01'}))]).entries.length, 0)
})

test('preserves local attendance, exclusions and text unless a particular change is approved', async () => {
  const other = {...student, id:'other', processNumber:'5555', number:'8'}
  await db.students.add(other)
  await db.lessons.put(draft({status:'taught', giaeStatus:'submitted', notes:'Notas', summary:'Local', countTowardProgress:false}))
  const stored = {...audit, id:'absent', studentId:'other', lessonId:'initial', status:'absent', code:'F', note:'Preservar'}
  await db.lessonAttendance.bulkAdd([stored, {...stored,id:'present',studentId:'p',status:'present',code:''}])
  const entries = prepare([book(row({attendance:[{number:'5',process:'2222',code:'FI'}]}))]).entries
  const plan = (await api.reviewGiaeHistory('y',entries)).blocks[0].plans[0]
  assert.ok(plan.textConflict && plan.statusConflict && plan.marks[0].current)
  assert.equal((await save(entries)).saved,0)
  await save(entries, {[plan.marks[0].key]:true})
  assert.deepEqual(await db.lessonAttendance.get('absent'),stored)
  assert.equal((await db.lessonAttendance.get('present')).code,'FI')
  const saved = await db.lessons.get('initial')
  assert.equal(saved.countTowardProgress,false)
  assert.equal(saved.summary,'Local')
  assert.equal(saved.notes,'Notas')
})

test('rotates three periods together without copying a middle summary, reassigning assessments or regenerating slots', async () => {
  const extraAssignment = {...assignment,id:'b',subjectId:'second'}
  const extraSubject = {...subject,id:'second',name:'Dança',shortName:'D',code:'DAN'}
  const extraModule = {...module,id:'m2', teachingAssignmentId:'b',code:'44'}
  const times = [['13:20','14:10'],['14:15','15:05'],['15:15','16:05']]
  const slots = times.map(([startTime,endTime],i) => ({...slot,id:'slot'+i,teachingAssignmentId:i===2?'b':'a',startTime,endTime}))
  await db.teachingAssignments.add(extraAssignment)
  await db.subjects.add(extraSubject)
  await db.modules.add(extraModule)
  await db.weeklyScheduleSlots.clear()
  await db.weeklyScheduleSlots.bulkAdd(slots)
  const existing = slots.map((s,i) => draft({id:'local'+i,scheduleSlotId:s.id,startTime:s.startTime,endTime:s.endTime,
    status:'taught',giaeStatus:'submitted',teachingAssignmentId:s.teachingAssignmentId,moduleId:i===2?'m2':'m',summary:'Texto '+i}))
  await db.lessons.bulkAdd(existing)
  await db.lessonAssessments.put({...audit,id:'grade',lessonId:'local0',moduleId:'m',teachingAssignmentId:'a'})
  await db.assessmentResults.put({...audit,id:'score',assessmentId:'grade',studentId:'p',score:17})
  const snap = {...snapshot,teachingAssignments:[assignment,extraAssignment],subjects:[subject,extraSubject],
    modules:[module,extraModule],weeklyScheduleSlots:slots}
  const incoming = [2,0,1].map((n,i) => row({subject:n===2?'DAN':'TESTE',unit:n===2?'UFCD-44':'UC00033',
    summary:'Texto '+n,start:times[i][0],end:times[i][1]}))
  const entries = api.prepareGiaeHistory([book(...incoming)],'Rita Vale',snap,today).entries
  const [block] = (await api.reviewGiaeHistory('y',entries)).blocks
  assert.ok(block.moved && !block.issue)
  assert.ok(block.plans.every(p => !p.textConflict))
  assert.equal((await save(entries)).saved,0)
  assert.equal((await save(entries,{[block.key]:true})).saved,3)
  assert.equal((await db.lessons.get('local0')).startTime,'14:15')
  assert.equal((await db.lessonAssessments.get('grade')).lessonId,'local0')
  assert.equal((await db.assessmentResults.get('score')).score,17)
  const plan = api.planScheduledLessonReconciliation({academicYear:year,assignments:snap.teachingAssignments,slots,
    modules:snap.modules,events:[],lessons:await db.lessons.toArray(),relatedLessonIds:new Set(['local0']),
    dateFrom:'2026-11-18',dateTo:'2026-11-18'})
  assert.equal(plan.createLessons.length,0)
  assert.equal((await save(entries)).saved,0)
  assert.equal(await db.lessons.count(),3)
  await api.maProfessorHistory.undo()
  assert.deepEqual(await db.lessons.toArray(),existing)
})

test('round-trips an imported lesson through reload and backup without inventing attendance', async () => {
  await db.lessons.put(draft())
  const entries = prepare([book(row({number:''}))]).entries
  const [block] = (await api.reviewGiaeHistory('y', entries)).blocks
  await save(entries, {[block.plans[0].key + '/confirm']:true})
  db.close()
  await db.open()
  const backup = await api.createMAProfessorBackup()
  const check = api.validateMAProfessorBackup(backup)
  assert.ok(check.valid, JSON.stringify(check.issues))
  await db.lessons.clear()
  await api.restoreMAProfessorBackup(JSON.parse(JSON.stringify(backup)))
  assert.equal((await db.lessons.get('initial')).giaeStatus,'submitted')
  assert.equal(await db.lessonAttendance.count(),0)
})

test('never confuses a valid unnumbered row with a closure, assigns no unknown attendance and ignores regular classes', () => {
  const result = prepare([book(
    row({number:'',summary:'Visita de estudo. Trabalho de campo.'}),
    row({number:'',summary:'Encerramento dos estabelecimentos de ensino.'}),
    row({number:'4',summary:'Aula não realizada.'}),
    row({number:'0'}),
    row({attendance:[{number:'5',process:'999',code:'FI'}]})
  )])
  assert.deepEqual(result.entries.map(e=>e.lesson.status),['taught','cancelled','cancelled','taught'])
  assert.equal(result.issues.length,1)
  assert.ok(result.entries[3].rosterIssue)
  assert.equal(result.entries[3].attendance.length,0)
  assert.equal(api.hasEarlierProfessionalLessons({...snapshot,groups:[{...group,educationType:'regular'}]},today),false)
})

test('fallback without a local process number requires both the roster name and class number', () => {
  const wb = XLSX.utils.book_new()
  const sheet = XLSX.utils.aoa_to_sheet([
    ['Turma'], ['10º Z'], ['N.º Turma','N.º Processo','Nome'],['5','2222','Aluno de teste'],
    ['Disciplina','Hora','Atividades Desenvolvidas','Faltas','Docente'],
    ['18-11-2026\n10º Z\nTESTE\nUC00033','13:20\n...\n14:10','Laboratório','5-2222(FI)','(f001)\nRita Vale']
  ])
  XLSX.utils.book_append_sheet(wb,sheet,'Livro')
  const parsed = api.readGiaeExcel(XLSX.write(wb,{type:'array',bookType:'xlsx'}))
  const resolveName = name => api.prepareGiaeHistory([{...book(),...parsed}],'Rita Vale',{
    ...snapshot,students:[{...student,processNumber:'',name}]},today).entries[0]
  assert.equal(resolveName(student.name).attendance.length,1)
  assert.equal(resolveName('Aluno diferente').attendance.length,0)
})

test('an annual batch reaches the existing absence threshold once, and undo reverses it as a unit', async () => {
  const dates = ['2026-09-16','2026-09-23','2026-09-30','2026-10-07','2026-10-14','2026-10-21']
  const entries = prepare([book(...dates.map((date,i)=>row({date,number:String(i+1),
    attendance:[{number:'5',process:'2222',code:i%2?'FI':'FJ'}]})))]).entries
  assert.equal((await save(entries)).absences,6)
  assert.equal(await db.learningRecoveries.count(),1)
  assert.equal((await save(entries)).saved,0)
  assert.equal(await db.learningRecoveries.count(),1)
  assert.equal(await api.maProfessorHistory.undo(),true)
  assert.equal(await db.learningRecoveries.count(),0)
  assert.equal(await db.lessons.count(),0)
})

test('suspected cancellations are never imported silently, even when numbered', async () => {
  for (const summary of ['Não houve aula por motivo de greve', 'A aula não foi realizada por greve',
    'Aula não dada', 'Greve', 'Feriado municipal', 'Tolerância de ponto', 'Escola encerrada', 'Falta do docente']) {
    for (const number of ['', '89']) {
      const entries = prepare([book(row({number, summary}))]).entries
      assert.equal(entries[0].lesson.status, 'cancelled', summary)
      assert.equal((await save(entries)).saved, 0)
    }
  }
  assert.equal(await db.lessons.count(), 0)
  const entries = prepare([book(row({summary:'Greve como tema de debate'}))]).entries
  assert.equal((await save(entries)).saved, 1)
})

test('unnumbered lessons require a choice and never invent attendance for cancelled periods', async () => {
  const entries = prepare([book(row({number:'', summary:'Ensaio', attendance:[{number:'5',process:'2222',code:'FI'}]}))]).entries
  const [block] = (await api.reviewGiaeHistory('y', entries)).blocks
  const key = block.plans[0].key
  assert.equal((await save(entries)).saved, 0)
  assert.equal(await db.lessonAttendance.count(), 0)
  const choice = {[key+'/confirm']:true, [key+'/invert']:true}
  assert.deepEqual(await save(entries, choice), {saved:1, absences:0})
  assert.equal((await db.lessons.toArray())[0].status,'cancelled')
  assert.equal(await api.maProfessorHistory.undo(),true)
  assert.deepEqual(await save(entries, {[key+'/confirm']:true}), {saved:1,absences:1})
  assert.equal((await db.lessons.toArray())[0].status,'taught')
  assert.equal((await save(entries)).saved,0)
})
test('unconfirmed movement holds the complete rotation while other days remain independent', async () => {
  const entries = prepare([book(row({number:''}),row({date:'2026-11-25',number:'14'}))]).entries
  const review = await api.reviewGiaeHistory('y',entries)
  const first = {...review.blocks[0].plans[0], moved:true}
  const second = {...review.blocks[1].plans[0], moved:true}
  const block = {...review.blocks[0], moved:true, plans:[first,second]}
  const choices = {[block.key]:true}
  assert.equal(api.selectedChanges(block,second,choices).write,false)
  assert.equal(api.selectedChanges(block,second,{...choices,[first.key+'/confirm']:true}).write,true)
  assert.equal((await save(entries)).saved,1)
  assert.equal((await db.lessons.toArray())[0].date,'2026-11-25')
})
