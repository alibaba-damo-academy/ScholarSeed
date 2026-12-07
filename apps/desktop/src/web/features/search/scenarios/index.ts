const heading = 'Start of the PDFE search document'
const query = 'PDFE_SEARCH_BODY_MATCH'
const line = 203

export const PROJECT_SEARCH_SCENARIO = {
  pageId: 'page-resource',
  sceneId: 'project-search-shortcuts',
  entry: 'resource',
  feature: 'search-shortcuts',
  states: ['populated', 'filtered', 'empty', 'opened'],
  titleKey: 'projectSearchShortcuts',
  expectedKey: 'projectSearchShortcutsExpected',
  limitationKey: 'projectSearchShortcutsLimitation',
  sample: {
    conversation: {
      keyword: '检索样本',
      user: '请在对话中查找「检索样本」。',
      answer: '这是第二处检索样本。搜索只使用当前 PDFE 实例中的模拟数据。',
    },
    markdown: {
      path: 'resources/long-search.md',
      heading,
      query,
      line,
      text: [
        `# ${heading}`,
        ...Array.from(
          { length: (line - 3) / 2 },
          (_, index) => `Paragraph ${index + 1} before the match.`
        ),
        query,
        ...Array.from({ length: 50 }, (_, index) => `Paragraph ${index + 1} after the match.`),
      ].join('\n\n'),
    },
    control: {
      id: 'preview-search-control',
      name: 'Search scope control',
      directory: 'search-control',
      path: 'resources/outside-scope.md',
      text: query,
    },
  },
} as const
