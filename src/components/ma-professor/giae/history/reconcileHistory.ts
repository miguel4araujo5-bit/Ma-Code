import type { Lesson, LessonAttendance, WeeklyScheduleSlot } from '../../types'
import { isPristineScheduledLesson } from '../../lessons/scheduledLessonReconciliation'
import type { HistoryEntry } from './giaeHistory'

export interface HistoryPlan {
  key: string
  entry: HistoryEntry
  current?: Lesson
  source?: WeeklyScheduleSlot
  before: LessonAttendance[]
  assessments: number
  moved: boolean
  pristine: boolean
  textConflict: boolean
  statusConflict: boolean
  unchanged: boolean
  marks: Array<{ key: string; mark: HistoryEntry['attendance'][number]; current?: LessonAttendance }>
}
export interface HistoryBlock {
  key: string
  plans: HistoryPlan[]
  moved: boolean
  issue: string
}
export type HistoryChoices = Record<string, boolean>

function keyOf(lesson: HistoryEntry['lesson']) {
  return JSON.stringify([lesson.teachingAssignmentId, lesson.date, lesson.startTime])
}
function byTime(a: { startTime: string }, b: { startTime: string }) {
  return a.startTime.localeCompare(b.startTime)
}
function overlaps(a: { startTime: string; endTime: string }, b: { startTime: string; endTime: string }) {
  return a.startTime < b.endTime && b.startTime < a.endTime
}
const compact = (text: string) => text.trim().replace(/\s+/g, ' ')

export function selectUniqueHistoryEntries(entries: HistoryEntry[]) {
  const unique = new Map<string, HistoryEntry>()
  const divergent = new Set<string>()
  const signature = (entry: HistoryEntry) => JSON.stringify([entry.lesson,
    entry.attendance.map(mark => [mark.studentId, mark.code]).sort(), entry.rosterIssue])
  for (const entry of entries) {
    const key = keyOf(entry.lesson)
    const previous = unique.get(key)
    if (!previous) unique.set(key, entry)
    else if (signature(previous) !== signature(entry)) divergent.add(key)
  }
  return { entries: [...unique].filter(([key]) => !divergent.has(key)).map(([, entry]) => entry),
    divergent: divergent.size }
}

export function reconcileHistory(
  entries: HistoryEntry[], lessons: Lesson[], slots: WeeklyScheduleSlot[], groups: Map<string, string>,
  attendance: LessonAttendance[], assessmentIds: string[], otherLinks: Set<string>
) {
  const days = new Map<string, HistoryEntry[]>()
  for (const entry of entries) {
    const key = JSON.stringify([entry.groupId, entry.lesson.date])
    if (!days.has(key)) days.set(key, [])
    days.get(key)!.push(entry)
  }
  const blocks: HistoryBlock[] = []
  for (const [key, day] of days) {
    const { groupId, lesson: { date } } = day[0]
    const local = lessons.filter(l => l.date === date && groups.get(l.teachingAssignmentId) === groupId)
    const weekday = new Date(date).getUTCDay() || 7
    const timetable = slots.filter(s => s.active && s.weekday === weekday && groups.get(s.teachingAssignmentId) === groupId &&
      s.validFrom <= date && date <= s.validUntil && !s.excludedDates?.includes(date))
    const block: HistoryBlock = { key, plans: [], moved: false, issue: '' }
    const ambiguous = () => { block.issue = 'Horário ambíguo. Mantêm-se as aulas deste dia. Reveja o horário no Diário.' }
    const ordered = day.sort((a, b) => byTime(a.lesson, b.lesson))
    if (ordered.some((e, i) => i && overlaps(e.lesson, ordered[i - 1].lesson))) ambiguous()

    // Compare the entire sequence before accepting even an exact middle timestamp.
    // A rotation A/B/B → B/B/A otherwise duplicates the first and last periods.
    for (const assignment of new Set(ordered.map(e => e.lesson.teachingAssignmentId))) {
      const incoming = ordered.filter(e => e.lesson.teachingAssignmentId === assignment)
      const existing = local.filter(l => l.teachingAssignmentId === assignment).sort(byTime)
      const expected = timetable.filter(s => s.teachingAssignmentId === assignment).sort(byTime)
      const positions = existing.length ? existing : expected
      const exact = incoming.every(e => positions.filter(p => p.startTime === e.lesson.startTime).length === 1)
      const rotate = !exact && positions.length > 0 && incoming.length === positions.length
      if (!exact && existing.length && !rotate) ambiguous()
      if (new Set(positions.map(p => p.startTime)).size < positions.length) ambiguous()

      for (const [index, entry] of incoming.entries()) {
        const data = entry.lesson
        const current = rotate ? existing[index] : existing.find(l => l.startTime === data.startTime)
        const source = current ? undefined : rotate ? expected[index] : expected.find(s => s.startTime === data.startTime)
        const original = current ?? source
        const moved = original ? original.startTime !== data.startTime || original.endTime !== data.endTime : !data.scheduleSlotId
        if (moved) block.moved = true
        // An incomplete export cannot justify an extra class over an unrepresented slot.
        if (!original && expected.length && !rotate) ambiguous()
        const before = current ? attendance.filter(m => m.lessonId === current.id) : []
        const assessments = current ? assessmentIds.filter(id => id === current.id).length : 0
        const pristine = !current || (!current.anticipation && current.giaeLessonNumber == null &&
          !current.nonRealizationReason && !current.nonRealizationDetails && current.countTowardProgress &&
          isPristineScheduledLesson(current, !!(before.length || assessments || otherLinks.has(current.id))))
        if (current && !pristine && (current.moduleId !== data.moduleId || current.periodCount !== data.periodCount ||
          (moved && (current.anticipation || current.scheduleOriginalPosition)) || (current.status !== data.status &&
            (assessments || before.length || current.anticipation)))) {
          block.issue = 'Há unidades, tempos ou registos associados incompatíveis. Mantêm-se as aulas deste dia.'
        }
        const textConflict = !!current && !pristine && compact(current.summary) !== compact(data.summary)
        const statusConflict = !!current && !pristine && (current.status !== data.status ||
          current.giaeStatus !== data.giaeStatus || current.countTowardProgress !== data.countTowardProgress ||
          (data.giaeLessonNumber != null && current.giaeLessonNumber != null && current.giaeLessonNumber !== data.giaeLessonNumber))
        const id = keyOf(data)
        const marks = entry.attendance.flatMap(mark => {
          const prior = before.find(m => m.studentId === mark.studentId)
          if (prior?.status === 'absent') return []
          return [{ mark, key: id + '/absence/' + mark.studentId, current: prior }]
        })
        const unchanged = !!current && !pristine && !textConflict && !statusConflict && !moved && !marks.length
        block.plans.push({ key: id, entry, current, source, before, assessments, moved, pristine,
          textConflict, statusConflict, unchanged, marks })
      }
    }
    block.plans.sort((a, b) => byTime(a.entry.lesson, b.entry.lesson))
    const used = new Set(block.plans.map(p => p.current?.id))
    for (const { entry, current, source } of block.plans) {
      if (local.some(l => !used.has(l.id) && overlaps(l, entry.lesson))) ambiguous()
      if (!current && source && lessons.some(l => l.scheduleSlotId === source.id &&
        (l.scheduleOriginalPosition?.date ?? l.date) === date)) ambiguous()
    }
    blocks.push(block)
  }
  return blocks.sort((a, b) => a.key.localeCompare(b.key))
}

export function needsDeliveryReview(plan: HistoryPlan) {
  return !plan.entry.row.number.trim() || plan.entry.lesson.status === 'cancelled'
}

export function awaitingDelivery(plan: HistoryPlan, choices: HistoryChoices) {
  return needsDeliveryReview(plan) && !plan.unchanged && !choices[plan.key + '/confirm']
}

export function selectedChanges(block: HistoryBlock, plan: HistoryPlan, choices: HistoryChoices) {
  // A partial swap can leave two lessons in the same slot. Confirm the whole
  // rotation first. Other independent days/lessons remain importable.
  const moveReady = !plan.moved || (choices[block.key] &&
    !block.plans.some(p => p.moved && awaitingDelivery(p, choices)))
  const enabled = !block.issue && moveReady && !awaitingDelivery(plan, choices)
  const text = enabled && (plan.pristine || (plan.textConflict && choices[plan.key + '/text']))
  const status = enabled && (plan.pristine || (plan.statusConflict && choices[plan.key + '/status']))
  const source = plan.entry.lesson
  // Only new/untouched time slots can be reclassified directly. Existing edits
  // still require the separate conflict choices and keep their original links.
  const invert = plan.pristine && needsDeliveryReview(plan) && choices[plan.key + '/invert']
  const cancelled = invert ? source.status !== 'cancelled' : source.status === 'cancelled'
  const lesson: HistoryEntry['lesson'] = invert ? {
    ...source, status: cancelled ? 'cancelled' : 'taught',
    countTowardProgress: !cancelled, giaeStatus: cancelled ? 'pending' : 'submitted'
  } : source
  const taught = status ? lesson.status === 'taught' : plan.current?.status === 'taught'
  const marks = enabled && taught && !cancelled ? plan.marks.filter(m => !m.current || choices[m.key]) : []
  return { text, status, lesson, marks, write: !!(enabled && (plan.moved || text || status || marks.length)) }
}
