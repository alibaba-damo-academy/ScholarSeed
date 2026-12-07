import assert from 'node:assert/strict'
import test from 'node:test'
import { resolveReadingRecord } from '../continuation.ts'
import type { LiteratureSearchPaper } from '../../../contracts/literature'

const paper = {
  paper_id: 'search-id',
  title: 'Paper',
  doi: '10.1/example',
  year: 2026,
} as LiteratureSearchPaper

test('continuation reuses exact library identity and returns admission ID for a new paper', async () => {
  let admissions = 0
  const join = async () => {
    admissions++
    return ['new-library-id']
  }
  assert.equal(
    await resolveReadingRecord(paper, false, {
      find: async () => [
        { id: 'existing-library-id', title: 'Renamed', doi: paper.doi, year: 2026 },
      ],
      join,
    }),
    'existing-library-id'
  )
  assert.equal(admissions, 0)
  assert.equal(
    await resolveReadingRecord(paper, false, { find: async () => [], join }),
    'new-library-id'
  )
  assert.equal(admissions, 1)
})

test('failed lookup, stale saved status and ambiguous matches never admit another copy', async () => {
  const join = async () => {
    assert.fail('must not admit')
  }
  await assert.rejects(
    resolveReadingRecord(paper, false, {
      find: async () => {
        throw new Error('offline')
      },
      join,
    })
  )
  await assert.rejects(resolveReadingRecord(paper, true, { find: async () => [], join }))
  await assert.rejects(
    resolveReadingRecord(paper, true, {
      find: async () =>
        ['a', 'b'].map((id) => ({ id, title: paper.title, doi: paper.doi, year: 2026 })),
      join,
    })
  )
})

test('failed admission does not produce a navigation target', async () => {
  await assert.rejects(
    resolveReadingRecord(paper, false, {
      find: async () => [],
      join: async () => {
        throw new Error('offline')
      },
    })
  )
  await assert.rejects(
    resolveReadingRecord(paper, false, { find: async () => [], join: async () => [] })
  )
})
