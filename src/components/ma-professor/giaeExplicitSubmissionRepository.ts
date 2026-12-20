import {
  maProfessorDb,
  openMAProfessorDatabase
} from './db'

import {
  lessonRepository
} from './lessons/lessonRepository'

import type {
  EntityId,
  Lesson
} from './types'

import { attendanceRepository } from './attendance/attendanceRepository'

export interface GIAEExplicitSubmissionInput {
  lessonId: EntityId
  expectedUpdatedAt: string
}

export class GIAEExplicitSubmissionRepository {
  async initialize() {
    await openMAProfessorDatabase()
  }

  async markSubmitted(
    input: GIAEExplicitSubmissionInput
  ) {
    const [submitted] = await this.markManySubmitted([input])
    return submitted
  }

  async markPending(
    input: GIAEExplicitSubmissionInput
  ) {
    await this.initialize()

    return lessonRepository.markGIAEPendingExplicit(
      input.lessonId,
      input.expectedUpdatedAt
    )
  }

  async markManySubmitted(
    inputs: GIAEExplicitSubmissionInput[]
  ) {
    await this.initialize()

    if (
      inputs.length ===
      0
    ) {
      return []
    }

    const seen =
      new Set<EntityId>()

    for (
      const input of
      inputs
    ) {
      if (
        seen.has(
          input.lessonId
        )
      ) {
        throw new Error(
          'A mesma aula não pode ser submetida duas vezes no mesmo lote.'
        )
      }

      seen.add(
        input.lessonId
      )
    }

    return maProfessorDb.transaction(
      'rw',
      maProfessorDb.tables,
      async () => {
        const previous = await maProfessorDb.lessons.bulkGet(inputs.map(input => input.lessonId))
        const timestamp = new Date().toISOString()
        const updated: Lesson[] = []
        const newlySubmitted: Lesson[] = []
        for (const [index, input] of inputs.entries()) {
          const submitted = await lessonRepository.markGIAESubmittedExplicit(
            input.lessonId, input.expectedUpdatedAt, timestamp
          )
          updated.push(submitted)
          if (previous[index]?.giaeStatus !== 'submitted') newlySubmitted.push(submitted)
        }
        await attendanceRepository.reconcileSubmittedAbsences(newlySubmitted)
        return updated
      }
    )
  }
}

export const giaeExplicitSubmissionRepository =
  new GIAEExplicitSubmissionRepository()
