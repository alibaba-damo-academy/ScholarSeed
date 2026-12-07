import assert from 'node:assert/strict'
import test from 'node:test'
import {
  DISCIPLINES,
  DISCIPLINE_GROUPS,
  PRIMARY_DISCIPLINES,
  disciplineGroup,
  groupedDisciplines,
  filterHotPapers,
  secondaryDisciplines,
} from '../disciplines.ts'
import { CURATED_PAPERS } from '../recommendations.ts'

test('official two-level codes are unique and every sample references a real secondary discipline', () => {
  assert.equal(PRIMARY_DISCIPLINES.length, 62)
  assert.equal(new Set(DISCIPLINES.map((item) => item.code)).size, DISCIPLINES.length)
  for (const item of DISCIPLINES) {
    assert.match(item.code, /^(\d{3}|\d{5})$/)
    assert.ok(PRIMARY_DISCIPLINES.some((parent) => item.code.startsWith(parent.code)))
  }
  assert.equal(secondaryDisciplines('520').find((item) => item.code === '52020')?.name, '人工智能')
  for (const paper of CURATED_PAPERS) {
    assert.ok(paper.disciplines.length)
    for (const code of paper.disciplines)
      assert.ok(DISCIPLINES.some((item) => item.code === code && code.length === 5))
  }
})

test('popular filters compose across disciplines without an implicit publication window', () => {
  assert.deepEqual(filterHotPapers(CURATED_PAPERS, 'all'), CURATED_PAPERS)
  const paper = { ...CURATED_PAPERS[0], published: '2000-01-01', disciplines: ['52020', '18037'] }
  const other = { ...paper, id: 'other', disciplines: ['52040'] }
  assert.deepEqual(filterHotPapers([paper, other], '520'), [paper, other])
  assert.deepEqual(filterHotPapers([paper, other], '52020'), [paper])
  assert.deepEqual(filterHotPapers([paper, other], '180'), [paper])
  assert.deepEqual(filterHotPapers([paper, other], '110'), [])
  assert.deepEqual(filterHotPapers([paper, other], '52'), [])
})

test('compact navigation groups retain official disciplines and filter across merged fields', () => {
  const codes = DISCIPLINE_GROUPS.flatMap((group) => [...group.codes])
  assert.equal(new Set(codes).size, codes.length)
  assert.deepEqual([...codes].sort(), PRIMARY_DISCIPLINES.map((item) => item.code).sort())
  assert.equal(disciplineGroup('52020')?.id, 'computing')
  assert.equal(disciplineGroup('math')?.id, 'math')
  assert.ok(groupedDisciplines('humanities').some((item) => item.name === '中国古代文学'))
  const papers = [
    { ...CURATED_PAPERS[0], disciplines: ['11014'] },
    { ...CURATED_PAPERS[1], disciplines: ['91010'] },
    { ...CURATED_PAPERS[2], disciplines: ['52020'] },
  ]
  assert.deepEqual(filterHotPapers(papers, 'math'), papers.slice(0, 2))
  assert.deepEqual(filterHotPapers(papers, 'computing'), papers.slice(2))
})
