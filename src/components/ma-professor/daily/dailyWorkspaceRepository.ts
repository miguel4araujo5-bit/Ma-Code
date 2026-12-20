import {
  assessmentRepository,
  type AssessmentResultDraft,
  type LessonAssessmentWorkspace
} from '../assessments/assessmentRepository'

import {
  assessmentWorkspaceRepository
} from '../assessments/assessmentWorkspaceRepository'

import {
  maProfessorDb
} from '../db'

import {
  attendanceRepository,
  type AttendanceEntryDraft,
  type LessonAttendanceRegister
} from '../attendance/attendanceRepository'

import {
  calendarWorkspaceRepository,
  type CalendarLessonEditorContext,
  type CalendarLessonRow
} from '../calendar/calendarWorkspaceRepository'

import {
  lessonRepository
} from '../lessons/lessonRepository'

import { runWithDatabaseHistory } from '../history/databaseHistory'
import { dailyCriteriaGridRepository, type DailyCriteriaGridSaveInput } from './dailyCriteriaGridRepository'

import {
  resolveLessonStatusForDate
} from '../lessons/lessonTemporalSafety'

import type {
  AssessmentActivityType,
  AssessmentCriterion,
  AssessmentResultStatus,
  EntityId,
  GIAEStatus,
  ISODate,
  Lesson,
  LessonAssessment,
  LessonStatus,
  LocalTime,
  Score,
  Student,
  StudentAbsenceSummary,
  SummarySource
} from '../types'

export type DailyAssessmentStatus =
  | AssessmentResultStatus
  | 'not_evaluated'

export interface DailyStudentRow {
  student: Student
  attendanceStatus: 'present' | 'absent'
  attendanceCode: string
  attendanceNote: string
  assessmentStatus: DailyAssessmentStatus
  assessmentScore: Score | null
  assessmentNote: string
  provisionalAverage: Score | null
  absenceSummary: StudentAbsenceSummary | null
}

export interface DailyLessonWorkspace {
  assessmentOverview?: Awaited<ReturnType<typeof assessmentWorkspaceRepository.getWorkspace>>
  context: CalendarLessonEditorContext
  attendance: LessonAttendanceRegister
  assessmentWorkspace: LessonAssessmentWorkspace
  selectedAssessment: LessonAssessment | null
  selectedCriterion: AssessmentCriterion | null
  students: DailyStudentRow[]
}

export interface DailyWeekDay {
  date: ISODate
  isToday: boolean
  isWithinAcademicYear: boolean
  lessons: CalendarLessonRow[]
}

export interface DailyDateWorkspace {
  date: ISODate
  weekStartDate: ISODate
  weekEndDate: ISODate
  previousWeekDate: ISODate | null
  nextWeekDate: ISODate | null
  weekDays: DailyWeekDay[]
  lessons: CalendarLessonRow[]
  selectedLessonId: EntityId | null
  selectedLesson: DailyLessonWorkspace | null
}

export interface DailyStudentSaveDraft {
  studentId: EntityId
  attendanceStatus: 'present' | 'absent'
  attendanceCode: string
  attendanceNote: string
  assessmentStatus: DailyAssessmentStatus
  assessmentScore: Score | null
  assessmentNote: string
}

export interface DailyAssessmentSaveDraft {
  mode: 'none' | 'existing' | 'new'
  assessmentId: EntityId | null
  criterionId: EntityId
  title: string
  activityType: AssessmentActivityType
  description: string
}

export interface DailyLessonSaveDraft {
  lessonId: EntityId
  status: LessonStatus
  startTime: LocalTime
  endTime: LocalTime
  periodCount: number
  countTowardProgress: boolean
  giaeLessonNumber?: Lesson['giaeLessonNumber']
  plannedActivity: string
  summary: string
  summarySource: SummarySource
  planificationItemIds: EntityId[]
  notes: string
  nonRealizationReason?: Lesson['nonRealizationReason']
  nonRealizationDetails?: string
  giaeStatus: GIAEStatus
  students: DailyStudentSaveDraft[]
  assessment: DailyAssessmentSaveDraft
}

interface DailyRelatedRecordVersion {
  assessmentId: EntityId | null
  fingerprint: string
}

function getErrorMessage(
  error: unknown
) {
  return error instanceof Error
    ? error.message
    : 'Ocorreu um erro inesperado.'
}

function sortLessons(
  rows: CalendarLessonRow[]
) {
  return [...rows].sort(
    (
      left,
      right
    ) => {
      const timeComparison =
        left.lesson.startTime.localeCompare(
          right.lesson.startTime
        )

      if (
        timeComparison !== 0
      ) {
        return timeComparison
      }

      return left.group.name.localeCompare(
        right.group.name,
        'pt-PT',
        {
          numeric: true,
          sensitivity: 'base'
        }
      )
    }
  )
}

function todayISO(): ISODate {
  const date = new Date()

  return [
    String(
      date.getFullYear()
    ).padStart(
      4,
      '0'
    ),
    String(
      date.getMonth() + 1
    ).padStart(
      2,
      '0'
    ),
    String(
      date.getDate()
    ).padStart(
      2,
      '0'
    )
  ].join('-')
}

async function getLegacyScheduleRepairChanges(
  lessonId: EntityId
): Promise<{
  scheduleSlotId?: EntityId | null
  origin?: 'scheduled' | 'extra'
}> {
  const lesson =
    await lessonRepository.getLesson(
      lessonId
    )

  if (!lesson) {
    throw new Error(
      'A aula indicada não existe.'
    )
  }

  if (
    lesson.origin !==
    'scheduled'
  ) {
    return {}
  }

  const weekday =
    getISOWeekday(
      lesson.date
    )

  const slots =
    await maProfessorDb
      .weeklyScheduleSlots
      .where(
        'academicYearId'
      )
      .equals(
        lesson.academicYearId
      )
      .toArray()

  const validCurrentSlot =
    lesson.scheduleSlotId
      ? slots.find(
          slot =>
            slot.id ===
              lesson.scheduleSlotId &&
            slot.teachingAssignmentId ===
              lesson.teachingAssignmentId &&
            slot.weekday ===
              weekday &&
            lesson.date >=
              slot.validFrom &&
            lesson.date <=
              slot.validUntil
        )
      : null

  if (validCurrentSlot) {
    return {}
  }

  const candidates =
    slots.filter(
      slot =>
        slot.teachingAssignmentId ===
          lesson.teachingAssignmentId &&
        slot.weekday ===
          weekday &&
        lesson.date >=
          slot.validFrom &&
        lesson.date <=
          slot.validUntil
    )

  const exactMatch =
    candidates.find(
      slot =>
        slot.startTime ===
          lesson.startTime &&
        slot.endTime ===
          lesson.endTime
    )

  const startTimeMatch =
    candidates.find(
      slot =>
        slot.startTime ===
        lesson.startTime
    )

  const matchingSlot =
    exactMatch ??
    startTimeMatch ??
    (candidates.length === 1
      ? candidates[0]
      : null)

  if (matchingSlot) {
    return {
      scheduleSlotId:
        matchingSlot.id,
      origin: 'scheduled'
    }
  }

  return {
    scheduleSlotId: null,
    origin: 'extra'
  }
}

function getISOWeekday(
  value: ISODate
) {
  const [
    year,
    month,
    day
  ] = value
    .split('-')
    .map(Number)

  const weekday =
    new Date(
      Date.UTC(
        year,
        month - 1,
        day
      )
    ).getUTCDay()

  return weekday === 0
    ? 7
    : weekday
}

function resolveSelectedLessonId(
  date: ISODate,
  lessons: CalendarLessonRow[],
  requestedLessonId?:
    | EntityId
    | null
) {
  if (
    requestedLessonId &&
    lessons.some(
      row =>
        row.lesson.id ===
        requestedLessonId
    )
  ) {
    return requestedLessonId
  }

  if (
    date === todayISO()
  ) {
    const currentTime =
      new Intl.DateTimeFormat(
        'pt-PT',
        {
          hour: '2-digit',
          minute: '2-digit',
          hour12: false
        }
      ).format(
        new Date()
      )

    const currentLesson =
      lessons.find(
        row =>
          row.lesson.status !==
            'cancelled' &&
          row.lesson.startTime <=
            currentTime &&
          row.lesson.endTime >=
            currentTime
      )

    if (currentLesson) {
      return currentLesson
        .lesson.id
    }
  }

  return (
    lessons[0]?.lesson.id ??
    null
  )
}

function buildStudentRows(
  attendance:
    LessonAttendanceRegister,
  assessmentWorkspace:
    LessonAssessmentWorkspace,
  assessmentRegister:
    | Awaited<
        ReturnType<
          typeof assessmentRepository.getAssessmentRegister
        >
      >
    | null,
  absenceSummaries:
    StudentAbsenceSummary[],
  provisionalAverageByStudent:
    Map<
      EntityId,
      Score | null
    >
): DailyStudentRow[] {
  const assessmentResultByStudent =
    new Map(
      assessmentRegister
        ?.rows.map(
          row => [
            row.student.id,
            row.result
          ]
        ) ?? []
    )

  const absenceSummaryByStudent =
    new Map(
      absenceSummaries.map(
        summary => [
          summary.studentId,
          summary
        ])
    )

  const students =
    attendance.rows.length > 0
      ? attendance.rows.map(
          row =>
            row.student
        )
      : assessmentWorkspace.students

  const attendanceByStudent =
    new Map(
      attendance.rows.map(
        row => [
          row.student.id,
          row
        ])
    )

  return students.map(
    student => {
      const attendanceRow =
        attendanceByStudent.get(
          student.id
        )

      const assessmentResult =
        assessmentResultByStudent.get(
          student.id
        )

      return {
        student,
        attendanceStatus:
          attendanceRow
            ?.effectiveStatus ??
          'present',
        attendanceCode:
          attendanceRow
            ?.effectiveCode ??
          '',
        attendanceNote:
          attendanceRow
            ?.effectiveNote ??
          '',
        assessmentStatus:
          assessmentResult
            ?.status ??
          'not_evaluated',
        assessmentScore:
          assessmentResult
            ?.status ===
          'evaluated'
            ? assessmentResult.score
            : null,
        assessmentNote:
          assessmentResult
            ?.note ??
          '',
        provisionalAverage:
          provisionalAverageByStudent.get(
            student.id
          ) ?? null,
        absenceSummary:
          absenceSummaryByStudent.get(
            student.id
          ) ?? null
      }
    }
  )
}

function buildAssessmentEntries(
  rows:
    DailyStudentSaveDraft[]
): AssessmentResultDraft[] {
  return rows.flatMap<
    AssessmentResultDraft
  >(
    row => {
      if (
        row.assessmentStatus ===
        'not_evaluated'
      ) {
        return []
      }

      if (
        row.assessmentStatus ===
        'evaluated'
      ) {
        if (
          row.assessmentScore ===
            null ||
          !Number.isFinite(
            row.assessmentScore
          ) ||
          row.assessmentScore <
            0 ||
          row.assessmentScore >
            20
        ) {
          throw new Error(
            'Todas as classificações devem estar entre 0 e 20 valores.'
          )
        }

        return [
          {
            studentId:
              row.studentId,
            status:
              'evaluated',
            score:
              row.assessmentScore,
            note:
              row.assessmentNote
          }
        ]
      }

      return [
        {
          studentId:
            row.studentId,
          status:
            row.assessmentStatus,
          score: null,
          note:
            row.assessmentNote
        }
      ]
    }
  )
}

function fingerprintRecords(
  records: unknown[]
) {
  return records
    .map(record =>
      JSON.stringify(record)
    )
    .sort()
}

function buildRelatedRecordFingerprint(
  attendanceRecords: unknown[],
  lessonAssessmentIds: EntityId[],
  assessment: LessonAssessment | null,
  assessmentResults: unknown[]
) {
  return JSON.stringify({
    attendance:
      fingerprintRecords(
        attendanceRecords
      ),
    assessmentIds:
      [...lessonAssessmentIds].sort(),
    assessment:
      assessment
        ? JSON.stringify(
            assessment
          )
        : null,
    results:
      fingerprintRecords(
        assessmentResults
      )
  })
}

function buildLoadedRelatedRecordVersion(
  attendance: LessonAttendanceRegister,
  lessonAssessments: LessonAssessment[],
  assessment: LessonAssessment | null,
  assessmentRegister:
    | Awaited<
        ReturnType<
          typeof assessmentRepository.getAssessmentRegister
        >
      >
    | null
): DailyRelatedRecordVersion {
  return {
    assessmentId:
      assessment?.id ?? null,
    fingerprint:
      buildRelatedRecordFingerprint(
        attendance.rows.flatMap(
          row =>
            row.attendance
              ? [row.attendance]
              : []
        ),
        lessonAssessments.map(
          item => item.id
        ),
        assessment,
        assessmentRegister
          ?.rows.flatMap(
            row =>
              row.result
                ? [row.result]
                : []
          ) ?? []
      )
  }
}

async function getCurrentRelatedRecordVersion(
  lessonId: EntityId,
  assessmentId: EntityId | null
): Promise<DailyRelatedRecordVersion> {
  const [
    attendanceRecords,
    lessonAssessments
  ] =
    await Promise.all([
      maProfessorDb
        .lessonAttendance
        .where(
          'lessonId'
        )
        .equals(
          lessonId
        )
        .toArray(),
      maProfessorDb
        .lessonAssessments
        .where(
          'lessonId'
        )
        .equals(
          lessonId
        )
        .toArray()
    ])

  const validAssessment =
    assessmentId
      ? lessonAssessments.find(
          item =>
            item.id ===
              assessmentId
        ) ?? null
      : null

  const assessmentResults =
    validAssessment
      ? await maProfessorDb
          .assessmentResults
          .where(
            'assessmentId'
          )
          .equals(
            validAssessment.id
          )
          .toArray()
      : []

  return {
    assessmentId:
      validAssessment?.id ?? null,
    fingerprint:
      buildRelatedRecordFingerprint(
        attendanceRecords,
        lessonAssessments.map(
          item => item.id
        ),
        validAssessment,
        assessmentResults
      )
  }
}

async function buildDailySaveResult(
  lesson: Lesson,
  assessmentId: EntityId | null
) {
  return {
    lesson,
    assessmentId,
    relatedRecordVersion:
      await getCurrentRelatedRecordVersion(
        lesson.id,
        assessmentId
      )
  }
}

export class DailyWorkspaceRepository {
  private readonly loadedLessonVersions =
    new Map<
      EntityId,
      string
    >()

  private readonly loadedRelatedRecordVersions =
    new Map<
      EntityId,
      DailyRelatedRecordVersion
    >()

  async getDateWorkspace(
    academicYearId:
      EntityId,
    date: ISODate,
    requestedLessonId?:
      | EntityId
      | null,
    requestedAssessmentId?:
      | EntityId
      | null
  ): Promise<DailyDateWorkspace> {
    const calendar =
      await calendarWorkspaceRepository.getWorkspace(
        academicYearId,
        'week',
        date,
        {}
      )

    const weekDays:
      DailyWeekDay[] =
      calendar.days
        .filter(
          day =>
            getISOWeekday(
              day.date
            ) <= 5
        )
        .map(
          day => ({
            date:
              day.date,
            isToday:
              day.isToday,
            isWithinAcademicYear:
              day.isWithinAcademicYear,
            lessons:
              sortLessons(
                day.lessons
              )
          })
        )

    const requestedLessonDay =
      requestedLessonId
        ? weekDays.find(
            day =>
              day.lessons.some(
                row =>
                  row.lesson.id ===
                  requestedLessonId
              )
          ) ?? null
        : null

    const effectiveDate =
      requestedLessonDay?.date ??
      (calendar.days.some(
        day =>
          day.date === date
      )
        ? date
        : calendar.anchorDate)

    const lessons =
      sortLessons(
        calendar.days.find(
          day =>
            day.date ===
            effectiveDate
        )?.lessons ?? []
      )

    const selectedLessonId =
      resolveSelectedLessonId(
        effectiveDate,
        lessons,
        requestedLessonId
      )

    return {
      date:
        effectiveDate,
      weekStartDate:
        weekDays[0]?.date ??
        calendar.primaryStartDate,
      weekEndDate:
        weekDays[
          weekDays.length - 1
        ]?.date ??
        calendar.primaryEndDate,
      previousWeekDate:
        calendar.previousAnchorDate,
      nextWeekDate:
        calendar.nextAnchorDate,
      weekDays,
      lessons,
      selectedLessonId,
      selectedLesson:
        selectedLessonId
          ? await this.getLessonWorkspace(
              academicYearId,
              selectedLessonId,
              requestedAssessmentId
            )
          : null
    }
  }

  async getLessonWorkspace(
    academicYearId:
      EntityId,
    lessonId:
      EntityId,
    requestedAssessmentId?:
      | EntityId
      | null
  ): Promise<DailyLessonWorkspace> {
    const context =
      await calendarWorkspaceRepository.getLessonEditorContext(
        lessonId
      )

    const [
      attendance,
      assessmentWorkspace,
      absenceSummaries,
      assessmentOverview
    ] =
      await Promise.all([
        attendanceRepository.getLessonAttendanceRegister(
          lessonId
        ),
        assessmentRepository.getLessonAssessmentWorkspace(
          lessonId
        ),
        attendanceRepository.listModuleAbsenceSummaries(
          context.lessonRow
            .module.id
        ),
        assessmentWorkspaceRepository.getWorkspace(
          academicYearId,
          {
            teachingAssignmentId:
              context.lessonRow
                .assignment.id,
            moduleId:
              context.lessonRow
                .module.id
          }
        )
      ])

    const selectedAssessmentItem =
      requestedAssessmentId ===
      null
        ? null
        : assessmentWorkspace
              .assessments.find(
                item =>
                  item.assessment
                    .id ===
                  requestedAssessmentId
              ) ??
          assessmentWorkspace
            .assessments[0] ??
          null

    const assessmentRegister =
      selectedAssessmentItem
        ? await assessmentRepository.getAssessmentRegister(
            selectedAssessmentItem
              .assessment.id
          )
        : null

    const provisionalAverageByStudent =
      new Map(
        assessmentOverview
          .studentRows.map(
            row => [
              row.student.id,
              row.gradeSummary
                .provisionalAverage
            ]
          )
      )

    const workspace = {
      assessmentOverview,
      context,
      attendance,
      assessmentWorkspace,
      selectedAssessment:
        selectedAssessmentItem
          ?.assessment ??
        null,
      selectedCriterion:
        selectedAssessmentItem
          ?.criterion ??
        null,
      students:
        buildStudentRows(
          attendance,
          assessmentWorkspace,
          assessmentRegister,
          absenceSummaries,
          provisionalAverageByStudent
        )
    }

    this.loadedLessonVersions.set(
      lessonId,
      context.lessonRow.lesson.updatedAt
    )

    this.loadedRelatedRecordVersions.set(
      lessonId,
      buildLoadedRelatedRecordVersion(
        attendance,
        assessmentWorkspace.assessments.map(
          item => item.assessment
        ),
        selectedAssessmentItem
          ?.assessment ?? null,
        assessmentRegister
      )
    )

    return workspace
  }

  async saveLesson(
    input: DailyLessonSaveDraft,
    grid?: Omit<DailyCriteriaGridSaveInput, 'lesson'>
  ): Promise<{ lesson: Lesson; assessmentId: EntityId | null }> {
    const lesson = await lessonRepository.getLesson(input.lessonId)
    if (!lesson) throw new Error('A aula indicada não existe.')
    try {
      return await runWithDatabaseHistory('Guardar aula', {
        workspace: 'daily', academicYearId: lesson.academicYearId,
        lessonId: lesson.id, date: lesson.date
      }, async () => {
        const result = await this.saveLessonRecords(input)
        if (grid) {
          await dailyCriteriaGridRepository.saveLessonGrid({ ...grid, lesson: result.lesson })
          await this.getLessonWorkspace(lesson.academicYearId, lesson.id, result.assessmentId)
        }
        return result
      })
    } catch (error) {
      // Uma falha na grelha reverte também a aula e as faltas na transação exterior.
      this.loadedLessonVersions.delete(input.lessonId)
      this.loadedRelatedRecordVersions.delete(input.lessonId)
      throw error
    }
  }

  private async saveLessonRecords(
    input:
      DailyLessonSaveDraft
  ): Promise<{
    lesson: Lesson
    assessmentId:
      | EntityId
      | null
  }> {
    const loadedLesson =
      await lessonRepository.getLesson(
        input.lessonId
      )

    if (!loadedLesson) {
      throw new Error(
        'A aula indicada não existe.'
      )
    }

    const effectiveStatus =
      resolveLessonStatusForDate(
        loadedLesson.date,
        input.status
      )

    if (
      effectiveStatus ===
        'taught' &&
      !input.summary.trim()
    ) {
      throw new Error(
        'Indique o sumário antes de marcar a aula como registada.'
      )
    }

    if (
      !Number.isInteger(
        input.periodCount
      ) ||
      input.periodCount <=
        0
    ) {
      throw new Error(
        'O número de tempos deve ser um número inteiro superior a zero.'
      )
    }

    let assessmentEntries:
      | AssessmentResultDraft[]
      | null = null

    let assessmentTitle =
      ''

    const assessmentToDeleteId =
      input.assessment
        .mode === 'none'
        ? input.assessment
            .assessmentId
        : null

    if (
      input.assessment
        .mode ===
        'existing' ||
      assessmentToDeleteId
    ) {
      if (
        !input.assessment
          .assessmentId
      ) {
        throw new Error(
          'Não foi possível identificar a atividade de avaliação selecionada.'
        )
      }

      const assessmentWorkspace =
        await assessmentRepository.getLessonAssessmentWorkspace(
          input.lessonId
        )

      if (
        !assessmentWorkspace.assessments.some(
          item =>
            item.assessment.id ===
            input.assessment
              .assessmentId
        )
      ) {
        throw new Error(
          'A atividade de avaliação selecionada já não pertence a esta aula.'
        )
      }
    }

    if (
      input.assessment
        .mode !== 'none'
    ) {
      if (
        effectiveStatus ===
        'cancelled'
      ) {
        throw new Error(
          'Não é possível guardar uma avaliação numa aula cancelada.'
        )
      }

      assessmentTitle =
        input.assessment.title.trim()

      if (
        !assessmentTitle
      ) {
        throw new Error(
          'Indique o nome da atividade de avaliação.'
        )
      }

      if (
        !input.assessment
          .criterionId
      ) {
        throw new Error(
          'Selecione o critério de avaliação.'
        )
      }

      assessmentEntries =
        buildAssessmentEntries(
          input.students
        )
    }

    if (
      effectiveStatus ===
      'cancelled'
    ) {
      const [
        attendance,
        assessments
      ] =
        await Promise.all([
          attendanceRepository.getLessonAttendanceRegister(
            input.lessonId
          ),
          assessmentRepository.getLessonAssessmentWorkspace(
            input.lessonId
          )
        ])

      const hasAttendance =
        attendance.rows.some(
          row =>
            row.attendance
        )

      const hasAssessments =
        assessments.assessments.some(
          item =>
            item.assessment.id !==
            assessmentToDeleteId
        )

      if (
        hasAttendance ||
        hasAssessments
      ) {
        throw new Error(
          'Esta aula já possui faltas ou avaliações. Mantenha-a marcada como registada para preservar esses registos.'
        )
      }
    }

    const expectedUpdatedAt =
      this.loadedLessonVersions.get(
        input.lessonId
      )

    const expectedRelatedRecordVersion =
      this.loadedRelatedRecordVersions.get(
        input.lessonId
      )

    if (
      !expectedUpdatedAt ||
      !expectedRelatedRecordVersion
    ) {
      throw new Error(
        'Atualize a aula antes de guardar.'
      )
    }

    const result = await maProfessorDb.transaction(
      'rw',
      maProfessorDb.tables,
      async () => {
        const currentLesson =
          await maProfessorDb
            .lessons
            .get(
              input.lessonId
            )

        if (!currentLesson) {
          throw new Error(
            'A aula indicada não existe.'
          )
        }

        if (
          currentLesson.updatedAt !==
          expectedUpdatedAt
        ) {
          throw new Error(
            'Esta aula foi alterada noutra aba ou janela. Atualize a página antes de guardar para não substituir as alterações mais recentes.'
          )
        }

        const currentRelatedRecordVersion =
          await getCurrentRelatedRecordVersion(
            input.lessonId,
            expectedRelatedRecordVersion
              .assessmentId
          )

        if (
          currentRelatedRecordVersion
            .assessmentId !==
            expectedRelatedRecordVersion
              .assessmentId ||
          currentRelatedRecordVersion
            .fingerprint !==
            expectedRelatedRecordVersion
              .fingerprint
        ) {
          throw new Error(
            'A assiduidade ou a avaliação desta aula foi alterada noutra aba ou janela. Atualize a página antes de guardar para não substituir as alterações mais recentes.'
          )
        }

        const currentEffectiveStatus =
          resolveLessonStatusForDate(
            currentLesson.date,
            input.status
          )

        const scheduleRepairChanges =
          await getLegacyScheduleRepairChanges(
            input.lessonId
          )

        let updated =
          await lessonRepository.updateLesson(
            input.lessonId,
            {
              ...scheduleRepairChanges,
              status:
                currentEffectiveStatus,
              startTime:
                input.startTime,
              endTime:
                input.endTime,
              periodCount:
                input.periodCount,
              countTowardProgress:
                currentEffectiveStatus ===
                'cancelled'
                  ? false
                  : input.countTowardProgress,
              giaeLessonNumber: input.giaeLessonNumber,
              plannedActivity:
                input.plannedActivity,
              summary:
                input.summary,
              summarySource:
                input.summarySource,
              planificationItemIds:
                input.planificationItemIds,
              notes:
                input.notes,
              nonRealizationReason: input.nonRealizationReason,
              nonRealizationDetails: input.nonRealizationDetails
            }
          )

        if (
          input.giaeStatus ===
            'submitted' &&
          updated.status ===
            'taught' &&
          updated.summary.trim()
        ) {
          updated =
            await lessonRepository.markGIAESubmitted(
              updated.id
            )
        } else if (
          updated.giaeStatus ===
          'submitted'
        ) {
          updated =
            await lessonRepository.markGIAEPending(
              updated.id
            )
        }

        if (
          updated.status !==
            'cancelled' &&
          updated.summary.trim()
        ) {
          const attendanceEntries:
            AttendanceEntryDraft[] =
            input.students.map(
              row => ({
                studentId:
                  row.studentId,
                status:
                  row.attendanceStatus,
                code:
                  row.attendanceStatus ===
                  'absent'
                    ? row.attendanceCode ||
                      'F'
                    : '',
                note:
                  row.attendanceNote
              })
            )

          await attendanceRepository.saveLessonAttendance(
            updated.id,
            attendanceEntries,
            {
              fillMissingAsPresent:
                true,
              synchronizeRecoveries:
                true
            }
          )
        }

        if (
          input.assessment
            .mode === 'none'
        ) {
          if (
            assessmentToDeleteId
          ) {
            await assessmentRepository.deleteLessonAssessment(
              assessmentToDeleteId
            )
          }

          return buildDailySaveResult(
            updated,
            null
          )
        }

        if (
          updated.status ===
          'cancelled'
        ) {
          throw new Error(
            'Não é possível guardar uma avaliação numa aula cancelada.'
          )
        }

        if (
          !assessmentEntries
        ) {
          throw new Error(
            'Não foi possível preparar as classificações desta aula.'
          )
        }

        if (
          input.assessment
            .mode === 'new'
        ) {
          const assessment =
            await assessmentRepository.createLessonAssessment(
              {
                lessonId:
                  updated.id,
                criterionId:
                  input.assessment
                    .criterionId,
                title:
                  assessmentTitle,
                activityType:
                  input.assessment
                    .activityType,
                description:
                  input.assessment
                    .description
              }
            )

          try {
            await assessmentRepository.saveAssessmentResults(
              assessment.id,
              assessmentEntries
            )
          } catch (error) {
            try {
              await assessmentRepository.deleteLessonAssessment(
                assessment.id
              )
            } catch {
              // A falha original é a mais importante.
            }

            throw error
          }

          return buildDailySaveResult(
            updated,
            assessment.id
          )
        }

        if (
          !input.assessment
            .assessmentId
        ) {
          throw new Error(
            'Não foi possível identificar a atividade de avaliação selecionada.'
          )
        }

        await assessmentRepository.updateLessonAssessment(
          input.assessment
            .assessmentId,
          {
            criterionId:
              input.assessment
                .criterionId,
            title:
              assessmentTitle,
            activityType:
              input.assessment
                .activityType,
            description:
              input.assessment
                .description
          }
        )

        await assessmentRepository.saveAssessmentResults(
          input.assessment
            .assessmentId,
          assessmentEntries
        )

        return buildDailySaveResult(
          updated,
          input.assessment
            .assessmentId
        )
      }
    )

    this.loadedLessonVersions.set(
      input.lessonId,
      result.lesson.updatedAt
    )

    this.loadedRelatedRecordVersions.set(
      input.lessonId,
      result.relatedRecordVersion
    )

    return {
      lesson:
        result.lesson,
      assessmentId:
        result.assessmentId
    }
  }

  describeError(
    error: unknown
  ) {
    return getErrorMessage(
      error
    )
  }
}

export const dailyWorkspaceRepository =
  new DailyWorkspaceRepository()
