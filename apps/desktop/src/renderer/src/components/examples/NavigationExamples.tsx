import { useState, type ReactNode } from 'react'
import {
  BookOpen,
  FileText,
  NotebookPen,
  Plus,
  Copy,
  Download,
  Trash2,
  UserRound,
} from 'lucide-react'
import { useTranslation } from 'react-i18next'
import * as UI from '../ui'
import { ExampleCategories, ExampleChoice, ExampleControls, ExampleGrid } from './Example'
import { instanceCode, type SceneReference } from './Scene'
import { ATOMIC_LABELS, DOCUMENT_LABELS, MENU_LABELS, MENU_TITLES } from './atomic-copy'
import { Specimen } from './Specimen'

const TAB_APPEARANCES = ['lightweight', 'standard', 'navigation'] as const
const CONTENTS = ['text', 'icon', 'both'] as const
const TAB_KEYS = ['outline', 'notes', 'references'] as const
const TAB_ICONS = [BookOpen, NotebookPen, FileText]
const RESEARCH_TABS = [
  'library',
  'protocol',
  'rna',
  'spatial',
  'immune',
  'figures',
  'review',
] as const
const MENU_VARIANTS = [
  'basic',
  'submenu',
  'shortcuts',
  'icons',
  'checkboxes',
  'checkboxIcons',
  'radio',
  'radioIcons',
  'destructive',
  'avatar',
  'complex',
] as const
const CONTEXT_VARIANTS = [
  'basic',
  'submenu',
  'shortcuts',
  'groups',
  'icons',
  'checkboxes',
  'radio',
  'destructive',
] as const
type MenuVariant = (typeof MENU_VARIANTS)[number] | 'groups'

export function BreadcrumbSample({ size = 'small' }: { size?: 'small' | 'large' }): ReactNode {
  const { t } = useTranslation('examples')
  return (
    <UI.Breadcrumb size={size} label={t('breadcrumb.path')}>
      <UI.BreadcrumbList>
        <UI.BreadcrumbItem>
          <UI.BreadcrumbLink href="#breadcrumb">{t('atomicRevision.project')}</UI.BreadcrumbLink>
        </UI.BreadcrumbItem>
        <UI.BreadcrumbItem>
          <UI.BreadcrumbSeparator />
          <UI.BreadcrumbLink href="#breadcrumb">{t('atomicRevision.study')}</UI.BreadcrumbLink>
        </UI.BreadcrumbItem>
        <UI.BreadcrumbItem>
          <UI.BreadcrumbSeparator />
          <UI.BreadcrumbPage>{t('atomicRevision.protocol')}</UI.BreadcrumbPage>
        </UI.BreadcrumbItem>
      </UI.BreadcrumbList>
    </UI.Breadcrumb>
  )
}

export function BreadcrumbScenes({ reference }: { reference?: SceneReference }): ReactNode {
  const { t } = useTranslation('examples')
  const [size, setSize] = useState<'small' | 'large'>('small')
  const title = t('menu.breadcrumb')
  const code = instanceCode('BreadcrumbSample', './NavigationExamples', { size })
  return (
    <>
      <ExampleControls onReset={() => setSize('small')}>
        <ExampleChoice
          label={t('buttonPreview.controls.size')}
          value={size}
          options={['small', 'large'].map((value) => ({
            value,
            label: t(
              value === 'small'
                ? 'atomicPreview.dimensions.small'
                : 'atomicPreview.dimensions.large'
            ),
          }))}
          onChange={(value) => setSize(value === 'large' ? 'large' : 'small')}
        />
      </ExampleControls>
      <ExampleGrid
        examples={[
          {
            id: 'breadcrumb',
            title,
            code,
            wide: true,
            reference: reference?.(() => [title], code),
            preview: <BreadcrumbSample size={size} />,
          },
        ]}
      />
    </>
  )
}

export function ContentTabsSample({
  appearance = 'standard',
  content = 'both',
}: {
  appearance?: (typeof TAB_APPEARANCES)[number]
  content?: (typeof CONTENTS)[number]
}): ReactNode {
  const { t } = useTranslation('examples')
  return (
    <UI.Tabs defaultValue="outline" data-testid="content-tabs">
      <UI.TabsList appearance={appearance} aria-label={t('atomicRevision.readingNavigation')}>
        {TAB_KEYS.map((value, index) => {
          const Icon = TAB_ICONS[index]
          const label = t(ATOMIC_LABELS[value])
          return (
            <UI.TabsTrigger
              key={value}
              value={value}
              aria-label={label}
              className="gap-[var(--vds-space-2)] [&_svg]:size-[var(--vds-icon-8)]"
            >
              {content !== 'text' && <Icon aria-hidden />}
              {content !== 'icon' && label}
            </UI.TabsTrigger>
          )
        })}
      </UI.TabsList>
      {TAB_KEYS.map((value) => (
        <UI.TabsContent key={value} value={value}>
          <p className="m-0 text-[var(--vds-text-secondary)]">
            {t(ATOMIC_LABELS[`${value}Content`])}
          </p>
        </UI.TabsContent>
      ))}
    </UI.Tabs>
  )
}

export function ContentTabsScenes({ reference }: { reference?: SceneReference }): ReactNode {
  const { t } = useTranslation('examples')
  const [appearance, setAppearance] = useState<(typeof TAB_APPEARANCES)[number]>('lightweight')
  const [content, setContent] = useState<(typeof CONTENTS)[number]>('both')
  const title = t(ATOMIC_LABELS[appearance])
  const code = instanceCode('ContentTabsSample', './NavigationExamples', { appearance, content })
  return (
    <ExampleCategories
      label={t('contextExamples.categories')}
      value={appearance}
      options={TAB_APPEARANCES.map((value) => ({ value, label: t(ATOMIC_LABELS[value]) }))}
      onChange={(value) =>
        setAppearance(TAB_APPEARANCES.find((item) => item === value) ?? 'lightweight')
      }
    >
      <ExampleControls
        onReset={() => {
          setAppearance('lightweight')
          setContent('both')
        }}
      >
        <ExampleChoice
          label={t('atomicRevision.content')}
          value={content}
          options={CONTENTS.map((value) => ({
            value,
            label: t(ATOMIC_LABELS[value === 'text' ? 'textContent' : value]),
          }))}
          onChange={(value) => setContent(CONTENTS.find((item) => item === value) ?? 'both')}
        />
      </ExampleControls>
      <ExampleGrid
        examples={[
          {
            id: appearance,
            title,
            code,
            wide: true,
            reference: reference?.(() => [title], code),
            preview: (
              <ContentTabsSample
                key={appearance + content}
                appearance={appearance}
                content={content}
              />
            ),
          },
        ]}
      />
    </ExampleCategories>
  )
}

export function NavigationTabsSample({ multiple = false }: { multiple?: boolean }): ReactNode {
  const { t } = useTranslation('examples')
  const [ids, setIds] = useState<string[]>(
    multiple ? [...RESEARCH_TABS] : [...RESEARCH_TABS.slice(0, 2)]
  )
  const [value, setValue] = useState('library')
  const [overflow, setOverflow] = useState(false)
  const tabs = ids.map((id) => ({
    id,
    label: RESEARCH_TABS.includes(id as (typeof RESEARCH_TABS)[number])
      ? t(DOCUMENT_LABELS[id as (typeof RESEARCH_TABS)[number]])
      : t('atomicRevision.newDocument'),
    icon: <FileText />,
    dirty: id === 'protocol',
  }))
  return (
    <div className="min-w-0" data-testid="document-navigation-sample">
      <UI.NavigationTabs
        onOverflowChange={setOverflow}
        value={value}
        onValueChange={setValue}
        tabs={tabs}
        onClose={(id) => {
          const next = ids.filter((item) => item !== id)
          setIds(next)
          if (value === id) setValue(next[0] ?? 'overview')
        }}
        onReorder={setIds}
        overviewIcon={<BookOpen />}
        trailing={
          <div className="flex shrink-0 items-center">
            {overflow && (
              <UI.NavigationTabsMenu tabs={tabs} value={value} onValueChange={setValue} />
            )}
            <UI.IconButton
              variant="ghostIcon"
              size="md"
              label={t('atomicRevision.newDocument')}
              icon={<Plus />}
              onClick={() => {
                const id = 'new-' + Date.now()
                setIds((previous) => [...previous, id])
                setValue(id)
              }}
            />
          </div>
        }
      />
    </div>
  )
}

export function NavigationTabsScenes({ reference }: { reference?: SceneReference }): ReactNode {
  const { t } = useTranslation('examples')
  const [multiple, setMultiple] = useState(false)
  const [revision, setRevision] = useState(0)
  const code = instanceCode('NavigationTabsSample', './NavigationExamples', { multiple })
  const title = t('menu.navigation-tabs')
  return (
    <>
      <ExampleControls
        onReset={() => {
          setMultiple(false)
          setRevision((value) => value + 1)
        }}
      >
        <ExampleChoice
          label={t('atomicRevision.tabCount')}
          value={multiple ? 'multiple' : 'default'}
          options={[
            { value: 'default', label: t('buttonPreview.stateLabels.normal') },
            { value: 'multiple', label: t('atomicRevision.multiple') },
          ]}
          onChange={(value) => setMultiple(value === 'multiple')}
        />
      </ExampleControls>
      <ExampleGrid
        examples={[
          {
            id: 'documents',
            title,
            code,
            fullWidth: true,
            reference: reference?.(() => [title], code),
            preview: <NavigationTabsSample key={String(multiple) + revision} multiple={multiple} />,
          },
        ]}
      />
    </>
  )
}

export function MenuSample({
  kind,
  variant = 'basic',
  initiallyOpen = true,
}: {
  kind: 'dropdown-menu' | 'context-menu'
  variant?: MenuVariant
  initiallyOpen?: boolean
}): ReactNode {
  const { t } = useTranslation('examples')
  const [checked, setChecked] = useState(true)
  const [radio, setRadio] = useState('date')
  const [selected, setSelected] = useState('')
  const context = kind === 'context-menu'
  const Root = context ? UI.ContextMenu : UI.DropdownMenu
  const Trigger = context ? UI.ContextMenuTrigger : UI.DropdownMenuTrigger
  const Content = context ? UI.ContextMenuContent : UI.DropdownMenuContent
  const Item = context ? UI.ContextMenuItem : UI.DropdownMenuItem
  const Group = context ? UI.ContextMenuGroup : UI.DropdownMenuGroup
  const Label = context ? UI.ContextMenuLabel : UI.DropdownMenuLabel
  const Separator = context ? UI.ContextMenuSeparator : UI.DropdownMenuSeparator
  const Shortcut = context ? UI.ContextMenuShortcut : UI.DropdownMenuShortcut
  const Sub = context ? UI.ContextMenuSub : UI.DropdownMenuSub
  const SubTrigger = context ? UI.ContextMenuSubTrigger : UI.DropdownMenuSubTrigger
  const SubContent = context ? UI.ContextMenuSubContent : UI.DropdownMenuSubContent
  const Checkbox = context ? UI.ContextMenuCheckboxItem : UI.DropdownMenuCheckboxItem
  const RadioGroup = context ? UI.ContextMenuRadioGroup : UI.DropdownMenuRadioGroup
  const Radio = context ? UI.ContextMenuRadioItem : UI.DropdownMenuRadioItem
  const icons = variant === 'icons' || variant === 'complex'
  const checkbox = variant === 'checkboxes' || variant === 'checkboxIcons' || variant === 'complex'
  const radios = variant === 'radio' || variant === 'radioIcons' || variant === 'complex'
  const action = (key: 'copy' | 'download' | 'remove') => setSelected(t(ATOMIC_LABELS[key]))
  return (
    <div className="grid gap-[var(--vds-space-4)] p-[var(--vds-space-4)]">
      <Root defaultOpen={!context && initiallyOpen}>
        <Trigger asChild>
          <UI.Button variant="outline" className="w-fit">
            {variant === 'avatar' && <UserRound />}
            {t(context ? 'atomicRevision.rightClick' : 'atomicRevision.openMenu')}
          </UI.Button>
        </Trigger>
        <Content autoFocus={false} side="bottom">
          <Group>
            <Label>{t(MENU_TITLES[variant])}</Label>
            <Item onClick={() => action('copy')}>
              {icons && <Copy />}
              {t('atomicRevision.copy')}
              {variant === 'shortcuts' && <Shortcut>{t('atomicRevision.copyShortcut')}</Shortcut>}
            </Item>
            <Item onClick={() => action('download')}>
              {icons && <Download />}
              {t('atomicRevision.download')}
              {variant === 'shortcuts' && (
                <Shortcut>{t('atomicRevision.downloadShortcut')}</Shortcut>
              )}
            </Item>
          </Group>
          {(variant === 'groups' || variant === 'complex') && (
            <>
              <Separator />
              <Group>
                <Label>{t('atomicRevision.collaboration')}</Label>
                <Item>{t('atomicRevision.share')}</Item>
                <Item disabled>{t('atomicRevision.readOnly')}</Item>
              </Group>
            </>
          )}
          {(variant === 'submenu' || variant === 'complex') && (
            <>
              <Separator />
              <Sub>
                <SubTrigger>{t('atomicRevision.export')}</SubTrigger>
                <SubContent>
                  <Group>
                    <Item>{t('atomicRevision.bibtex')}</Item>
                    <Item>{t('atomicRevision.ris')}</Item>
                    <Item>{t('atomicRevision.markdown')}</Item>
                  </Group>
                </SubContent>
              </Sub>
            </>
          )}
          {checkbox && (
            <>
              <Separator />
              <Group>
                <Label>{t('atomicRevision.view')}</Label>
                <Checkbox checked={checked} onCheckedChange={setChecked}>
                  {variant === 'checkboxIcons' && <BookOpen />}
                  {t('atomicRevision.showAbstract')}
                </Checkbox>
                <Checkbox checked={!checked} onCheckedChange={(value) => setChecked(!value)}>
                  {t('atomicRevision.showKeywords')}
                </Checkbox>
              </Group>
            </>
          )}
          {radios && (
            <>
              <Separator />
              <RadioGroup role="group" aria-label={t('atomicRevision.sort')}>
                <Label>{t('atomicRevision.sort')}</Label>
                <Radio checked={radio === 'date'} onSelect={() => setRadio('date')}>
                  {variant === 'radioIcons' && <NotebookPen />}
                  {t('atomicRevision.byDate')}
                </Radio>
                <Radio checked={radio === 'title'} onSelect={() => setRadio('title')}>
                  {t('atomicRevision.byTitle')}
                </Radio>
              </RadioGroup>
            </>
          )}
          {(variant === 'destructive' || variant === 'complex') && (
            <>
              <Separator />
              <Group>
                <Item destructive onClick={() => action('remove')}>
                  <Trash2 />
                  {t('atomicRevision.remove')}
                </Item>
              </Group>
            </>
          )}
        </Content>
      </Root>
      {selected && <p role="status">{t('atomicRevision.mockAction', { action: selected })}</p>}
    </div>
  )
}

export function MenuScenes({
  kind,
  reference,
}: {
  kind: 'dropdown-menu' | 'context-menu'
  reference?: SceneReference
}): ReactNode {
  const { t } = useTranslation('examples')
  const [variant, setVariant] = useState<MenuVariant>('basic')
  const [revision, setRevision] = useState(0)
  const variants = kind === 'dropdown-menu' ? MENU_VARIANTS : CONTEXT_VARIANTS
  const title = t(MENU_LABELS[variant])
  const code = instanceCode('MenuSample', './NavigationExamples', { kind, variant })
  return (
    <ExampleCategories
      label={t('contextExamples.categories')}
      value={variant}
      options={variants.map((value) => ({
        value,
        label: t(MENU_LABELS[value]),
      }))}
      onChange={(value) => setVariant(variants.find((item) => item === value) ?? 'basic')}
    >
      <ExampleControls
        onReset={() => {
          setVariant('basic')
          setRevision((value) => value + 1)
        }}
      />
      <ExampleGrid
        examples={[
          {
            id: variant,
            title,
            code,
            fullWidth: true,
            reference: reference?.(() => [title], code),
            description: t('atomicRevision.menuHelp'),
            preview: (
              <Specimen key={variant + revision} title={title}>
                <MenuSample kind={kind} variant={variant} />
              </Specimen>
            ),
          },
        ]}
      />
    </ExampleCategories>
  )
}
