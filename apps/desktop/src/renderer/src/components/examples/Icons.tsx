import { useContext, useState, type ReactNode } from 'react'
import { icons as lucideIcons, Search } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { CopyButton, EmptyState, Pagination, SearchBox, Slider } from '../ui'
import { IconFont } from '../primitive/Iconfont'
import catalog from '../primitive/Iconfont/download/iconfont.json'
import {
  ExampleCategories,
  ExampleChoice,
  ExampleCompositions,
  ExampleControls,
  ExampleGrid,
} from './Example'
import { ExampleNavigationContext } from './context'
import { instanceCode, type SceneReference } from './Scene'

type CopyMode = 'code' | 'type'
type Library = 'iconfont' | 'lucide'
const LUCIDE_ENTRIES = Object.entries(lucideIcons)
const PAGE_SIZE = 80
const ICON_SIZE = { default: 24, min: 12, max: 48, step: 2 } as const
const STROKE_WIDTH = { default: 2, min: 0.5, max: 3, step: 0.25 } as const
const PAIRINGS = [
  {
    icon: 16,
    text: 14,
    iconClass: 'size-[var(--vds-icon-8)]',
    fontIconClass: '!text-[length:var(--vds-icon-8)]',
    textClass: 'text-[length:var(--vds-font-body-lv2)] leading-[var(--vds-lh-body-lv2)]',
  },
  {
    icon: 14,
    text: 12,
    iconClass: 'size-[var(--vds-icon-7)]',
    fontIconClass: '!text-[length:var(--vds-icon-7)]',
    textClass: 'text-[length:var(--vds-font-body-lv1)] leading-[var(--vds-lh-body-lv1)]',
  },
  {
    icon: 12,
    text: 10,
    iconClass: 'size-[var(--vds-icon-6)]',
    fontIconClass: '!text-[length:var(--vds-icon-6)]',
    textClass: 'text-[length:var(--vds-font-caption)] leading-[var(--vds-lh-caption)]',
  },
] as const

export function IconLibraryExamples({ reference }: { reference?: SceneReference }): ReactNode {
  const { t } = useTranslation('examples')
  const navigation = useContext(ExampleNavigationContext)
  const [library, setLibrary] = useState<Library>('iconfont')
  const [query, setQuery] = useState('')
  const [mode, setMode] = useState<CopyMode>('code')
  const [size, setSize] = useState<number>(ICON_SIZE.default)
  const [strokeWidth, setStrokeWidth] = useState<number>(STROKE_WIDTH.default)
  const [page, setPage] = useState(1)
  const term = query.trim().toLocaleLowerCase()
  const fontIcons = catalog.glyphs.filter((glyph) =>
    `${glyph.name} ${glyph.font_class}`.toLocaleLowerCase().includes(term)
  )
  const lucideMatches = LUCIDE_ENTRIES.filter(([name]) =>
    name.toLocaleLowerCase().includes(term.replace(/[\s_-]/g, ''))
  )
  const isLucide = library === 'lucide'
  const total = isLucide ? LUCIDE_ENTRIES.length : catalog.glyphs.length
  const count = isLucide ? lucideMatches.length : fontIcons.length
  const pageCount = Math.ceil(count / PAGE_SIZE)
  const currentPage = Math.min(page, Math.max(1, pageCount))
  const title = t(isLucide ? 'iconCatalog.lucide' : 'iconCatalog.iconfont')
  const code = isLucide
    ? instanceCode('Search', 'lucide-react', { size, strokeWidth })
    : instanceCode('IconFont', '../primitive', { type: catalog.glyphs[0].font_class })
  const entries = isLucide
    ? lucideMatches
        .slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE)
        .map(([name, Icon]) => ({
          name,
          code: instanceCode(name, 'lucide-react', { size, strokeWidth }),
          preview: (
            // Geometry follows the size control; inline dimensions override the shared button's icon size.
            <Icon size={size} strokeWidth={strokeWidth} style={{ width: size, height: size }} />
          ),
        }))
    : fontIcons.map((glyph) => ({
        name: glyph.font_class,
        code: `<IconFont type="${glyph.font_class}" />`,
        preview: (
          <IconFont
            type={glyph.font_class}
            className="inline-flex size-[calc(var(--vds-icon-8)*2)] items-center justify-center !text-[length:calc(var(--vds-icon-8)*2)] leading-none"
          />
        ),
      }))

  return (
    <div className="grid min-w-0 gap-[var(--vds-space-8)]" data-testid="icon-library-examples">
      <ExampleControls
        onReset={() => {
          setQuery('')
          setMode('code')
          setSize(ICON_SIZE.default)
          setStrokeWidth(STROKE_WIDTH.default)
          setPage(1)
        }}
      />
      <ExampleCategories
        label={t('detail.classification')}
        value={library}
        options={[
          { value: 'iconfont', label: t('iconCatalog.iconfont') },
          { value: 'lucide', label: t('iconCatalog.lucide') },
        ]}
        onChange={(value) => {
          if (value !== 'iconfont' && value !== 'lucide') return
          setLibrary(value)
          setQuery('')
          setPage(1)
        }}
      >
        <ExampleGrid
          examples={[
            {
              id: `${library}-catalog`,
              title,
              description: t(
                isLucide ? 'iconCatalog.lucideDescription' : 'iconCatalog.description'
              ),
              wide: true,
              code,
              reference: reference?.(() => [title], code),
              preview: (
                <div className="grid min-w-0 gap-[var(--vds-space-6)]">
                  <div className="flex min-w-0 flex-wrap items-center gap-[var(--vds-space-4)]">
                    <SearchBox
                      value={query}
                      onChange={(event) => {
                        setQuery(event.target.value)
                        setPage(1)
                      }}
                      aria-label={t('iconCatalog.search')}
                      placeholder={t('iconCatalog.search')}
                      containerClassName="min-w-0 flex-1"
                    />
                    <ExampleChoice
                      label={t('iconCatalog.copyMode')}
                      value={mode}
                      onChange={(value) => {
                        if (value === 'code' || value === 'type') setMode(value)
                      }}
                      options={[
                        { value: 'code', label: t('iconCatalog.copyCode') },
                        {
                          value: 'type',
                          label: t(isLucide ? 'iconCatalog.copyName' : 'iconCatalog.copyType'),
                        },
                      ]}
                    />
                    <span
                      role="status"
                      className="text-[length:var(--vds-font-body-lv2)] text-[var(--vds-text-secondary)]"
                    >
                      {term
                        ? t('iconCatalog.filtered', { visible: count, total })
                        : t('iconCatalog.total', { count: total })}
                    </span>
                  </div>
                  {isLucide && (
                    <div
                      className="grid min-w-0 grid-cols-[repeat(auto-fit,minmax(min(100%,calc(var(--vds-space-10)*6)),1fr))] gap-[var(--vds-space-6)]"
                      data-testid="lucide-controls"
                    >
                      <div className="grid gap-[var(--vds-space-3)]">
                        <Slider
                          label={t('iconCatalog.size')}
                          value={size}
                          min={ICON_SIZE.min}
                          max={ICON_SIZE.max}
                          step={ICON_SIZE.step}
                          onValueChange={setSize}
                        />
                        <output className="text-[length:var(--vds-font-body-lv1)] text-[var(--vds-text-secondary)]">
                          {t('iconCatalog.sizeValue', { value: size })}
                        </output>
                      </div>
                      <div className="grid gap-[var(--vds-space-3)]">
                        <Slider
                          label={t('iconCatalog.strokeWidth')}
                          value={strokeWidth}
                          min={STROKE_WIDTH.min}
                          max={STROKE_WIDTH.max}
                          step={STROKE_WIDTH.step}
                          onValueChange={setStrokeWidth}
                        />
                        <output className="text-[length:var(--vds-font-body-lv1)] text-[var(--vds-text-secondary)]">
                          {t('iconCatalog.strokeValue', { value: strokeWidth })}
                        </output>
                      </div>
                    </div>
                  )}
                  {entries.length > 0 ? (
                    <div
                      className="grid min-w-0 grid-cols-[repeat(auto-fill,minmax(min(100%,calc(var(--vds-space-10)*4)),1fr))] gap-[var(--vds-space-3)] [&>.vds-tooltip]:min-w-0 [&>.vds-tooltip]:w-full"
                      data-testid={isLucide ? 'lucide-grid' : 'iconfont-grid'}
                    >
                      {entries.map((entry) => (
                        <CopyButton
                          key={`${library}:${entry.name}`}
                          variant="ghost"
                          size="content"
                          value={mode === 'type' ? entry.name : entry.code}
                          idleLabel={t('iconCatalog.copyIcon', { name: entry.name })}
                          tooltip
                          writeText={navigation?.writeCode}
                          data-icon-type={entry.name}
                          data-icon-library={library}
                          className="!grid !h-[calc(var(--vds-space-10)*3)] w-full min-w-0 !grid-cols-[minmax(0,1fr)] !content-center !justify-items-center !gap-[var(--vds-space-4)] !px-[var(--vds-space-3)] !py-[var(--vds-space-4)]"
                        >
                          <span className="flex size-[calc(var(--vds-icon-8)*3)] items-center justify-center text-[var(--vds-text-primary)]">
                            {entry.preview}
                          </span>
                          <span className="block w-full min-w-0 truncate text-center text-[length:var(--vds-font-body-lv1)] leading-[var(--vds-lh-body-lv1)] text-[var(--vds-text-secondary)]">
                            {entry.name}
                          </span>
                        </CopyButton>
                      ))}
                    </div>
                  ) : (
                    <EmptyState title={t('iconCatalog.empty')} />
                  )}
                  {isLucide && pageCount > 1 && (
                    <Pagination
                      page={currentPage}
                      pageCount={pageCount}
                      onPageChange={setPage}
                      ariaLabel={t('iconCatalog.pages')}
                    />
                  )}
                </div>
              ),
            },
          ]}
        />
      </ExampleCategories>
      <ExampleCompositions
        examples={PAIRINGS.map((pair) => {
          const name = t('iconCatalog.pairTitle', { icon: pair.icon, text: pair.text })
          const label = t('iconCatalog.pairLabel')
          const pairingCode = `import { Search } from 'lucide-react'\nimport { IconFont } from '../primitive'\n\nexport function Example() {\n  return (\n    <div className="grid gap-[var(--vds-space-4)]">\n      <span className="inline-flex items-center gap-[var(--vds-space-1)] ${pair.textClass}">\n        <IconFont type="line-operation-search" className="${pair.fontIconClass}" />${label}\n      </span>\n      <span className="inline-flex items-center gap-[var(--vds-space-1)] ${pair.textClass}">\n        <Search className="${pair.iconClass}" strokeWidth={${strokeWidth}} />${label}\n      </span>\n    </div>\n  )\n}`
          return {
            id: `icon-text-${pair.icon}-${pair.text}`,
            title: name,
            description: t('iconCatalog.pairDescription'),
            code: pairingCode,
            reference: reference?.(() => [name], pairingCode),
            preview: (
              <div
                className="grid gap-[var(--vds-space-5)]"
                data-testid={`icon-text-${pair.icon}-${pair.text}`}
              >
                {(['iconfont', 'lucide'] as const).map((supplier) => (
                  <div key={supplier} className="grid gap-[var(--vds-space-2)]">
                    <span className="text-[length:var(--vds-font-body-lv1)] text-[var(--vds-text-secondary)]">
                      {t(supplier === 'lucide' ? 'iconCatalog.lucide' : 'iconCatalog.iconfont')}
                    </span>
                    <span
                      className={`inline-flex items-center gap-[var(--vds-space-1)] text-[var(--vds-text-primary)] ${pair.textClass}`}
                      data-icon-text-pair={supplier}
                    >
                      {supplier === 'lucide' ? (
                        <Search
                          className={`${pair.iconClass} shrink-0`}
                          strokeWidth={strokeWidth}
                        />
                      ) : (
                        <IconFont
                          type="line-operation-search"
                          className={`inline-flex ${pair.iconClass} ${pair.fontIconClass} shrink-0 items-center justify-center leading-none`}
                        />
                      )}
                      <span>{label}</span>
                    </span>
                  </div>
                ))}
              </div>
            ),
          }
        })}
      />
    </div>
  )
}
