import React, { useCallback, useState } from 'react'
import { Check, ChevronDown, ChevronRight, Copy } from 'lucide-react'
import {
  Badge,
  Button,
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
  CopyButton,
} from '../../web/components/ui'
import type { PreviewPage, PreviewScenario } from '../catalog.ts'
import type { PdfeIterationManifest } from '../../common/contracts/iterations.ts'
import { formatPdfeSceneReference, type PdfeTarget } from '../../common/contracts/pdfe.ts'
import { PDFE_PAGE_GROUPS, pdfeNavigationGroup } from './hierarchy.ts'
import { pdfeTitle, pdfeNavigationScenarios, type PdfeTranslate } from './collaboration.ts'

const CONTENT_CLASS = '!rounded-none !border-0 !bg-transparent !p-0'
const ICON_CLASS = 'size-[var(--icon-8)] shrink-0'
const CHILDREN_CLASS =
  'ml-[var(--space-3)] grid min-w-0 grid-cols-1 gap-[var(--space-2)] border-l border-[var(--border-default)] pl-[var(--space-3)]'

function toggleExpanded(
  current: ReadonlySet<string>,
  identity: string,
  open: boolean
): Set<string> {
  const next = new Set(current)
  if (open) next.add(identity)
  else next.delete(identity)
  return next
}

interface SceneProps {
  manifest: PdfeIterationManifest | null
  page: PreviewPage
  scenarios: readonly PreviewScenario[]
  activePage: string
  scene: string
  pending: boolean
  translate: PdfeTranslate
  stateLabel: (state: string) => string
  onLaunch: (page: PreviewPage, scene: string) => void
  onCopy?: (target: PdfeTarget) => Promise<void>
  activeButtonRef: React.RefCallback<HTMLButtonElement>
}

function ScenarioButtons({
  page,
  scenarios,
  activePage,
  scene,
  pending,
  translate,
  onLaunch,
  onCopy,
  activeButtonRef,
}: SceneProps): React.JSX.Element {
  return (
    <>
      {scenarios.map((scenario) => {
        const current = page.id === activePage && scenario.id === scene
        const hintId = 'preview-hint-' + page.id + '-' + scenario.id
        const titleId = hintId + '-title'
        const originalTitle = pdfeTitle(scenario, translate)
        const scheduleCard = page.entry === 'conversation' && scenario.id.startsWith('schedules-')
        const title = scheduleCard
          ? translate(
              scenario.id === 'schedules-clarification'
                ? 'navigationScheduleClarification'
                : 'navigationScheduleCard'
            )
          : originalTitle
        const reference = { pageId: page.id, sceneId: scenario.id }
        return (
          <div key={scenario.id} className="group/scene grid min-w-0">
            <Button
              ref={current ? activeButtonRef : undefined}
              aria-label={title}
              aria-describedby={scheduleCard ? hintId : undefined}
              data-testid={'preview-scene-' + page.id + '-' + scenario.id}
              aria-current={current ? 'page' : undefined}
              variant="ghost"
              size="content"
              disabled={pending || !(page.target || page.host)}
              className="col-start-1 row-start-1 w-full items-start self-stretch !whitespace-normal py-[var(--space-2)] pr-[var(--space-10)] text-left aria-[current=page]:!bg-[var(--other-overlay-2)] aria-[current=page]:!text-[var(--text-primary)]"
              title={translate(current ? 'replayScene' : 'openScene')}
              onClick={() => onLaunch(page, scenario.id)}
            >
              <span className="grid min-w-0 flex-1 grid-cols-1 gap-[var(--space-1)]">
                <span className="flex flex-wrap items-center gap-[var(--space-2)]">
                  <span id={titleId}>{title}</span>
                </span>
                {scheduleCard && (
                  <span
                    id={hintId}
                    data-testid={hintId}
                    className="text-[length:var(--font-body-lv3)] leading-[var(--lh-body-lv3)] text-[var(--text-secondary)]"
                  >
                    {originalTitle}
                  </span>
                )}
              </span>
            </Button>
            <div
              data-pdfe-copy-tools
              className="pointer-events-none z-[var(--z-local-control)] col-start-1 row-start-1 my-[var(--space-1)] mr-[var(--space-1)] grid justify-self-end self-start opacity-0 group-hover/scene:pointer-events-auto group-hover/scene:opacity-[var(--pdfe-copy-action-opacity)] group-focus-within/scene:pointer-events-auto group-focus-within/scene:opacity-[var(--pdfe-copy-action-opacity)]"
            >
              {onCopy && (page.target || page.host) && (
                <div>
                  <CopyButton
                    iconOnly
                    icon={<Copy />}
                    copiedIcon={<Check />}
                    variant="ghost"
                    tooltip
                    idleLabel={translate('sceneCopy')}
                    copiedLabel={translate('sceneCopied')}
                    errorLabel={translate('sceneCopyFailed')}
                    aria-describedby={titleId}
                    data-testid={'preview-copy-scene-' + page.id + '-' + scenario.id}
                    disabled={pending}
                    value={formatPdfeSceneReference(reference)}
                    writeText={() => onCopy(reference)}
                  />
                </div>
              )}
            </div>
          </div>
        )
      })}
    </>
  )
}

export function PdfeNavigation(props: {
  manifest: PdfeIterationManifest | null
  pages: readonly PreviewPage[]
  selected: PreviewPage
  activePage: string
  scene: string
  autoExpandKey: string | null
  revealActive?: boolean
  query?: string
  pending: boolean
  translate: PdfeTranslate
  stateLabel: (state: string) => string
  onSelect: (page: PreviewPage) => void
  onLaunch: (page: PreviewPage, scene: string) => void
  onCopy?: (target: PdfeTarget) => Promise<void>
}): React.JSX.Element {
  const { pages, selected, activePage, scene, autoExpandKey, translate } = props
  const activeButtonRef = useCallback(
    (button: HTMLButtonElement | null) => {
      if (button && props.revealActive !== false)
        requestAnimationFrame(() => button.scrollIntoView({ block: 'nearest' }))
    },
    [activePage, scene, props.revealActive]
  )
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(
    () =>
      new Set([
        'group:' + pdfeNavigationGroup(selected).id,
        ...selected.scenarios.map(
          (candidate) =>
            'location:' +
            pdfeNavigationGroup(selected).id +
            ':' +
            location(selected, candidate, navigationKey)
        ),
      ])
  )
  const [filtered, setFiltered] = useState({ key: autoExpandKey, collapsed: new Set<string>() })
  if (filtered.key !== autoExpandKey) setFiltered({ key: autoExpandKey, collapsed: new Set() })
  const open = (key: string) =>
    autoExpandKey === null ? expanded.has(key) : !filtered.collapsed.has(key)
  const toggle = (key: string, value: boolean) => {
    if (autoExpandKey === null) setExpanded((current) => toggleExpanded(current, key, value))
    else
      setFiltered((current) => ({
        ...current,
        collapsed: toggleExpanded(current.collapsed, key, !value),
      }))
  }
  return (
    <nav
      aria-label={translate('navigation')}
      aria-busy={props.pending}
      className="grid min-w-0 grid-cols-1 content-start gap-[var(--space-2)]"
    >
      {PDFE_PAGE_GROUPS.map((group) => {
        const entries = pages.filter((page) => pdfeNavigationGroup(page).id === group.id)
        const locations = new Map<string, { page: PreviewPage; scenario: PreviewScenario }[]>()
        for (const page of entries)
          for (const scenario of pdfeNavigationScenarios(
            page,
            activePage,
            scene,
            props.query ?? '',
            translate
          )) {
            const key = location(page, scenario, navigationKey)
            locations.set(key, [...(locations.get(key) ?? []), { page, scenario }])
          }
        if (!locations.size) return null
        const groupKey = 'group:' + group.id
        return (
          <Collapsible
            key={group.id}
            open={open(groupKey)}
            onOpenChange={(value) => toggle(groupKey, value)}
            className="grid-cols-1 gap-0"
          >
            <CollapsibleTrigger asChild>
              <Button
                data-testid={'preview-group-' + group.id}
                variant="ghost"
                size="content"
                className="w-full justify-start !whitespace-normal"
              >
                {open(groupKey) ? (
                  <ChevronDown className={ICON_CLASS} />
                ) : (
                  <ChevronRight className={ICON_CLASS} />
                )}
                <span className="flex-1 text-left">{translate(group.title)}</span>
                <Badge aria-hidden="true" variant="outline" size="sm">
                  {locations.size}
                </Badge>
              </Button>
            </CollapsibleTrigger>
            <CollapsibleContent className={CONTENT_CLASS}>
              <div className={CHILDREN_CLASS}>
                {[...locations].map(([locationKey, items]) => {
                  const key = 'location:' + group.id + ':' + locationKey
                  const [{ page, scenario }] = items
                  const name = location(page, scenario, translate)
                  const testId = page.navigationCollection
                    ? 'preview-collection-' + group.id + '-' + page.navigationCollection.id
                    : 'preview-location-' + page.id + '-' + scenario.id
                  return (
                    <Collapsible
                      key={key}
                      open={open(key)}
                      onOpenChange={(value) => toggle(key, value)}
                      className="grid-cols-1 gap-0"
                    >
                      <CollapsibleTrigger asChild>
                        <Button
                          data-testid={testId}
                          variant="ghost"
                          size="content"
                          className="w-full justify-start !whitespace-normal"
                        >
                          {open(key) ? (
                            <ChevronDown className={ICON_CLASS} />
                          ) : (
                            <ChevronRight className={ICON_CLASS} />
                          )}
                          <span className="flex-1 text-left">{name}</span>
                          <Badge aria-hidden="true" variant="outline" size="sm">
                            {items.length}
                          </Badge>
                        </Button>
                      </CollapsibleTrigger>
                      <CollapsibleContent className={CONTENT_CLASS}>
                        <div className={CHILDREN_CLASS}>
                          {items.map(({ page, scenario }) => (
                            <ScenarioButtons
                              key={page.id + ':' + scenario.id}
                              {...props}
                              page={page}
                              scenarios={[scenario]}
                              activeButtonRef={activeButtonRef}
                            />
                          ))}
                        </div>
                      </CollapsibleContent>
                    </Collapsible>
                  )
                })}
              </div>
            </CollapsibleContent>
          </Collapsible>
        )
      })}
    </nav>
  )
}

const navigationKey: PdfeTranslate = (key) => key

function location(page: PreviewPage, scenario: PreviewScenario, translate: PdfeTranslate): string {
  if (page.navigationCollection) return translate(page.navigationCollection.titleKey)
  if (page.id === 'page-home') return translate('navigationProjectsTasks')
  if (page.id === 'page-literature') return translate('navigationLibrary')
  if (page.id === 'page-discovery')
    return translate(
      scenario.id.startsWith('paper-search') ? 'navigationPaperSearch' : 'navigationRecommendations'
    )
  if (page.entry === 'conversation') {
    if (scenario.id.startsWith('schedules-')) return translate('navigationSchedules')
    if (scenario.id.includes('context') || scenario.id.includes('references'))
      return translate('navigationContext')
    return translate('navigationMessages')
  }
  return pdfeTitle(page, translate)
}
