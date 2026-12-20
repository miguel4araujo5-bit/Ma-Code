const INVALID_GIAE_LESSON_NUMBER = 'Indique um número de lição no GIAE inteiro e superior a zero.'

export function isGIAELessonNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
}

export function assertGIAELessonNumber(value: unknown): asserts value is number {
  if (!isGIAELessonNumber(value)) {
    throw new Error(INVALID_GIAE_LESSON_NUMBER)
  }
}

export function parseGIAELessonNumber(value: string | undefined): number | null | undefined {
  if (value === undefined) return undefined

  const text = value.trim()
  if (!text) return null

  const number = /^\d+$/.test(text) ? Number(text) : NaN
  assertGIAELessonNumber(number)
  return number
}
