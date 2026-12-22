import type { AssessmentWorkspaceSnapshot, AssessmentWorkspaceStudentRow } from './assessmentWorkspaceRepository'

export function getUfcdGradeDifference(snapshot: AssessmentWorkspaceSnapshot, row: AssessmentWorkspaceStudentRow) {
  const { confirmedFinalGrade: saved, suggestedGrade: suggested, allActiveCriteriaAssessed } = row.gradeSummary
  if (snapshot.selectedGroup?.educationType === 'regular' || snapshot.recoveryEmission || row.recoveryPending ||
      !allActiveCriteriaAssessed || saved == null || suggested == null || saved === suggested) return null

  // Only refresh a draft that followed the suggestion when it was confirmed.
  // A different saved grade may be a deliberate decision by the teacher.
  const record = row.finalGradeRecord
  return { saved, suggested, followedSuggestion: !row.hasPendingGiaeAssessment && record?.finalGrade === saved && record.suggestedGrade === saved }
}

export function confirmUfcdGradeExport(snapshot: AssessmentWorkspaceSnapshot, includedIds?: Set<string>) {
  const differences = snapshot.studentRows.flatMap(row => {
    if (includedIds && !includedIds.has(row.student.id)) return []
    const difference = getUfcdGradeDifference(snapshot, row)
    if (!difference) return []
    return [`N.º ${row.student.number} · guardada ${difference.saved} · sugestão ${difference.suggested}`]
  })
  if (!differences.length) return true

  return window.confirm([
    'Há notas finais diferentes do arredondamento atual.',
    ...differences,
    '',
    'Para corrigir, cancele e reveja a folha de avaliação final. Use «Guardar / confirmar» antes de exportar.',
    'Pretende exportar as notas guardadas mesmo assim?'
  ].join('\n'))
}
