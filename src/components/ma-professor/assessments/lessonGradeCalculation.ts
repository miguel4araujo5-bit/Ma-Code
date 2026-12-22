import type {
  AssessmentCriterion,
  AssessmentResult,
  CriterionGradeBreakdown,
  EntityId,
  FinalGradeRounding,
  LessonAssessment,
  Score
} from '../types'

export interface LessonCriterionAverage {
  criterionId: EntityId
  average: Score | null
}

export interface StudentLessonGrade {
  lessonId: EntityId
  complete: boolean
  grade: Score | null
  criteria: LessonCriterionAverage[]
}

export interface StudentLessonGradeSummary {
  lessons: StudentLessonGrade[]
  provisionalAverage: Score | null
  allEvaluatedLessonsComplete: boolean
  suggestedGrade: Score | null
}

export interface AdditionalCriterionScore {
  criterionId: EntityId
  score: Score
}

const MIN_SCORE = 0
const MAX_SCORE = 20

export function roundProfessionalFinalGrade(score: Score, rounding: FinalGradeRounding): Score {
  return Math.max(MIN_SCORE, Math.min(MAX_SCORE, rounding === 'up' ? Math.ceil(score) : Math.round(score)))
}

function roundScore(
  value: number
): Score {
  return (
    Math.round(
      value * 100
    ) / 100
  )
}

function calculateAverage(
  values: number[]
): Score | null {
  if (
    values.length === 0
  ) {
    return null
  }

  return roundScore(
    values.reduce(
      (
        total,
        value
      ) => total + value,
      0
    ) / values.length
  )
}

export function isGradeBearingAssessmentResult(
  result: AssessmentResult,
  criterion?: AssessmentCriterion
) {
  return resolveAssessmentResultScore(result, criterion) !== null
}

export function resolveAssessmentResultScore(result: AssessmentResult, criterion?: AssessmentCriterion): Score | null {
  const score = result.status === 'absent' ? criterion?.absenceGrade : result.score
  return typeof score === 'number' && Number.isFinite(score) && score >= 0 && score <= 20 ? score : null
}

export function calculateStudentCriterionGradeBreakdown(
  criteria: AssessmentCriterion[],
  assessments: LessonAssessment[],
  results: AssessmentResult[],
  studentId: EntityId,
  additionalScores: AdditionalCriterionScore[] = []
): CriterionGradeBreakdown[] {
  const assessmentById =
    new Map(
      assessments.map(
        assessment => [
          assessment.id,
          assessment
        ]
      )
    )

  return criteria.map(
    criterion => {
      const criterionAssessments =
        assessments.filter(
          assessment =>
            assessment.criterionId ===
            criterion.id
        )

      const persistedScores =
        results.flatMap(
          result => {
            if (
              result.studentId !==
                studentId ||
              !isGradeBearingAssessmentResult(
                result, criterion
              )
            ) {
              return []
            }

            const assessment =
              assessmentById.get(
                result.assessmentId
              )

            return (
              assessment?.criterionId ===
              criterion.id
            )
              ? [resolveAssessmentResultScore(result, criterion)!]
              : []
          }
        )

      const extraScores =
        additionalScores
          .filter(
            item =>
              item.criterionId ===
              criterion.id
          )
          .map(
            item => item.score
          )

      const average =
        calculateAverage([
          ...persistedScores,
          ...extraScores
        ])

      return {
        criterionId:
          criterion.id,
        criterionName:
          criterion.name,
        weightPercent:
          criterion.weightPercent,
        assessmentCount:
          criterionAssessments.length +
          extraScores.length,
        average,
        weightedContribution:
          average ===
          null
            ? null
            : roundScore(
                average *
                  (
                    criterion.weightPercent /
                    100
                  )
              )
      }
    }
  )
}

export function calculateStudentLessonGradeSummary(
  criteria: AssessmentCriterion[],
  assessments: LessonAssessment[],
  results: AssessmentResult[],
  studentId: EntityId,
  additionalGrades: Score[] = [],
  finalGradeRounding: FinalGradeRounding = 'nearest',
  ignoreUngradedAbsences = true
): StudentLessonGradeSummary {
  if (
    criteria.length === 0
  ) {
    return {
      lessons: [],
      provisionalAverage: null,
      allEvaluatedLessonsComplete: false,
      suggestedGrade: null
    }
  }

  const criterionById =
    new Map(
      criteria.map(
        criterion => [
          criterion.id,
          criterion
        ]
      )
    )

  const assessmentById =
    new Map(
      assessments
        .filter(
          assessment =>
            criterionById.has(
              assessment.criterionId
            )
        )
        .map(
          assessment => [
            assessment.id,
            assessment
          ]
        )
    )

  const scoresByLessonAndCriterion =
    new Map<
      EntityId,
      Map<EntityId, Score[]>
    >()

  results.forEach(
    result => {
      if (
        result.studentId !== studentId
      ) {
        return
      }

      const assessment =
        assessmentById.get(
          result.assessmentId
        )

      if (
        !assessment
      ) {
        return
      }

      // A missed lesson with no configured score is outside the pupil's
      // average. Other results in this lesson still require all criteria.
      if (ignoreUngradedAbsences && result.status === 'absent' &&
          criterionById.get(assessment.criterionId)?.absenceGrade == null) return

      let scoresByCriterion =
        scoresByLessonAndCriterion.get(
          assessment.lessonId
        )

      if (
        !scoresByCriterion
      ) {
        scoresByCriterion =
          new Map<
            EntityId,
            Score[]
          >()

        scoresByLessonAndCriterion.set(
          assessment.lessonId,
          scoresByCriterion
        )
      }

      if (
        !isGradeBearingAssessmentResult(
          result, criterionById.get(assessment.criterionId)
        )
      ) {
        return
      }

      const scores =
        scoresByCriterion.get(
          assessment.criterionId
        ) ?? []

      scores.push(
        resolveAssessmentResultScore(result, criterionById.get(assessment.criterionId))!
      )

      scoresByCriterion.set(
        assessment.criterionId,
        scores
      )
    }
  )

  const activeWeight =
    criteria.reduce(
      (
        total,
        criterion
      ) =>
        total +
        criterion.weightPercent,
      0
    )

  const lessons =
    [...scoresByLessonAndCriterion.entries()]
      .map(
        ([
          lessonId,
          scoresByCriterion
        ]): StudentLessonGrade => {
          const criterionAverages =
            criteria.map(
              criterion => ({
                criterionId:
                  criterion.id,
                average:
                  calculateAverage(
                    scoresByCriterion.get(
                      criterion.id
                    ) ?? []
                  )
              })
            )

          const complete =
            activeWeight > 0 &&
            criterionAverages.every(
              criterion =>
                criterion.average !== null
            )

          if (
            !complete
          ) {
            return {
              lessonId,
              complete: false,
              grade: null,
              criteria:
                criterionAverages
            }
          }

          const weightedTotal =
            criterionAverages.reduce(
              (
                total,
                criterionAverage
              ) => {
                const criterion =
                  criterionById.get(
                    criterionAverage.criterionId
                  )

                return (
                  total +
                  (
                    criterionAverage.average ?? 0
                  ) *
                    (
                      criterion?.weightPercent ?? 0
                    )
                )
              },
              0
            )

          return {
            lessonId,
            complete: true,
            grade:
              roundScore(
                weightedTotal /
                  activeWeight
              ),
            criteria:
              criterionAverages
          }
        }
      )
      .sort(
        (
          left,
          right
        ) =>
          left.lessonId.localeCompare(
            right.lessonId
          )
      )

  const completeLessonGrades =
    lessons.flatMap(
      lesson =>
        lesson.grade === null
          ? []
          : [lesson.grade]
    )

  const additionalValidGrades =
    additionalGrades.filter(
      grade =>
        Number.isFinite(grade) &&
        grade >= MIN_SCORE &&
        grade <= MAX_SCORE
    )

  const provisionalAverage =
    calculateAverage([
      ...completeLessonGrades,
      ...additionalValidGrades
    ])

  const allEvaluatedLessonsComplete =
    lessons.length > 0 &&
    completeLessonGrades.length ===
      lessons.length

  const suggestedGrade =
    allEvaluatedLessonsComplete &&
    provisionalAverage !== null
      ? roundProfessionalFinalGrade(provisionalAverage, finalGradeRounding)
      : null

  return {
    lessons,
    provisionalAverage,
    allEvaluatedLessonsComplete,
    suggestedGrade
  }
}
