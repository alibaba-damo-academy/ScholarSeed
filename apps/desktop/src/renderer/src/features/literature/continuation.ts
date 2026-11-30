import type { LiteratureSearchPaper, LiteratureSummary } from '../../contracts/literature'

type Candidate = Pick<LiteratureSummary, 'id' | 'doi' | 'title' | 'year'>

/** Resolve the existing record before admission; never navigate using a search-paper ID. */
export async function resolveReadingRecord(
  paper: LiteratureSearchPaper,
  saved: boolean,
  ports: {
    find: (query: string) => Promise<Candidate[]>
    join: () => Promise<string[]>
  }
): Promise<string> {
  const candidates = await ports.find(paper.doi || paper.title)
  const matches = candidates.filter((item) =>
    paper.doi
      ? item.doi?.trim().toLowerCase() === paper.doi.trim().toLowerCase()
      : item.title.trim() === paper.title.trim() && item.year === paper.year
  )
  if (matches.length === 1) return matches[0].id
  if (matches.length > 1 || saved) throw new Error('reading_record_unresolved')
  const ids = await ports.join()
  if (ids.length !== 1 || !ids[0]) throw new Error('reading_admission_unconfirmed')
  return ids[0]
}
