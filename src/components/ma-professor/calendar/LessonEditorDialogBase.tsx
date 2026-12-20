import { extraLessonRepository } from './extraLessonRepository'
import { parseGIAELessonNumber } from '../lessons/giaeLessonNumber'
import { GIAELessonNumberField, LessonNumberLabel } from '../lessons/LessonNumberFields'
import Dexie from 'dexie'
import {
  type ChangeEvent,
  type FormEvent,
  type MouseEvent,
  useEffect,
  useMemo,
  useRef,
  useState
} from 'react'

import DailyLessonAssessmentSection, {
  type DailyLessonAssessmentSectionHandle
} from '../assessments/DailyLessonAssessmentSection'

import {
  maProfessorDb
} from '../db'

import {
  lessonRepository,
  LessonMoveBlockedError,
  LessonMoveRecordsError,
  type LessonMoveScope,
  type LessonMoveOptions
} from '../lessons/lessonRepository'

import type {
  EntityId,
  GIAEStatus,
  Lesson,
  LessonStatus,
  PlanificationItem,
  SummarySource
} from '../types'

import {
  getCalendarLessonStatusLabel,
  type CalendarLessonEditorContext
} from './calendarWorkspaceRepository'

import {
  assertCalendarLessonRelatedDataCompatibility
} from './calendarLessonSaveSafety'

import LessonAttendanceSection, {
  type LessonAttendanceSectionHandle
} from './LessonAttendanceSection'

interface LessonEditorDialogProps {
  context: CalendarLessonEditorContext
  initialPosition?: Pick<Lesson, 'date' | 'startTime' | 'endTime'>
  moveOnly?: boolean
  cancelAnticipation?: boolean
  onClose: () => void
  onSaved: (lesson: Lesson) => void | Promise<void>
  onOpenLesson: (lessonId: EntityId) => void | Promise<void>
}

interface LessonEditorFormState {
  moduleId: EntityId
  status: LessonStatus
  date: string
  startTime: string
  endTime: string
  periodCount: string
  countTowardProgress: boolean
  giaeLessonNumber?: string
  plannedActivity: string
  summary: string
  summarySource: SummarySource
  planificationItemIds: EntityId[]
  notes: string
  nonRealizationReason: Lesson['nonRealizationReason']
  nonRealizationDetails: string
  giaeStatus: GIAEStatus
}

const statusOptions: Array<{
  value: LessonStatus
  label: string
  description: string
}> = [
  {
    value: 'planned',
    label: 'Planeada',
    description:
      'A aula mantém-se agendada; pode preparar avaliações sem a marcar como dada.'
  },
  {
    value: 'taught',
    label: 'Dada',
    description:
      'A aula conta para o progresso e permite registar assiduidade.'
  },
  {
    value: 'cancelled',
    label: 'Aula não realizada',
    description:
      'Este tempo não foi lecionado e não conta para o progresso.'
  }
]

const statusClasses: Record<LessonStatus, string> = {
  planned:
    'border-cyan-300/20 bg-cyan-300/[0.055] text-cyan-50',
  taught:
    'border-emerald-300/20 bg-emerald-300/[0.055] text-emerald-50',
  cancelled:
    'border-rose-300/20 bg-rose-300/[0.055] text-rose-50'
}

const fieldClassName =
  'w-full rounded-2xl border border-white/10 bg-slate-900/90 px-4 py-3 text-sm text-white outline-none transition placeholder:text-slate-600 focus:border-cyan-300/50 focus:ring-4 focus:ring-cyan-300/10 disabled:cursor-wait disabled:opacity-60'

const textAreaClassName =
  'w-full resize-y rounded-2xl border border-white/10 bg-slate-900/90 px-4 py-3 text-sm leading-6 text-white outline-none transition placeholder:text-slate-600 focus:border-cyan-300/50 focus:ring-4 focus:ring-cyan-300/10 disabled:cursor-wait disabled:opacity-60'

function getErrorMessage(error: unknown) {
  return error instanceof Error
    ? error.message
    : 'Ocorreu um erro inesperado.'
}

function formatDate(value: string) {
  const [year, month, day] = value
    .split('-')
    .map(Number)

  if (!year || !month || !day) {
    return value
  }

  return new Intl.DateTimeFormat('pt-PT', {
    weekday: 'long',
    day: '2-digit',
    month: 'long',
    year: 'numeric'
  }).format(new Date(year, month - 1, day))
}

function getModuleLabel(code: string, name: string) {
  return code.trim()
    ? `${code.trim()} · ${name}`
    : name
}

function wait(milliseconds: number) {
  return Dexie.waitFor(
    new Promise<void>(resolve => {
      window.setTimeout(resolve, milliseconds)
    })
  )
}

async function saveAttendanceWhenReady(
  section: LessonAttendanceSectionHandle,
  lesson: Lesson
) {
  let lastError: unknown = null

  for (let attempt = 0; attempt < 40; attempt += 1) {
    try {
      await section.saveAttendance(lesson)
      return
    } catch (error) {
      lastError = error
      const message = getErrorMessage(error)

      if (!message.includes('ainda está a carregar')) {
        throw error
      }

      await wait(100)
    }
  }

  throw lastError instanceof Error
    ? lastError
    : new Error(
        'A lista de alunos demorou demasiado tempo a carregar. Volte a guardar a aula.'
      )
}

function buildInitialForm(
  context: CalendarLessonEditorContext,
  initialPosition?: LessonEditorDialogProps['initialPosition']
): LessonEditorFormState {
  const lesson = context.lessonRow.lesson

  return {
    moduleId: lesson.moduleId,
    status: lesson.status,
    date: initialPosition?.date ?? lesson.date,
    startTime: initialPosition?.startTime ?? lesson.startTime,
    endTime: initialPosition?.endTime ?? lesson.endTime,
    periodCount: String(lesson.periodCount),
    countTowardProgress: lesson.countTowardProgress,
    giaeLessonNumber: lesson.giaeLessonNumber?.toString(),
    plannedActivity: lesson.plannedActivity,
    summary: lesson.summary,
    summarySource: lesson.summarySource,
    planificationItemIds: [...lesson.planificationItemIds],
    notes: lesson.notes,
    nonRealizationReason: lesson.nonRealizationReason ?? null,
    nonRealizationDetails: lesson.nonRealizationDetails ?? '',
    giaeStatus: lesson.giaeStatus
  }
}

function FieldLabel({
  children,
  optional = false
}: {
  children: string
  optional?: boolean
}) {
  return (
    <span className="mb-2 flex items-center justify-between gap-3 text-sm font-bold text-slate-200">
      <span>{children}</span>

      {optional ? (
        <span className="text-[0.65rem] font-semibold uppercase tracking-[0.12em] text-slate-600">
          Opcional
        </span>
      ) : null}
    </span>
  )
}

function SectionHeader({
  eyebrow,
  title,
  description,
  tone = 'cyan'
}: {
  eyebrow: string
  title: string
  description?: string
  tone?: 'cyan' | 'emerald' | 'violet'
}) {
  const eyebrowClass =
    tone === 'emerald'
      ? 'text-emerald-200'
      : tone === 'violet'
        ? 'text-violet-200'
        : 'text-cyan-200'

  return (
    <div>
      <p
        className={`text-xs font-bold uppercase tracking-[0.16em] ${eyebrowClass}`}
      >
        {eyebrow}
      </p>

      <h3 className="mt-2 text-xl font-black text-white">
        {title}
      </h3>

      {description ? (
        <p className="mt-2 text-sm leading-6 text-slate-400">
          {description}
        </p>
      ) : null}
    </div>
  )
}

function StatusSelector({
  value,
  disabled,
  onChange
}: {
  value: LessonStatus
  disabled: boolean
  onChange: (status: LessonStatus) => void
}) {
  return (
    <div className="grid gap-3 md:grid-cols-3">
      {statusOptions.map(option => {
        const selected = value === option.value

        return (
          <button
            key={option.value}
            type="button"
            onClick={() => onChange(option.value)}
            disabled={disabled}
            className={`rounded-2xl border p-4 text-left transition disabled:cursor-wait disabled:opacity-60 ${
              selected
                ? statusClasses[option.value]
                : 'border-white/10 bg-white/[0.025] text-slate-400 hover:border-white/20 hover:bg-white/[0.045]'
            }`}
          >
            <div className="flex items-center gap-2">
              <span
                className={`h-2.5 w-2.5 rounded-full ${
                  option.value === 'planned'
                    ? 'bg-cyan-300'
                    : option.value === 'taught'
                      ? 'bg-emerald-300'
                      : 'bg-rose-300'
                }`}
              />

              <span className="text-sm font-black">
                {option.label}
              </span>
            </div>

            <p className="mt-2 text-xs leading-5 opacity-70">
              {option.description}
            </p>
          </button>
        )
      })}
    </div>
  )
}

export default function LessonEditorDialog({
  context,
  initialPosition,
  moveOnly = false,
  cancelAnticipation = false,
  onClose,
  onSaved,
  onOpenLesson
}: LessonEditorDialogProps) {
  const [form, setForm] = useState<LessonEditorFormState>(
    () => buildInitialForm(context, initialPosition)
  )

  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [blockedLessons, setBlockedLessons] = useState<LessonMoveBlockedError['lessons']>([])
  const [submittedMoveNotice, setSubmittedMoveNotice] = useState<LessonMoveBlockedError | null>(null)
  const [recordsMoveNotice, setRecordsMoveNotice] = useState<LessonMoveRecordsError | null>(null)
  const [pendingMove, setPendingMove] = useState<{ swap?: Lesson; options: LessonMoveOptions } | null>(null)
  const [moveCollision, setMoveCollision] = useState<Lesson | null>(null)
  const [preparingMove, setPreparingMove] = useState(false)
  const [moveCollisionLabel, setMoveCollisionLabel] = useState('')
  const [moveScope, setMoveScope] =
    useState<LessonMoveScope>('single')
  const [planificationItems, setPlanificationItems] =
    useState<PlanificationItem[]>([])
  const [planificationLoading, setPlanificationLoading] = useState(false)

  const attendanceSectionRef =
    useRef<LessonAttendanceSectionHandle>(null)

  const assessmentSectionRef =
    useRef<DailyLessonAssessmentSectionHandle>(null)

  const lesson = context.lessonRow.lesson
  const previousUnsubmittedLesson = context.previousUnsubmittedLesson

  const subjectLabel =
    context.lessonRow.subject.shortName.trim() ||
    context.lessonRow.subject.name

  const selectedModule = useMemo(
    () =>
      context.assignmentModules.find(
        module => module.id === form.moduleId
      ) ?? null,
    [context.assignmentModules, form.moduleId]
  )

  const moduleChanged = form.moduleId !== lesson.moduleId

  const positionChanged =
    form.date !== lesson.date ||
    form.startTime !== lesson.startTime ||
    form.endTime !== lesson.endTime

  const availablePlanificationItems =
    planificationItems.filter(
      item =>
        !form.planificationItemIds.includes(
          item.id
        )
    )

  const planificationItem =
    availablePlanificationItems[0] ?? null

  const canSubmitToGIAE =
    form.status === 'taught' &&
    Boolean(form.summary.trim())

  useEffect(() => {
    setForm(buildInitialForm(context, initialPosition))
    setMoveScope('single')
    setMoveCollision(null)
    setError('')
    setBlockedLessons([])
  }, [context, initialPosition])

  useEffect(() => {
    if (!moveOnly || !initialPosition) return
    let cancelled = false
    setPreparingMove(true)
    async function prepareMove() {
      try {
        const collision = await lessonRepository.findMoveCollision(lesson.id, initialPosition!)
        let label = ''
        if (collision) {
          const assignment = await maProfessorDb.teachingAssignments.get(collision.teachingAssignmentId)
          if (assignment) {
            const [group, subject] = await Promise.all([
              maProfessorDb.groups.get(assignment.groupId),
              maProfessorDb.subjects.get(assignment.subjectId)
            ])
            label = `${group?.name ?? ''} · ${subject?.shortName || subject?.name || ''}`
          }
        }
        if (!cancelled) { setMoveCollision(collision); setMoveCollisionLabel(label) }
      } catch (cause) {
        if (!cancelled) setError(getErrorMessage(cause))
      } finally {
        if (!cancelled) setPreparingMove(false)
      }
    }
    void prepareMove()
    return () => { cancelled = true }
  }, [initialPosition, lesson.id, moveOnly])

  useEffect(() => {
    let cancelled = false

    if (!form.moduleId) {
      setPlanificationItems([])
      setPlanificationLoading(false)

      return () => {
        cancelled = true
      }
    }

    setPlanificationLoading(true)

    async function loadPlanificationItems() {
      try {
        const items =
          await lessonRepository.getAvailablePlanificationItems(
            form.moduleId,
            lesson.id
          )

        if (!cancelled) {
          setPlanificationItems(
            items
          )
        }
      } catch {
        if (!cancelled) {
          setPlanificationItems([])
        }
      } finally {
        if (!cancelled) {
          setPlanificationLoading(false)
        }
      }
    }

    void loadPlanificationItems()

    return () => {
      cancelled = true
    }
  }, [
    form.moduleId,
    lesson.id
  ])

  useEffect(() => {
    const previousOverflow =
      document.body.style.overflow

    document.body.style.overflow = 'hidden'

    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape' && !saving) {
        onClose()
      }
    }

    window.addEventListener('keydown', handleKeyDown)

    return () => {
      document.body.style.overflow = previousOverflow
      window.removeEventListener('keydown', handleKeyDown)
    }
  }, [onClose, saving])

  function updateForm<
    Key extends keyof LessonEditorFormState
  >(
    key: Key,
    value: LessonEditorFormState[Key]
  ) {
    setMoveCollision(null)
    setSubmittedMoveNotice(null)
    setRecordsMoveNotice(null)
    setBlockedLessons([])
    setPendingMove(null)
    setForm(current => ({
      ...current,
      [key]: value
    }))
  }

  function handleStatusChange(status: LessonStatus) {
    setForm(current => ({
      ...current,
      status,
      nonRealizationReason: status === 'cancelled' ? current.nonRealizationReason : null,
      nonRealizationDetails: status === 'cancelled' ? current.nonRealizationDetails : '',
      countTowardProgress:
        status === 'cancelled'
          ? false
          : current.status === 'cancelled'
            ? true
            : current.countTowardProgress,
      giaeStatus:
        status === 'taught'
          ? current.giaeStatus
          : 'pending'
    }))
  }

  function copyPreviousLesson() {
    const previous = context.previousLessonTemplate

    if (!previous) {
      return
    }

    setForm(current => ({
      ...current,
      summary: previous.summary,
      summarySource: 'manual',
      planificationItemIds: []
    }))
  }

  function disconnectPlanification() {
    setForm(current => ({
      ...current,
      planificationItemIds: [],
      summarySource: 'manual'
    }))
  }

  async function handleSubmit(
    event: { preventDefault(): void },
    confirmedSwap?: Lesson,
    moveOptions: LessonMoveOptions = {},
    requestedMoveScope: LessonMoveScope = moveScope
  ) {
    event.preventDefault()

    if (saving) {
      return
    }

    setBlockedLessons([])
    setSubmittedMoveNotice(null)
    setRecordsMoveNotice(null)

    if (moveOnly) {
      setSaving(true)
      setError('')
      try {
        const updated = cancelAnticipation
          ? await extraLessonRepository.cancelAnticipation(lesson.id, lesson.updatedAt, moveOptions, confirmedSwap ? { id: confirmedSwap.id, updatedAt: confirmedSwap.updatedAt } : undefined)
          : await lessonRepository.moveLessonWithScope(
          lesson.id, form, lesson.updatedAt, requestedMoveScope,
          confirmedSwap ? { id: confirmedSwap.id, updatedAt: confirmedSwap.updatedAt } : undefined,
          moveOptions
        )
        await onSaved(updated)
      } catch (saveError) {
        setError(getErrorMessage(saveError))
        setPendingMove({ swap: confirmedSwap, options: moveOptions })
        if (saveError instanceof LessonMoveBlockedError) {
          setBlockedLessons(saveError.lessons)
          setSubmittedMoveNotice(saveError)
        }
        if (saveError instanceof LessonMoveRecordsError) setRecordsMoveNotice(saveError)
      } finally {
        setSaving(false)
      }
      return
    }

    const periodCount = Number(form.periodCount)

    if (
      !Number.isInteger(periodCount) ||
      periodCount <= 0
    ) {
      setError(
        'O número de tempos deve ser um número inteiro superior a zero.'
      )
      return
    }

    if (
      form.status === 'taught' &&
      !form.summary.trim()
    ) {
      setError(
        'Indique o sumário antes de marcar a aula como dada.'
      )
      return
    }

    const assessmentIsRelevant =
      form.status === 'taught' ||
      lesson.status === 'taught' ||
      moduleChanged

    try {
      if (assessmentIsRelevant) {
        const assessmentSection =
          assessmentSectionRef.current

        if (!assessmentSection) {
          throw new Error(
            'Não foi possível preparar a área de avaliações.'
          )
        }

        assessmentSection.validateLessonChanges({
          moduleId: form.moduleId,
          status: form.status
        })
      }
    } catch (validationError) {
      setError(getErrorMessage(validationError))
      return
    }

    const moving = positionChanged
    if (moving) {
      try {
        const collision = await lessonRepository.findMoveCollision(lesson.id, form)
        if (collision && !confirmedSwap) { setMoveCollision(collision); return }
      } catch (error) {
        setError(getErrorMessage(error))
        if (error instanceof LessonMoveBlockedError) setBlockedLessons(error.lessons)
        return
      }
    }
    setMoveCollision(null)
    setSaving(true)
    setError('')

    try {
      const updated = await maProfessorDb.transaction(
        'rw',
        maProfessorDb.tables,
        async () => {
          const positionedLesson =
            moving
              ? await lessonRepository.moveLessonWithScope(
                  lesson.id,
                  form,
                  lesson.updatedAt,
                  moveScope,
                  confirmedSwap
                    ? {
                        id:
                          confirmedSwap.id,
                        updatedAt:
                          confirmedSwap.updatedAt
                      }
                    : undefined,
                  moveOptions
                )
              : lesson
          if (moving && moveOptions.submitted?.action === 'skip' && positionedLesson.giaeStatus === 'submitted') {
            return positionedLesson
          }
          const [attendanceCount, assessmentCount] = await Promise.all([
            maProfessorDb.lessonAttendance.where('lessonId').equals(lesson.id).count(),
            maProfessorDb.lessonAssessments.where('lessonId').equals(lesson.id).count()
          ])
          const clearSourceSubmission = moving && lesson.giaeStatus === 'submitted' && moveOptions.submitted?.action === 'clear'
          const discardSourceRecords = moving && moveOptions.records?.action === 'delete' && (form.date !== lesson.date || Boolean(confirmedSwap))
          let savedLesson = await lessonRepository.updateLesson(
            lesson.id,
            {
              moduleId: form.moduleId,
              status: form.status,
              date: form.date,
              startTime: form.startTime,
              endTime: form.endTime,
              periodCount,
              countTowardProgress:
                form.status === 'cancelled'
                  ? false
                  : form.countTowardProgress,
              giaeLessonNumber: parseGIAELessonNumber(form.giaeLessonNumber),
              plannedActivity: form.plannedActivity,
              summary: form.summary,
              summarySource: form.summarySource,
              planificationItemIds:
                form.planificationItemIds,
              notes: form.notes,
              nonRealizationReason: form.nonRealizationReason,
              nonRealizationDetails: form.nonRealizationDetails
            },
            {
              expectedUpdatedAt: positionedLesson.updatedAt
            }
          )

          assertCalendarLessonRelatedDataCompatibility(
            savedLesson.status,
            attendanceCount,
            assessmentCount,
            Boolean(
              savedLesson.summary.trim()
            )
          )

          if (
            form.giaeStatus === 'submitted' &&
            !clearSourceSubmission &&
            savedLesson.summary.trim() &&
            savedLesson.giaeStatus !== 'submitted'
          ) {
            savedLesson =
              await lessonRepository.markGIAESubmittedExplicit(
                savedLesson.id,
                savedLesson.updatedAt
              )
          }

          if (
            form.giaeStatus === 'pending' &&
            savedLesson.giaeStatus === 'submitted'
          ) {
            savedLesson =
              await lessonRepository.markGIAEPendingExplicit(
                savedLesson.id,
                savedLesson.updatedAt
              )
          }

          const assessmentSection =
            assessmentSectionRef.current

          if (
            savedLesson.status !== 'cancelled' &&
            !discardSourceRecords &&
            savedLesson.summary.trim()
          ) {
            const attendanceSection =
              attendanceSectionRef.current

            if (!attendanceSection) {
              throw new Error(
                'Não foi possível preparar a assiduidade desta aula.'
              )
            }

            await saveAttendanceWhenReady(
              attendanceSection,
              savedLesson
            )
          }

          if (savedLesson.status !== 'cancelled' && !discardSourceRecords) {
            if (!assessmentSection) {
              throw new Error(
                'Não foi possível preparar as avaliações desta aula.'
              )
            }

            await assessmentSection.saveAssessments(savedLesson)
          }

          return savedLesson
        }
      )

      await onSaved(updated)
    } catch (saveError) {
      assessmentSectionRef.current?.resetTransientSaveState()
      setError(getErrorMessage(saveError))
      setPendingMove({ swap: confirmedSwap, options: moveOptions })
      if (saveError instanceof LessonMoveBlockedError) {
        setBlockedLessons(saveError.lessons)
        setSubmittedMoveNotice(saveError)
      }
      if (saveError instanceof LessonMoveRecordsError) setRecordsMoveNotice(saveError)
    } finally {
      setSaving(false)
    }
  }


  const moveErrorNotice = (
    error ? (
                  <div
                    role="alert"
                    className="rounded-2xl border border-rose-300/20 bg-rose-300/[0.07] p-4 text-sm leading-6 text-rose-100"
                  >
                    {error}
                    {blockedLessons.length ? (
                      <ul className="mt-3 space-y-2">
                        {blockedLessons.map(blocked => (
                          <li key={blocked.id}>
                            <button type="button" disabled={saving}
                              onClick={() => void onOpenLesson(blocked.id)}
                              className="text-left font-bold underline underline-offset-4 hover:text-white disabled:opacity-60">
                              Abrir aula de {formatDate(blocked.date)} · {blocked.startTime}–{blocked.endTime}
                            </button>
                          </li>
                        ))}
                      </ul>
                    ) : null}
                    {submittedMoveNotice && pendingMove ? (
                      <div className="mt-4 space-y-3">
                        <p>Retirar o visto altera apenas o estado no MA-Professor. A submissão no programa oficial/GIAE mantém-se.</p>
                        {blockedLessons.some(row => row.id === lesson.id) ? <p>{moveScope === 'single'
                          ? 'Para deslocar a aula selecionada, confirme a retirada do seu visto ou abra-a para o corrigir manualmente.'
                          : 'Ao saltar, as aulas indicadas ficam intactas, incluindo a aula selecionada. A alteração aplica-se às restantes ocorrências.'}</p> : null}
                        <div className="flex flex-wrap gap-3">
                          {!blockedLessons.some(row => row.id === lesson.id) || moveScope !== 'single' ? (
                            <button type="button" disabled={saving} className="rounded-lg border px-3 py-2"
                              onClick={event => void handleSubmit(event, pendingMove.swap, { ...pendingMove.options, submitted: { action: 'skip', confirmationKey: submittedMoveNotice.confirmationKey } })}>
                              Saltar as submetidas e continuar
                            </button>
                          ) : null}
                          <button type="button" disabled={saving} className="rounded-lg border px-3 py-2"
                            onClick={event => {
                              if (window.confirm('Retirar os vistos locais das aulas indicadas e continuar? A submissão no programa oficial/GIAE mantém-se.\n\n' + blockedLessons.map(row => formatDate(row.date) + ' · ' + row.startTime + '–' + row.endTime).join('\n'))) {
                                void handleSubmit(event, pendingMove.swap, { ...pendingMove.options, submitted: { action: 'clear', confirmationKey: submittedMoveNotice.confirmationKey } })
                              }
                            }}>
                            Retirar os vistos locais e continuar
                          </button>
                        </div>
                      </div>
                    ) : null}
                    {recordsMoveNotice && pendingMove ? (
                      <div className="mt-4 space-y-3">
                        <p>{recordsMoveNotice.absenceCount} {recordsMoveNotice.absenceCount === 1 ? 'falta' : 'faltas'} e {recordsMoveNotice.assessmentCount} {recordsMoveNotice.assessmentCount === 1 ? 'avaliação' : 'avaliações'} nas aulas seguintes:</p>
                        <ul className="space-y-1">{recordsMoveNotice.lessons.map(row => <li key={row.id}>{formatDate(row.date)} · {row.startTime}–{row.endTime}</li>)}</ul>
                        <p>Manter faz os registos acompanhar cada aula para a nova data/hora. Eliminar apaga definitivamente apenas as faltas e avaliações dessas aulas, incluindo as classificações associadas.</p>
                        <div className="flex flex-wrap gap-3">
                          <button type="button" disabled={saving} className="rounded-lg border px-3 py-2"
                            onClick={event => void handleSubmit(event, pendingMove.swap, { ...pendingMove.options, records: { action: 'transfer', confirmationKey: recordsMoveNotice.confirmationKey } })}>
                            {pendingMove.swap ? 'Manter as faltas e avaliações' : 'Mover a aula e transferir as faltas e avaliações'}
                          </button>
                          <button type="button" disabled={saving} className="rounded-lg border border-rose-300/40 px-3 py-2"
                            onClick={event => {
                              if (window.confirm('Confirma a eliminação definitiva das faltas, avaliações e classificações associadas às aulas indicadas? Esta ação não pode ser desfeita. Os sumários e as restantes aulas mantêm-se.\n\n' + recordsMoveNotice.lessons.map(row => formatDate(row.date) + ' · ' + row.startTime + '–' + row.endTime).join('\n'))) {
                                void handleSubmit(event, pendingMove.swap, { ...pendingMove.options, records: { action: 'delete', confirmationKey: recordsMoveNotice.confirmationKey, deletionConfirmed: true } })
                              }
                            }}>
                            {pendingMove.swap ? 'Trocar apenas as aulas e eliminar as faltas e avaliações' : 'Mover apenas a aula e eliminar as faltas e avaliações'}
                          </button>
                        </div>
                      </div>
                    ) : null}
                  </div>
                ) : null
  )

  if (moveOnly) {
    return (
      <div className="fixed inset-0 z-[100] flex items-center justify-center overflow-y-auto bg-slate-950/90 p-4 text-white backdrop-blur-sm">
        <section role="dialog" aria-modal="true" aria-labelledby="lesson-editor-title"
          className="my-auto w-full max-w-xl rounded-2xl border border-white/10 bg-slate-950 p-5 shadow-2xl sm:p-7">
          <h2 id="lesson-editor-title" className="text-xl font-black">
            {preparingMove ? 'A preparar a alteração…' : cancelAnticipation ? 'Cancelar antecipação?' : moveCollision ? 'Deseja permutar?' : 'Mover esta aula?'}
          </h2>
          <p className="mt-4 text-sm font-bold">{context.lessonRow.group.name} · {subjectLabel}</p>
          <p className="mt-2 text-sm leading-6 text-slate-300">
            {formatDate(lesson.date)} · {lesson.startTime}–{lesson.endTime}
            {' → '}{formatDate(form.date)} · {form.startTime}–{form.endTime}
          </p>
          {cancelAnticipation ? (
            <p className="mt-3 text-sm leading-6 text-slate-300">A aula regressa à posição anterior à antecipação e os ajustes entre UFCDs são repostos. O sumário e as notas acompanham a aula. As faltas, avaliações e vistos no programa oficial seguem as confirmações habituais de mudança de data.</p>
          ) : null}
          {moveCollision ? (
            <p className="mt-3 text-sm leading-6 text-amber-100">
              {moveCollisionLabel || 'A aula que ocupa o destino'} passa para {formatDate(lesson.date)} · {lesson.startTime}–{lesson.endTime}.
            </p>
          ) : null}
          <div className="mt-5">{moveErrorNotice}</div>
          <div className="mt-6 flex flex-wrap gap-3">
            {(cancelAnticipation ? [['single', moveCollision ? 'Confirmar cancelamento e permuta' : 'Confirmar cancelamento']] as const : [['single', 'Só desta vez'], ['from_here', 'Daqui até ao final do ano']] as const).map(([scope, label]) => (
              <button key={scope} type="button" disabled={saving || preparingMove}
                onClick={event => { setMoveScope(scope); void handleSubmit(event, moveCollision ?? undefined, {}, scope) }}
                className="min-h-11 rounded-xl border border-cyan-300/30 bg-cyan-300/10 px-4 py-3 text-sm font-bold text-cyan-50 disabled:opacity-50">
                {label}
              </button>
            ))}
            <button type="button" disabled={saving} onClick={onClose}
              className="min-h-11 rounded-xl border border-white/15 px-4 py-3 text-sm font-bold disabled:opacity-50">Cancelar</button>
          </div>
        </section>
      </div>
    )
  }

  return (
    <div
      className="fixed inset-0 z-[100] bg-slate-950/90 backdrop-blur-sm"
      role="presentation"
      onMouseDown={(
        event: MouseEvent<HTMLDivElement>
      ) => {
        if (
          event.target === event.currentTarget &&
          !saving
        ) {
          onClose()
        }
      }}
    >
      <section
        role="dialog"
        aria-modal="true"
        aria-labelledby="lesson-editor-title"
        className="flex h-[100dvh] w-full flex-col overflow-hidden bg-slate-950 shadow-2xl shadow-black/60"
      >
        <header className="shrink-0 border-b border-white/10 bg-slate-950/95 px-4 py-4 backdrop-blur-xl sm:px-6 lg:px-8">
          <div className="mx-auto flex w-full max-w-[110rem] items-start justify-between gap-5">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <span className="rounded-full border border-cyan-300/20 bg-cyan-300/10 px-3 py-1.5 text-[0.65rem] font-black uppercase tracking-[0.12em] text-cyan-100">
                  {context.lessonRow.group.name}
                </span>

                <span
                  className={`rounded-full border px-3 py-1.5 text-[0.65rem] font-black uppercase tracking-[0.12em] ${
                    statusClasses[form.status]
                  }`}
                >
                  {getCalendarLessonStatusLabel(form.status)}
                </span>

                {lesson.origin === 'extra' ? (
                  <span className="rounded-full border border-violet-300/20 bg-violet-300/10 px-3 py-1.5 text-[0.65rem] font-black uppercase tracking-[0.12em] text-violet-100">
                    Aula extra
                  </span>
                ) : null}
              </div>

              <div className="mt-3 flex flex-col gap-1 lg:flex-row lg:items-end lg:gap-4">
                <h2
                  id="lesson-editor-title"
                  className="truncate text-2xl font-black text-white sm:text-3xl"
                >
                  {subjectLabel}
                </h2>

                <p className="text-sm capitalize leading-6 text-slate-400">
                  {formatDate(form.date)} · {form.startTime}–
                  {form.endTime}
                </p>
              </div>
            </div>

            <button
              type="button"
              onClick={onClose}
              disabled={saving}
              aria-label="Fechar edição da aula"
              className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-white/10 bg-white/[0.04] text-xl font-black text-slate-300 transition hover:bg-white/[0.08] hover:text-white disabled:cursor-wait disabled:opacity-50"
            >
              ×
            </button>
          </div>
        </header>

        <form
          onSubmit={handleSubmit}
          className="flex min-h-0 flex-1 flex-col"
        >
          <div className="min-h-0 flex-1 overflow-y-auto">
            <div className="mx-auto grid w-full max-w-[110rem] gap-5 px-4 py-5 sm:px-6 lg:px-8 xl:grid-cols-[minmax(0,0.88fr)_minmax(42rem,1.12fr)] xl:items-start">
              <div className="space-y-5">
                <section className="rounded-[1.5rem] border border-white/10 bg-white/[0.025] p-5 sm:p-6">
                  <SectionHeader
                    eyebrow="Aula do dia"
                    title="Estado, data e horário"
                    description="Confirme a aula e altere apenas o que for necessário."
                  />

                  <div className="mt-5">
                    <StatusSelector
                      value={form.status}
                      disabled={saving}
                      onChange={handleStatusChange}
                    />
                  </div>

                  <div className="mt-5 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
                    <label className="block sm:col-span-2 xl:col-span-1">
                      <FieldLabel>Data</FieldLabel>

                      <input
                        type="date"
                        value={form.date}
                        onChange={(
                          event: ChangeEvent<HTMLInputElement>
                        ) =>
                          updateForm(
                            'date',
                            event.target.value
                          )
                        }
                        disabled={saving}
                        required
                        className={fieldClassName}
                      />
                    </label>

                    <label className="block">
                      <FieldLabel>Início</FieldLabel>

                      <input
                        type="time"
                        value={form.startTime}
                        onChange={(
                          event: ChangeEvent<HTMLInputElement>
                        ) =>
                          updateForm(
                            'startTime',
                            event.target.value
                          )
                        }
                        disabled={saving}
                        required
                        className={fieldClassName}
                      />
                    </label>

                    <label className="block">
                      <FieldLabel>Fim</FieldLabel>

                      <input
                        type="time"
                        value={form.endTime}
                        onChange={(
                          event: ChangeEvent<HTMLInputElement>
                        ) =>
                          updateForm(
                            'endTime',
                            event.target.value
                          )
                        }
                        disabled={saving}
                        required
                        className={fieldClassName}
                      />
                    </label>

                    <label className="block">
                      <FieldLabel>Tempos</FieldLabel>

                      <input
                        type="number"
                        min="1"
                        step="1"
                        value={form.periodCount}
                        onChange={(
                          event: ChangeEvent<HTMLInputElement>
                        ) =>
                          updateForm(
                            'periodCount',
                            event.target.value
                          )
                        }
                        disabled={saving}
                        required
                        className={fieldClassName}
                      />
                    </label>
                  </div>

                  {positionChanged &&
                  lesson.origin === 'scheduled' &&
                  lesson.scheduleSlotId ? (
                    <fieldset className="mt-5 rounded-2xl border border-cyan-300/15 bg-cyan-300/[0.035] p-4">
                      <legend className="px-1 text-xs font-black uppercase tracking-[0.12em] text-cyan-100">
                        Aplicar alteração
                      </legend>

                      <div className="mt-2 grid gap-2 sm:grid-cols-3">
                        {([
                          [
                            'single',
                            'Só esta célula'
                          ],
                          [
                            'from_here',
                            'Daqui para a frente'
                          ],
                          [
                            'whole_schedule',
                            'Do início ao fim'
                          ]
                        ] as Array<[
                          LessonMoveScope,
                          string
                        ]>).map(
                          ([
                            value,
                            label
                          ]) => (
                            <label
                              key={value}
                              className={`flex cursor-pointer items-center gap-2 rounded-xl border px-3 py-3 text-xs font-bold transition ${
                                moveScope === value
                                  ? 'border-cyan-200/30 bg-cyan-300/10 text-cyan-50'
                                  : 'border-white/10 bg-white/[0.025] text-slate-400'
                              }`}
                            >
                              <input
                                type="radio"
                                name="lesson-move-scope"
                                value={value}
                                checked={
                                  moveScope ===
                                  value
                                }
                                onChange={() =>
                                  setMoveScope(
                                    value
                                  )
                                }
                                disabled={saving}
                                className="h-4 w-4 border-white/20 bg-slate-900 text-cyan-300 focus:ring-cyan-300/30"
                              />
                              <span>
                                {label}
                              </span>
                            </label>
                          )
                        )}
                      </div>

                      <p className="mt-3 text-xs leading-5 text-slate-500">
                        Sumários, atividade, notas e planificação acompanham cada aula. Se houver aulas submetidas, faltas ou avaliações, será apresentada uma escolha antes de aplicar a alteração.
                      </p>
                    </fieldset>
                  ) : null}

                  <label className="mt-5 block">
                    <FieldLabel>UFCD ou módulo</FieldLabel>

                    <select
                      value={form.moduleId}
                      onChange={(
                        event: ChangeEvent<HTMLSelectElement>
                      ) => {
                        const moduleId = event.target.value

                        setForm(current => ({
                          ...current,
                          moduleId,
                          planificationItemIds: [],
                          summarySource:
                            current.summarySource ===
                            'planification'
                              ? 'manual'
                              : current.summarySource
                        }))
                      }}
                      disabled={saving}
                      className={fieldClassName}
                    >
                      {context.assignmentModules.map(module => (
                        <option
                          key={module.id}
                          value={module.id}
                        >
                          {getModuleLabel(
                            module.code,
                            module.name
                          )}
                        </option>
                      ))}
                    </select>
                  </label>

                  <label className="mt-5 flex items-start gap-3 rounded-2xl border border-white/10 bg-slate-900/55 p-4">
                    <input
                      type="checkbox"
                      checked={form.countTowardProgress}
                      onChange={(
                        event: ChangeEvent<HTMLInputElement>
                      ) =>
                        updateForm(
                          'countTowardProgress',
                          event.target.checked
                        )
                      }
                      disabled={
                        saving ||
                        form.status === 'cancelled'
                      }
                      className="mt-0.5 h-4 w-4 rounded border-white/20 bg-slate-900 text-cyan-300 focus:ring-cyan-300/30 disabled:opacity-40"
                    />

                    <span>
                      <span className="block text-sm font-black text-white">
                        Contabilizar no progresso da UFCD
                      </span>

                      <span className="mt-1 block text-xs leading-5 text-slate-500">
                        Desative apenas quando a aula não deve
                        aumentar os tempos dados.
                      </span>
                    </span>
                  </label>
                  <GIAELessonNumberField
                    value={form.giaeLessonNumber}
                    disabled={saving}
                    onChange={value => updateForm('giaeLessonNumber', value)}
                  />
                </section>

                <section className="grid gap-5 lg:grid-cols-2 xl:grid-cols-1 2xl:grid-cols-2">
                  <article className="rounded-[1.5rem] border border-cyan-300/15 bg-cyan-300/[0.035] p-5 sm:p-6">
                    <p className="text-xs font-bold uppercase tracking-[0.16em] text-cyan-200">
                      Planificação
                    </p>

                    {planificationItem ? (
                      <>
                        <p className="mt-4 text-sm font-black leading-6 text-white">
                          {planificationItem.content}
                        </p>

                        {planificationItem.activity ? (
                          <p className="mt-2 text-xs leading-5 text-slate-400">
                            {planificationItem.activity}
                          </p>
                        ) : null}

                      </>
                    ) : (
                      <p className="mt-4 text-sm leading-6 text-slate-400">
                        {planificationLoading
                          ? 'A carregar a planificação…'
                          : selectedModule
                          ? 'Não existe outro item disponível na planificação desta UFCD.'
                          : 'Selecione uma UFCD para consultar a planificação.'}
                      </p>
                    )}
                  </article>

                  <article className="rounded-[1.5rem] border border-violet-300/15 bg-violet-300/[0.035] p-5 sm:p-6">
                    <p className="text-xs font-bold uppercase tracking-[0.16em] text-violet-200">
                      Aula anterior
                    </p>

                    {context.previousLessonTemplate ? (
                      <>
                        <p className="mt-4 line-clamp-3 text-sm leading-6 text-slate-300">
                          {context.previousLessonTemplate.summary ||
                            context.previousLessonTemplate
                              .plannedActivity ||
                            'A aula anterior não possui texto.'}
                        </p>

                        <button
                          type="button"
                          onClick={copyPreviousLesson}
                          disabled={saving}
                          className="mt-5 w-full rounded-xl border border-violet-200/25 bg-violet-300/10 px-4 py-3 text-sm font-black text-violet-50 transition hover:bg-violet-300/15 disabled:cursor-wait disabled:opacity-60"
                        >
                          Copiar aula anterior
                        </button>
                      </>
                    ) : (
                      <p className="mt-4 text-sm leading-6 text-slate-400">
                        Ainda não existe uma aula anterior desta
                        turma e disciplina.
                      </p>
                    )}
                  </article>
                </section>

                <section className="rounded-[1.5rem] border border-white/10 bg-white/[0.025] p-5 sm:p-6">
                  <SectionHeader
                    eyebrow="Registo pedagógico"
                    title="Atividade e sumário"
                    description="O sumário fica pronto para copiar para o GIAE. As notas privadas não são incluídas."
                  />

                  <div className="mt-5 space-y-5">
                    <label className="block">
                      <FieldLabel optional>
                        Atividade prevista
                      </FieldLabel>

                      <textarea
                        value={form.plannedActivity}
                        onChange={(
                          event: ChangeEvent<HTMLTextAreaElement>
                        ) =>
                          updateForm(
                            'plannedActivity',
                            event.target.value
                          )
                        }
                        disabled={saving}
                        rows={6}
                        placeholder="Conteúdos, atividade ou trabalho previsto para a aula."
                        className={textAreaClassName}
                      />
                    </label>

                    <label className="block">
                      <FieldLabel
                        optional={form.status !== 'taught'}
                      >
                        Sumário
                      </FieldLabel>

                      <textarea
                        value={form.summary}
                        onChange={event =>
                          setForm(current => ({
                            ...current,
                            summary: event.target.value,
                            summarySource:
                              current.planificationItemIds.length > 0
                                ? 'planification'
                                : 'manual'
                          }))
                        }
                        disabled={saving}
                        rows={5}
                        placeholder="Escreva o sumário que será registado no GIAE."
                        className={textAreaClassName}
                      />
                    </label>

                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      <span className="rounded-full border border-white/10 bg-white/[0.035] px-3 py-1.5 text-slate-400">
                        Origem:{' '}
                        {form.summarySource === 'planification'
                          ? 'planificação'
                          : form.summarySource === 'ai'
                            ? 'inteligência artificial'
                            : 'manual'}
                      </span>

                      {form.planificationItemIds.length > 0 ? (
                        <button
                          type="button"
                          onClick={disconnectPlanification}
                          disabled={saving}
                          className="rounded-full border border-amber-300/20 bg-amber-300/10 px-3 py-1.5 font-bold text-amber-100 transition hover:bg-amber-300/15 disabled:cursor-wait disabled:opacity-60"
                        >
                          Desligar da planificação
                        </button>
                      ) : null}
                    </div>

                    <label className="block">
                      <FieldLabel optional>
                        Notas privadas
                      </FieldLabel>

                      <textarea
                        value={form.notes}
                        onChange={(
                          event: ChangeEvent<HTMLTextAreaElement>
                        ) =>
                          updateForm(
                            'notes',
                            event.target.value
                          )
                        }
                        disabled={saving}
                        rows={6}
                        placeholder="Observações que não serão incluídas no sumário."
                        className={textAreaClassName}
                      />
                    </label>
                  </div>
                </section>

                <section className="rounded-[1.5rem] border border-violet-300/15 bg-violet-300/[0.035] p-5 sm:p-6">
                  <div className="flex flex-wrap items-start justify-between gap-4">
                    <div>
                      <p className="text-xs font-bold uppercase tracking-[0.16em] text-violet-200">
                        Registo no GIAE
                      </p>

                      <p className="mt-2 text-sm leading-6 text-slate-400">
                        Marque como submetido apenas depois de copiar
                        o sumário para o GIAE.
                      </p>
                    </div>

                    <span
                      className={`rounded-full border px-3 py-1.5 text-xs font-black ${
                        form.giaeStatus === 'submitted'
                          ? 'border-emerald-300/20 bg-emerald-300/10 text-emerald-100'
                          : 'border-amber-300/20 bg-amber-300/10 text-amber-100'
                      }`}
                    >
                      {form.giaeStatus === 'submitted'
                        ? 'Submetido'
                        : 'Pendente'}
                    </span>
                  </div>

                  <div className="mt-5 grid gap-3 sm:grid-cols-2">
                    <button
                      type="button"
                      onClick={() =>
                        updateForm(
                          'giaeStatus',
                          'pending'
                        )
                      }
                      disabled={saving}
                      className={`rounded-xl border px-4 py-3 text-sm font-black transition disabled:cursor-wait disabled:opacity-60 ${
                        form.giaeStatus === 'pending'
                          ? 'border-amber-300/25 bg-amber-300/10 text-amber-50'
                          : 'border-white/10 bg-white/[0.025] text-slate-400 hover:bg-white/[0.05]'
                      }`}
                    >
                      Manter pendente
                    </button>

                    <button
                      type="button"
                      onClick={() =>
                        updateForm(
                          'giaeStatus',
                          'submitted'
                        )
                      }
                      disabled={
                        saving ||
                        !canSubmitToGIAE
                      }
                      className={`rounded-xl border px-4 py-3 text-sm font-black transition disabled:cursor-not-allowed disabled:opacity-40 ${
                        form.giaeStatus === 'submitted'
                          ? 'border-emerald-300/25 bg-emerald-300/10 text-emerald-50'
                          : 'border-white/10 bg-white/[0.025] text-slate-400 hover:bg-white/[0.05]'
                      }`}
                    >
                      Submetida no programa oficial
                    </button>
                  </div>
                  <LessonNumberLabel
                    lessonNumber={context.lessonNumber}
                    confirmed={context.lessonNumberConfirmed}
                    giaeLessonNumber={lesson.giaeLessonNumber}
                    possibleGIAELessonNumber={context.possibleGIAELessonNumber}
                  />
                  {previousUnsubmittedLesson ? (
                    <button
                      type="button"
                      className="mt-2 block text-xs text-amber-300 underline underline-offset-2 disabled:opacity-50"
                      disabled={saving}
                      onClick={() => void onOpenLesson(previousUnsubmittedLesson.id)}
                    >
                      Há lições por submeter.
                    </button>
                  ) : null}
                </section>
              </div>

              <div className="space-y-5">
                <section className="rounded-[1.5rem] border border-emerald-300/15 bg-emerald-300/[0.025] p-5 sm:p-6">
                  <div className="flex flex-wrap items-start justify-between gap-4">
                    <SectionHeader
                      eyebrow="Turma"
                      title="Alunos, faltas e avaliações"
                      description="Registe toda a aula sem sair deste ecrã."
                      tone="emerald"
                    />

                    <div className="rounded-2xl border border-white/10 bg-slate-950/55 px-4 py-3 text-right">
                      <p className="text-[0.65rem] font-bold uppercase tracking-[0.12em] text-slate-500">
                        Turma
                      </p>

                      <p className="mt-1 text-sm font-black text-white">
                        {context.lessonRow.group.name}
                      </p>
                    </div>
                  </div>
                </section>

                {form.status === 'planned' ? (
                  <section className="rounded-[1.5rem] border border-dashed border-cyan-300/25 bg-cyan-300/[0.045] p-6 sm:p-8">
                    <div className="flex h-12 w-12 items-center justify-center rounded-2xl border border-cyan-300/25 bg-cyan-300/10 text-xl font-black text-cyan-100">
                      !
                    </div>

                    <h3 className="mt-5 text-xl font-black text-white">
                      Aula planeada
                    </h3>

                    <p className="mt-3 text-sm leading-7 text-slate-400">
                      Pode preparar avaliações sem marcar a aula como dada.
                      Se guardar um sumário, as faltas assinaladas ficam
                      guardadas e só entram no cálculo depois de a aula ser marcada
                      como submetida no programa oficial.
                    </p>

                    <button
                      type="button"
                      onClick={() =>
                        handleStatusChange('taught')
                      }
                      disabled={saving}
                      className="mt-6 rounded-2xl border border-emerald-200/30 bg-emerald-300 px-5 py-3 text-sm font-black text-slate-950 transition hover:brightness-110 disabled:cursor-wait disabled:opacity-60"
                    >
                      Marcar como dada
                    </button>
                  </section>
                ) : form.status === 'cancelled' ? (
                  <section className="rounded-[1.5rem] border border-dashed border-rose-300/25 bg-rose-300/[0.045] p-6 sm:p-8">
                    <div className="flex h-12 w-12 items-center justify-center rounded-2xl border border-rose-300/25 bg-rose-300/10 text-xl font-black text-rose-100">
                      !
                    </div>

                    <h3 className="mt-5 text-xl font-black text-white">
                      Aula não realizada
                    </h3>

                    <p className="mt-3 text-sm leading-7 text-slate-400">
                      A assiduidade e as avaliações ficam indisponíveis
                      enquanto a aula estiver marcada como não realizada. O tempo não conta para o progresso.
                    </p>

                    <label className="mt-5 block text-xs font-bold text-slate-300">
                      Motivo (facultativo)
                      <select
                        value={form.nonRealizationReason ?? ''}
                        onChange={event => setForm(current => ({
                          ...current,
                          nonRealizationReason: event.target.value
                            ? event.target.value as NonNullable<Lesson['nonRealizationReason']>
                            : null,
                          nonRealizationDetails: event.target.value === 'other'
                            ? current.nonRealizationDetails : ''
                        }))}
                        disabled={saving}
                        className={`${fieldClassName} mt-2`}
                      >
                        <option value="">Sem indicação</option>
                        <option value="teacher_absence">Professor faltou</option>
                        <option value="strike">Greve</option>
                        <option value="other">Outro</option>
                      </select>
                    </label>
                    {form.nonRealizationReason === 'other' ? (
                      <label className="mt-4 block text-xs font-bold text-slate-300">
                        Qual foi o motivo? (facultativo)
                        <textarea
                          value={form.nonRealizationDetails}
                          onChange={event => updateForm('nonRealizationDetails', event.target.value)}
                          disabled={saving}
                          rows={2}
                          className={`${textAreaClassName} mt-2`}
                        />
                      </label>
                    ) : null}

                    <button
                      type="button"
                      onClick={() =>
                        handleStatusChange('planned')
                      }
                      disabled={saving}
                      className="mt-6 rounded-2xl border border-cyan-200/30 bg-cyan-300 px-5 py-3 text-sm font-black text-slate-950 transition hover:brightness-110 disabled:cursor-wait disabled:opacity-60"
                    >
                      Repor como planeada
                    </button>
                  </section>
                ) : null}

                <div
                  className={
                    form.status !== 'cancelled' &&
                    Boolean(
                      form.summary.trim()
                    )
                      ? 'block'
                      : 'hidden'
                  }
                >
                  <LessonAttendanceSection
                    ref={attendanceSectionRef}
                    lessonId={lesson.id}
                    disabled={saving}
                  />
                </div>

                <div
                  className={
                    form.status !== 'cancelled'
                      ? 'block'
                      : 'hidden'
                  }
                >
                  <DailyLessonAssessmentSection
                    ref={assessmentSectionRef}
                    lessonId={lesson.id}
                    lessonStatus={form.status}
                    moduleChanged={moduleChanged}
                    disabled={saving}
                  />
                </div>

                {moveCollision ? <div role="alert" className="mb-3 rounded-xl border border-amber-300/30 p-3 text-sm text-amber-100">
                  Existe uma aula nesse horário. Pretende trocar as posições das duas aulas?
                  <div className="mt-2 flex gap-3">
                    <button type="button" disabled={saving} onClick={() => setMoveCollision(null)} className="rounded-lg border px-3 py-2">Escolher outro horário</button>
                    <button type="button" disabled={saving} onClick={event => void handleSubmit(event, moveCollision)} className="rounded-lg border px-3 py-2">Trocar as duas aulas de horário</button>
                  </div>
                </div> : null}
                {moveErrorNotice}
              </div>
            </div>
          </div>

          <footer className="shrink-0 border-t border-white/10 bg-slate-950/95 px-4 py-4 backdrop-blur-xl sm:px-6 lg:px-8">
            <div className="mx-auto flex w-full max-w-[110rem] flex-col-reverse gap-3 sm:flex-row sm:items-center sm:justify-between">
              <p className="text-xs leading-5 text-slate-500">
                {selectedModule
                  ? getModuleLabel(
                      selectedModule.code,
                      selectedModule.name
                    )
                  : 'Selecione uma UFCD válida.'}
              </p>

              <div className="flex flex-col-reverse gap-3 sm:flex-row">
                <button
                  type="button"
                  onClick={onClose}
                  disabled={saving}
                  className="rounded-2xl border border-white/10 bg-white/[0.04] px-5 py-3 text-sm font-bold text-slate-300 transition hover:bg-white/[0.08] hover:text-white disabled:cursor-wait disabled:opacity-50"
                >
                  Fechar
                </button>

                <button
                  type="submit"
                  disabled={saving}
                  className="rounded-2xl border border-cyan-200/30 bg-gradient-to-r from-cyan-300 to-sky-300 px-6 py-3 text-sm font-black text-slate-950 shadow-lg shadow-cyan-950/30 transition hover:brightness-110 disabled:cursor-wait disabled:opacity-60"
                >
                  {saving
                    ? 'A guardar tudo...'
                    : 'Guardar aula completa'}
                </button>
              </div>
            </div>
          </footer>
        </form>
      </section>
    </div>
  )
}
