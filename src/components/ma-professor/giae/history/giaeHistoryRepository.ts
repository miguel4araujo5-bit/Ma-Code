import { maProfessorDb as db, openMAProfessorDatabase } from '../../db'
import { runWithDatabaseHistory } from '../../history/databaseHistory'
import { markDashboardDataDirty } from '../../dashboard/dashboardRefreshSignal'
import { todayISO } from '../../lessons/ufcdProgress'
import { attendanceRepository } from '../../attendance/attendanceRepository'
import { isStudentMemberOnDate } from '../../students/studentMembership'
import type { Lesson, LessonAttendance } from '../../types'
import type { HistoryEntry } from './giaeHistory'
import { reconcileHistory, selectedChanges, selectUniqueHistoryEntries, type HistoryChoices } from './reconcileHistory'

const changed = 'Os dados mudaram desde a revisão. Volte a selecionar os livros de ponto para atualizar a comparação.'

async function inspect(yearId: string, input: HistoryEntry[]) {
  const { entries, divergent } = selectUniqueHistoryEntries(input)
  const [year, assignments, groups, subjects, modules, slots, students, lessons] = await Promise.all([
    db.academicYears.get(yearId), db.teachingAssignments.where('academicYearId').equals(yearId).toArray(),
    db.groups.where('academicYearId').equals(yearId).toArray(), db.subjects.where('academicYearId').equals(yearId).toArray(),
    db.modules.where('academicYearId').equals(yearId).toArray(), db.weeklyScheduleSlots.where('academicYearId').equals(yearId).toArray(),
    db.students.where('academicYearId').equals(yearId).toArray(), db.lessons.where('academicYearId').equals(yearId).toArray()
  ])
  if (!year?.active) throw new Error(changed)
  const today = todayISO()
  for (const entry of entries) {
    const data = entry.lesson
    const assignment = assignments.find(a => a.id === data.teachingAssignmentId)
    if (data.academicYearId !== yearId || data.date < year.startDate || data.date > year.endDate || data.date >= today ||
        !assignment?.active || assignment.groupId !== entry.groupId || assignment.subjectId !== entry.subjectId ||
        !groups.some(g => g.id === entry.groupId && g.active && g.educationType !== 'regular') ||
        !subjects.some(s => s.id === entry.subjectId && s.active) ||
        !modules.some(m => m.id === data.moduleId && m.active && m.teachingAssignmentId === assignment.id) ||
        entry.attendance.some(mark => !students.some(s => s.id === mark.studentId && s.groupId === entry.groupId &&
          isStudentMemberOnDate(s, data.date) && (!s.processNumber ||
            entry.row.attendance.some(a => a.process === s.processNumber?.trim() && a.code === mark.code))))) {
      throw new Error(changed)
    }
  }
  const dates = new Set(entries.map(e => e.lesson.date))
  const ids = lessons.filter(l => dates.has(l.date)).map(l => l.id)
  const [attendance, assessments, suggestions, items] = await Promise.all([
    db.lessonAttendance.where('lessonId').anyOf(ids).toArray(),
    db.lessonAssessments.where('lessonId').anyOf(ids).toArray(),
    db.summarySuggestions.where('lessonId').anyOf(ids).toArray(),
    db.planificationItems.where('usedLessonId').anyOf(ids).toArray()
  ])
  const otherLinks = new Set([...suggestions.map(s => s.lessonId), ...items.map(item => item.usedLessonId ?? '')])
  const blocks = reconcileHistory(entries, lessons, slots, new Map(assignments.map(a => [a.id, a.groupId])),
    attendance, assessments.map(a => a.lessonId), otherLinks)
  // RAM only. Recompute inside the write transaction, including links, present marks and new occupants.
  const version = JSON.stringify([year, assignments, groups, subjects, modules, slots, students, blocks,
    assessments.map(a => [a.id, a.updatedAt]), [...otherLinks], divergent])
  return { blocks, version, divergent, entries }
}

export async function reviewGiaeHistory(yearId: string, entries: HistoryEntry[]) {
  await openMAProfessorDatabase()
  return db.transaction('r', db.tables, () => inspect(yearId, entries))
}

async function finishOffer(yearId: string, next: 'deferred' | 'completed') {
  await openMAProfessorDatabase()
  await db.transaction('rw', db.academicYears, async () => {
    const year = await db.academicYears.get(yearId)
    if (year?.active && year.giaeHistoryImport === 'pending') {
      await db.academicYears.update(yearId, { giaeHistoryImport: next, updatedAt: new Date().toISOString() })
    }
  })
}
export const deferGiaeHistory = (yearId: string) => finishOffer(yearId, 'deferred')
export const closeGiaeHistoryOffer = (yearId: string) => finishOffer(yearId, 'completed')

export async function saveGiaeHistory(yearId: string, input: HistoryEntry[], version: string, choices: HistoryChoices) {
  await openMAProfessorDatabase()
  const result = await runWithDatabaseHistory('Importar histórico do GIAE', {
    workspace: 'daily', academicYearId: yearId, date: todayISO()
  }, async () => {
    const review = await inspect(yearId, input)
    if (review.version !== version) throw new Error(changed)
    const now = new Date().toISOString()
    const targets: Lesson[] = []
    const marks: LessonAttendance[] = []
    for (const block of review.blocks) {
      for (const plan of block.plans) {
        const change = selectedChanges(block, plan, choices)
        if (!change.write) continue
        const { entry, current, source } = plan
        const data = entry.lesson
        const target: Lesson = current ? { ...current } : {
          ...data, id: crypto.randomUUID(), createdAt: now, updatedAt: now,
          plannedActivity: '', notes: '', planificationItemIds: [], summarySource: 'manual', giaeSubmittedAt: null,
          origin: source ? 'scheduled' : 'extra', scheduleSlotId: source?.id ?? null
        }
        // Keep the original occurrence reserved so a later schedule refresh cannot recreate it.
        const position = current ?? source
        if (plan.moved && position && target.origin === 'scheduled') {
          target.scheduleOriginalPosition ??= { date: data.date, startTime: position.startTime }
        }
        target.startTime = data.startTime
        target.endTime = data.endTime
        if (plan.pristine) {
          target.moduleId = data.moduleId
          target.periodCount = data.periodCount
        }
        if (change.text) {
          target.summary = data.summary
          target.summarySource = 'manual'
        }
        if (change.status) {
          target.status = data.status
          target.giaeStatus = data.giaeStatus
          target.countTowardProgress = data.countTowardProgress
          target.giaeLessonNumber = data.giaeLessonNumber ?? current?.giaeLessonNumber ?? null
          target.giaeSubmittedAt = data.giaeStatus === 'submitted' ? current?.giaeSubmittedAt ?? null : null
          if (data.status === 'taught' && current?.status === 'cancelled') {
            target.nonRealizationReason = null
            target.nonRealizationDetails = ''
          }
        }
        target.updatedAt = now
        targets.push(target)
        for (const { mark, current: prior } of change.marks) {
          marks.push({ ...prior, ...mark, id: prior?.id ?? crypto.randomUUID(), lessonId: target.id,
            note: prior?.note ?? '', createdAt: prior?.createdAt ?? now, updatedAt: now, absenceRecordedAt: now })
        }
      }
    }
    if (targets.length) {
      await db.lessons.bulkPut(targets)
      if (marks.length) await db.lessonAttendance.bulkPut(marks)
      await attendanceRepository.reconcileSubmittedAbsences(targets)
    }
    const year = await db.academicYears.get(yearId)
    if (year?.giaeHistoryImport === 'pending' || year?.giaeHistoryImport === 'deferred') {
      await db.academicYears.update(yearId, { giaeHistoryImport: 'completed', updatedAt: now })
    }
    return { saved: targets.length, absences: marks.length }
  })
  markDashboardDataDirty()
  return result
}
