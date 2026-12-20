import assert from 'node:assert/strict'
import { after, beforeEach, test } from 'node:test'
import { mkdir, mkdtemp, rm, readFile, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { build } from 'esbuild'
import { unzipSync, strFromU8 } from 'fflate'
import { PDFDocument } from 'pdf-lib'
import 'fake-indexeddb/auto'
import React, { act } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { JSDOM } from 'jsdom'
globalThis.window = { indexedDB: globalThis.indexedDB }

// Exercise real repositories and IndexedDB transactions, not mocked persistence.
await mkdir(resolve('node_modules/.tmp'), { recursive: true })
const temp = await mkdtemp(resolve('node_modules/.tmp/handoff-'))
const bundled = resolve(temp, 'runtime.mjs')
await build({ stdin: { contents: `
export * from './src/components/ma-professor/db'
export * from './src/components/ma-professor/lessons/ufcdProgress'
export * from './src/components/ma-professor/lessons/ufcdProgressRepository'
export * from './src/components/ma-professor/lessons/ufcdCompletionProjection'
export * from './src/components/ma-professor/lessons/scheduledLessonReconciliation'
export * from './src/components/ma-professor/lessons/lessonRepository'
export * from './src/components/ma-professor/calendar/extraLessonRepository'
export * from './src/components/ma-professor/attendance/attendanceRepository'
export * from './src/components/ma-professor/attendance/attendancePeriodMetrics'
export * from './src/components/ma-professor/giaeExplicitSubmissionRepository'
export { default as DashboardView } from './src/components/ma-professor/dashboard/DashboardViewBase'
export { dashboardRepository } from './src/components/ma-professor/dashboard/dashboardRepository'
export * from './src/components/ma-professor/attendance/attendanceWorkspaceRepository'
export { default as AttendanceView } from './src/components/ma-professor/attendance/AttendanceWorkspaceView'
export * from './src/components/ma-professor/daily/dailyWorkspaceRepository'
export * from './src/components/ma-professor/assessments/assessmentWorkspaceRepository'
export * from './src/components/ma-professor/assessments/ufcdCfpModel'
export * from './src/components/ma-professor/assessments/giaeGradeCsvModel'
export { saveFinalGradeRounding } from './src/components/ma-professor/settings/absenceGradeSettingsRepository'
export * from './src/components/ma-professor/assessments/ufcdFinalGradeExcelExport'
export * from './src/components/ma-professor/assessments/ufcdCfpPdfExport'
export * from './src/components/ma-professor/groups/groupsWorkspaceRepository'
export * from './src/components/ma-professor/repository'
export * from './src/components/ma-professor/settings/backupRepository'
export * from './src/components/ma-professor/daily/dailyDraftStorage'
`, resolveDir: process.cwd(), loader: 'ts' }, bundle:true, loader:{'.wasm':'dataurl'}, jsx:'automatic', platform:'node', format:'esm', packages:'external', outfile:bundled })
const api = await import(pathToFileURL(bundled).href)
const db=api.maProfessorDb
const stamp='2026-09-01T08:00:00.000Z'
const audit={createdAt:stamp,updatedAt:stamp}
const year={...audit,id:'y',name:'2026/2027',startDate:'2026-09-01',endDate:'2027-07-31',active:true}
const group={...audit,id:'g',academicYearId:'y',name:'10 D',courseName:'TAP',gradeLevel:'10',educationType:'professional',active:true}
const subject={...audit,id:'s',academicYearId:'y',name:'Expressões',shortName:'AE',active:true}
const assignment={...audit,id:'a',academicYearId:'y',groupId:'g',subjectId:'s',displayName:'AE',active:true}
const module=(id='b',order=1,plannedPeriods=30)=>({...audit,id,academicYearId:'y',teachingAssignmentId:'a',code:id,name:id,order,plannedPeriods,plannedStartDate:null,plannedEndDate:null,active:true})
const student=(id='one',number='1')=>({...audit,id,academicYearId:'y',groupId:'g',number,name:id,active:true,notes:'',membershipPeriods:[{startDate:'2026-09-01',endDate:null}]})
const lesson=(id,extras={})=>({...audit,id,academicYearId:'y',teachingAssignmentId:'a',moduleId:'b',scheduleSlotId:null,origin:'extra',status:'taught',date:'2026-09-14',startTime:'09:00',endTime:'09:50',periodCount:1,countTowardProgress:true,plannedActivity:'',summary:'Sumário',summarySource:'manual',planificationItemIds:[],giaeStatus:'submitted',giaeSubmittedAt:stamp,notes:'',...extras})
const absence=(id,lessonId,studentId='one')=>({...audit,id,lessonId,studentId,status:'absent',code:'F',note:''})
const recoveryInput={academicYearId:'y',teachingAssignmentId:'a',moduleId:'b',studentId:'one'}
async function moveWithRecordsConfirmation(move) {
 try { return await move({}) } catch (error) {
  if (!(error instanceof api.LessonMoveRecordsError)) throw error
  return move({records:{action:'transfer',confirmationKey:error.confirmationKey}})
 }
}
async function seedAssessments() {
 await db.assessmentSchemes.put({...audit,id:'scheme',academicYearId:'y',teachingAssignmentId:'a',moduleId:null,scope:'subject',name:'Critérios',active:true})
 await db.assessmentCriteria.put({...audit,id:'criterion',schemeId:'scheme',name:'Desempenho',weightPercent:100,order:1,active:true})
 await db.lessonAssessments.put({...audit,id:'assess',academicYearId:'y',lessonId:'l',teachingAssignmentId:'a',moduleId:'b',criterionId:'criterion',title:'Atividade',activityType:'practical_work',description:'',absentScore:0,exemptScore:0})
 await db.assessmentResults.put({...audit,id:'result',assessmentId:'assess',studentId:'one',status:'evaluated',score:15,note:''})
}
beforeEach(async()=>{
 await db.open()
 await db.transaction('rw',db.tables,async()=>{for(const table of db.tables) await table.clear()})
 await db.academicYears.put(year);await db.groups.put(group);await db.subjects.put(subject);await db.teachingAssignments.put(assignment)
 await db.modules.bulkPut([module(),module('c',2),module('d',3,60)])
 await db.students.bulkPut([student(),student('two','2')]);await api.ensureDefaultMAProfessorSettings()
})
after(async()=>{db.close(); await rm(temp,{recursive:true,force:true})})

test('only submitted lessons affect progress, attendance and assessment; unticking preserves evidence',async()=>{
 await db.lessons.put(lesson('l'));await db.lessonAttendance.put(absence('f','l'));await seedAssessments()
 let snapshot=await api.assessmentWorkspaceRepository.getWorkspace('y',{teachingAssignmentId:'a',moduleId:'b'})
 assert.equal(snapshot.studentRows[0].gradeSummary.provisionalAverage,15)
 assert.equal((await api.attendanceRepository.getStudentModuleAbsenceSummary('b','one')).annualAbsencePeriods,1)
 await api.lessonRepository.markGIAEPendingExplicit('l',stamp)
 const pending=await db.lessons.get('l')
 assert.equal(api.lessonCountsTowardUfcdProgress(pending),false)
 assert.equal((await api.attendanceRepository.getStudentModuleAbsenceSummary('b','one')).annualAbsencePeriods,0)
 snapshot=await api.assessmentWorkspaceRepository.getWorkspace('y',{teachingAssignmentId:'a',moduleId:'b'})
 assert.equal(snapshot.studentRows[0].gradeSummary.provisionalAverage,null)
 assert.equal(await db.assessmentResults.count(),1); assert.equal((await db.lessonAttendance.get('f')).status,'absent')
 await api.lessonRepository.markGIAESubmittedExplicit('l',pending.updatedAt)
 assert.equal((await api.assessmentWorkspaceRepository.getWorkspace('y',{moduleId:'b',teachingAssignmentId:'a'})).studentRows[0].gradeSummary.provisionalAverage,15)
})

test('numbering follows planned chronology while submission alone confirms progress, and early C periods do not displace unfinished B',()=>{
 const lessons=[lesson('1'),lesson('2',{moduleId:'c',date:'2026-09-15'}),lesson('3',{date:'2026-09-16'})]
 let progress=api.buildUfcdModuleProgress([module(),module('c',2)],lessons)
 assert.equal(api.selectCurrentUfcd([module(),module('c',2)],progress).id,'b')
 assert.equal(progress[1].periodsRemaining,29)
 assert.equal(api.getLessonNumbering(lessons[2],lessons).lessonNumber,'3')
 lessons[0].giaeStatus='pending'
 assert.equal(api.getLessonNumbering(lessons[0],lessons).lessonNumber,'1')
 assert.equal(api.getLessonNumbering(lessons[0],lessons).lessonNumberConfirmed,false)
 assert.equal(api.getLessonNumbering(lessons[2],lessons).lessonNumber,'3')
 assert.equal(api.getLessonNumbering(lessons[2],lessons).lessonNumberConfirmed,true)
 assert.deepEqual(api.getLessonNumbering(lessons[2],lessons,new Date(2026,8,16,12)).previousUnsubmittedLesson,{id:'1',date:'2026-09-14'})
})

test('projection allocates cumulative periods even when one cell crosses a module boundary',()=>{
 const modules=[module('b',1,30),module('c',2,60),module('d',3,30)]
 const futureLessons=Array.from({length:70},(_,i)=>({date:new Date(Date.UTC(2026,9,3+i)).toISOString().slice(0,10),startTime:'09:00',periodCount:2}))
 const result=api.projectSequentialUfcdCompletionDates({modules,progress:[],actualCompletionDateByModuleId:new Map(),futureLessons})
 assert.deepEqual(result.modules.map(row=>row.estimatedCompletionDate),[futureLessons[14].date,futureLessons[44].date,futureLessons[59].date])
 const split=api.projectSequentialUfcdCompletionDates({modules:[module('b',1,1),module('c',2,1)],progress:[],actualCompletionDateByModuleId:new Map(),futureLessons:[futureLessons[0]]})
 assert.deepEqual(split.modules.map(row=>row.estimatedCompletionDate),[futureLessons[0].date,futureLessons[0].date])
})

test('projection continues beyond timetable/year, respects blocked dates, and adds no persisted lessons',async()=>{
 const today=api.todayISO()
 await db.academicYears.update('y',{startDate:'2026-01-01',endDate:today})
 await db.weeklyScheduleSlots.put({...audit,id:'slot',academicYearId:'y',teachingAssignmentId:'a',weekday:1,startTime:'09:00',endTime:'09:50',periodCount:1,validFrom:'2026-01-01',validUntil:today,active:true})
 const projection=await api.ufcdProgressRepository.getAssignmentCompletionProjection('a')
 assert.ok(projection.disciplineCompletionDate>today)
 assert.equal(await db.lessons.count(),0)
 const firstCompletion=projection.modules[0].estimatedCompletionDate
 await db.schoolCalendarEvents.put({...audit,id:'blocked',academicYearId:'y',title:'Interrupção',description:'',type:'school_break',scope:'all',groupId:null,teachingAssignmentId:null,startDate:firstCompletion,endDate:firstCompletion,blocksLessons:true})
 const later=await api.ufcdProgressRepository.getAssignmentCompletionProjection('a')
 assert.ok(later.modules[0].estimatedCompletionDate>firstCompletion)
})

test('unit threshold warns beforehand and requires recovery at exactly ten percent and above',()=>{
 const level=(absencePeriods)=>api.getAttendanceWarningLevel({plannedPeriods:120,absencePeriods,nextLessonPeriods:1,warningPercent:8,recoveryThresholdPercent:10})
 assert.deepEqual([9,10,11,12,13].map(level),['regular','warning','warning','recovery_required','recovery_required'])
 assert.equal(api.getAttendanceWarningLevel({plannedPeriods:99,absencePeriods:10,nextLessonPeriods:1,warningPercent:8,recoveryThresholdPercent:10}),'recovery_required')
})

test('each UFCD, UC or module uses its own full planned workload and weighted absence periods',async()=>{
 await db.modules.bulkPut([module('b',1,50),module('c',2,100),module('d',3,50)])
 await db.lessons.bulkPut([
  lesson('b-absent',{periodCount:6}),lesson('b-present',{periodCount:2,date:'2026-09-15'}),
  lesson('c-absent',{moduleId:'c',periodCount:9}),
  lesson('b-cancelled',{periodCount:20,status:'cancelled'}),
  lesson('b-future',{periodCount:20,status:'planned',date:'2099-09-14',giaeStatus:'pending',giaeSubmittedAt:null}),
  lesson('b-extra',{periodCount:20,countTowardProgress:false})
 ])
 await db.lessonAttendance.bulkPut(['b-absent','c-absent','b-cancelled','b-future','b-extra'].map(id=>absence(id+'-f',id)))
 const summaries=await Promise.all(['b','c','d'].map(id=>api.attendanceRepository.getStudentModuleAbsenceSummary(id,'one')))
 assert.deepEqual(summaries.map(row=>[row.annualAbsencePeriods,row.annualPlannedPeriods,row.absencePercent,row.warningLevel]),[
  [6,50,12,'recovery_required'],[9,100,9,'warning'],[0,50,0,'regular']
 ])
 const daily=await api.dailyWorkspaceRepository.getLessonWorkspace('y','b-absent')
 assert.equal(daily.students.find(row=>row.student.id==='one').absenceSummary.annualAbsencePeriods,6)
 assert.equal(daily.students.find(row=>row.student.id==='one').absenceSummary.absencePercent,12)
 // A longer or inactive sibling cannot dilute the limit of an existing unit.
 await db.modules.put({...module('sibling',4,2000),active:false})
 await db.modules.update('c',{plannedPeriods:2000})
 assert.equal((await api.attendanceRepository.getStudentModuleAbsenceSummary('b','one')).absencePercent,12)
 assert.equal(await db.learningRecoveries.count(),0,'Reading revised summaries must preserve stored records')
})

test('exactly ten percent creates independent automatic recoveries per unit, including six absences in sixty periods',async()=>{
 await db.modules.bulkPut([module('b',1,60),module('c',2,100)])
 await db.lessons.bulkPut([lesson('b-limit',{periodCount:5}),lesson('c-limit',{moduleId:'c',periodCount:9})])
 await db.lessonAttendance.bulkPut([absence('b-f','b-limit'),absence('c-f','c-limit')])
 assert.deepEqual((await Promise.all(['b','c'].map(id=>api.attendanceRepository.getStudentModuleAbsenceSummary(id,'one')))).map(row=>row.warningLevel),['warning','warning'])
 assert.deepEqual(await api.attendanceRepository.synchronizeRecoveriesForActiveAcademicYear(),[])
 await db.lessons.update('b-limit',{periodCount:6})
 await db.lessons.update('c-limit',{periodCount:10})
 assert.deepEqual((await Promise.all(['b','c'].map(id=>api.attendanceRepository.getStudentModuleAbsenceSummary(id,'one')))).map(row=>row.warningLevel),['recovery_required','recovery_required'])
 const created=await api.attendanceRepository.synchronizeRecoveriesForActiveAcademicYear()
 assert.deepEqual(created.map(row=>row.moduleId).sort(),['b','c'])
 assert.deepEqual(created.map(row=>row.absencePercentAtTrigger),[10,10])
 assert.deepEqual(await api.attendanceRepository.synchronizeRecoveriesForActiveAcademicYear(),[])
 const before=await db.learningRecoveries.toArray()
 db.close();await db.open()
 assert.deepEqual(await db.learningRecoveries.toArray(),before)
 const workspace=await api.attendanceWorkspaceRepository.getWorkspace('y',{teachingAssignmentId:'a',moduleId:'b'})
 assert.deepEqual(workspace.alertRows.filter(row=>row.student.id==='one').map(row=>row.module.id).sort(),['b','c'])
 assert.equal(workspace.rows.find(row=>row.student.id==='one').summary.absencePercent,10)
 assert.equal(workspace.rows.find(row=>row.student.id==='one').absences.length,1)
 assert.equal(workspace.totals.recoveryRequiredCount,1)
 const daily=await api.dailyWorkspaceRepository.getLessonWorkspace('y','b-limit')
 assert.equal(daily.students.find(row=>row.student.id==='one').absenceSummary.warningLevel,'recovery_required')
 const html=renderToStaticMarkup(React.createElement(api.AttendanceView,{snapshot:workspace}))
 assert.match(html,/calculada separadamente sobre a carga total de cada UFCD, UC ou módulo/)
 assert.doesNotMatch(html,/somando todas as UFCD|Carga anual da disciplina/)
 assert.match(html,/atingem ou ultrapassam/)
 assert.match(html,/Recuperação necessária/)
 assert.doesNotMatch(html,/Limite ultrapassado/)
 const existing=await api.attendanceRepository.ensureLearningRecovery('b','one')
 assert.equal(existing.id,created.find(row=>row.moduleId==='b').id)
 assert.deepEqual(await db.learningRecoveries.toArray(),before)
})

test('confirming the sixth absent period in the GIAE immediately creates the recovery and updates assessment', async () => {
  await db.modules.put(module('b', 1, 60))
  await db.lessons.bulkPut([
    lesson('first-five', {periodCount: 5}),
    lesson('sixth', {giaeStatus: 'pending', giaeSubmittedAt: null})
  ])
  await db.lessonAttendance.put(absence('f1', 'first-five'))
  await api.attendanceRepository.setStudentAttendance('sixth', {studentId: 'one', status: 'absent'})
  assert.equal(await db.learningRecoveries.count(), 0)
  const submitted = await api.giaeExplicitSubmissionRepository.markSubmitted({lessonId: 'sixth', expectedUpdatedAt: stamp})
  const [recovery] = await db.learningRecoveries.toArray()
  assert.equal(recovery?.absencePercentAtTrigger, 10)
  const snapshot = await api.assessmentWorkspaceRepository.getWorkspace('y', {teachingAssignmentId: 'a', moduleId: 'b'})
  assert.equal(snapshot.studentRows.find(row => row.student.id === 'one').recoveryPending, true)
  await api.giaeExplicitSubmissionRepository.markSubmitted({lessonId: 'sixth', expectedUpdatedAt: submitted.updatedAt})
  assert.deepEqual(await db.learningRecoveries.toArray(), [recovery])
})

test('bulk GIAE confirmation accepts the same prepared lessons as individual confirmation and rolls back stale batches', async () => {
  const pending = {giaeStatus: 'pending', giaeSubmittedAt: null}
  await db.lessons.bulkPut([
    lesson('first', {...pending, periodCount: 2}),
    lesson('future', {...pending, status: 'planned', date: '2027-01-12'}),
    lesson('excluded', {...pending, countTowardProgress: false, moduleId: 'c', periodCount: 10})
  ])
  await db.lessonAttendance.bulkPut([absence('a1', 'first'), absence('a2', 'future'), absence('a3', 'excluded')])
  const inputs = ['first', 'future', 'excluded'].map(lessonId => ({lessonId, expectedUpdatedAt: stamp}))
  await assert.rejects(api.giaeExplicitSubmissionRepository.markManySubmitted([inputs[0], {...inputs[1], expectedUpdatedAt: 'stale'}]), /alterada/)
  assert.equal((await db.lessons.get('first')).giaeStatus, 'pending')
  assert.equal(await db.learningRecoveries.count(), 0)
  const updated = await api.giaeExplicitSubmissionRepository.markManySubmitted(inputs)
  assert.ok(updated.every(row => row.giaeStatus === 'submitted' && row.status === 'taught'))
  assert.deepEqual((await db.learningRecoveries.toArray()).map(row => [row.moduleId, row.absencePercentAtTrigger]), [['b', 10]])
})

test('editing the note of a remaining absence after recovery does not trigger a new attempt', async () => {
  await db.lessons.bulkPut([lesson('selected'), lesson('remaining', {periodCount: 3})])
  await db.lessonAttendance.bulkPut([absence('selected-f', 'selected'), absence('remaining-f', 'remaining')])
  const recovery = await api.attendanceRepository.ensureLearningRecovery('b', 'one')
  const completed = await api.attendanceRepository.updateLearningRecovery(recovery.id, {
    status: 'completed', recoveryDate: '2026-10-02', recoveryGrade: 15, selectedAbsenceIds: ['selected-f']
  })
  const mark = (status, note = '') => api.attendanceRepository.setStudentAttendance('remaining', {studentId: 'one', status, note})
  await mark('absent')
  await mark('absent', 'Observação corrigida')
  assert.equal((await db.lessonAttendance.get('remaining-f')).note, 'Observação corrigida')
  assert.deepEqual(await db.learningRecoveries.toArray(), [completed])
  const backup = JSON.parse(JSON.stringify(await api.createMAProfessorBackup()))
  assert.equal(api.validateMAProfessorBackup(backup).valid, true)
  await api.restoreMAProfessorBackup(backup)
  assert.deepEqual((await db.learningRecoveries.get(completed.id)).remainingAbsenceIdsAtCompletion, ['remaining-f'])
  assert.equal((await db.lessonAttendance.get('remaining-f')).absenceRecordedAt, stamp)
  assert.deepEqual(await api.attendanceRepository.synchronizeRecoveriesForModule('b'), [])
  await mark('present')
  await mark('absent')
  assert.equal(await db.learningRecoveries.count(), 2)
})

test('an absence saved before completion first counts when its lesson is submitted', async () => {
  await db.lessons.bulkPut([lesson('first', {periodCount: 3}), lesson('later', {
    periodCount: 3, giaeStatus: 'pending', giaeSubmittedAt: null
  })])
  await db.lessonAttendance.bulkPut([absence('a1', 'first'), absence('a2', 'later')])
  const recovery = await api.attendanceRepository.ensureLearningRecovery('b', 'one')
  await api.attendanceRepository.updateLearningRecovery(recovery.id, {
    status: 'completed', recoveryDate: '2026-10-02', recoveryGrade: 12, selectedAbsenceIds: ['a1']
  })
  await api.giaeExplicitSubmissionRepository.markSubmitted({lessonId: 'later', expectedUpdatedAt: stamp})
  assert.equal(await db.learningRecoveries.count(), 2)
  assert.equal((await db.learningRecoveries.get(recovery.id)).status, 'completed')
})

test('editing an earlier completed attempt keeps the grade of the latest attempt', async () => {
  const complete = grade => api.attendanceRepository.createLearningRecovery({
    ...recoveryInput, status: 'completed', recoveryDate: '2026-10-02', recoveryGrade: grade
  })
  const first = await complete(11)
  const last = await complete(16)
  await api.attendanceRepository.updateLearningRecovery(first.id, {contents: 'Correção de texto'})
  const result = await api.assessmentWorkspaceRepository.getWorkspace('y', {teachingAssignmentId: 'a', moduleId: 'b'})
  assert.equal(result.studentRows.find(row => row.student.id === 'one').gradeSummary.confirmedFinalGrade, 16)
  assert.equal((await db.learningRecoveries.get(last.id)).recoveryGrade, 16)
})

test('professional recovery retains the decimal mark and confirms an integer for the GIAE CSV', async () => {
  await db.students.update('one', {processNumber: '00123'})
  await api.saveFinalGradeRounding('up')
  const recovery = await api.attendanceRepository.createLearningRecovery({
    ...recoveryInput, status: 'completed', recoveryDate: '2026-10-02', recoveryGrade: 9.1
  })
  const exportCsv = async () => api.buildGIAEGradeCsvExport(
    await api.assessmentWorkspaceRepository.getWorkspace('y', {teachingAssignmentId: 'a', moduleId: 'b'})
  )
  assert.equal(recovery.recoveryGrade, 9.1)
  assert.equal(recovery.confirmedRecoveryFinalGrade, 10)
  assert.match((await exportCsv()).csv, /00123,10,/)
  await api.saveFinalGradeRounding('nearest')
  await api.attendanceRepository.updateLearningRecovery(recovery.id, {recoveryGrade: 9.1, contents: 'Observação'})
  assert.match((await exportCsv()).csv, /00123,10,/)
  const backup = await api.createMAProfessorBackup()
  assert.equal(api.validateMAProfessorBackup(backup).valid, true)
  delete backup.data.learningRecoveries[0].confirmedRecoveryFinalGrade
  await api.restoreMAProfessorBackup(backup)
  assert.equal((await exportCsv()).rows.length, 0)
  await api.attendanceRepository.updateLearningRecovery(recovery.id, {recoveryGrade: 9.1})
  assert.match((await exportCsv()).csv, /00123,9,/)
  await api.attendanceRepository.updateLearningRecovery(recovery.id, {recoveryGrade: 12})
  assert.match((await exportCsv()).csv, /00123,12,/)
})

test('concurrent recovery checks both succeed and report a single creation', async () => {
  await db.lessons.put(lesson('threshold', {periodCount: 3}))
  await db.lessonAttendance.put(absence('f', 'threshold'))
  const check = () => api.attendanceRepository.synchronizeRecoveriesForModule('b')
  const results = await Promise.all([check(), check()])
  assert.equal(results.flat().length, 1)
  assert.equal(await db.learningRecoveries.count(), 1)
})

test('dashboard shows the unit denominator and distinguishes pending, in-progress and completed recoveries', async () => {
  await db.lessons.put(lesson('threshold', {periodCount: 3}))
  await db.lessonAttendance.put(absence('f', 'threshold'))
  const recovery = await api.attendanceRepository.ensureLearningRecovery('b', 'one')
  for (const [status, label] of [['pending', 'Recuperação pendente'], ['in_progress', 'Recuperação em curso'], ['completed', 'Recuperação concluída']]) {
    await db.learningRecoveries.update(recovery.id, {status})
    const snapshot = await api.dashboardRepository.getDashboard('y', '2026-10-02')
    const html = renderToStaticMarkup(React.createElement(api.DashboardView, {snapshot, showDailyWorkspace: false}))
    const card = [...html.matchAll(/<article[^>]*>.*?<\/article>/gs)].find(([content]) => content.includes('Atenção à assiduidade') || content.includes('Recuperação necessária'))?.[0]
    assert.ok(card?.includes(label), label)
    assert.match(card, /3\s*\/\s*30 tempos de falta/)
    if (status === 'completed') assert.doesNotMatch(card, /Recuperação em curso/)
  }
})

test('recovery completion removes only selected absences in its own unit and preserves the other unit and history',async()=>{
 await db.modules.bulkPut([module('b',1,50),module('c',2,50)])
 await db.lessons.bulkPut([lesson('b-lesson',{periodCount:6}),lesson('c-lesson',{moduleId:'c',periodCount:6})])
 await db.lessonAttendance.bulkPut([absence('b-f','b-lesson'),absence('c-f','c-lesson')])
 await api.attendanceRepository.synchronizeRecoveriesForActiveAcademicYear()
 const before=await db.learningRecoveries.toArray()
 const recovery=before.find(row=>row.moduleId==='b')
 assert.ok(recovery)
 await assert.rejects(api.attendanceRepository.updateLearningRecovery(recovery.id,{status:'completed',recoveryDate:'2026-10-02',recoveryGrade:16,selectedAbsenceIds:['c-f']}))
 assert.deepEqual(await db.learningRecoveries.toArray(),before)
 assert.equal((await db.lessonAttendance.get('c-f')).status,'absent')
 await api.attendanceRepository.updateLearningRecovery(recovery.id,{status:'completed',recoveryDate:'2026-10-02',recoveryGrade:16,selectedAbsenceIds:['b-f']})
 assert.equal((await db.lessonAttendance.get('b-f')).status,'present')
 assert.equal((await db.lessonAttendance.get('c-f')).status,'absent')
 assert.deepEqual(await db.learningRecoveries.get(before.find(row=>row.moduleId==='c').id),before.find(row=>row.moduleId==='c'))
 assert.equal((await api.attendanceRepository.getStudentModuleAbsenceSummary('b','one')).absencePercent,0)
 assert.equal((await api.attendanceRepository.getStudentModuleAbsenceSummary('c','one')).absencePercent,12)
 assert.deepEqual(await api.attendanceRepository.synchronizeRecoveriesForActiveAcademicYear(),[])
})

test('manual and completed recoveries are preserved, and another unit cannot restart a completed attempt',async()=>{
 await db.modules.bulkPut([module('b',1,50),module('c',2,50)])
 const manual=await api.attendanceRepository.createLearningRecovery({...recoveryInput,moduleId:'c',status:'in_progress',contents:'Conteúdos preservados',activity:'Trabalho do professor'})
 await db.lessons.bulkPut([lesson('b-first'),lesson('b-remaining',{periodCount:6})])
 await db.lessonAttendance.bulkPut([absence('b-first-f','b-first'),absence('b-remaining-f','b-remaining')])
 const [automatic]=await api.attendanceRepository.synchronizeRecoveriesForActiveAcademicYear()
 assert.equal(automatic.moduleId,'b','An active recovery in another unit must not prevent this one')
 const completed=await api.attendanceRepository.updateLearningRecovery(automatic.id,{status:'completed',recoveryDate:'2026-10-02',recoveryGrade:15,selectedAbsenceIds:['b-first-f']})
 const later=new Date(Date.now()+1000).toISOString()
 await db.lessons.put(lesson('c-new',{moduleId:'c',periodCount:6}))
 await db.lessonAttendance.put({...absence('c-new-f','c-new'),updatedAt:later})
 assert.equal((await api.attendanceRepository.ensureLearningRecovery('b','one')).id,completed.id)
 assert.deepEqual(await api.attendanceRepository.synchronizeRecoveriesForActiveAcademicYear(),[])
 assert.deepEqual(await db.learningRecoveries.get(manual.id),manual)
 assert.deepEqual(await db.learningRecoveries.get(completed.id),completed)
 await db.lessons.put(lesson('b-new'))
 await db.lessonAttendance.put({...absence('b-new-f','b-new'),updatedAt:later})
 const next=await api.attendanceRepository.ensureLearningRecovery('b','one')
 assert.notEqual(next.id,completed.id)
 assert.equal(next.moduleId,'b')
 assert.deepEqual(await db.learningRecoveries.get(manual.id),manual)
 assert.deepEqual(await db.learningRecoveries.get(completed.id),completed)
})

test('an old cross-unit selection can be reviewed and saved in the real recovery form without changing history on opening',async()=>{
 await db.lessons.bulkPut([lesson('b-lesson'),lesson('c-lesson',{moduleId:'c'})])
 await db.lessonAttendance.bulkPut([absence('b-f','b-lesson'),absence('c-f','c-lesson')])
 const recovery=await api.attendanceRepository.createLearningRecovery({...recoveryInput,contents:'Conteúdos antigos',selectedAbsenceIds:['b-f','c-f']})
 const snapshot=await api.attendanceWorkspaceRepository.getWorkspace('y',{teachingAssignmentId:'a',moduleId:'b'})
 const dom=new JSDOM('<div id="root"></div>',{url:'https://recovery.test'})
 Object.defineProperty(dom.window,'indexedDB',{value:globalThis.indexedDB})
 const originals=new Map()
 for(const [key,value] of Object.entries({window:dom.window,document:dom.window.document,navigator:dom.window.navigator,HTMLElement:dom.window.HTMLElement,IS_REACT_ACT_ENVIRONMENT:true})) {
  originals.set(key,Object.getOwnPropertyDescriptor(globalThis,key))
  Object.defineProperty(globalThis,key,{configurable:true,writable:true,value})
 }
 const {createRoot}=await import('react-dom/client')
 const root=createRoot(document.getElementById('root'))
 try {
  let submitted
  let finishSave
  const saved=new Promise(resolve=>{finishSave=resolve})
  await act(async()=>root.render(React.createElement(api.AttendanceView,{
   snapshot,onFiltersChange:()=>{},
   onUpdateRecovery:async(id,changes)=>{submitted=changes;await api.attendanceWorkspaceRepository.updateRecovery(id,changes);finishSave()}
  })))
  await act(async()=>document.querySelector('input[type="checkbox"]').click())
  const manage=[...document.querySelectorAll('button')].find(node=>node.textContent.trim()==='Gerir recuperação')
  assert.ok(manage)
  await act(async()=>manage.click())
  assert.match(document.body.textContent,/A seleção foi ajustada às faltas desta unidade/)
  assert.equal(document.querySelectorAll('fieldset input[type="checkbox"]').length,1)
  assert.equal(document.querySelector('fieldset input[type="checkbox"]').checked,true)
  assert.deepEqual(await db.learningRecoveries.get(recovery.id),recovery,'Opening and reviewing must not rewrite the existing recovery')
  await act(async()=>{
   document.querySelector('form').dispatchEvent(new dom.window.Event('submit',{bubbles:true,cancelable:true}))
   let timeout
   try {
    await Promise.race([saved,new Promise((_,reject)=>{timeout=setTimeout(()=>reject(new Error('Recovery save did not finish: '+document.body.textContent)),2000)})])
   } finally {clearTimeout(timeout)}
  })
  assert.deepEqual(submitted.selectedAbsenceIds,['b-f'])
  assert.deepEqual((await db.learningRecoveries.get(recovery.id)).selectedAbsenceIds,['b-f'])
  assert.equal((await db.learningRecoveries.get(recovery.id)).contents,'Conteúdos antigos')
  assert.equal((await db.lessonAttendance.get('b-f')).status,'absent')
  assert.equal((await db.lessonAttendance.get('c-f')).status,'absent')
 } finally {
  await act(async()=>root.unmount())
  dom.window.close()
  for(const [key,descriptor] of originals) {
   if(descriptor) Object.defineProperty(globalThis,key,descriptor)
   else delete globalThis[key]
  }
 }
})

test('recovery requires date, grade and explicit valid selection; commits removal and final grade atomically',async()=>{
 await db.lessons.bulkPut([lesson('l'),lesson('l2',{date:'2026-09-15'})]);await db.lessonAttendance.bulkPut([absence('f','l'),absence('f2','l2'),absence('other','l','two')])
 await seedAssessments()
 const rec=await api.attendanceRepository.createLearningRecovery(recoveryInput)
 assert.equal((await db.lessonAttendance.get('f')).status,'absent')
 assert.equal((await api.assessmentWorkspaceRepository.getWorkspace('y',{moduleId:'b',teachingAssignmentId:'a'})).studentRows[0].gradeSummary.confirmedFinalGrade,null)
 await assert.rejects(api.attendanceRepository.updateLearningRecovery(rec.id,{status:'completed'}))
 await assert.rejects(api.attendanceRepository.updateLearningRecovery(rec.id,{status:'completed',recoveryDate:'2026-10-02',recoveryGrade:16,selectedAbsenceIds:['other']}))
 assert.equal((await db.lessonAttendance.get('f')).status,'absent');assert.equal((await db.learningRecoveries.get(rec.id)).status,'pending')
 const completed=await api.attendanceRepository.updateLearningRecovery(rec.id,{status:'completed',recoveryDate:'2026-10-02',recoveryGrade:16,selectedAbsenceIds:['f']})
 assert.equal(completed.removedAbsences[0].date,'2026-09-14')
 assert.equal((await db.lessonAttendance.get('f')).status,'present');assert.equal((await db.lessonAttendance.get('f2')).status,'absent');assert.equal((await db.lessonAttendance.get('other')).status,'absent')
 assert.equal(await db.assessmentResults.count(),1)
 const snapshot=await api.assessmentWorkspaceRepository.getWorkspace('y',{moduleId:'b',teachingAssignmentId:'a'})
 assert.equal(snapshot.studentRows[0].gradeSummary.confirmedFinalGrade,16)
 const individual={...snapshot,recoveryEmission:{date:completed.recoveryDate},studentRows:snapshot.studentRows.filter(row=>row.student.id==='one')}
 const model=api.buildUfcdCfpModel(individual);assert.equal(model.rows.length,1);assert.match(model.moduleLabel,/Recuperação de assiduidade/)
 await db.lessonAttendance.update('f',{status:'absent',updatedAt:'2026-10-03T12:00:00Z'})
 assert.equal((await api.attendanceRepository.listRecoverableAbsences('a','one')).length,2)
 db.close();await db.open();assert.equal((await db.learningRecoveries.get(rec.id)).recoveryGrade,16)
})

test('manual recovery without absences accepts date/grade but invents no school records',async()=>{
 const completed=await api.attendanceRepository.createLearningRecovery({...recoveryInput,status:'completed',recoveryDate:'2026-10-02',recoveryGrade:14})
 assert.equal(completed.status,'completed');assert.deepEqual(completed.removedAbsences,[])
 assert.equal(await db.lessonAttendance.count(),0);assert.equal(await db.assessmentResults.count(),0)
 assert.equal((await api.assessmentWorkspaceRepository.getWorkspace('y',{teachingAssignmentId:'a',moduleId:'b'})).studentRows[0].gradeSummary.confirmedFinalGrade,14)
})

test('two consecutive one-period cells advance to the next UFCD immediately at the boundary',()=>{
 const slots=[
  {...audit,id:'slot-1',academicYearId:'y',teachingAssignmentId:'a',weekday:1,startTime:'09:00',endTime:'09:50',periodCount:1,validFrom:'2026-09-01',validUntil:'2027-07-31',active:true},
  {...audit,id:'slot-2',academicYearId:'y',teachingAssignmentId:'a',weekday:1,startTime:'10:00',endTime:'10:50',periodCount:1,validFrom:'2026-09-01',validUntil:'2027-07-31',active:true}
 ]
 const result=api.planScheduledLessonReconciliation({academicYear:year,assignments:[assignment],slots,modules:[module('b',1,1),module('c',2,1)],events:[],lessons:[],relatedLessonIds:new Set(),dateFrom:'2026-09-14',dateTo:'2026-09-14'})
 assert.deepEqual(result.createLessons.map(row=>row.moduleId),['b','c'])
})

test('from-here permutation swaps the recurring cells atomically from the selected week',async()=>{
 const slotA={...audit,id:'slot-a',academicYearId:'y',teachingAssignmentId:'a',weekday:1,startTime:'09:00',endTime:'09:50',periodCount:1,validFrom:'2026-09-01',validUntil:'2027-07-31',active:true}
 const slotB={...audit,id:'slot-b',academicYearId:'y',teachingAssignmentId:'a',weekday:2,startTime:'10:00',endTime:'10:50',periodCount:1,validFrom:'2026-09-01',validUntil:'2027-07-31',active:true}
 await db.weeklyScheduleSlots.bulkPut([slotA,slotB])
 await db.lessons.bulkPut([
  lesson('p1',{origin:'scheduled',scheduleSlotId:'slot-a',date:'2026-09-14',startTime:'09:00',endTime:'09:50',summary:'Sumário preservado',plannedActivity:'Atividade preservada',notes:'Nota preservada',planificationItemIds:['plan-1'],status:'planned',giaeStatus:'pending',giaeSubmittedAt:null}),
  lesson('p2',{origin:'scheduled',scheduleSlotId:'slot-a',date:'2026-09-21',startTime:'09:00',endTime:'09:50',summary:'',status:'planned',giaeStatus:'pending',giaeSubmittedAt:null}),
  lesson('s1',{origin:'scheduled',scheduleSlotId:'slot-b',date:'2026-09-15',startTime:'10:00',endTime:'10:50',summary:'',status:'planned',giaeStatus:'pending',giaeSubmittedAt:null}),
  lesson('s2',{origin:'scheduled',scheduleSlotId:'slot-b',date:'2026-09-22',startTime:'10:00',endTime:'10:50',summary:'',status:'planned',giaeStatus:'pending',giaeSubmittedAt:null})
 ])
 await db.lessonAttendance.put(absence('p1-f','p1'))
 await db.lessonAssessments.put({...audit,id:'p1-assess',academicYearId:'y',lessonId:'p1',teachingAssignmentId:'a',moduleId:'b',criterionId:'criterion-preserved',title:'Avaliação preservada',activityType:'practical_work',description:'',absentScore:0,exemptScore:0})
 await moveWithRecordsConfirmation(options=>api.lessonRepository.moveLessonWithScope('p1',{date:'2026-09-15',startTime:'10:00',endTime:'10:50'},stamp,'from_here',{id:'s1',updatedAt:stamp},options))
 assert.deepEqual([(await db.lessons.get('p1')).date,(await db.lessons.get('p2')).date],['2026-09-15','2026-09-22'])
 assert.deepEqual([(await db.lessons.get('s1')).date,(await db.lessons.get('s2')).date],['2026-09-14','2026-09-21'])
 const preserved=await db.lessons.get('p1')
 assert.equal(preserved.summary,'Sumário preservado')
 assert.equal(preserved.plannedActivity,'Atividade preservada')
 assert.equal(preserved.notes,'Nota preservada')
 assert.deepEqual(preserved.planificationItemIds,['plan-1'])
 assert.equal((await db.lessonAttendance.get('p1-f')).lessonId,'p1')
 assert.equal((await db.lessonAssessments.get('p1-assess')).lessonId,'p1')
 assert.equal((await db.weeklyScheduleSlots.get('slot-a')).validUntil,'2026-09-13')
 assert.equal((await db.weeklyScheduleSlots.get('slot-b')).validUntil,'2026-09-13')
 assert.equal(await db.weeklyScheduleSlots.count(),4)
 assert.equal(await db.lessons.count(),4)
})

test('scoped schedule change aborts completely when any affected lesson is submitted',async()=>{
 const slotA={...audit,id:'slot-a',academicYearId:'y',teachingAssignmentId:'a',weekday:1,startTime:'09:00',endTime:'09:50',periodCount:1,validFrom:'2026-09-01',validUntil:'2027-07-31',active:true}
 const slotB={...audit,id:'slot-b',academicYearId:'y',teachingAssignmentId:'a',weekday:2,startTime:'10:00',endTime:'10:50',periodCount:1,validFrom:'2026-09-01',validUntil:'2027-07-31',active:true}
 await db.weeklyScheduleSlots.bulkPut([slotA,slotB])
 await db.lessons.bulkPut([
  lesson('p1',{origin:'scheduled',scheduleSlotId:'slot-a',date:'2026-09-14',startTime:'09:00',endTime:'09:50',summary:'',status:'planned',giaeStatus:'pending',giaeSubmittedAt:null}),
  lesson('p2',{origin:'scheduled',scheduleSlotId:'slot-a',date:'2026-09-21',startTime:'09:00',endTime:'09:50'}),
  lesson('p0',{origin:'scheduled',scheduleSlotId:'slot-a',date:'2026-09-07',startTime:'09:00',endTime:'09:50'}),
  lesson('s1',{origin:'scheduled',scheduleSlotId:'slot-b',date:'2026-09-15',startTime:'10:00',endTime:'10:50',summary:'',status:'planned',giaeStatus:'pending',giaeSubmittedAt:null}),
  lesson('s2',{origin:'scheduled',scheduleSlotId:'slot-b',date:'2026-09-22',startTime:'10:00',endTime:'10:50'})
 ])
 const before=await db.lessons.toArray()
 await assert.rejects(api.lessonRepository.moveLessonWithScope('p1',{date:'2026-09-15',startTime:'10:00',endTime:'10:50'},stamp,'from_here',{id:'s1',updatedAt:stamp}),error=>{
  assert.ok(error instanceof api.LessonMoveBlockedError)
  assert.deepEqual(error.lessons.map(row=>row.id),['p2','s2'])
  assert.deepEqual(error.lessons[0],{id:'p2',date:'2026-09-21',startTime:'09:00',endTime:'09:50'})
  return true
 })
 await assert.rejects(api.lessonRepository.moveLessonWithScope('p1',{date:'2026-09-15',startTime:'10:00',endTime:'10:50'},stamp,'whole_schedule',{id:'s1',updatedAt:stamp}),error=>{
  assert.deepEqual(error.lessons.map(row=>row.id),['p0','p2','s2'])
  return true
 })
 assert.deepEqual(await db.lessons.toArray(),before)
 assert.equal((await db.lessons.get('p1')).date,'2026-09-14')
 assert.equal((await db.weeklyScheduleSlots.get('slot-a')).validUntil,'2027-07-31')
 assert.equal(await db.weeklyScheduleSlots.count(),2)
})

test('submitted lessons cannot move or change module; swapping keeps both lessons and evidence',async()=>{
 await db.lessons.bulkPut([lesson('l'),lesson('other',{date:'2026-09-15',giaeStatus:'pending',giaeSubmittedAt:null})]);await db.lessonAttendance.put(absence('f','l'))
 await assert.rejects(api.lessonRepository.updateLesson('l',{moduleId:'c'}),/retire primeiro/)
 await assert.rejects(api.lessonRepository.moveLesson('l',{date:'2026-09-15',startTime:'09:00',endTime:'09:50'},stamp),/retire primeiro/)
 await api.lessonRepository.markGIAEPendingExplicit('l',stamp)
 await assert.rejects(api.lessonRepository.updateLesson('l',{moduleId:'c'}),/faltas/)
 const first=await db.lessons.get('l');const other=await db.lessons.get('other')
 const moved=await moveWithRecordsConfirmation(options=>api.lessonRepository.moveLesson('l',{date:other.date,startTime:other.startTime,endTime:other.endTime},first.updatedAt,{id:other.id,updatedAt:other.updatedAt},options))
 assert.equal(moved.date,'2026-09-15');assert.equal((await db.lessons.get('other')).date,'2026-09-14');assert.equal(await db.lessons.count(),2);assert.equal((await db.lessonAttendance.get('f')).lessonId,'l')
})

test('deleting one student requires ELIMINAR and removes only that student records',async()=>{
 await db.lessons.put(lesson('l'));await seedAssessments();await db.lessonAttendance.bulkPut([absence('f','l'),absence('other','l','two')])
 await api.attendanceRepository.createLearningRecovery(recoveryInput)
 await assert.rejects(api.groupsWorkspaceRepository.deleteStudent('one','APAGAR'))
 await api.groupsWorkspaceRepository.deleteStudent('one','ELIMINAR')
 assert.equal(await db.students.get('one'),undefined);assert.ok(await db.students.get('two'))
 assert.equal(await db.assessmentResults.count(),0);assert.equal(await db.learningRecoveries.count(),0);assert.equal(await db.lessonAttendance.count(),1)
 assert.equal(await db.lessonAssessments.count(),1);assert.equal(await db.lessons.count(),1)
})

test('reordering preserves the position of every module with submitted lessons',async()=>{
 await db.lessons.put(lesson('l',{moduleId:'c'}))
 await assert.rejects(api.maProfessorRepository.moveUnstartedModule('c',1,stamp),/lições submetidas/)
 await api.maProfessorRepository.moveUnstartedModule('b',1,stamp)
 assert.equal((await db.modules.get('c')).order,2);assert.equal((await db.modules.get('b')).order,3);assert.equal((await db.modules.get('d')).order,1)
})


test('new optional recovery and move fields survive JSON backup validation and restore',async()=>{
 await db.lessons.put(lesson('l',{giaeStatus:'pending',giaeSubmittedAt:null,scheduleOriginalPosition:{date:'2026-09-07',startTime:'09:00'}}))
 const recovery=await api.attendanceRepository.createLearningRecovery({...recoveryInput,status:'completed',recoveryDate:'2026-10-02',recoveryGrade:17})
 await db.modules.update('b',{lastEmissionFingerprint:'emitted-fingerprint'})
 const backup=JSON.parse(JSON.stringify(await api.createMAProfessorBackup()))
 const validation=api.validateMAProfessorBackup(backup)
 assert.equal(validation.valid,true,JSON.stringify(validation.issues))
 await api.restoreMAProfessorBackup(backup)
 assert.deepEqual((await db.lessons.get('l')).scheduleOriginalPosition,{date:'2026-09-07',startTime:'09:00'})
 assert.equal((await db.learningRecoveries.get(recovery.id)).recoveryGrade,17)
 assert.deepEqual((await db.learningRecoveries.get(recovery.id)).removedAbsences,[])
 assert.equal((await db.modules.get('b')).lastEmissionFingerprint,'emitted-fingerprint')
})

test('move uses only date/time; submitted destinations and stale versions roll back both lessons',async()=>{
 await db.lessons.bulkPut([lesson('l',{giaeStatus:'pending',giaeSubmittedAt:null}),lesson('other',{date:'2026-09-15'})])
 const destination={date:'2026-09-15',startTime:'09:00',endTime:'09:50'}
 await assert.rejects(api.lessonRepository.moveLesson('l',destination,stamp,{id:'other',updatedAt:stamp}),/submetidas/)
 assert.equal((await db.lessons.get('l')).date,'2026-09-14')
 await api.lessonRepository.markGIAEPendingExplicit('other',stamp)
 await assert.rejects(api.lessonRepository.moveLesson('l',destination,stamp,{id:'other',updatedAt:stamp}),/alterada/)
 const moved=await api.lessonRepository.moveLesson('l',{...destination,date:'2026-09-16',moduleId:'c',summary:'must not leak',giaeStatus:'submitted'},stamp)
 assert.equal(moved.moduleId,'b');assert.equal(moved.summary,'Sumário');assert.equal(moved.giaeStatus,'pending')
})

test('anticipating onto a day without this subject preserves the last occurrence and its original reservation',async()=>{
 const slot={...audit,id:'slot',academicYearId:'y',teachingAssignmentId:'a',weekday:1,startTime:'09:00',endTime:'09:50',periodCount:1,validFrom:'2026-09-01',validUntil:'2027-07-31',active:true}
 await db.weeklyScheduleSlots.put(slot)
 await db.lessons.put(lesson('future',{origin:'scheduled',scheduleSlotId:'slot',date:'2026-10-12',summary:'',plannedActivity:'',notes:'',status:'planned',giaeStatus:'pending',giaeSubmittedAt:null,planificationItemIds:[]}))
 const anticipated=await api.extraLessonRepository.createExtraLesson({
  academicYearId:'y',teachingAssignmentId:'a',moduleId:'b',date:'2026-10-06',startTime:'11:00',endTime:'11:50',periodCount:1,status:'planned',countTowardProgress:true,plannedActivity:'',summary:'',summarySource:'manual',planificationItemIds:[],notes:'',giaeStatus:'pending'
 })
 assert.equal(anticipated.id,'future')
 assert.equal(anticipated.date,'2026-10-06')
 assert.equal(anticipated.origin,'scheduled')
 assert.equal(anticipated.scheduleSlotId,'slot')
 assert.deepEqual(anticipated.scheduleOriginalPosition,{date:'2026-10-12',startTime:'09:00'})
 const result=api.planScheduledLessonReconciliation({academicYear:year,assignments:[assignment],slots:[slot],modules:[module()],events:[],lessons:[anticipated],relatedLessonIds:new Set(),dateFrom:'2026-10-12',dateTo:'2026-10-18'})
 assert.equal(result.createLessons.length,0)
 assert.ok(result.preservedLessonIds.includes('future'))
})

test('reconciliation leaves future timetable cells empty once the planned discipline load is exhausted',()=>{
 const slot={...audit,id:'slot',academicYearId:'y',teachingAssignmentId:'a',weekday:1,startTime:'09:00',endTime:'09:50',periodCount:1,validFrom:'2026-09-01',validUntil:'2027-07-31',active:true}
 const completed=lesson('done',{date:'2026-09-14',moduleId:'b',periodCount:1})
 const result=api.planScheduledLessonReconciliation({academicYear:year,assignments:[assignment],slots:[slot],modules:[module('b',1,1)],events:[],lessons:[completed],relatedLessonIds:new Set(),dateFrom:'2026-09-21',dateTo:'2026-09-21'})
 assert.equal(result.createLessons.length,0)
 assert.equal(result.createdOutsidePlannedCapacity,1)
})

test('a moved scheduled occurrence is preserved across reconciliation of its original week',async()=>{
 const slot={...audit,id:'slot',academicYearId:'y',teachingAssignmentId:'a',weekday:1,startTime:'09:00',endTime:'09:50',periodCount:1,validFrom:'2026-09-01',validUntil:'2027-07-31',active:true}
 const moved=lesson('l',{origin:'scheduled',scheduleSlotId:'slot',date:'2026-09-22',summary:'',status:'planned',giaeStatus:'pending',giaeSubmittedAt:null,scheduleOriginalPosition:{date:'2026-09-14',startTime:'09:00'}})
 const result=api.planScheduledLessonReconciliation({academicYear:year,assignments:[assignment],slots:[slot],modules:[module()],events:[],lessons:[moved],relatedLessonIds:new Set(),dateFrom:'2026-09-14',dateTo:'2026-09-20'})
 assert.equal(result.createLessons.length,0);assert.equal(result.deleteLessonIds.length,0)
})


test('real exports preserve the full XLSM, keep pending final cells blank, and emit one recovery PDF page',async()=>{
 await db.lessons.put(lesson('l'));await seedAssessments()
 const pending=await api.attendanceRepository.createLearningRecovery(recoveryInput)
 const downloads=[]
 const blobs=new Map()
 const originalCreate=URL.createObjectURL, originalRevoke=URL.revokeObjectURL, originalFetch=globalThis.fetch, originalDocument=globalThis.document
 URL.createObjectURL=blob=>{const id='blob:'+blobs.size;blobs.set(id,blob);return id}
 URL.revokeObjectURL=()=>{}
 window.setTimeout=()=>0
 globalThis.document={body:{appendChild(){}},createElement:()=>({href:'',download:'',click(){downloads.push({name:this.download,blob:blobs.get(this.href)})},remove(){}})}
 globalThis.fetch=async path=>{assert.equal(path,'/ma-professor/templates/Grelha_Avaliacao_UFCD_UC_Modelo.xlsm');return new Response(await readFile(resolve('public'+path)))}
 try {
  const snapshot=await api.assessmentWorkspaceRepository.getWorkspace('y',{teachingAssignmentId:'a',moduleId:'b'})
  assert.equal(snapshot.studentRows[0].recoveryPending,true)
  await api.exportUfcdFinalGradeExcel(snapshot)
  const files=unzipSync(new Uint8Array(await downloads[0].blob.arrayBuffer()))
  assert.ok(files['xl/vbaProject.bin'])
  const workbook=strFromU8(files['xl/workbook.xml'])
  assert.ok((workbook.match(/<sheet /g)||[]).length>1)
  const sheetEntry=['xl/worksheets/sheet14.xml', files['xl/worksheets/sheet14.xml']]
  assert.ok(sheetEntry)
  const pendingCell=strFromU8(sheetEntry[1]).match(/<c\b[^>]*\br="BW12"[^>]*(?:\/>|>[\s\S]*?<\/c>)/)?.[0]??''
  assert.doesNotMatch(pendingCell,/<f[ >]|<v[ >]/)
  await api.attendanceRepository.updateLearningRecovery(pending.id,{status:'completed',recoveryDate:'2026-10-02',recoveryGrade:16,selectedAbsenceIds:[]})
  const completed=await api.assessmentWorkspaceRepository.getWorkspace('y',{teachingAssignmentId:'a',moduleId:'b'})
  const individual={...completed,recoveryEmission:{date:'2026-10-02'},studentRows:completed.studentRows.filter(row=>row.student.id==='one')}
  await api.exportUfcdFinalGradeExcel(individual)
  await api.exportUfcdCfpPdf(individual)
  const individualFiles=unzipSync(new Uint8Array(await downloads[1].blob.arrayBuffer()))
  const allXml=Object.entries(individualFiles).filter(([path])=>path.endsWith('.xml')).map(([,bytes])=>strFromU8(bytes)).join('\n')
  assert.match(allXml,/Recuperação de assiduidade/);assert.match(allXml,/02\/10\/2026/)
  const finalSheet=strFromU8(individualFiles[sheetEntry[0]])
  assert.match(finalSheet,/<c\b[^>]*\br="BW12"[^>]*>[\s\S]*?<v>16<\/v>/)
  const pdfBytes=new Uint8Array(await downloads[2].blob.arrayBuffer())
  assert.equal((await PDFDocument.load(pdfBytes)).getPageCount(),1)
  if(process.env.HANDOFF_EXPORT_PREVIEW) await writeFile(resolve('../recovery-validation.pdf'),pdfBytes)
 } finally {
  URL.createObjectURL=originalCreate;URL.revokeObjectURL=originalRevoke;globalThis.fetch=originalFetch;globalThis.document=originalDocument
 }
})

test('emission fingerprint notices assessment edits but ignores pupil name/number corrections',async()=>{
 await db.lessons.put(lesson('l'));await seedAssessments()
 const snapshot=await api.assessmentWorkspaceRepository.getWorkspace('y',{teachingAssignmentId:'a',moduleId:'b'})
 const fingerprint=api.getUfcdEmissionFingerprint(snapshot)
 await db.students.update('one',{name:'Nome corrigido',number:'9'})
 assert.equal(api.getUfcdEmissionFingerprint(await api.assessmentWorkspaceRepository.getWorkspace('y',{teachingAssignmentId:'a',moduleId:'b'})),fingerprint)
 await db.assessmentResults.update('result',{score:18,updatedAt:'2026-10-03T12:00:00.000Z'})
 assert.notEqual(api.getUfcdEmissionFingerprint(await api.assessmentWorkspaceRepository.getWorkspace('y',{teachingAssignmentId:'a',moduleId:'b'})),fingerprint)
})


test('a manually selected UFCD remains local to that saved lesson when reopening',async()=>{
 await db.lessons.bulkPut([lesson('manual',{status:'planned',summary:'',giaeStatus:'pending',giaeSubmittedAt:null}),lesson('next',{date:'2026-09-15',moduleId:'c',status:'planned',summary:'',giaeStatus:'pending',giaeSubmittedAt:null})])
 await api.lessonRepository.updateLesson('manual',{moduleId:'c'})
 await api.ufcdProgressRepository.ensureLessonUsesCurrentUfcd('manual')
 await api.ufcdProgressRepository.ensureLessonUsesCurrentUfcd('next')
 assert.equal((await db.lessons.get('manual')).moduleId,'c')
 assert.equal((await db.lessons.get('next')).moduleId,'b')
})


test('student deletion removes saved daily drafts for that pupil without losing classmates or lesson work',async()=>{
 const draftStudent=id=>({studentId:id,attendanceStatus:'absent',attendanceCode:'F',attendanceNote:'',assessmentStatus:'evaluated',assessmentScoreText:'14',assessmentNote:''})
 const students=[draftStudent('one'),draftStudent('two')]
 await api.saveMAProfessorDailyDraft({accountEmail:'teacher@example.test',academicYearId:'y',lessonId:'l',date:'2026-09-14',baseSavedSignature:JSON.stringify({students}),draftSignature:JSON.stringify({students}),assessmentIdToDelete:null,lesson:{...lesson('l'),periodCount:'1'},assessment:{choice:'none',criterionId:'',title:'',activityType:'other',description:''},students})
 await api.groupsWorkspaceRepository.deleteStudent('one','ELIMINAR')
 const remaining=await api.readMAProfessorDailyDraft('teacher@example.test','y','l')
 assert.deepEqual(remaining.students.map(row=>row.studentId),['two'])
 assert.deepEqual(JSON.parse(remaining.draftSignature).students.map(row=>row.studentId),['two'])
 assert.equal(remaining.lesson.summary,'Sumário')
 await api.clearMAProfessorDailyDrafts()
})

test('dashboard and planification consume the same cumulative completion projection',async()=>{
 await db.weeklyScheduleSlots.put({...audit,id:'slot',academicYearId:'y',teachingAssignmentId:'a',weekday:1,startTime:'09:00',endTime:'09:50',periodCount:1,validFrom:'2026-09-01',validUntil:'2027-07-31',active:true})
 const modules=await db.modules.toArray()
 const snapshot={academicYear:year,referenceDate:api.todayISO(),assignments:[{assignment,modules:modules.map(module=>({module,progress:{}}))}],totals:{}}
 const actual=await api.ufcdProgressRepository.applyActualProgressToDashboard(snapshot)
 const projection=await api.ufcdProgressRepository.getAssignmentCompletionProjection('a')
 assert.deepEqual(actual.assignments[0].modules.map(row=>row.progress.estimatedCompletionDate),projection.modules.map(row=>row.estimatedCompletionDate))
 assert.equal(actual.totals.periodsTaught,0)
 assert.ok(projection.disciplineCompletionDate>year.endDate)
})
