import {
  maProfessorDb,
  openMAProfessorDatabase
} from '../db'
import { sortLearningRecoveryAttempts } from '../attendance/learningRecoveryAttempts'
import { runWithDatabaseHistory } from '../history/databaseHistory'
import { loadFinalGradeRounding } from '../settings/absenceGradeSettingsRepository'

import {
  listStudentRecoveryAssessmentGrades,
  listStudentRecoveryCriterionScores,
  type LearningRecoveryAssessmentRecord
} from '../attendance/recoveryAssessmentRepository'

import type {
  ClassGroup,
  EntityId,
  FirstCycleQualitativeGrade,
  ModuleFinalGrade,
  Score
} from '../types'

import {
  calculateStudentCriterionGradeBreakdown,
  calculateStudentLessonGradeSummary,
  isGradeBearingAssessmentResult,
  resolveAssessmentResultScore
} from './lessonGradeCalculation'

import {
  AssessmentWorkspaceRepository as AssessmentWorkspaceRepositoryBase,
  type AssessmentWorkspaceFilters,
  type AssessmentWorkspaceSnapshot,
  type SaveModuleFinalGradeInput as BaseSaveModuleFinalGradeInput
} from './assessmentWorkspaceRepositoryBase'

import {
  getSummativeAssessmentScale,
  isFirstCycleQualitativeGrade,
  usesNumericSuggestion,
  validateSummativeNumericValue
} from './regularAssessmentScale'

export type {
  AssessmentAssignmentOption,
  AssessmentModuleOption,
  AssessmentWorkspaceActivityRow,
  AssessmentWorkspaceFilters,
  AssessmentWorkspaceSnapshot,
  AssessmentWorkspaceStudentRow,
  AssessmentWorkspaceTotals
} from './assessmentWorkspaceRepositoryBase'

export interface SaveModuleFinalGradeInput
  extends BaseSaveModuleFinalGradeInput {
  qualitativeFinalGrade?:
    FirstCycleQualitativeGrade | null
  descriptiveAssessment?: string
}

function calculateAverage(
  scores: number[]
): Score | null {
  if (
    scores.length === 0
  ) {
    return null
  }

  return (
    Math.round(
      (
        scores.reduce(
          (
            total,
            score
          ) =>
            total + score,
          0
        ) /
        scores.length
      ) * 100
    ) / 100
  )
}

function now() {
  return new Date().toISOString()
}

function createEntityId(
  prefix: string
): EntityId {
  const uuid =
    globalThis.crypto
      ?.randomUUID?.()

  return uuid
    ? `${prefix}-${uuid}`
    : `${prefix}-${Date.now()}-${Math.random()
        .toString(36)
        .slice(2, 12)}`
}

function normalizeMultilineText(
  value: string | undefined
) {
  return (
    value ??
    ''
  )
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map(line =>
      line
        .trim()
        .replace(/\s+/g, ' ')
    )
    .filter(Boolean)
    .join('\n')
}

async function getGroupForModule(
  moduleId: string
): Promise<ClassGroup | null> {
  const module =
    await maProfessorDb.modules.get(
      moduleId
    )

  if (!module) {
    return null
  }

  const assignment =
    await maProfessorDb.teachingAssignments.get(
      module.teachingAssignmentId
    )

  if (!assignment) {
    return null
  }

  return (
    await maProfessorDb.groups.get(
      assignment.groupId
    )
  ) ?? null
}

export class AssessmentWorkspaceRepository extends AssessmentWorkspaceRepositoryBase {
  async getWorkspace(academicYearId: string, filters: AssessmentWorkspaceFilters = {}): Promise<AssessmentWorkspaceSnapshot> {
    const snapshot = await this.getWorkspaceBeforeRecovery(academicYearId, filters)
    if (!snapshot.selectedModule) return snapshot
    const recoveries = await maProfessorDb.learningRecoveries.where('moduleId').equals(snapshot.selectedModule.id).toArray()
    if (recoveries.length === 0) return snapshot
    const studentRows = snapshot.studentRows.map(row => {
      const history = recoveries.filter(recovery => recovery.studentId === row.student.id && (recovery.status !== 'completed' || row.assessmentProfile !== 'acs' || !row.student.acsEnabledAt || recovery.createdAt >= row.student.acsEnabledAt))
      const pending = history.some(recovery => recovery.status !== 'completed')
      const completed = sortLearningRecoveryAttempts(
        history.filter(recovery => recovery.status === 'completed' && recovery.recoveryGrade != null)
      ).pop()
      if (!pending && !completed) return row
      const grade = pending ? null : completed?.confirmedRecoveryFinalGrade ?? completed?.recoveryGrade ?? null
      return { ...row, recoveryPending: pending, gradeSummary: { ...row.gradeSummary, suggestedGrade: grade, confirmedFinalGrade: grade }, finalGradeRecord: pending ? null : row.finalGradeRecord }
    })
    const averages = studentRows.flatMap(row => row.gradeSummary.provisionalAverage == null ? [] : [row.gradeSummary.provisionalAverage])
    return { ...snapshot, studentRows, totals: { ...snapshot.totals, confirmedGradeCount: studentRows.filter(row => row.gradeSummary.confirmedFinalGrade !== null || row.finalGradeRecord?.qualitativeFinalGrade != null).length, classAverage: calculateAverage(averages) } }
  }

  private async getWorkspaceBeforeRecovery(
    academicYearId: string,
    filters:
      AssessmentWorkspaceFilters = {}
  ): Promise<AssessmentWorkspaceSnapshot> {
    const snapshot =
      await super.getWorkspace(
        academicYearId,
        filters
      )

    if (
      !snapshot.selectedModule ||
      (snapshot.criteria.length === 0 && (snapshot.acsCriteria?.length ?? 0) === 0) ||
      snapshot.activities.length === 0 ||
      snapshot.studentRows.length === 0
    ) {
      return {
        ...snapshot,
        totals: {
          ...snapshot.totals,
          confirmedGradeCount:
            snapshot.studentRows.filter(
              row =>
                row.gradeSummary
                  .confirmedFinalGrade !== null ||
                row.finalGradeRecord
                  ?.qualitativeFinalGrade != null
            ).length
        }
      }
    }

    const assessments =
      snapshot.activities.map(
        activity =>
          activity.assessment
      )

    const assessmentIds =
      assessments.map(
        assessment =>
          assessment.id
      )

    const [
      results,
      recoveries
    ] = await Promise.all([
      assessmentIds.length === 0
        ? Promise.resolve([])
        : maProfessorDb
            .assessmentResults
            .where(
              'assessmentId'
            )
            .anyOf(
              assessmentIds
            )
            .toArray(),
      maProfessorDb
        .learningRecoveries
        .where('moduleId')
        .equals(
          snapshot.selectedModule.id
        )
        .toArray()
    ])

    const activities =
      snapshot.activities.map(
        activity => {
          const gradeBearingResults =
            results.filter(
              result =>
                result.assessmentId ===
                  activity.assessment.id &&
                isGradeBearingAssessmentResult(
                  result, activity.criterion
                )
            )

          return {
            ...activity,
            resultVersion: JSON.stringify(results.filter(result => result.assessmentId === activity.assessment.id).sort((left, right) => left.id.localeCompare(right.id)).map(result => [result.id, result.status, result.score, result.updatedAt])),
            average:
              calculateAverage(
                gradeBearingResults.map(
                  result =>
                    resolveAssessmentResultScore(result, activity.criterion)!
                )
              ),
            complete:
              activity.complete &&
              (snapshot.selectedGroup?.educationType === 'professional' || activity.absentCount === 0 || activity.criterion.absenceGrade != null)
          }
        }
      )

    const allowNumericSuggestion =
      usesNumericSuggestion(
        snapshot.selectedGroup
      )

    const finalGradeRounding = snapshot.selectedGroup?.educationType === 'regular'
      ? 'nearest'
      : await loadFinalGradeRounding()

    const studentRows =
      snapshot.studentRows.map(
        row => {
          const studentCriteria = row.assessmentProfile === 'acs' ? snapshot.acsCriteria ?? [] : snapshot.criteria
          const studentRecoveries = row.assessmentProfile === 'acs' && row.student.acsEnabledAt
            ? recoveries.filter(recovery =>
                ((recovery as LearningRecoveryAssessmentRecord).assessmentRecordedAt ?? recovery.createdAt) >= row.student.acsEnabledAt!
              ) : recoveries
          const recoveryGrades =
            listStudentRecoveryAssessmentGrades(
              studentRecoveries,
              studentCriteria,
              row.student.id
            )

          const recoveryCriterionScores =
            listStudentRecoveryCriterionScores(
              studentRecoveries,
              studentCriteria,
              row.student.id
            )

          const calculation =
            calculateStudentLessonGradeSummary(
              studentCriteria,
              assessments,
              results,
              row.student.id,
              recoveryGrades,
              finalGradeRounding,
              snapshot.selectedGroup?.educationType === 'professional'
            )

          const criteria =
            calculateStudentCriterionGradeBreakdown(
              studentCriteria,
              assessments,
              results,
              row.student.id,
              recoveryCriterionScores
            )

          return {
            ...row,
            gradeSummary: {
              ...row.gradeSummary,
              criteria,
              provisionalAverage:
                calculation.provisionalAverage,
              allActiveCriteriaAssessed:
                calculation.allEvaluatedLessonsComplete,
              suggestedGrade:
                allowNumericSuggestion
                  ? calculation.suggestedGrade
                  : null
            }
          }
        }
      )

    const provisionalAverages =
      studentRows.flatMap(
        row =>
          row.gradeSummary
            .provisionalAverage === null
            ? []
            : [
                row.gradeSummary
                  .provisionalAverage
              ]
      )

    const completeActivityCount =
      activities.filter(
        activity =>
          activity.complete
      ).length

    return {
      ...snapshot,
      activities,
      studentRows,
      finalGradeRounding,
      totals: {
        ...snapshot.totals,
        completeActivityCount,
        incompleteActivityCount:
          activities.length -
          completeActivityCount,
        studentsWithAssessment:
          provisionalAverages.length,
        confirmedGradeCount:
          studentRows.filter(
            row =>
              row.gradeSummary
                .confirmedFinalGrade !== null ||
              row.finalGradeRecord
                ?.qualitativeFinalGrade != null
          ).length,
        classAverage:
          calculateAverage(
            provisionalAverages
          )
      }
    }
  }

  private async saveFirstCycleQualitativeFinalGrade(
    input: SaveModuleFinalGradeInput,
    group: ClassGroup
  ) {
    await openMAProfessorDatabase()

    if (
      getSummativeAssessmentScale(group)
        .kind !== 'qualitative'
    ) {
      throw new Error(
        'A avaliação qualitativa só pode ser usada em turmas do 1.º ciclo.'
      )
    }

    if (input.finalGrade !== null) {
      validateSummativeNumericValue(
        group,
        input.finalGrade,
        'classificação final'
      )
    }

    if (
      input.selfAssessmentGrade !== undefined &&
      input.selfAssessmentGrade !== null
    ) {
      validateSummativeNumericValue(
        group,
        input.selfAssessmentGrade,
        'autoavaliação'
      )
    }

    const module =
      await maProfessorDb.modules.get(
        input.moduleId
      )

    if (!module || !module.active) {
      throw new Error(
        'A componente anual indicada não existe ou está inativa.'
      )
    }

    const assignment =
      await maProfessorDb
        .teachingAssignments
        .get(
          module.teachingAssignmentId
        )

    if (
      !assignment ||
      !assignment.active ||
      assignment.groupId !== group.id
    ) {
      throw new Error(
        'A turma e disciplina associadas à componente anual já não existem ou estão inativas.'
      )
    }

    const student =
      await maProfessorDb.students.get(
        input.studentId
      )

    if (
      !student ||
      !student.active ||
      student.groupId !== group.id ||
      student.academicYearId !==
        module.academicYearId
    ) {
      throw new Error(
        'O aluno indicado não pertence a esta turma.'
      )
    }

    const existingRecords =
      await maProfessorDb
        .moduleFinalGrades
        .where(
          '[moduleId+studentId]'
        )
        .equals([
          module.id,
          student.id
        ])
        .toArray()

    const existing =
      [...existingRecords]
        .sort(
          (left, right) =>
            right.updatedAt.localeCompare(
              left.updatedAt
            )
        )[0] ?? null

    const qualitativeFinalGrade =
      input.qualitativeFinalGrade === undefined
        ? existing
            ?.qualitativeFinalGrade ?? null
        : input.qualitativeFinalGrade

    if (
      qualitativeFinalGrade !== null &&
      !isFirstCycleQualitativeGrade(
        qualitativeFinalGrade
      )
    ) {
      throw new Error(
        'Selecione uma menção qualitativa válida: Muito Bom, Bom, Suficiente ou Insuficiente.'
      )
    }

    const descriptiveAssessment =
      input.descriptiveAssessment === undefined
        ? existing
            ?.descriptiveAssessment ?? ''
        : normalizeMultilineText(
            input.descriptiveAssessment
          )

    if (
      qualitativeFinalGrade !== null &&
      !descriptiveAssessment
    ) {
      throw new Error(
        'Registe uma apreciação descritiva antes de confirmar a avaliação do 1.º ciclo.'
      )
    }

    if (
      qualitativeFinalGrade === null &&
      descriptiveAssessment
    ) {
      throw new Error(
        'Selecione uma menção qualitativa antes de guardar a apreciação descritiva.'
      )
    }

    if (
      qualitativeFinalGrade === null &&
      !descriptiveAssessment &&
      !existing
    ) {
      return null
    }

    const workspace =
      await this.getWorkspace(
        module.academicYearId,
        {
          teachingAssignmentId:
            assignment.id,
          moduleId:
            module.id
        }
      )

    const studentRow =
      workspace.studentRows.find(
        row =>
          row.student.id ===
            student.id
      )

    const timestamp = now()
    const sameConfirmation =
      existing
        ?.qualitativeFinalGrade ===
        qualitativeFinalGrade &&
      (
        existing
          ?.descriptiveAssessment ?? ''
      ) === descriptiveAssessment

    const confirmedAt =
      qualitativeFinalGrade === null
        ? null
        : sameConfirmation &&
            existing?.confirmedAt
          ? existing.confirmedAt
          : timestamp

    const record: ModuleFinalGrade = {
      id:
        existing?.id ??
        createEntityId(
          'module-final-grade'
        ),
      academicYearId:
        module.academicYearId,
      teachingAssignmentId:
        assignment.id,
      moduleId:
        module.id,
      studentId:
        student.id,
      calculatedAverage:
        studentRow?.gradeSummary
          .provisionalAverage ??
        existing?.calculatedAverage ??
        0,
      suggestedGrade:
        existing?.suggestedGrade ?? 0,
      selfAssessmentGrade: null,
      usesAcs:
        studentRow?.assessmentProfile === 'acs' || existing?.usesAcs === true,
      finalGrade: null,
      qualitativeFinalGrade,
      descriptiveAssessment,
      confirmedAt,
      note:
        existing?.note ?? '',
      createdAt:
        existing?.createdAt ?? timestamp,
      updatedAt: timestamp
    }

    const duplicateIds =
      existingRecords
        .filter(
          current =>
            current.id !== record.id
        )
        .map(current => current.id)

    await maProfessorDb.transaction(
      'rw',
      maProfessorDb.moduleFinalGrades,
      async () => {
        if (duplicateIds.length > 0) {
          await maProfessorDb
            .moduleFinalGrades
            .bulkDelete(
              duplicateIds
            )
        }

        await maProfessorDb
          .moduleFinalGrades
          .put(record)
      }
    )

    return record
  }

  async saveModuleFinalGrade(
    input: SaveModuleFinalGradeInput
  ) {
    await this.initialize()
    const module = await maProfessorDb.modules.get(input.moduleId)
    const group = await getGroupForModule(input.moduleId)
    if (!module || group?.educationType !== 'professional') {
      return this.saveModuleFinalGradeWithoutHistory(input)
    }
    return runWithDatabaseHistory('Guardar avaliação final', {
      workspace: 'assessments', academicYearId: module.academicYearId,
      teachingAssignmentId: module.teachingAssignmentId, moduleId: module.id,
      studentId: input.studentId
    }, () => this.saveModuleFinalGradeWithoutHistory(input))
  }

  private async saveModuleFinalGradeWithoutHistory(
    input: SaveModuleFinalGradeInput
  ) {
    const group =
      await getGroupForModule(
        input.moduleId
      )

    if (
      input.qualitativeFinalGrade !== undefined ||
      input.descriptiveAssessment !== undefined
    ) {
      if (
        !group ||
        getSummativeAssessmentScale(group)
          .kind !== 'qualitative'
      ) {
        throw new Error(
          'A avaliação qualitativa só pode ser usada em turmas do 1.º ciclo.'
        )
      }

      return this
        .saveFirstCycleQualitativeFinalGrade(
          input,
          group
        )
    }

    if (
      group?.educationType ===
      'regular'
    ) {
      if (
        getSummativeAssessmentScale(group)
          .kind === 'qualitative'
      ) {
        return this
          .saveFirstCycleQualitativeFinalGrade(
            input,
            group
          )
      }

      if (
        input.finalGrade !== null
      ) {
        validateSummativeNumericValue(
          group,
          input.finalGrade,
          'classificação final'
        )
      }

      if (
        input.selfAssessmentGrade !== undefined &&
        input.selfAssessmentGrade !== null
      ) {
        validateSummativeNumericValue(
          group,
          input.selfAssessmentGrade,
          'autoavaliação'
        )
      }
    }

    return super.saveModuleFinalGrade(
      input
    )
  }
}

export const assessmentWorkspaceRepository =
  new AssessmentWorkspaceRepository()
