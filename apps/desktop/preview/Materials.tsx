import React, { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Atom, PanelsTopLeft, MessagesSquare, BookOpen } from 'lucide-react'
import { Button, SearchBox, Card, CardHeader, CardTitle, CardDescription, CardContent, Page, PageHeader, PageBody, cx } from '../src/renderer/src/components/ui'
import { DesignPrinciples } from './Principles'
import { descriptionKeys } from '../src/renderer/src/components/examples/descriptions'
import { ConversationDirectory } from '../src/renderer/src/components/examples/Directory'
import { ExampleNavigationContext } from '../src/renderer/src/components/examples/context'
import { businessMenuItems, exampleMenuItems, primitiveMenuItems } from '../src/renderer/src/components/examples/catalog'
import { conversationEntries } from '../src/renderer/src/components/examples/navigation'
import { PREVIEW_INSTANCE_PARAMETER } from '../src/pdfe.ts'
import type { PdfeTranslate } from './collaboration'

const CATEGORIES = [
  { id: 'conversation', scene: 'components-states', title: 'materialsConversation', description: 'materialsConversationDescription', icon: MessagesSquare, items: conversationEntries },
  { id: 'atomic', scene: 'components-atomic', title: 'materialsAtomic', description: 'materialsAtomicDescription', icon: Atom, items: [...exampleMenuItems, ...primitiveMenuItems] },
  { id: 'business', scene: 'components-business', title: 'materialsBusiness', description: 'materialsBusinessDescription', icon: PanelsTopLeft, items: businessMenuItems },
] as const
type Category = (typeof CATEGORIES)[number]['id']
const STORAGE_PREFIX = 'pdfe-design-system:'
const ATOMIC_SECTIONS = [
  { title: 'materialsGeneral', ids: ['button', 'icon-button', 'link', 'icon-font', 'theme', 'token-swatches'] },
  { title: 'materialsNavigation', ids: ['aspect-breadcrumb', 'navigation-menu', 'navigation-tabs', 'tabs', 'menubar', 'dropdown-menu', 'context-menu'] },
  { title: 'materialsInput', ids: ['label-form', 'input', 'textarea', 'select', 'checkbox', 'radio', 'switch', 'slider', 'input-otp', 'toggle-group', 'calendar', 'command'] },
  { title: 'materialsDisplay', ids: ['badge', 'tag', 'card', 'page', 'divider', 'ellipsis-text', 'table-pagination', 'chart', 'carousel', 'image-preview', 'attachments', 'markdown', 'accordion', 'collapsible', 'scroll-area', 'resizable'] },
  { title: 'materialsFeedback', ids: ['alert', 'alert-dialog', 'progress-avatar', 'empty-copy', 'floating-toolbar', 'loading-overlay', 'dialog', 'hover-card', 'popover', 'tooltip', 'toast', 'sheet-drawer', 'loading', 'transition-progress'] },
] as const

function currentCategory(): (typeof CATEGORIES)[number] {
  return CATEGORIES.find(category => category.scene === new URLSearchParams(window.location.search).get('scene')) ?? CATEGORIES[0]
}

export function PdfeMaterials({ translate, pending, onSelect }: { translate: PdfeTranslate; pending: boolean; onSelect: (scene: string) => void }): React.JSX.Element {
  const selected = currentCategory().id
  return <nav aria-label={translate('componentsEntry')} className="grid min-w-0 content-start gap-[var(--vds-space-3)]">
    <Button variant="ghost" size="content" disabled={pending} onClick={() => onSelect('components-principles')} data-testid="preview-materials-principles" className="!grid w-full justify-items-start gap-[var(--vds-space-3)] !whitespace-normal rounded-[var(--vds-radius-4)] border border-dashed border-[var(--vds-border-default)] p-[var(--vds-space-5)] text-left">
      <BookOpen aria-hidden className="size-[var(--vds-icon-10)]" /><span className="text-[length:var(--vds-font-subhead)] font-[var(--vds-fw-medium)]">{translate('materialsPrinciples')}</span><span className="text-[var(--vds-text-secondary)]">{translate('materialsPrinciplesDescription')}</span>
    </Button>
    {CATEGORIES.map(category => <section
      key={category.id} data-testid={'preview-materials-' + category.id}
      className={cx('!grid w-full min-w-0 justify-items-start gap-[var(--vds-space-3)] !whitespace-normal !rounded-[var(--vds-radius-4)] !border !border-dashed !border-[var(--vds-border-default)] p-[var(--vds-space-5)] text-left', selected === category.id ? '!border-[var(--vds-brand-light-border)] !bg-[var(--vds-brand-light-bg-default)] !text-[var(--vds-brand-text-primary)]' : '!bg-[var(--vds-surface-muted)]')}
    >
      <div className="flex w-full flex-wrap items-center justify-between gap-[var(--vds-space-2)]"><category.icon aria-hidden="true" className="size-[var(--vds-icon-10)]" /><Button disabled={pending} size="sm" variant="secondary" onClick={() => onSelect(category.scene)}>{translate('materialsOverview')}</Button></div>
      <span className="flex w-full min-w-0 flex-wrap items-center justify-between gap-[var(--vds-space-2)]">
        <span className="text-[length:var(--vds-font-subhead)] font-[var(--vds-fw-medium)]">{translate(category.title)}</span>
        <span className="text-[length:var(--vds-font-caption)] text-[var(--vds-text-secondary)]">{category.items.length} {translate('materialsCount')}</span>
      </span>
      <span className="text-[length:var(--vds-font-body-lv2)] leading-[var(--vds-lh-body-lv2)] text-[var(--vds-text-secondary)]">{translate(category.description)}</span>
    </section>)}
  </nav>
}

function MaterialDirectory({ category, activeId, onSelect, translate }: { category: Category; activeId: string; onSelect: (id: string) => void; translate: PdfeTranslate }): React.JSX.Element {
  const { t } = useTranslation('examples')
  const [query, setQuery] = useState('')
  const sections = category === 'atomic'
    ? ATOMIC_SECTIONS.map(section => ({ title: translate(section.title), items: section.ids.flatMap(id => CATEGORIES[1].items.filter(item => item.id === id)) }))
    : [{ title: translate('materialsBusiness'), items: businessMenuItems }]
  const term = query.trim().toLocaleLowerCase()
  const filtered = sections.map(section => ({ ...section, items: section.items.filter(item => t(item.labelKey).toLocaleLowerCase().includes(term)) }))
  return <div className="grid min-w-0 gap-[var(--vds-space-4)]">
    <Button variant="ghost" onClick={() => onSelect('category-overview')}>{translate('materialsBack')}</Button>
    <SearchBox aria-label={translate('materialsSearch')} placeholder={translate('materialsSearch')} value={query} onChange={event => setQuery(event.target.value)} />
    {category === 'conversation' ? <ConversationDirectory activeId={activeId} onSelect={onSelect} query={query} showOverview={false} /> : filtered.map(section => section.items.length > 0 && <section key={section.title} className="grid min-w-0 gap-[var(--vds-space-1)]">
      <h3 className="px-[var(--vds-space-2)] text-[length:var(--vds-font-caption)] text-[var(--vds-text-tertiary)]">{section.title}</h3>
      {section.items.map(item => <Button key={item.id} variant="ghost" size="content" aria-current={item.id === activeId ? 'page' : undefined} onClick={() => onSelect(item.id)} className="w-full min-w-0 justify-start !whitespace-normal text-left [overflow-wrap:anywhere] aria-[current=page]:!bg-[var(--vds-other-overlay-2)] aria-[current=page]:!text-[var(--vds-text-primary)]"><span className="min-w-0 break-words">{t(item.labelKey)}</span></Button>)}
    </section>)}
    {category !== 'conversation' && !filtered.some(section => section.items.length) && <p role="status" className="text-[var(--vds-text-secondary)]">{translate('discoveryEmpty')}</p>}
  </div>
}

export function PdfeMaterialsProvider({ children, translate }: { children: React.ReactNode; translate: PdfeTranslate }): React.JSX.Element {
  const { t } = useTranslation('examples')
  const definition = currentCategory()
  const category = definition.id
  const key = STORAGE_PREFIX + new URLSearchParams(window.location.search).get(PREVIEW_INSTANCE_PARAMETER) + ':' + category
  const value = useMemo(() => ({
    category,
    title: translate(definition.title),
    heading: translate('componentsEntry'),
    initialExample: 'category-overview',
    onSelect: (id: string) => sessionStorage.setItem(key, id),
    overviewLabel: translate('materialsBack'),
    usageLabel: translate('materialsUsage'),
    description: (id: string) => id in descriptionKeys ? t(descriptionKeys[id as keyof typeof descriptionKeys]) : t('prototype.unbuiltDescription'),
    renderOverview: (onSelect: (id: string) => void, sample: (id: string) => React.ReactNode) => <Page className="h-screen overflow-y-auto bg-[var(--vds-bg-page)]" data-testid="component-category-overview">
      <div className="mx-auto grid w-full max-w-7xl gap-[var(--vds-space-6)]">
        <div className="grid min-h-64 grid-cols-2 items-center gap-[var(--vds-space-6)] max-[760px]:grid-cols-1">
          <PageHeader title={translate(definition.title)} description={translate(definition.description)} />
          <div aria-label={translate('materialsIllustration')} className="min-h-56 rounded-[var(--vds-radius-4)] bg-[var(--vds-surface-muted)]" />
        </div>
        <PageBody className="grid-cols-3 max-[1100px]:grid-cols-2 max-[700px]:grid-cols-1">
          {definition.items.filter(item => item.id !== 'prototype-overview').map(item => <Card key={item.id} className="min-w-0 overflow-hidden !p-0 !shadow-none">
            <CardContent className="relative flex h-48 items-center justify-center overflow-hidden border-b border-[var(--vds-border-default)] bg-[var(--vds-bg-page)] !p-[var(--vds-space-5)]">
              <div inert className="pointer-events-none max-h-full w-full overflow-hidden" aria-hidden>{sample(item.id)}</div>
              <Button variant="ghost" aria-label={t(item.labelKey)} onClick={() => onSelect(item.id)} className="!absolute inset-0 !h-full !w-full" />
            </CardContent>
            <CardHeader className="!p-[var(--vds-space-5)]"><CardTitle><Button variant="ghost" size="content" onClick={() => onSelect(item.id)} className="w-full justify-start !whitespace-normal text-left" data-testid={'component-open-' + item.id}>{t(item.labelKey)}</Button></CardTitle><CardDescription>{item.id in descriptionKeys ? t(descriptionKeys[item.id as keyof typeof descriptionKeys]) : t('prototype.unbuiltDescription')}</CardDescription></CardHeader>
          </Card>)}
        </PageBody>
      </div>
    </Page>,
    renderDirectory: (activeId: string, onSelect: (id: string) => void) => <MaterialDirectory key={category} category={category} activeId={activeId} onSelect={onSelect} translate={translate} />,
  }), [category, translate, definition, key, t])
  if (new URLSearchParams(window.location.search).get('scene') === 'components-principles') return <DesignPrinciples translate={translate} />
  return <ExampleNavigationContext.Provider value={value}>{children}</ExampleNavigationContext.Provider>
}
