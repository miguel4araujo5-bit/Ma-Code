import { isStudentMemberOnDate } from '../../students/studentMembership'
import type { SetupSnapshot } from '../../repository'
import type { Lesson, LessonAttendance } from '../../types'

type Mark = { number: string; process: string; code: string }

export interface HistoryRow {
  page: number
  sheet?: string
  group: string
  subject: string
  unit: string
  date: string
  start: string
  end: string
  valid: boolean
  teacherId: string
  teacher: string
  number: string
  summary: string
  attendance: Mark[]
  unreadAttendance: boolean
}

export interface HistoryBook {
  name: string
  hash: string
  rows: HistoryRow[]
  students: Array<{ group: string; process: string; name: string; number: string }>
}

export type HistoryEntry = {
  row: HistoryRow
  file: string
  lesson: Pick<Lesson, 'academicYearId' | 'teachingAssignmentId' | 'moduleId' | 'scheduleSlotId' | 'origin' |
    'date' | 'startTime' | 'endTime' | 'periodCount' | 'status' | 'countTowardProgress' |
    'summary' | 'giaeStatus' | 'giaeLessonNumber'>
  attendance: Array<Pick<LessonAttendance, 'studentId' | 'status' | 'code'>>
  rosterIssue: boolean
  groupId: string
  subjectId: string
  destination: string
}

export function normalize(value: string) {
  return value.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
}

function groupKey(value: string) {
  return normalize(value).replace(/^(\d+)\s*[º°o]?\s*/, '$1').replace(/ /g, '')
}

function unitKey(value: string) {
  return normalize(value).replace(/^(?:ufcd|u c|uc|modulo|mod)\s*/, '').replace(/^m\s*(?=\d)/, '')
    .replace(/^0+(?=\d)/, '').replace(/ /g, '')
}

// The lesson number is a reference. It is not proof of delivery.
function notTaught(summary: string) {
  const text = normalize(summary)
  if (/^(?:greve|feriado(?: municipal| nacional)?|tolerancia de ponto|escola encerrada|falta d[oa] (?:docente|professor|professora))$/.test(text)) return true
  if (/^(?:nao houve aulas?|(?:a |as )?aulas? nao (?:foi |foram )?(?:dadas?|realizadas?|lecionadas?|leccionadas?))(?: |$)/.test(text)) return true
  return /^(?:(?:aula |licao )?sem efeito(?: |$)|(?:aulas?|licoes|licao) nao (?:foi |foram )?(?:lecionad[ao]s?|leccionad[ao]s?|realizad[ao]s?)(?: |$)|encerramento (?:dos estabelecimentos de ensino|do estabelecimento de ensino|da escola)(?: |$)|atividade nao contabilizada$)/.test(text)
}

function resolveDestination(row: HistoryRow, snapshot: SetupSnapshot, assignments: SetupSnapshot['teachingAssignments']) {
  const key = normalize(row.subject).replace(/ /g, '')
  if (!key || !row.group) return
  const unit = unitKey(row.unit)
  const possible = assignments.flatMap(assignment => {
    const group = snapshot.groups.find(g => g.id === assignment.groupId)
    const subject = snapshot.subjects.find(s => s.id === assignment.subjectId)
    if (!group || !subject?.active || groupKey(group.name) !== groupKey(row.group)) return []
    const exact = [subject.name, subject.code, subject.shortName].some(value =>
      value && normalize(value).replace(/ /g, '') === key)
    const modules = snapshot.modules.filter(m => m.active && m.teachingAssignmentId === assignment.id)
    const matches = modules.filter(m => unit && [m.code, m.name].some(v => v && unitKey(v) === unit))
    const module = matches.length === 1 ? matches[0] : !unit && modules.length === 1 ? modules[0] : undefined
    // Allow initials and prefixes of significant words only with a unique matching unit.
    const words = normalize(subject.name).split(' ').filter(w => !/^(?:de|do|da|dos|das|e|em)$/.test(w))
    let prefixes = new Set([''])
    for (const word of words) {
      const next = new Set<string>()
      for (const prefix of prefixes) {
        for (let i = 1; i <= word.length; i++) {
          const value = prefix + word.slice(0, i)
          if (key.startsWith(value)) next.add(value)
        }
      }
      prefixes = next
    }
    const alias = key.length > 1 && prefixes.has(key) && matches.length === 1
    return exact || alias ? [{ assignment, subject, module, exact }] : []
  })
  const exact = possible.filter(p => p.exact)
  const candidates = exact.length ? exact : possible
  return candidates.length === 1 ? candidates[0] : undefined
}

function teacherMatches(profileName: string, officialName: string) {
  const actual = normalize(officialName).split(' ').filter(Boolean)
  const profile = normalize(profileName).split(' ').filter(Boolean)
  if (actual.length < 2 || profile.length < 2) return false
  if (actual.join(' ') === profile.join(' ')) return true
  if (actual[0] !== profile[0] || actual.at(-1) !== profile.at(-1)) return false
  const shorter = actual.length <= profile.length ? actual : profile
  const longer = shorter === actual ? profile : actual
  let cursor = 0
  for (const word of longer) if (shorter[cursor] === word) cursor++
  return cursor === shorter.length
}

export function identifyGiaeTeacher(books: HistoryBook[], profileName: string) {
  const rows = books.flatMap(book => book.rows)
  const matchingCodes = new Set(rows.filter(row => row.teacherId && teacherMatches(profileName, row.teacher)).map(row => row.teacherId))
  if (matchingCodes.size !== 1) return null
  const [code] = matchingCodes
  // Codes can repeat across independently configured instances of the official software.
  if (rows.some(row => row.teacherId === code && row.teacher && !teacherMatches(profileName, row.teacher))) return null
  return code
}

export function professionalAssignments(snapshot: SetupSnapshot) {
  const groups = new Set(snapshot.groups.filter(group => group.active && group.educationType !== 'regular').map(group => group.id))
  return snapshot.teachingAssignments.filter(assignment => assignment.active && groups.has(assignment.groupId))
}

export function hasEarlierProfessionalLessons(snapshot: SetupSnapshot, today: string) {
  const assignments = new Set(professionalAssignments(snapshot).map(assignment => assignment.id))
  return snapshot.weeklyScheduleSlots.some(slot => {
    if (!slot.active || !assignments.has(slot.teachingAssignmentId)) return false
    const start = new Date(Math.max(Date.parse(slot.validFrom), Date.parse(snapshot.academicYear.startDate)))
    const firstWeekday = start.getUTCDay() || 7
    start.setUTCDate(start.getUTCDate() + (slot.weekday - firstWeekday + 7) % 7)
    const last = [slot.validUntil, snapshot.academicYear.endDate, today].sort()[0]
    while (Number.isFinite(+start)) {
      const date = start.toISOString().slice(0, 10)
      if (date >= today || date > last) return false
      if (!slot.excludedDates?.includes(date)) return true
      start.setUTCDate(start.getUTCDate() + 7)
    }
    return false
  })
}

export function prepareGiaeHistory(books: HistoryBook[], profileName: string, snapshot: SetupSnapshot, today: string) {
  const assignments = professionalAssignments(snapshot)
  const teacher = identifyGiaeTeacher(books, profileName)
  const entries: HistoryEntry[] = []
  const issues: Array<{ row: HistoryRow; file: string; reason: string }> = []
  if (!teacher) return { teacher, entries, issues }

  for (const book of books) {
    for (const row of book.rows) {
      if (row.date < snapshot.academicYear.startDate || row.date > snapshot.academicYear.endDate || row.date >= today) continue
      if (row.teacherId !== teacher) {
        if (!row.teacherId && row.summary) issues.push({ row, file: book.name, reason: 'Docente sem código inequívoco' })
        continue
      }
      if (row.number && !/^[1-9]\d*(?:\s*[-–]\s*[1-9]\d*)?$/.test(row.number)) {
        issues.push({ row, file: book.name, reason: 'Número de lição por confirmar' })
        continue
      }
      const destination = resolveDestination(row, snapshot, assignments)
      if (!row.valid || !row.summary.trim() || !destination?.module) {
        issues.push({ row, file: book.name, reason: !row.valid ? 'Data, hora ou número ilegível' :
          !row.summary.trim() ? 'Sem sumário' : !destination ? 'Turma ou disciplina por identificar' : 'Unidade por identificar' })
        continue
      }
      const { assignment, module, subject } = destination
      const weekday = new Date(row.date).getUTCDay() || 7
      const slots = snapshot.weeklyScheduleSlots.filter(slot => slot.active && slot.teachingAssignmentId === assignment.id &&
        slot.weekday === weekday && slot.validFrom <= row.date && row.date <= slot.validUntil &&
        !slot.excludedDates?.includes(row.date) && slot.startTime === row.start && slot.endTime === row.end)
      const slot = slots.length === 1 ? slots[0] : undefined
      const attendance: HistoryEntry['attendance'] = []
      const cancelled = notTaught(row.summary)
      let rosterIssue = row.unreadAttendance || (cancelled && row.attendance.length > 0)
      // Resolve the identity even for suspected cancellations. Only a confirmed
      // taught lesson can receive the marks in selectedChanges.
      for (const mark of row.attendance) {
        const members = snapshot.students.filter(student => student.groupId === assignment.groupId &&
          isStudentMemberOnDate(student, row.date))
        const byProcess = members.filter(student => student.processNumber?.trim() === mark.process)
        const roster = book.students.filter(student => groupKey(student.group) === groupKey(row.group) &&
          student.number === mark.number && student.process === mark.process)
        const students = byProcess.length ? byProcess : members.filter(student =>
          !student.processNumber && roster.length === 1 && student.number === mark.number &&
          normalize(student.name) === normalize(roster[0].name))
        if (students.length === 1 && ['FI', 'FJ', 'F'].includes(mark.code) &&
            !attendance.some(item => item.studentId === students[0].id)) {
          attendance.push({ studentId: students[0].id, status: 'absent', code: mark.code })
        } else rosterIssue = true
      }
      const [first, last] = row.number.split(/\s*[-–]\s*/).map(Number)
      if (row.number && (!Number.isSafeInteger(first) || (last != null &&
          (!Number.isSafeInteger(last) || last < first || last - first >= 24)))) {
        issues.push({ row, file: book.name, reason: 'Intervalo de lições por confirmar' })
        continue
      }
      const periodCount = last != null ? last - first + 1 : slot?.periodCount ?? 1
      entries.push({
        row, file: book.name, attendance, rosterIssue, groupId: assignment.groupId, subjectId: subject.id,
        destination: subject.name,
        lesson: {
          academicYearId: snapshot.academicYear.id, teachingAssignmentId: assignment.id, moduleId: module.id,
          scheduleSlotId: slot?.id ?? null, origin: slot ? 'scheduled' : 'extra',
          date: row.date, startTime: row.start, endTime: row.end, periodCount,
          status: cancelled ? 'cancelled' : 'taught', countTowardProgress: !cancelled,
          summary: row.summary, giaeStatus: cancelled ? 'pending' : 'submitted',
          giaeLessonNumber: first || null
        }
      })
    }
  }
  return { teacher, entries, issues }
}
