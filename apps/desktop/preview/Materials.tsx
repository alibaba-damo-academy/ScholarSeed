import React, { useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Atom, PanelsTopLeft, MessagesSquare, BookOpen, Palette } from 'lucide-react'
import {
  Button,
  Tag,
  SearchBox,
  Card,
  CardHeader,
  CardTitle,
  CardDescription,
  CardContent,
  Page,
  PageBody,
  Tabs,
  TabsList,
  TabsTrigger,
  cx,
} from '../src/renderer/src/components/ui'
import { ComponentReferenceButton } from './Reference'
import { DesignPrinciples } from './Principles'
import { ColorManagement } from './Palette'
import { useApp } from '../src/renderer/src/store'
import { useThemeEffect } from '../src/renderer/src/theme'
import { descriptionKeys } from '../src/renderer/src/components/examples/descriptions'
import { ConversationDirectory } from '../src/renderer/src/components/examples/Directory'
import { ExampleNavigationContext } from '../src/renderer/src/components/examples/context'
import {
  businessMenuItems,
  businessExamplesUnderConstruction,
  exampleMenuItems,
  primitiveMenuItems,
  atomicExamplesUnderConstruction,
} from '../src/renderer/src/components/examples/catalog'
import {
  componentDirectoryLabel,
  conversationEntries,
} from '../src/renderer/src/components/examples/navigation'
import { openUIEntries, openUITitle } from '../src/renderer/src/components/examples/OpenUI'
import { PREVIEW_INSTANCE_PARAMETER } from '../src/pdfe.ts'
import type { PdfeTranslate } from './collaboration'

const CATEGORIES = [
  {
    id: 'conversation',
    scene: 'components-states',
    title: 'materialsConversation',
    description: 'materialsConversationDescription',
    icon: MessagesSquare,
    items: conversationEntries,
  },
  {
    id: 'atomic',
    scene: 'components-atomic',
    title: 'materialsAtomic',
    description: 'materialsAtomicDescription',
    icon: Atom,
    items: [...exampleMenuItems, ...primitiveMenuItems],
  },
  {
    id: 'business',
    scene: 'components-business',
    title: 'materialsBusiness',
    description: 'materialsBusinessDescription',
    icon: PanelsTopLeft,
    items: businessMenuItems,
  },
] as const
type Category = (typeof CATEGORIES)[number]['id']
const STORAGE_PREFIX = 'pdfe-design-system:'
const ATOMIC_SECTIONS = [
  { title: 'materialsGeneral', ids: ['button', 'icon-button', 'link', 'icon-font'] },
  {
    title: 'materialsNavigation',
    ids: [
      'breadcrumb',
      'navigation-menu',
      'navigation-tabs',
      'tabs',
      'menubar',
      'dropdown-menu',
      'context-menu',
    ],
  },
  {
    title: 'materialsInput',
    ids: [
      'label-form',
      'input',
      'textarea',
      'select',
      'checkbox',
      'radio',
      'switch',
      'slider',
      'input-otp',
      'toggle-group',
      'calendar',
      'command',
    ],
  },
  {
    title: 'materialsDisplay',
    ids: [
      'badge',
      'tag',
      'card',
      'divider',
      'ellipsis-text',
      'table-pagination',
      'chart',
      'carousel',
      'image-preview',
      'accordion',
      'collapsible',
      'scroll-area',
      'resizable',
    ],
  },
  {
    title: 'materialsFeedback',
    ids: [
      'alert',
      'alert-dialog',
      'progress-avatar',
      'avatar',
      'onboarding-dialog',
      'empty-copy',
      'floating-toolbar',
      'dialog',
      'hover-card',
      'popover',
      'tooltip',
      'toast',
      'sheet-drawer',
      'loading',
    ],
  },
] as const

function currentCategory(): (typeof CATEGORIES)[number] {
  return (
    CATEGORIES.find(
      (category) => category.scene === new URLSearchParams(window.location.search).get('scene')
    ) ?? CATEGORIES[0]
  )
}

export function PdfeMaterials({
  translate,
  pending,
  onSelect,
}: {
  translate: PdfeTranslate
  pending: boolean
  onSelect: (scene: string) => void
}): React.JSX.Element {
  const selectedScene = new URLSearchParams(window.location.search).get('scene')
  const categories = [
    {
      id: 'colors',
      scene: 'components-colors',
      title: 'materialsColors',
      description: 'materialsColorsDescription',
      icon: Palette,
    },
    {
      id: 'principles',
      scene: 'components-principles',
      title: 'materialsPrinciples',
      description: 'materialsPrinciplesDescription',
      icon: BookOpen,
    },
    ...CATEGORIES,
  ] as const
  return (
    <nav
      aria-label={translate('componentsEntry')}
      className="grid min-w-0 content-start gap-[var(--space-3)]"
    >
      {categories.map((category) => (
        <Button
          key={category.id}
          data-testid={'preview-materials-' + category.id}
          variant="ghost"
          size="content"
          disabled={pending}
          onClick={() => onSelect(category.scene)}
          aria-current={selectedScene === category.scene ? 'page' : undefined}
          className={cx(
            '!grid w-full min-w-0 !justify-stretch justify-items-start gap-[var(--space-2)] !whitespace-normal !rounded-[var(--radius-4)] !border !border-[var(--border-default)] p-[var(--space-4)] text-left',
            selectedScene === category.scene
              ? '!border-[var(--brand-light-border)] !bg-[var(--brand-light-bg-default)] !text-[var(--brand-text-primary)]'
              : '!bg-[var(--surface-muted)]'
          )}
        >
          <category.icon aria-hidden="true" className="size-[var(--icon-10)]" />
          <span className="text-[length:var(--font-subhead)] font-[var(--fw-medium)]">
            {translate(category.title)}
          </span>
          <span className="text-[length:var(--font-body-lv2)] leading-[var(--lh-body-lv2)] text-[var(--text-secondary)]">
            {translate(category.description)}
          </span>
        </Button>
      ))}
    </nav>
  )
}

function MaterialDirectory({
  category,
  activeId,
  onSelect,
  translate,
  query,
}: {
  category: Category
  activeId: string
  onSelect: (id: string) => void
  translate: PdfeTranslate
  query: string
}): React.JSX.Element {
  const { t } = useTranslation('examples')
  const sections =
    category === 'atomic'
      ? ATOMIC_SECTIONS.map((section) => ({
          title: translate(section.title),
          items: section.ids.flatMap((id) => CATEGORIES[1].items.filter((item) => item.id === id)),
        }))
      : [{ title: translate('materialsBusiness'), items: businessMenuItems }]
  const term = query.trim().toLocaleLowerCase()
  const filtered = sections.map((section) => ({
    ...section,
    items: section.items.filter((item) => t(item.labelKey).toLocaleLowerCase().includes(term)),
  }))
  return (
    <div className="grid min-w-0 gap-[var(--space-4)]">
      {category === 'conversation' ? (
        <ConversationDirectory
          activeId={activeId}
          onSelect={onSelect}
          query={query}
          showOverview={false}
        />
      ) : (
        filtered.map(
          (section) =>
            section.items.length > 0 && (
              <section key={section.title} className="grid min-w-0 gap-[var(--space-1)]">
                <h3 className="px-[var(--space-2)] text-[length:var(--font-caption)] font-[var(--fw-regular)] text-[var(--text-tertiary)]">
                  {section.title}
                </h3>
                {section.items.map((item) => (
                  <Button
                    key={item.id}
                    variant="ghost"
                    size="content"
                    aria-current={item.id === activeId ? 'page' : undefined}
                    onClick={() => onSelect(item.id)}
                    className="w-full min-w-0 justify-start !whitespace-normal text-left !text-[length:var(--font-body-lv1)] font-[var(--fw-regular)] text-[var(--text-secondary)] [overflow-wrap:anywhere] aria-[current=page]:!bg-[var(--other-overlay-2)] aria-[current=page]:!text-[var(--text-primary)]"
                  >
                    <span className="min-w-0 break-words">
                      {componentDirectoryLabel(t(item.labelKey))}
                    </span>
                    {((category === 'atomic' && atomicExamplesUnderConstruction.has(item.id)) ||
                      (category === 'business' &&
                        businessExamplesUnderConstruction.has(item.id))) && (
                      <Tag tone="neutral" size="small" className="ml-auto shrink-0">
                        {t('atomicRevision.construction')}
                      </Tag>
                    )}
                  </Button>
                ))}
              </section>
            )
        )
      )}
      {category !== 'conversation' && !filtered.some((section) => section.items.length) && (
        <p role="status" className="text-[var(--text-secondary)]">
          {translate('discoveryEmpty')}
        </p>
      )}
    </div>
  )
}

function MaterialPage({ children }: { children: React.ReactNode }): React.JSX.Element {
  const { state } = useApp()
  useThemeEffect(state.theme)
  return <>{children}</>
}

export function PdfeMaterialsProvider({
  children,
  translate,
}: {
  children: React.ReactNode
  translate: PdfeTranslate
}): React.JSX.Element {
  const { t } = useTranslation('examples')
  const { t: officialText } = useTranslation('official')
  const definition = currentCategory()
  const category = definition.id
  const [query, setQuery] = useState('')
  useEffect(() => setQuery(''), [category])
  const key =
    STORAGE_PREFIX +
    new URLSearchParams(window.location.search).get(PREVIEW_INSTANCE_PARAMETER) +
    ':' +
    category
  const items =
    category === 'atomic'
      ? ATOMIC_SECTIONS.flatMap((section) =>
          section.ids.flatMap((id) => definition.items.filter((item) => item.id === id))
        )
      : definition.items.filter((item) => item.id !== 'prototype-overview')
  const remembered = () => {
    const stored = sessionStorage.getItem(key)
    return items.some((item) => item.id === stored) ? stored! : items[0].id
  }
  const [initialExample] = useState(() =>
    sessionStorage.getItem(key + ':mode') === 'list' ? remembered() : 'category-overview'
  )
  const value = useMemo(() => {
    const title = (id: string) => {
      const upstream = openUIEntries.find((item) => item.id === id)
      const item = items.find((item) => item.id === id)
      return upstream ? openUITitle(upstream.name, officialText) : item ? t(item.labelKey) : id
    }
    const description = (id: string) =>
      openUIEntries.some((item) => item.id === id)
        ? t('detail.upstreamPurpose', { name: title(id) })
        : id in descriptionKeys
          ? t(descriptionKeys[id as keyof typeof descriptionKeys])
          : t('prototype.unbuiltDescription')
    const reference = (id: string, usage?: () => string[], code?: string) => (
      <ComponentReferenceButton
        reference={{
          sceneId: definition.scene,
          componentId: id,
          title: title(id),
          description: description(id),
          code,
        }}
        usage={usage}
        translate={translate}
      />
    )
    const toolbar = (activeId: string, onSelect: (id: string) => void) => (
      <div
        className="flex min-w-0 flex-wrap items-center justify-between gap-[var(--space-3)]"
        data-testid="component-view-toolbar"
      >
        <Tabs
          value={activeId === 'category-overview' ? 'overview' : 'list'}
          onValueChange={(mode) =>
            onSelect(mode === 'overview' ? 'category-overview' : remembered())
          }
        >
          <TabsList aria-label={translate('materialsViewMode')}>
            <TabsTrigger value="overview">{translate('materialsOverviewMode')}</TabsTrigger>
            <TabsTrigger value="list">{translate('materialsListMode')}</TabsTrigger>
          </TabsList>
        </Tabs>
        <span className="text-[var(--text-secondary)]">
          {translate('materialsTotal', { count: items.length })}
        </span>
      </div>
    )
    return {
      category,
      title: translate(definition.title),
      heading: translate('componentsEntry'),
      initialExample,
      onSelect: (id: string) => {
        if (id !== 'category-overview') sessionStorage.setItem(key, id)
        sessionStorage.setItem(key + ':mode', id === 'category-overview' ? 'overview' : 'list')
      },
      overviewLabel: translate('materialsBack'),
      usageLabel: translate('materialsUsage'),
      description,
      renderToolbar: toolbar,
      renderReference: reference,
      writeCode: window.pdfe?.copyComponent,
      renderOverview: (onSelect: (id: string) => void, sample: (id: string) => React.ReactNode) => (
        <Page
          className="h-screen !gap-[var(--space-5)] overflow-hidden bg-[var(--bg-page)]"
          data-testid="component-category-overview"
        >
          {toolbar('category-overview', onSelect)}
          <PageBody
            scroll="content"
            className="auto-rows-max grid-cols-3 content-start max-[1000px]:grid-cols-2 max-[700px]:grid-cols-1"
          >
            {items.map((item) => (
              <Card
                key={item.id}
                className="group/component min-w-0 overflow-hidden !p-0 !gap-0 !shadow-none !bg-[var(--surface-muted)]"
              >
                <CardContent className="relative flex h-[var(--component-preview-height)] items-center justify-center overflow-hidden border-b border-[var(--border-default)] bg-[var(--bg-page)] !p-[var(--space-5)]">
                  <div
                    inert
                    className="pointer-events-none max-h-full w-full overflow-hidden"
                    aria-hidden
                  >
                    {sample(item.id)}
                  </div>
                  <Button
                    variant="ghost"
                    aria-label={t(item.labelKey)}
                    onClick={() => onSelect(item.id)}
                    className="!absolute inset-0 !h-full !w-full"
                  />
                  <div className="absolute bottom-[var(--space-2)] right-[var(--space-2)] z-[var(--z-local-control)] opacity-0 group-hover/component:opacity-[var(--opacity-full)] group-focus-within/component:opacity-[var(--opacity-full)]">
                    {reference(item.id)}
                  </div>
                </CardContent>
                <CardHeader className="!mb-0 !p-[var(--space-4)] bg-[var(--surface-muted)]">
                  <CardTitle>
                    <Button
                      variant="ghost"
                      size="content"
                      onClick={() => onSelect(item.id)}
                      className="w-full justify-start !whitespace-normal text-left"
                      data-testid={'component-open-' + item.id}
                    >
                      {t(item.labelKey)}
                      {category === 'business' &&
                        businessExamplesUnderConstruction.has(item.id) && (
                          <Tag tone="neutral" size="small" className="ml-auto shrink-0">
                            {t('atomicRevision.construction')}
                          </Tag>
                        )}
                    </Button>
                  </CardTitle>
                  <CardDescription>{description(item.id)}</CardDescription>
                </CardHeader>
              </Card>
            ))}
          </PageBody>
        </Page>
      ),
      renderDirectoryHeader: () => (
        <SearchBox
          aria-label={translate('materialsSearch')}
          placeholder={translate('materialsSearch')}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
      ),
      renderDirectory: (activeId: string, onSelect: (id: string) => void) => (
        <MaterialDirectory
          key={category}
          category={category}
          activeId={activeId}
          onSelect={onSelect}
          translate={translate}
          query={query}
        />
      ),
    }
  }, [category, translate, definition, key, t, officialText, initialExample, query])
  if (new URLSearchParams(window.location.search).get('scene') === 'components-principles')
    return (
      <MaterialPage>
        <DesignPrinciples translate={translate} />
      </MaterialPage>
    )
  if (new URLSearchParams(window.location.search).get('scene') === 'components-colors')
    return (
      <MaterialPage>
        <ColorManagement translate={translate} />
      </MaterialPage>
    )
  return (
    <ExampleNavigationContext.Provider value={value}>{children}</ExampleNavigationContext.Provider>
  )
}
