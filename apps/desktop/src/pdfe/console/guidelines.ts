export type GuidelineText = { zh: string; en: string }
export type Guideline = { id: string; title: GuidelineText; do: GuidelineText; dont: GuidelineText }
export type Guidelines = { categories: Guideline[] }
export function parseGuidelines(content: string): Guidelines {
  const value = JSON.parse(content)
  const text = (item: unknown): item is GuidelineText =>
    !!item &&
    typeof item === 'object' &&
    typeof (item as GuidelineText).zh === 'string' &&
    typeof (item as GuidelineText).en === 'string'
  if (
    !Array.isArray(value?.categories) ||
    !value.categories.length ||
    value.categories.some(
      (item: Guideline) =>
        !item ||
        typeof item.id !== 'string' ||
        !/^[a-z-]+$/.test(item.id) ||
        !text(item.title) ||
        !text(item.do) ||
        !text(item.dont)
    ) ||
    new Set(value.categories.map((item: Guideline) => item.id)).size !== value.categories.length
  )
    throw new Error('Invalid design principles document')
  return value as Guidelines
}
