import { resolveAssessmentResultScore } from '../assessments/lessonGradeCalculation'
import {
  assessmentAtomicPersistenceRepository
} from '../assessmentAtomicPersistenceRepository'

import {
  assessmentRepository,
  type AssessmentResultDraft,
  type LessonAssessmentWorkspace
} from '../assessments/assessmentRepository'

import { loadDailyPreviousScores } from './dailyPreviousScores'

import type {
  AssessmentCriterion,
  EntityId,
  Lesson,
  LessonAssessment,
  Score
} from '../types'

const DAILY_GRID_MARKER =
  'Registo diário'

const DAILY_SCORE_PATTERN =
  /^\d+(?:\.\d{1,2})?$/

export interface DailyCriteriaGridSnapshot {
  criteria: AssessmentCriterion[]
  exemptCriterionIdsByStudentId?: Record<EntityId, EntityId[]>
  scoresByStudentId: Record<
    EntityId,
    Record<EntityId, Score>
  >
  previousScoresByStudentId: Record<
    EntityId,
    Record<EntityId, Score>
  >
  criterionIdsByStudentId?: Record<EntityId, EntityId[]>
  acsCriterionIds?: EntityId[]
  acsStudentIds?: EntityId[]
  activity: string
}

export interface DailyCriteriaGridSaveRow {
  studentId: EntityId
  expectedAssessmentResetAt?: string
  attendanceStatus:
    | 'present'
    | 'absent'
  scores: Record<EntityId, string>
}

export interface DailyCriteriaGridSaveInput {
  lesson: Lesson
  clear?: boolean
  summary: string
  activity: string
  rows: DailyCriteriaGridSaveRow[]
}

function roundScore(
  value: number
) {
  return (
    Math.round(
      value * 100
    ) / 100
  )
}

function isDailyGridAssessment(
  assessment: LessonAssessment
) {
  return (
    assessment.activityType ===
      'other' &&
    assessment.title.includes(
      ` · ${DAILY_GRID_MARKER} · `
    )
  )
}

function listDailyGridAssessments(
  workspace: LessonAssessmentWorkspace,
  criterionId: EntityId
) {
  return workspace.assessments
    .map(item => item.assessment)
    .filter(
      assessment =>
        assessment.criterionId ===
          criterionId &&
        isDailyGridAssessment(
          assessment
        )
    )
}

function findDailyGridAssessment(
  workspace: LessonAssessmentWorkspace,
  criterionId: EntityId
) {
  const assessments =
    listDailyGridAssessments(
      workspace,
      criterionId
    )

  return assessments[
    assessments.length - 1
  ] ?? null
}

export function normalizeDailyCriterionScoreInput(
  value: string
) {
  return value.replace(',', '.')
}

export function parseDailyCriterionScore(
  value: string
): Score {
  const normalized =
    value.trim().replace(',', '.')

  if (
    !DAILY_SCORE_PATTERN.test(
      normalized
    )
  ) {
    throw new Error(
      'A classificação deve estar entre 0 e 20 valores.'
    )
  }

  const score =
    Number(normalized)

  if (
    !Number.isFinite(score) ||
    score < 0 ||
    score > 20
  ) {
    throw new Error(
      'A classificação deve estar entre 0 e 20 valores.'
    )
  }

  return roundScore(score)
}

export function calculateDailyCriteriaAverage(
  scores: Record<EntityId, string>,
  criteria: AssessmentCriterion[]
): Score | null {
  if (
    criteria.length === 0
  ) {
    return null
  }

  let weightedTotal = 0
  let assessedWeight = 0

  for (const criterion of criteria) {
    const raw =
      scores[criterion.id] ?? ''

    let score: Score

    try {
      score =
        parseDailyCriterionScore(
          raw
        )
    } catch {
      return null
    }

    weightedTotal +=
      score *
      criterion.weightPercent

    assessedWeight +=
      criterion.weightPercent
  }

  if (
    assessedWeight <= 0
  ) {
    return null
  }

  return roundScore(
    weightedTotal /
      assessedWeight
  )
}

function buildAssessmentTitle(
  input: DailyCriteriaGridSaveInput,
  criterion: AssessmentCriterion
) {
  const base =
    input.activity.trim() ||
    input.summary.trim() ||
    'Avaliação'

  return `${base} · ${DAILY_GRID_MARKER} · ${criterion.name}`
}

export class DailyCriteriaGridRepository {
  async getLessonGrid(
    lessonId: EntityId
  ): Promise<DailyCriteriaGridSnapshot> {
    const workspace =
      await assessmentRepository
        .getLessonAssessmentWorkspace(
          lessonId
        )

    const gridAssessments =
      workspace.criteria.map(
        criterion =>
          findDailyGridAssessment(
            workspace,
            criterion.id
          )
      )

    const registers =
      await Promise.all(
        gridAssessments.map(
          assessment =>
            assessment
              ? assessmentRepository
                  .getAssessmentRegister(
                    assessment.id
                  )
              : Promise.resolve(null)
        )
      )

    const scoresByStudentId:
      DailyCriteriaGridSnapshot['scoresByStudentId'] =
      Object.fromEntries(
        workspace.students.map(
          student => [
            student.id,
            {}
          ]
        )
      )

    const exemptCriterionIdsByStudentId: Record<EntityId, EntityId[]> = {}
    workspace.criteria.forEach(
      (criterion, index) => {
        const register =
          registers[index]

        if (!register) {
          return
        }

        register.rows.forEach(
          row => {
            if (row.result?.status === 'exempt') {
              const ids = exemptCriterionIdsByStudentId[row.student.id] ?? []
              exemptCriterionIdsByStudentId[row.student.id] = [...ids, criterion.id]
              return
            }
            const effectiveScore = row.result ? resolveAssessmentResultScore(row.result, criterion) : null
            if (effectiveScore === null) return

            const current =
              scoresByStudentId[
                row.student.id
              ] ?? {}

            current[criterion.id] = effectiveScore

            scoresByStudentId[
              row.student.id
            ] = current
          }
        )
      }
    )

    const activity =
      gridAssessments.find(
        assessment =>
          Boolean(
            assessment
              ?.description
              .trim()
          )
      )?.description ?? ''

    const previousScoresByStudentId =
      await loadDailyPreviousScores(
        workspace.lesson,
        workspace.students,
        workspace.criteria,
        workspace.acsCriterionIds ?? [],
        workspace.criterionIdsByStudentId
      )

    return {
      criteria:
        workspace.criteria,
      scoresByStudentId,
      exemptCriterionIdsByStudentId,
      previousScoresByStudentId,
      criterionIdsByStudentId: workspace.criterionIdsByStudentId,
      acsCriterionIds: workspace.acsCriterionIds,
      acsStudentIds: workspace.acsStudentIds,
      activity
    }
  }

  async saveLessonGrid(
    input: DailyCriteriaGridSaveInput
  ) {
    const workspace =
      await assessmentRepository
        .getLessonAssessmentWorkspace(
          input.lesson.id
        )

    if (
      input.lesson.status ===
      'cancelled'
    ) {
      return this.getLessonGrid(
        input.lesson.id
      )
    }

    const workspaceStudentIds =
      new Set(
        workspace.students.map(
          student =>
            student.id
        )
      )

    const isApplicable = (studentId: EntityId, criterionId: EntityId) =>
      workspace.criterionIdsByStudentId?.[studentId]?.includes(criterionId) ?? true

    for (const row of input.rows) {
      const student = workspace.students.find(student => student.id === row.studentId)
      if (row.expectedAssessmentResetAt !== undefined && row.expectedAssessmentResetAt !==
        (student?.assessmentResetAtByModule?.[input.lesson.moduleId] ?? '')) {
        throw new Error('Os critérios de avaliação deste aluno foram alterados. Reabra a aula antes de voltar a avaliar.')
      }
      if (
        !workspaceStudentIds.has(
          row.studentId
        )
      ) {
        throw new Error(
          'Um dos alunos da grelha já não pertence a esta aula.'
        )
      }
    }

    if (input.clear) {
      for (const { assessment } of workspace.assessments) {
        if (isDailyGridAssessment(assessment)) {
          await assessmentRepository.deleteLessonAssessment(assessment.id, { preserveExempt: true })
        }
      }

      return this.getLessonGrid(input.lesson.id)
    }

    for (const row of input.rows) {
      if (
        row.attendanceStatus ===
        'absent'
      ) {
        continue
      }

      for (const criterion of workspace.criteria) {
        if (!isApplicable(row.studentId, criterion.id)) continue
        if (!row.scores[criterion.id]?.trim()) {
          continue
        }

        parseDailyCriterionScore(
          row.scores[
            criterion.id
          ] ?? ''
        )
      }
    }

    for (const criterion of workspace.criteria) {
      const eligibleRows = input.rows.filter(row => isApplicable(row.studentId, criterion.id))
      if (eligibleRows.length === 0) continue
      const entries =
        eligibleRows.flatMap<
          AssessmentResultDraft
        >(
          row => {
            if (
              row.attendanceStatus ===
              'absent'
            ) {
              return [
                {
                  studentId:
                    row.studentId,
                  status:
                    'absent',
                  score: null,
                  note: ''
                }
              ]
            }

            if (!row.scores[criterion.id]?.trim()) {
              // Sem resultado significa não avaliado no modelo existente.
              return []
            }

            return [
              {
                studentId:
                  row.studentId,
                status:
                  'evaluated',
                score:
                  parseDailyCriterionScore(
                    row.scores[
                      criterion.id
                    ] ?? ''
                  ),
                note: ''
              }
            ]
          }
        )

      const matchingAssessments =
        listDailyGridAssessments(
          workspace,
          criterion.id
        )

      const existing =
        matchingAssessments[
          matchingAssessments.length - 1
        ] ?? null

      if (
        entries.length === 0
      ) {
        for (const assessment of matchingAssessments) {
          await assessmentRepository
            .deleteLessonAssessment(
              assessment.id, { preserveExempt: true }
            )
        }

        continue
      }

      const title =
        buildAssessmentTitle(
          input,
          criterion
        )

      if (existing) {
        await assessmentRepository
          .saveAssessmentResults(
            existing.id,
            entries,
            { preserveExempt: true }
          )

        await assessmentRepository
          .updateLessonAssessment(
            existing.id,
            {
              title,
              activityType: 'other',
              description:
                input.activity
            }
          )

        for (
          const duplicate of
            matchingAssessments.slice(
              0,
              -1
            )
        ) {
          await assessmentRepository
            .deleteLessonAssessment(
              duplicate.id, { preserveExempt: true }
            )
        }

        continue
      }

      if (!entries.some(entry => entry.status === 'evaluated')) {
        continue
      }

      await assessmentAtomicPersistenceRepository
        .createLessonAssessmentWithResults(
          {
            lessonId:
              input.lesson.id,
            criterionId:
              criterion.id,
            title,
            activityType: 'other',
            description:
              input.activity
          },
          entries
        )
    }

    return this.getLessonGrid(
      input.lesson.id
    )
  }
}

export const dailyCriteriaGridRepository =
  new DailyCriteriaGridRepository()
