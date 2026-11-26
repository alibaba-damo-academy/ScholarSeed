import { useCallback, useEffect, useState } from 'react'
import type { LiteratureSearchPaper } from '../../contracts/literature'
import { LiteratureApiError, fetchHotPaper, fetchHotPapers } from './api'
import { literatureErrorMessage, type LiteratureErrorMessage } from './error'

/** A hot-feed paper record as returned by the PaperHub proxy (list and detail share it). */
export interface HotPaper {
  id: string
  title: string
  abstract: string
  authors: string[]
  category: string[]
  doi: string
  pubdate: string
  score: number
  url: string
  venue_name: string
  venue_id: string
  venue_score?: number
  one_line_interpretation?: { en: string; zh: string }
}

export interface HotRelatedPaper {
  title: string
  abstract: string
  authors: string[]
  citations: number
  url: string
  venue_name: string
  pubdate: string
}

export interface HotPaperDetail extends HotPaper {
  related_papers: HotRelatedPaper[]
}

export interface HotList {
  list: number
  last_updated: string
  category: string
  category_list: Record<string, number>
  papers: HotPaper[]
}

export type HotLanguage = 'zh' | 'en'
export const HOT_ALL = 'all'
const CATEGORY_SEPARATOR = '|'
const LEVEL_SEPARATOR = '/'
const ARXIV_PREFIX = 'arxiv:'
const PUBDATE_YEAR = /^(\d{4})/

/** The bilingual category halves: index 0 is Chinese, index 1 is English. */
function categoryHalf(raw: string, language: HotLanguage): string {
  const halves = raw.split(CATEGORY_SEPARATOR)
  return (language === 'zh' ? halves[0] : (halves[1] ?? halves[0])).trim()
}

/** Full localized category label ("primary/secondary") for the filter dropdown. */
export function categoryLabel(raw: string, language: HotLanguage): string {
  return categoryHalf(raw, language)
}

/** The secondary (leaf) category name shown on a card; falls back to the whole half. */
export function secondaryCategory(raw: string, language: HotLanguage): string {
  const half = categoryHalf(raw, language)
  const index = half.indexOf(LEVEL_SEPARATOR)
  return (index >= 0 ? half.slice(index + LEVEL_SEPARATOR.length) : half).trim()
}

/** Distinct localized secondary names for a paper, preserving upstream order. */
export function paperCategories(paper: HotPaper, language: HotLanguage): string[] {
  const names = paper.category.map((raw) => secondaryCategory(raw, language)).filter(Boolean)
  return [...new Set(names)]
}

/** The bilingual primary ("primary|Primary") of a raw category, dropping any secondary. */
export function primaryCategory(raw: string): string {
  return raw
    .split(CATEGORY_SEPARATOR)
    .map((half) => half.split(LEVEL_SEPARATOR)[0])
    .join(CATEGORY_SEPARATOR)
}

/** A whole-primary selection (no secondary level); distinct from the global "all" sentinel. */
export function isPrimaryCategory(raw: string): boolean {
  return raw !== HOT_ALL && !raw.includes(LEVEL_SEPARATOR)
}

/** Whether a paper belongs to a primary, directly or through any of its secondaries. */
export function paperInPrimary(paper: HotPaper, primary: string): boolean {
  return paper.category.some((raw) => primaryCategory(raw) === primary)
}

export function hotPaperYear(pubdate: string): number | null {
  const match = PUBDATE_YEAR.exec(pubdate.trim())
  return match ? Number(match[1]) : null
}

export function hotPaperDate(pubdate: string): string {
  return pubdate.trim().slice(0, 10).replaceAll('-', '.')
}

/** Localized one-line interpretation; falls back to the other language, null when absent. */
export function hotPaperInterpretation(paper: HotPaper, language: HotLanguage): string | null {
  const interpretation = paper.one_line_interpretation
  if (!interpretation) return null
  const primary = interpretation[language]?.trim()
  if (primary) return primary
  const fallback = interpretation[language === 'zh' ? 'en' : 'zh']?.trim()
  return fallback || null
}

function arxivId(id: string): string {
  return id.toLowerCase().startsWith(ARXIV_PREFIX) ? id.slice(ARXIV_PREFIX.length) : ''
}

/** Project a hot record onto the library-join metadata shape used by JoinLibraryMenu. */
export function hotSearchPaper(paper: HotPaper): LiteratureSearchPaper {
  return {
    paper_id: paper.id,
    title: paper.title,
    authors: paper.authors,
    year: hotPaperYear(paper.pubdate),
    venue: paper.venue_name,
    abstract: paper.abstract,
    citation_count: null,
    doi: paper.doi,
    arxiv_id: arxivId(paper.id),
    tier: null,
    reason: '',
    subtopics_covered: paper.category,
    access: '',
    source: paper.venue_id || 'paperhub',
    url: paper.url,
  }
}

/** Project a related-paper record onto the library-join shape; identity falls back to title:year. */
export function relatedSearchPaper(paper: HotRelatedPaper): LiteratureSearchPaper {
  return {
    paper_id: paper.url || paper.title,
    title: paper.title,
    authors: paper.authors,
    year: hotPaperYear(paper.pubdate),
    venue: paper.venue_name,
    abstract: paper.abstract,
    citation_count: typeof paper.citations === 'number' ? paper.citations : null,
    doi: '',
    arxiv_id: '',
    tier: null,
    reason: '',
    subtopics_covered: [],
    access: '',
    source: 'paperhub',
    url: paper.url,
  }
}

export interface HotFeedState {
  data: HotList | null
  loading: boolean
  error: LiteratureErrorMessage | null
  reload: () => void
}

/** Fetch the hot list for the selected category; ``all`` omits the cat filter.
 * ``enabled`` gates fetching so the personal feed tab does not pull hot data. */
export function useHotPapers(category: string, enabled = true): HotFeedState {
  const [data, setData] = useState<HotList | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<LiteratureErrorMessage | null>(null)
  const [revision, setRevision] = useState(0)
  const reload = useCallback(() => setRevision((current) => current + 1), [])
  useEffect(() => {
    if (!enabled) return
    const controller = new AbortController()
    let active = true
    setLoading(true)
    setError(null)
    const primary = isPrimaryCategory(category) ? category : null
    fetchHotPapers(category === HOT_ALL || primary ? '' : category, controller.signal)
      .then((list) => {
        if (!active) return
        setData(
          primary
            ? { ...list, papers: list.papers.filter((paper) => paperInPrimary(paper, primary)) }
            : list
        )
      })
      .catch((cause: unknown) => {
        if (!active || controller.signal.aborted) return
        setError(
          literatureErrorMessage(
            cause instanceof LiteratureApiError ? cause.failure.code : undefined,
            cause instanceof Error ? cause.message : undefined,
            'discovery.hot.loadFailed'
          )
        )
      })
      .finally(() => {
        if (active) setLoading(false)
      })
    return () => {
      active = false
      controller.abort()
    }
  }, [category, revision, enabled])
  return { data, loading, error, reload }
}

/** Fetch one detail (adds related_papers); the list record already carries the abstract. */
export function useHotDetail(id: string | null): {
  detail: HotPaperDetail | null
  loading: boolean
  error: LiteratureErrorMessage | null
} {
  const [detail, setDetail] = useState<HotPaperDetail | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<LiteratureErrorMessage | null>(null)
  useEffect(() => {
    if (!id) {
      setDetail(null)
      setError(null)
      setLoading(false)
      return
    }
    const controller = new AbortController()
    let active = true
    setLoading(true)
    setError(null)
    fetchHotPaper(id, controller.signal)
      .then((record) => {
        if (active) setDetail(record)
      })
      .catch((cause: unknown) => {
        if (!active || controller.signal.aborted) return
        setError(
          literatureErrorMessage(
            cause instanceof LiteratureApiError ? cause.failure.code : undefined,
            cause instanceof Error ? cause.message : undefined,
            'discovery.hot.loadFailed'
          )
        )
      })
      .finally(() => {
        if (active) setLoading(false)
      })
    return () => {
      active = false
      controller.abort()
    }
  }, [id])
  return { detail, loading, error }
}
