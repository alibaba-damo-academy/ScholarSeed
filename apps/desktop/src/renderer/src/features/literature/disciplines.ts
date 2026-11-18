import directory from './disciplines.json' with { type: 'json' }
import type { CuratedPaper } from './recommendations'

const PRIMARY_CODE_LENGTH = 3
export const DISCIPLINE_STANDARD = directory.standard
export const DISCIPLINES = directory.disciplines
export const PRIMARY_DISCIPLINES = DISCIPLINES.filter(
  (item) => item.code.length === PRIMARY_CODE_LENGTH
)

// Product navigation groups; official discipline codes remain unchanged.
export const DISCIPLINE_GROUPS = [
  { id: 'computing', labelKey: 'discovery.subjects.groups.computing', codes: ['520'] },
  { id: 'math', labelKey: 'discovery.subjects.groups.math', codes: ['110', '910'] },
  { id: 'physics', labelKey: 'discovery.subjects.groups.physics', codes: ['130', '140'] },
  { id: 'chemistry', labelKey: 'discovery.subjects.groups.chemistry', codes: ['150', '430'] },
  {
    id: 'life',
    labelKey: 'discovery.subjects.groups.life',
    codes: ['180', '190', '310', '320', '330', '340', '350', '360'],
  },
  {
    id: 'engineering',
    labelKey: 'discovery.subjects.groups.engineering',
    codes: [
      '120',
      '410',
      '413',
      '416',
      '420',
      '440',
      '450',
      '460',
      '470',
      '480',
      '490',
      '510',
      '530',
      '535',
      '540',
      '550',
      '560',
      '570',
      '580',
      '590',
      '620',
    ],
  },
  { id: 'earth', labelKey: 'discovery.subjects.groups.earth', codes: ['160', '170', '610'] },
  {
    id: 'agriculture',
    labelKey: 'discovery.subjects.groups.agriculture',
    codes: ['210', '220', '230', '240'],
  },
  {
    id: 'humanities',
    labelKey: 'discovery.subjects.groups.humanities',
    codes: [
      '710',
      '720',
      '730',
      '740',
      '750',
      '760',
      '770',
      '780',
      '810',
      '820',
      '830',
      '840',
      '850',
      '860',
      '870',
      '880',
      '890',
    ],
  },
  { id: 'economics', labelKey: 'discovery.subjects.groups.economics', codes: ['630', '790'] },
] as const

export function disciplineGroup(code: string) {
  return DISCIPLINE_GROUPS.find(
    (group) => group.id === code || group.codes.some((prefix) => code.startsWith(prefix))
  )
}

export function groupedDisciplines(groupId: string) {
  const group = DISCIPLINE_GROUPS.find((item) => item.id === groupId)
  return DISCIPLINES.filter(
    (item) =>
      item.code.length > PRIMARY_CODE_LENGTH &&
      group?.codes.some((prefix) => item.code.startsWith(prefix))
  )
}

export function secondaryDisciplines(primary: string) {
  return DISCIPLINES.filter(
    (item) => item.code.length > PRIMARY_CODE_LENGTH && item.code.startsWith(primary)
  )
}

export function filterHotPapers(papers: readonly CuratedPaper[], code: string): CuratedPaper[] {
  if (code === 'all') return [...papers]
  const group = DISCIPLINE_GROUPS.find((item) => item.id === code)
  if (group)
    return papers.filter((paper) =>
      paper.disciplines.some((subject) => group.codes.some((prefix) => subject.startsWith(prefix)))
    )
  if (!DISCIPLINES.some((item) => item.code === code)) return []
  return papers.filter((paper) => paper.disciplines.some((subject) => subject.startsWith(code)))
}
