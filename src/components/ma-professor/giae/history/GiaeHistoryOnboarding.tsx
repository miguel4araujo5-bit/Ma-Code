import { useRef, useState, type ChangeEvent, type DragEvent } from 'react'
import { maProfessorRepository, type SetupSnapshot } from '../../repository'
import { todayISO } from '../../lessons/ufcdProgress'
import { prepareGiaeHistory, type HistoryBook } from './giaeHistory'
import { deferGiaeHistory, reviewGiaeHistory, saveGiaeHistory } from './giaeHistoryRepository'
import { awaitingDelivery, selectedChanges, type HistoryChoices } from './reconcileHistory'
import { maProfessorHistory } from '../../history/sessionHistory'
import { useMAProfessorAccess } from '../../access/AccessGate'
import { readMAProfessorAccessSession } from '../../access/accessStorage'
import HistoryReview from './HistoryReview'

type Props = { academicYearId: string; onDone: (notice?: string) => void | Promise<void> }
type Loaded = { books: HistoryBook[]; duplicates: string[]; errors: string[]; snapshot: SetupSnapshot }
type Review = ReturnType<typeof prepareGiaeHistory> & Awaited<ReturnType<typeof reviewGiaeHistory>> & { input: ReturnType<typeof prepareGiaeHistory>['entries'] }

export default function GiaeHistoryOnboarding({ academicYearId, onDone }: Props) {
  const { session } = useMAProfessorAccess()
  const input = useRef<HTMLInputElement>(null)
  const busy = useRef(false)
  const [working, setWorking] = useState('')
  const [loaded, setLoaded] = useState<Loaded | null>(null)
  const [review, setReview] = useState<Review | null>(null)
  const [name, setName] = useState('')
  const [duplicatesConfirmed, setDuplicatesConfirmed] = useState(false)
  const [error, setError] = useState('')
  const [choices, setChoices] = useState<HistoryChoices>({})

  async function run(message: string, operation: () => Promise<void>) {
    if (busy.current) return
    busy.current = true
    setWorking(message)
    setError('')
    try {
      await operation()
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Ocorreu um erro durante a importação.')
    } finally {
      setWorking('')
      busy.current = false
    }
  }

  async function buildReview(data: Loaded, teacherName: string) {
    const prepared = prepareGiaeHistory(data.books, teacherName, data.snapshot, todayISO())
    const comparison = await reviewGiaeHistory(academicYearId, prepared.entries)
    if (!prepared.teacher && loaded === data) {
      setError('Não foi possível distinguir o docente. Verifique o nome completo tal como aparece no livro de ponto.')
    }
    setChoices({})
    setReview({ ...prepared, ...comparison, input: prepared.entries })
  }

  async function load(files: File[]) {
    if (files.length === 0) return
    await run('A ler os livros de ponto…', async () => {
      setLoaded(null)
      setReview(null)
      setDuplicatesConfirmed(false)
      const [{ readGiaeHistory }, snapshot, profile] = await Promise.all([
        import('./readGiaeHistory'), maProfessorRepository.getSetupSnapshot(academicYearId), maProfessorRepository.getTeacherProfile()
      ])
      const books: HistoryBook[] = []
      const duplicates: string[] = []
      const errors: string[] = []
      for (const file of files) {
        try {
          const book = await readGiaeHistory(file)
          if (books.some(existing => existing.hash === book.hash)) duplicates.push(file.name)
          else books.push(book)
        } catch (failure) {
          errors.push(file.name + ' — ' + (failure instanceof Error ? failure.message : 'Não foi possível ler o ficheiro.'))
        }
      }
      const data = { books, duplicates, errors, snapshot }
      setLoaded(data)
      const teacherName = profile?.displayName ?? ''
      setName(teacherName)
      if (books.length) await buildReview(data, teacherName)
    })
  }

  function chooseFiles(event: ChangeEvent<HTMLInputElement>) {
    void load(Array.from(event.target.files ?? []))
    event.target.value = ''
  }

  function dropFiles(event: DragEvent<HTMLElement>) {
    event.preventDefault()
    void load(Array.from(event.dataTransfer.files))
  }

  async function save() {
    if (!review) return
    await run('A guardar o histórico…', async () => {
      if (readMAProfessorAccessSession()?.email !== session.email) {
        throw new Error('A conta mudou. Volte a abrir o histórico nesta conta.')
      }
      maProfessorHistory.setScope(session.email + ':' + academicYearId)
      const result = await saveGiaeHistory(academicYearId, review.input, review.version, choices)
      await onDone('Histórico do GIAE guardado · ' + result.saved + (result.saved === 1 ? ' aula · ' : ' aulas · ') +
        result.absences + (result.absences === 1 ? ' falta.' : ' faltas.') + ' Pode desfazer nesta sessão.')
    })
  }

  const total = review?.blocks.reduce((n, block) => n + block.plans.filter(p => selectedChanges(block, p, choices).write).length, 0) ?? 0
  const pendingDelivery = review?.blocks.reduce((n, block) => n + block.plans.filter(p => awaitingDelivery(p, choices)).length, 0) ?? 0
  const canSave = total > 0 && (!loaded?.duplicates.length || duplicatesConfirmed)
  const secondary = 'rounded-xl border border-slate-500 px-4 py-2 text-sm font-semibold text-slate-200 disabled:opacity-50'
  const primary = 'rounded-xl bg-cyan-300 px-5 py-3 text-sm font-bold text-slate-950 disabled:opacity-50'

  return (
    <main className="mx-auto max-w-3xl break-words px-4 py-6 text-white [overflow-wrap:anywhere]">
      <section className="space-y-5 rounded-3xl border border-slate-700 bg-slate-950 p-4 sm:p-6">
        <div className="space-y-2">
          <p className="text-xs font-bold uppercase tracking-wider text-cyan-200">Ensino profissional · GIAE</p>
          <h1 className="text-2xl font-bold">Está a começar a meio do ano?</h1>
          <p className="text-sm leading-6 text-slate-300">
            Recupere os sumários, as faltas e o progresso das unidades até ontem.
            Escolha os livros de ponto das suas turmas. O MA‑Professor identifica as suas aulas neste dispositivo.
          </p>
          <details className="text-sm leading-6 text-slate-300">
            <summary className="cursor-pointer font-semibold text-cyan-200">Como exportar no GIAE?</summary>
            Abra o Livro de Ponto de cada turma e inclua o registo de sumários e as faltas desde o início do ano letivo.
            Exporte em Excel (.xlsx) ou PDF com texto. Pode escolher vários ficheiros de uma vez.
          </details>
        </div>
        <div onDragOver={event => event.preventDefault()} onDrop={dropFiles}
          className="space-y-3 rounded-2xl border border-dashed border-cyan-500/60 p-5 text-center">
          <input ref={input} type="file" accept=".xlsx,.pdf,application/pdf,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" multiple onChange={chooseFiles} className="hidden" />
          <button type="button" disabled={Boolean(working)} onClick={() => input.current?.click()} className={primary}>
            {loaded ? 'Escolher outros ficheiros' : 'Importar histórico'}
          </button>
          <p className="text-sm text-slate-300">Excel ou PDF · Pode arrastar os ficheiros para aqui.</p>
        </div>
        {working && <p role="status" className="text-sm text-cyan-200">{working}</p>}
        {error && <p role="alert" className="text-sm border-l-2 border-rose-500 pl-3 text-white">{error}</p>}
        {loaded?.errors.map((failure, index) => <p key={index} className="text-sm border-l-2 border-rose-500 pl-3 text-white">{failure}</p>)}
        {Boolean(loaded?.duplicates.length) && <div className="space-y-2 rounded-xl border border-amber-500/60 bg-slate-900 p-4 text-sm text-white">
          <p>Ficheiros repetidos. Será usada apenas uma cópia de cada livro.</p>
          <p>{loaded?.duplicates.join(', ')}</p>
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={duplicatesConfirmed} onChange={event => setDuplicatesConfirmed(event.target.checked)} />
            Confirmo que quero incluir apenas uma cópia.
          </label>
        </div>}
        {loaded?.books.length && review && !review.teacher ? (
          <form onSubmit={event => {
            event.preventDefault()
            void run('A identificar o docente…', () => buildReview(loaded, name))
          }} className="space-y-3">
            <p className="text-sm text-slate-200">O MA‑Professor precisa de identificar o autor com segurança. Indique o seu nome tal como consta do GIAE.</p>
            <label className="block text-sm">
              Nome no GIAE
              <input value={name} onChange={event => setName(event.target.value)}
                className="mt-1 block w-full rounded-xl border border-slate-600 bg-slate-900 p-2" />
            </label>
            <button type="submit" disabled={!name.trim() || Boolean(working)} className={secondary}>Verificar o meu nome</button>
          </form>
        ) : null}
        {review?.teacher && <div className="space-y-3 text-sm">
          <p><strong>{review.entries.length} {review.entries.length === 1 ? 'aula identificada' : 'aulas identificadas'}</strong> · {loaded?.books.flatMap(b => b.rows).find(r => r.teacherId === review.teacher && r.teacher)?.teacher} ({review.teacher})</p>
          <button type="button" className="text-cyan-200 underline" disabled={Boolean(working)}
            onClick={() => { setName(''); setReview({ ...review, teacher: null }) }}>Escolher outro docente</button>
          <p className="text-slate-300">Confirme o docente e as turmas. Os conflitos mantêm os dados do Diário até escolher outra opção. As faltas existentes são preservadas.</p>
          {review.blocks.some(block => block.issue || (block.moved && !choices[block.key])) &&
            <p className="border-l-2 border-amber-500 pl-3">Há horários por rever. Os blocos sem confirmação ficam de fora.</p>}
          {pendingDelivery > 0 && <p role="status" className="border-l-2 border-amber-400 pl-3 text-amber-100">
            Por confirmar ({pendingDelivery}) · Reveja as aulas sem número ou com indícios de não realização.
            As que deixar por confirmar ficam de fora, incluindo as respetivas trocas de horário.
          </p>}
          {loaded && <HistoryReview blocks={review.blocks} snapshot={loaded.snapshot} choices={choices}
            toggle={key => setChoices(previous => ({ ...previous, [key]: !previous[key] }))}
            decide={(key, decision) => setChoices(previous => ({ ...previous,
              [key + '/confirm']: decision !== '', [key + '/invert']: decision === 'invert'
            }))} />}
          {review.issues.length > 0 && <details className="rounded-xl bg-slate-900 p-3">
            <summary>{review.issues.length} registos ficaram fora da seleção.</summary>
            <ul className="mt-2 list-disc space-y-1 pl-5">
              {review.issues.map(({ row, file, reason }, index) => <li key={index}>
                {file} · {row.sheet ? row.sheet + ' · linha ' : 'página '}{row.page} · {row.group} {row.subject} {row.unit} · {row.date} {row.start} · {reason}
              </li>)}
            </ul>
          </details>}
          {review.divergent > 0 && <p className="text-slate-200">
            {review.divergent} posições têm registos incompatíveis entre ficheiros e ficaram de fora.
          </p>}
          {!total && <p className="text-slate-300">Sem alterações selecionadas. Pode rever os dias assinalados ou entrar no Diário.</p>}
          {review.entries.some(e => e.rosterIssue) && <p className="text-slate-300">Pode corrigir os dados dos alunos e voltar a importar os mesmos livros nas Definições.</p>}
          <button type="button" className={primary} disabled={!canSave || Boolean(working)} onClick={() => void save()}>
            Guardar histórico e abrir o Diário ({total})
          </button>
        </div>}
        <div className="space-y-2 border-t border-slate-800 pt-4">
          <p className="text-sm text-slate-300">Sem o histórico, as contagens podem estar incompletas. Pode retomar a importação nas Definições.</p>
          <button type="button" className={secondary} disabled={Boolean(working)} onClick={() => void run('A abrir o Diário…', async () => {
            await deferGiaeHistory(academicYearId)
            await onDone()
          })}>
            {loaded ? 'Entrar no Diário sem gravar' : 'Compreendi. Entrar no Diário sem importar'}
          </button>
        </div>
      </section>
    </main>
  )
}
