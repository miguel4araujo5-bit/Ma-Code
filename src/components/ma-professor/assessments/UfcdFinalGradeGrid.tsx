import {
  type ComponentProps,
  useEffect,
  useState
} from 'react'

import BaseUfcdFinalGradeGrid from './UfcdFinalGradeGridBase'
import UfcdCfpPreview from './UfcdCfpPreview'
import UfcdFinalGradeExcelImportPanel from './UfcdFinalGradeExcelImportPanel'
import GIAEGradeCsvExport from './GIAEGradeCsvExport'
import { getUfcdGradeDifference } from './ufcdGradeReview'

import {
  resolveModuleCompletionDate
} from './ufcdCompletionDate'

export type {
  UfcdFinalGradeDraft
} from './UfcdFinalGradeGridBase'

type UfcdFinalGradeGridProps =
  ComponentProps<
    typeof BaseUfcdFinalGradeGrid
  >

function buildPersistedDraft(
  row: UfcdFinalGradeGridProps['snapshot']['studentRows'][number]
) {
  const confirmedGrade =
    row.gradeSummary
      .confirmedFinalGrade

  const suggestedGrade =
    row.gradeSummary
      .suggestedGrade

  const selfAssessmentGrade =
    row.finalGradeRecord
      ?.selfAssessmentGrade ??
    null

  return {
    finalGrade:
      confirmedGrade !== null
        ? String(confirmedGrade)
        : suggestedGrade !== null
          ? String(suggestedGrade)
          : '',
    selfAssessmentGrade:
      selfAssessmentGrade === null
        ? ''
        : String(selfAssessmentGrade),
    usesAcs:
      row.assessmentProfile === 'acs' || row.finalGradeRecord?.usesAcs === true
  }
}

export default function UfcdFinalGradeGrid(
  props: UfcdFinalGradeGridProps
) {
  const [
    completionDateReady,
    setCompletionDateReady
  ] = useState(false)

  useEffect(() => {
    let active = true

    setCompletionDateReady(false)

    void resolveModuleCompletionDate(
      props.snapshot.selectedModule
    )
      .catch(() => null)
      .finally(() => {
        if (active) {
          setCompletionDateReady(true)
        }
      })

    return () => {
      active = false
    }
  }, [
    props.snapshot.generatedAt,
    props.snapshot.selectedModule?.id,
    props.snapshot.selectedModule?.plannedPeriods
  ])

  const hasDirtyGradeDrafts =
    props.snapshot.studentRows.some(
      row => {
        const persisted =
          buildPersistedDraft(row)

        const current =
          props.gradeDrafts[
            row.student.id
          ] ?? persisted

        return (
          current.finalGrade !==
            persisted.finalGrade ||
          current.selfAssessmentGrade !==
            persisted.selfAssessmentGrade ||
          current.usesAcs !==
            persisted.usesAcs
        )
      }
    )

  const importerDisabled =
    Boolean(props.loading) ||
    Boolean(props.savingStudentId) ||
    hasDirtyGradeDrafts

  const reviews = props.snapshot.studentRows.flatMap(row => {
    const difference = getUfcdGradeDifference(props.snapshot, row)
    if (!difference) return []
    const current = props.gradeDrafts[row.student.id] ?? buildPersistedDraft(row)
    return [{ ...difference, student: row.student, current: current.finalGrade.trim() }]
  })
  const roundingRows = reviews.filter(item => item.current !== String(item.suggested))
  const busy = Boolean(props.loading) || Boolean(props.savingStudentId)

  return (
    <>
      {props.snapshot.studentRows.some(row => row.hasPendingGiaeAssessment) && (
        <p role="status" className="rounded-xl border border-amber-300/25 bg-amber-300/5 p-3 text-sm text-amber-100">
          Existem avaliações em aulas por submeter no GIAE. Essas aulas estão fora da média até confirmar a submissão no Diário.
          Mantivemos as notas finais já guardadas dos alunos afetados.
        </p>
      )}
      {reviews.length > 0 ? (
        <div className="rounded-2xl border border-amber-300/25 bg-amber-300/[0.06] p-4 text-sm text-amber-100">
          <p role="status" className="font-bold">Notas guardadas diferentes do arredondamento atual</p>
          <ul className="mt-2 divide-y divide-amber-200/15">
            {reviews.map(({ student, saved, suggested, current }) => {
              const useSaved = current === String(suggested)
              return (
                <li key={student.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                  <span>N.º {student.number} · {student.name} · Guardada {saved} · Sugestão {suggested} · Na folha <strong>{current || '—'}</strong></span>
                  <button type="button" disabled={busy}
                    onClick={() => props.onDraftChange(student.id, { finalGrade: String(useSaved ? saved : suggested) })}
                    className="rounded-lg border border-amber-200/30 px-3 py-2 font-bold disabled:opacity-40">
                    {useSaved ? `Manter ${saved}` : `Usar ${suggested}`}
                  </button>
                </li>
              )
            })}
          </ul>
          <p className="mt-2 leading-6">Reveja as notas da folha e clique em «Guardar / confirmar». O PDF, o Excel e o CSV usam as notas guardadas.</p>
          {roundingRows.length > 0 ? (
            <button type="button" disabled={busy}
              onClick={() => {
                for (const item of roundingRows) props.onDraftChange(item.student.id, { finalGrade: String(item.suggested) })
              }}
              className="mt-3 rounded-xl border border-amber-200/30 bg-amber-300/10 px-4 py-2.5 text-sm font-bold text-amber-50 disabled:opacity-40">Aplicar arredondamento à turma</button>
          ) : null}
        </div>
      ) : null}

      <GIAEGradeCsvExport
        snapshot={props.snapshot}
        disabled={busy}
        hasUnsavedChanges={hasDirtyGradeDrafts}
      />

      <UfcdFinalGradeExcelImportPanel
        snapshot={props.snapshot}
        disabled={importerDisabled}
        onApplyDraft={(
          studentId,
          changes
        ) =>
          props.onDraftChange(
            studentId,
            changes
          )
        }
      />

      {props.snapshot.selectedGroup &&
      props.snapshot.selectedSubject &&
      props.snapshot.selectedModule &&
      props.snapshot.criteria.length > 0 &&
      props.snapshot.studentRows.length > 0 &&
      completionDateReady ? (
        <UfcdCfpPreview
          snapshot={props.snapshot}
          gradeDrafts={props.gradeDrafts}
          loading={props.loading}
          savingStudentId={
            props.savingStudentId
          }
          exportDisabled={
            importerDisabled
          }
          onDraftChange={
            props.onDraftChange
          }
          onSaveStudent={
            props.onSaveStudent
          }
        />
      ) : null}
    </>
  )
}
