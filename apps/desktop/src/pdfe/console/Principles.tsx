import { useEffect, useState, type JSX } from 'react'
import { useTranslation } from 'react-i18next'
import {
  Button,
  Textarea,
  Alert,
  Page,
  PageHeader,
  PageBody,
  Card,
  CardHeader,
  CardTitle,
  CardContent,
  Tabs,
  TabsList,
  TabsTrigger,
} from '../../renderer/src/components/ui'
import { Markdown } from '../../renderer/src/components/primitive'
import { parseGuidelines, type Guidelines } from './guidelines'
import type { PdfeTranslate } from './collaboration'

const ENDPOINT = '/__pdfe/design-principles'
const DRAFT_KEY = 'pdfe-principles-draft'
type Document = { content: string; revision: string }
const clearDraft = (): void => {
  try {
    sessionStorage.removeItem(DRAFT_KEY)
  } catch {
    /* Saving the document does not depend on browser storage. */
  }
}

export function DesignPrinciples({ translate }: { translate: PdfeTranslate }): JSX.Element {
  const { i18n } = useTranslation()
  const language = i18n.language.startsWith('zh') ? 'zh' : 'en'
  const [document, setDocument] = useState<Document>()
  const [guidelines, setGuidelines] = useState<Guidelines>()
  const [category, setCategory] = useState('color')
  const [draft, setDraft] = useState({ do: '', dont: '', language, revision: '' })
  const [editing, setEditing] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [saved, setSaved] = useState(false)
  const current = guidelines?.categories.find((item) => item.id === category)
  const draftLanguage = draft.language as 'zh' | 'en'
  const dirty =
    editing &&
    (draft.do !== current?.do[draftLanguage] || draft.dont !== current?.dont[draftLanguage])
  const load = async (): Promise<void> => {
    setBusy(true)
    try {
      const response = await fetch(ENDPOINT)
      if (!response.ok) throw new Error('read')
      const value = (await response.json()) as Document
      const parsed = parseGuidelines(value.content)
      setDocument(value)
      setGuidelines(parsed)
      setCategory(parsed.categories[0].id)
      setError('')
      try {
        const previous = JSON.parse(sessionStorage.getItem(DRAFT_KEY) ?? 'null')
        if (
          previous &&
          parsed.categories.some((item) => item.id === previous.category) &&
          typeof previous.do === 'string' &&
          typeof previous.dont === 'string' &&
          typeof previous.revision === 'string' &&
          ['zh', 'en'].includes(previous.language)
        ) {
          setDraft(previous)
          setCategory(previous.category)
          setEditing(true)
        }
      } catch {
        /* A damaged local draft must not prevent the saved document from loading. */
      }
    } catch {
      setError(translate('principlesLoadFailed'))
    } finally {
      setBusy(false)
    }
  }
  useEffect(() => {
    void load()
  }, [])
  useEffect(() => {
    if (editing) {
      try {
        sessionStorage.setItem(DRAFT_KEY, JSON.stringify({ ...draft, category }))
      } catch {
        /* The editable draft remains in memory when browser storage is unavailable. */
      }
    }
  }, [draft, category, editing])
  useEffect(() => {
    const guard = (event: BeforeUnloadEvent): void => {
      if (dirty) {
        event.preventDefault()
        event.returnValue = ''
      }
    }
    window.addEventListener('beforeunload', guard)
    return () => window.removeEventListener('beforeunload', guard)
  }, [dirty])
  const save = async (): Promise<void> => {
    if (!document || !guidelines) return
    setBusy(true)
    setSaved(false)
    const next = {
      categories: guidelines.categories.map((item) =>
        item.id === category
          ? {
              ...item,
              do: { ...item.do, [draftLanguage]: draft.do },
              dont: { ...item.dont, [draftLanguage]: draft.dont },
            }
          : item
      ),
    }
    try {
      const response = await fetch(ENDPOINT, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          content: JSON.stringify(next, null, 2) + '\n',
          revision: draft.revision,
        }),
      })
      if (!response.ok) {
        setError(translate(response.status === 409 ? 'principlesConflict' : 'principlesSaveFailed'))
        return
      }
      setDocument(await response.json())
      setGuidelines(next)
      setEditing(false)
      setError('')
      setSaved(true)
      clearDraft()
    } catch {
      setError(translate('principlesSaveFailed'))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Page className="h-screen overflow-y-auto bg-[var(--bg-page)]" data-testid="design-principles">
      <div className="mx-auto grid w-full max-w-[var(--pdfe-principles-width)] gap-[var(--space-6)]">
        <PageHeader
          title={translate('materialsPrinciples')}
          description={translate('principlesDocumentDescription')}
          actions={
            <div className="flex items-center gap-[var(--space-2)]">
              {editing ? (
                <>
                  <Button
                    variant="secondary"
                    disabled={busy}
                    onClick={() => {
                      setEditing(false)
                      setError('')
                      clearDraft()
                    }}
                  >
                    {translate('principlesCancel')}
                  </Button>
                  <Button disabled={busy || !dirty} onClick={() => void save()}>
                    {translate(busy ? 'principlesSaving' : 'principlesSave')}
                  </Button>
                </>
              ) : (
                <Button
                  disabled={!current || busy}
                  onClick={() => {
                    if (current)
                      setDraft({
                        do: current.do[language],
                        dont: current.dont[language],
                        language,
                        revision: document?.revision ?? '',
                      })
                    setEditing(true)
                    setSaved(false)
                  }}
                >
                  {translate('principlesEdit')}
                </Button>
              )}
            </div>
          }
        />
        <PageBody>
          {error && <Alert tone="error" title={error} />}
          {!document && !busy && (
            <Button variant="secondary" onClick={() => void load()}>
              {translate('principlesRetry')}
            </Button>
          )}
          {saved && (
            <p role="status" className="text-[var(--text-secondary)]">
              {translate('principlesSaved')}
            </p>
          )}
          {guidelines && (
            <Tabs
              value={category}
              onValueChange={(value) => {
                setCategory(value)
                setSaved(false)
              }}
            >
              <TabsList
                aria-label={translate('materialsPrinciples')}
                className="!w-fit max-w-full flex-wrap !justify-start"
              >
                {guidelines.categories.map((item) => (
                  <TabsTrigger key={item.id} value={item.id} disabled={editing}>
                    {item.title[language]}
                  </TabsTrigger>
                ))}
              </TabsList>
            </Tabs>
          )}
          {current &&
            (['do', 'dont'] as const).map((kind) => (
              <Card key={kind} className="!bg-[var(--other-overlay-1)] !shadow-none">
                <CardHeader>
                  <CardTitle
                    className={
                      kind === 'do'
                        ? '!text-[var(--success-text-primary)]'
                        : '!text-[var(--error-text-primary)]'
                    }
                  >
                    {translate(kind === 'do' ? 'principlesDo' : 'principlesDont')}
                  </CardTitle>
                </CardHeader>
                <CardContent>
                  {editing ? (
                    <Textarea
                      aria-label={translate(kind === 'do' ? 'principlesDo' : 'principlesDont')}
                      value={draft[kind]}
                      onChange={(event) =>
                        setDraft((value) => ({ ...value, [kind]: event.target.value }))
                      }
                      disabled={busy}
                      className="min-h-[var(--pdfe-principles-editor-height)] w-full"
                    />
                  ) : (
                    <Markdown text={current[kind][language]} />
                  )}
                </CardContent>
              </Card>
            ))}
        </PageBody>
      </div>
    </Page>
  )
}
