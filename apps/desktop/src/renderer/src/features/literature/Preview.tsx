import { useTranslation } from 'react-i18next'

import { Tag } from '../../components/ui'
import type { LiteratureVersionPreviewPoint } from './api'

const CATEGORY_LABELS = {
  method: 'versions.summary.categories.method',
  result: 'versions.summary.categories.result',
  conclusion: 'versions.summary.categories.conclusion',
} as const

export function PreviewPointTitle({
  title,
  category,
}: Pick<LiteratureVersionPreviewPoint, 'title' | 'category'>) {
  const { t } = useTranslation('literature')
  return (
    <span className="inline-flex flex-wrap items-center gap-[var(--vds-space-1)] font-[var(--vds-fw-medium)]">
      <span>{title}</span>
      {category && (
        <Tag size="small" tone="success">
          {t(CATEGORY_LABELS[category])}
        </Tag>
      )}
    </span>
  )
}
