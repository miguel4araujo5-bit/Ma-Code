import { read, utils } from 'xlsx'
import { normalize, type HistoryBook, type HistoryRow } from './giaeHistory'

const columns = ['disciplina', 'hora', 'atividades desenvolvidas', 'faltas', 'docente']
const time = /\b(?:[01]\d|2[0-3]):[0-5]\d\b/g
const mark = /(\d+)\s*-\s*(\d+)\s*\(([a-z]+)\)/gi
const teacher = /\(([a-z]*\d+)\)/i

// Merged cells can be empty or repeat the same text across several columns.
// Resolve the left edge of each heading afresh on each report page.
export function readGiaeExcel(buffer: ArrayBuffer): Pick<HistoryBook, 'rows' | 'students'> {
  const workbook = read(buffer, { type: 'array', cellHTML: false, cellStyles: false })
  const rows: HistoryRow[] = []
  const students: HistoryBook['students'] = []
  for (const sheet of workbook.SheetNames) {
    const data = utils.sheet_to_json<string[]>(workbook.Sheets[sheet], {
      header: 1, raw: false, defval: '', blankrows: true
    })
    let headings: number[] = []
    let roster: number[] = []
    let group = ''
    let groupColumn = -1
    for (const [index, cells] of data.entries()) {
      if (!headings.length || normalize(cells[headings[0]] || '') === 'disciplina' ||
          cells.some(value => value === 'Atividades Desenvolvidas')) {
        const labels = cells.map(value => normalize(String(value)))
        if (labels.includes('turma')) groupColumn = labels.indexOf('turma')
        else if (groupColumn >= 0 && cells[groupColumn]) {
          group = /^\s*(\d{1,2}\s*\.?\s*[º°o]\s*[a-z\d]+)/i.exec(cells[groupColumn])?.[1] ?? ''
          groupColumn = -1
        }
        const list = ['nºturma','nºprocesso','nome'].map(key =>
          labels.findIndex(label => label.replace(/ /g, '') === key))
        if (list.every(i => i >= 0)) { roster = list; continue }
        if (group && roster.length) {
          const [number, process, name] = roster.map(i => String(cells[i] ?? '').trim())
          if (/^\d+$/.test(number) && /^\d+$/.test(process) && name) students.push({group, number, process, name})
        }
        const positions = columns.map(label => labels.indexOf(label))
        if (positions.every(i => i >= 0)) { headings = positions; continue }
        if (!headings.length) continue
      }
      const [info, hours, summary, absence, author] = headings.map(i => String(cells[i] ?? '').trim())
      const lines = info.split(/\r?\n/).map(line => line.trim()).filter(Boolean)
      const match = /^(\d{2})[-/](\d{2})[-/](\d{4})$/.exec(lines[0] || '')
      if (!match) continue
      const date = [match[3], match[2], match[1]].join('-')
      const day = new Date(date)
      const validDay = Number.isFinite(+day) && day.toISOString().startsWith(date)
      const times = hours.match(time) ?? []
      const numberLine = lines.find(line => /^lição\b/i.test(line))
      const number = numberLine?.match(/\d+(?:\s*[-–]\s*\d+)?\s*$/)?.[0].trim() ?? ''
      const [subject = '', unit = ''] = lines.slice(2).filter(line => !/^(?:lição\b|adicionada$)/i.test(line))
      const codes = author.match(new RegExp(teacher, 'gi'))
      rows.push({
        page: index + 1, sheet, date, group: lines[1] ?? '', subject, unit,
        start: times[0] ?? '', end: times[1] ?? '', summary, number,
        valid: validDay && times.length === 2 && times[0] < times[1] && (!numberLine || Boolean(number)),
        teacherId: codes?.length === 1 ? author.match(teacher)![1].toLowerCase() : '',
        teacher: author.replace(teacher, '').replace(/\s+/g, ' ').trim(),
        attendance: [...absence.matchAll(mark)].map(m => ({ number: m[1], process: m[2], code: m[3].toUpperCase() })),
        unreadAttendance: Boolean(absence.replace(mark, '').replace(/[\s,;]+/g, ''))
      })
    }
  }
  if (!rows.length) throw new Error('Não encontrei o registo de sumários. Escolha um Livro de Ponto do GIAE em Excel.')
  return { rows, students }
}
