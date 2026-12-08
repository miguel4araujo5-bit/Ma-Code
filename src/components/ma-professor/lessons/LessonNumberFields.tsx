export function GIAELessonNumberField({
  value,
  disabled,
  onChange
}: {
  value?: string
  disabled: boolean
  onChange: (value: string) => void
}) {
  return (
    <label className="mt-3 flex flex-wrap items-center gap-2 text-xs text-slate-400">
      N.º de lição no GIAE
      <input
        type="text"
        inputMode="numeric"
        value={value ?? ''}
        onChange={event => onChange(event.target.value)}
        disabled={disabled}
        className="w-20 rounded-lg border border-white/10 bg-slate-900/60 px-2 py-1.5 text-sm text-slate-200 focus:border-cyan-300/50 disabled:opacity-40"
      />
    </label>
  )
}

export function LessonNumberLabel({
  lessonNumber,
  confirmed,
  giaeLessonNumber
}: {
  lessonNumber?: string | null
  confirmed?: boolean
  giaeLessonNumber?: number | null
}) {
  if (!lessonNumber && giaeLessonNumber == null) return null

  return (
    <p className="mt-2 text-xs text-slate-400">
      {lessonNumber ? (
        <span className={confirmed ? 'text-emerald-300' : 'text-slate-400'}>
          Lição {lessonNumber}{confirmed ? '' : ' · prevista'}
        </span>
      ) : null}
      {giaeLessonNumber != null && (!confirmed || String(giaeLessonNumber) !== lessonNumber) ? (
        <span>{lessonNumber ? ' · ' : ''}GIAE {giaeLessonNumber}</span>
      ) : null}
    </p>
  )
}
