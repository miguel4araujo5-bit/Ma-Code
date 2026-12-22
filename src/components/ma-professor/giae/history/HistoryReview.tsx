import type { SetupSnapshot } from '../../repository'
import type { HistoryBlock, HistoryChoices } from './reconcileHistory'
import { awaitingDelivery, needsDeliveryReview, selectedChanges } from './reconcileHistory'

type Props = {
  blocks: HistoryBlock[]
  choices: HistoryChoices
  toggle: (key: string) => void
  decide: (key: string, decision: string) => void
  snapshot: SetupSnapshot
}

function describe(l: HistoryBlock['plans'][number]['entry']['lesson']) {
  return [
    l.status === 'cancelled' ? 'bloqueada' : l.status === 'planned' ? 'prevista' : 'lecionada',
    l.giaeStatus === 'submitted' ? 'submetida' : 'por submeter',
    l.countTowardProgress ? 'contabilizada' : 'fora do progresso',
    l.giaeLessonNumber ? 'lição ' + l.giaeLessonNumber : ''
  ].filter(Boolean).join(' · ')
}

function needsReview(plan: HistoryBlock['plans'][number]) {
  return needsDeliveryReview(plan) || plan.textConflict || plan.statusConflict || plan.moved || plan.marks.some(m => m.current) || plan.entry.rosterIssue
}

export default function HistoryReview({ blocks, choices, toggle, decide, snapshot }: Props) {
  const groups = new Map<string, HistoryBlock[]>()
  for (const block of blocks) {
    const id = block.plans[0].entry.groupId
    if (!groups.has(id)) groups.set(id, [])
    groups.get(id)!.push(block)
  }
  function check(key: string, label: string) {
    return <label className="flex items-start gap-2 py-1 font-semibold text-cyan-100">
      <input className="mt-1 shrink-0" type="checkbox" checked={!!choices[key]} onChange={() => toggle(key)} />
      {label}
    </label>
  }
  return <>{[...groups].map(([group, days]) => {
    const plans = days.flatMap(b => b.plans)
    const pending = days.filter(b => b.issue || b.plans.some(needsReview))
    const changes = days.flatMap(b => b.plans.map(p => selectedChanges(b, p, choices)))
    const blocked = changes.filter(c => c.write && c.status && c.lesson.status === 'cancelled').length
    const noNumber = plans.filter(p => !p.entry.row.number.trim()).length
    const writing = changes.filter(c => c.write).length
    const absences = changes.reduce((n,c) => n + c.marks.length, 0)
    const subjects = [...new Set(plans.map(p => p.entry.destination))]
    return <section key={group} className="rounded-2xl border border-white/10 bg-slate-900 p-4">
      <h2 className="font-bold text-white">{plans[0].entry.row.group} · {plans.length} {plans.length === 1 ? 'registo' : 'registos'}</h2>
      <p className="mt-1 text-slate-300">{subjects.join(' · ')}</p>
      <p className="mt-2 text-slate-300">{noNumber} sem número · {blocked} a bloquear · {plans.filter(p => p.unchanged).length} sem alterações</p>
      <p className="mt-2 font-semibold text-cyan-200">A gravar · {writing} {writing === 1 ? 'aula' : 'aulas'} · {absences} {absences === 1 ? 'falta' : 'faltas'}</p>
      {pending.length > 0 && <details className="mt-3">
        <summary className="cursor-pointer font-semibold text-cyan-200">Rever {pending.length} {pending.length === 1 ? 'dia' : 'dias'}</summary>
        {pending.map(block => <fieldset key={block.key} className="mt-3 min-w-0 space-y-3 rounded-xl border border-amber-300/30 p-3">
          <legend className="px-1 font-bold">{block.plans[0].entry.row.date.split('-').reverse().join('/')}</legend>
          {block.issue ? <>
            <p className="text-cyan-200">{block.issue}</p>
            {block.plans.filter(needsDeliveryReview).map(p =>
              <p key={p.key}>{p.entry.row.start} · {p.entry.row.subject} · {p.entry.row.summary}</p>)}
          </> : <>
            {block.moved && <>
              <p>O horário é diferente. A proposta mantém as avaliações e as faltas ligadas a cada aula.</p>
              {block.plans.filter(p => p.moved).map(p =>
                <p key={p.key}>{p.entry.row.subject} · {p.current?.startTime ?? p.source?.startTime ?? 'Extra'} → {p.entry.row.start}
                  {p.assessments > 0 && ' · ' + p.assessments + (p.assessments === 1 ? ' avaliação' : ' avaliações')}</p>)}
              {check(block.key, 'Usar o horário do GIAE neste bloco')}
              {block.plans.some(p => p.moved && awaitingDelivery(p, choices)) &&
                <p className="text-amber-200">A troca de horário aguarda a confirmação de todas as aulas envolvidas.</p>}
            </>}
            {block.plans.filter(needsReview).map(p => <div key={p.key} className="space-y-2 border-t border-white/10 pt-2">
              <strong>{p.entry.row.start} · {p.entry.row.subject} · {p.entry.row.unit}</strong>
              {p.entry.rosterIssue && <p className="text-cyan-200">Há faltas por associar. Verifique os números de processo e os códigos. As marcações não identificadas ficam de fora.</p>}
              {(p.moved || needsDeliveryReview(p)) && !p.textConflict && <p className="text-slate-300">{p.entry.row.summary}</p>}
              {needsDeliveryReview(p) && <div className="space-y-1">
                <p className={p.entry.lesson.status === 'cancelled' ? 'text-rose-200' : 'text-amber-200'}>
                  {p.entry.row.number ? 'Lição ' + p.entry.row.number : 'Sem número'} · Proposta · {describe(p.entry.lesson)}
                </p>
                {p.unchanged ? <p>Já coincide com o Diário.</p> : p.pristine ? (
                  <label className="block font-semibold">
                    Confirmar realização
                    <select className="mt-1 block w-full rounded-lg border border-slate-600 bg-slate-900 p-2"
                      value={!choices[p.key + '/confirm'] ? '' : choices[p.key + '/invert'] ? 'invert' : 'accept'}
                      onChange={event => decide(p.key, event.target.value)}>
                      <option value="">Deixar de fora</option>
                      <option value={p.entry.lesson.status === 'taught' ? 'accept' : 'invert'}>Lecionada · contar e marcar como submetida</option>
                      <option value={p.entry.lesson.status === 'cancelled' ? 'accept' : 'invert'}>Não realizada · bloquear sem contar</option>
                    </select>
                  </label>
                ) : check(p.key + '/confirm', 'Incluir esta aula e aplicar apenas as alterações selecionadas')}
              </div>}
              <fieldset disabled={awaitingDelivery(p, choices) || (p.moved && !choices[block.key])} className="min-w-0 space-y-1 disabled:opacity-60">
                {p.textConflict && p.current && <>
                  <p><b>Diário</b> · {p.current.summary || 'Sem sumário'}</p>
                  <p><b>GIAE</b> · {p.entry.row.summary}</p>
                  {check(p.key + '/text', 'Substituir o sumário pelo do GIAE')}
                </>}
                {p.statusConflict && p.current && <>
                  <p><b>Diário</b> · {describe(p.current)}</p>
                  <p><b>GIAE</b> · {describe(p.entry.lesson)}</p>
                  {check(p.key + '/status', 'Usar o estado e a contagem propostos')}
                </>}
                {p.marks.filter(m => m.current).map(m => {
                  const student = snapshot.students.find(s => s.id === m.mark.studentId)
                  return <div key={m.key}>{check(m.key, (student?.name ?? 'Aluno') + ' · substituir presença por ' + m.mark.code)}</div>
                })}
              </fieldset>
            </div>)}
          </>}
        </fieldset>)}
      </details>}
    </section>
  })}</>
}
