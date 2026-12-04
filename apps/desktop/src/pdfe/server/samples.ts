import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { CsvModel } from '../../renderer/src/features/workbench/csv/model.ts'
import type { ContentKind } from '../../renderer/src/contracts/workbench.ts'
import { PREVIEW_DOCUMENTS } from '../../renderer/src/features/workbench/scenarios/documents.ts'
import type {
  PreviewDocumentFormat,
  ReviewedPreviewDocument,
} from '../../renderer/src/features/workbench/scenarios/documents.ts'

const BINARY_UNSUPPORTED = 'binary_preview_unsupported'
const CSV_UNSAFE = 'spreadsheet_unsafe_roundtrip'
const DECODER = new TextDecoder('utf-8', { fatal: true })
export const PREVIEW_DOCUMENT_BASE = new URL(
  '../../renderer/src/features/workbench/scenarios/',
  import.meta.url
)

export function verifyReviewedSample(document: ReviewedPreviewDocument, bytes: Uint8Array): void {
  const digest = createHash('sha256').update(bytes).digest('hex')
  if (digest !== document.sha256) throw new Error(`Preview sample hash mismatch: ${document.path}`)
}

export function loadReviewedSamples(): readonly {
  document: ReviewedPreviewDocument
  bytes: Uint8Array
}[] {
  return PREVIEW_DOCUMENTS.map((document) => {
    const bytes = new Uint8Array(readFileSync(new URL(document.source, PREVIEW_DOCUMENT_BASE)))
    verifyReviewedSample(document, bytes)
    return { document, bytes }
  })
}

export function loadReviewedRevisions(): readonly { path: string; bytes: Uint8Array }[] {
  return PREVIEW_DOCUMENTS.flatMap((document) =>
    (document.revisions ?? []).map((revision) => {
      const bytes = new Uint8Array(readFileSync(new URL(revision.source, PREVIEW_DOCUMENT_BASE)))
      verifyReviewedSample({ ...document, ...revision }, bytes)
      return { path: document.path, bytes }
    })
  )
}

export function previewDocumentFormat(
  path: string,
  bytes: Uint8Array
): PreviewDocumentFormat & { contentKind: ContentKind; pending: string[] } {
  let contentKind: ContentKind = 'text'
  if (bytes.includes(0)) contentKind = 'binary'
  else {
    try {
      DECODER.decode(bytes)
    } catch {
      contentKind = 'binary'
    }
  }
  const suffix = path.toLowerCase().split('.').at(-1)
  const registered = PREVIEW_DOCUMENTS.find(
    (document) => document.path.split('.').at(-1) === suffix && document.viewer !== 'unsupported'
  )
  const unsupported: PreviewDocumentFormat = {
    viewer: 'unsupported',
    processor: null,
    mediaType: 'application/octet-stream',
    editable: false,
    selectable: false,
  }
  if (!registered)
    return contentKind === 'text'
      ? {
          viewer: 'code',
          processor: null,
          mediaType: 'text/plain',
          editable: true,
          selectable: true,
          contentKind,
          pending: [],
        }
      : { ...unsupported, contentKind, pending: [BINARY_UNSUPPORTED] }
  if (
    (registered.viewer === 'markdown' || registered.viewer === 'code') &&
    contentKind === 'binary'
  )
    return { ...unsupported, contentKind, pending: [BINARY_UNSUPPORTED] }
  if (registered.processor === 'csv') {
    try {
      new CsvModel(bytes, 'preview-inspection')
    } catch {
      return { ...registered, editable: false, contentKind, pending: [CSV_UNSAFE] }
    }
  }
  return { ...registered, contentKind, pending: [] }
}
