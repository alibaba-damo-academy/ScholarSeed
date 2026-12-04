import type { PreviewScenario } from '../../../../../pdfe/scenarios/contracts.ts'
import { PREVIEW_HOME } from './home.ts'
import { homeScenario } from '../../../../../pdfe/scenarios/definition.ts'

export const HOME_SCENARIOS: readonly PreviewScenario[] = [
  {
    ...homeScenario(
      'home-states',
      '常规概览 · 1 个项目 / 1 个任务',
      ['populated', 'opened'],
      ['homeStandardExpected']
    ),
    titleKey: 'homeStandard',
    feature: 'project-browse',
    section: 'areaDaily',
    group: 'homeRegularGroup',
    capabilityKeys: ['tryOpenProject', 'tryOpenTask', 'tryProjectActions'],
    home: { projects: 1, tasks: 1 },
  },
  {
    ...homeScenario(
      'home-browse',
      '项目中心项目与任务浏览',
      ['populated', 'opened'],
      ['homeBrowseExpected'],
      ['homeBrowseLimitation']
    ),
    titleKey: 'homeBrowse',
    section: 'areaDaily',
    aliasOf: 'home-states',
    group: 'homeRegularGroup',
    capabilityKeys: ['tryOpenProject', 'tryOpenTask', 'tryProjectActions'],
    home: { projects: 1, tasks: 1 },
  },
  {
    ...homeScenario(
      'home-empty',
      '首次使用 · 0 个项目 / 0 个任务',
      ['empty'],
      ['homeEmptyExpected']
    ),
    titleKey: 'homeEmpty',
    feature: 'project-browse',
    section: 'areaDaily',
    capabilityKeys: ['tryEmptyLists', 'tryCreate'],
    home: { projects: 0, tasks: 0 },
  },
  {
    ...homeScenario(
      'home-no-tasks',
      '任务为空 · 3 个项目 / 0 个任务',
      ['empty', 'populated'],
      ['homeNoTasksExpected']
    ),
    titleKey: 'homeNoTasks',
    feature: 'project-browse',
    section: 'areaDaily',
    capabilityKeys: ['tryTaskEmpty', 'tryOpenProject', 'tryCreate'],
    home: { projects: 3, tasks: 0 },
  },
  ...[PREVIEW_HOME.projectPage - 1, PREVIEW_HOME.projectPage, PREVIEW_HOME.projectPage + 1].map(
    (count) => ({
      ...homeScenario(
        'home-projects-' + count,
        '项目分页边界 · ' + count + ' 个项目 / 1 个任务',
        ['populated', 'pagination'],
        ['homeProjectBoundaryExpected']
      ),
      titleKey: 'homeProjectBoundary' as const,
      section: 'areaBoundaries' as const,
      group: 'homeProjectBoundaryGroup' as const,
      capabilityKeys: ['tryProjectActions', 'tryPagination', 'tryOpenProject'] as const,
      home: { projects: count, tasks: 1 },
    })
  ),
  ...[PREVIEW_HOME.taskPage - 1, PREVIEW_HOME.taskPage, PREVIEW_HOME.taskPage + 1].map((count) => ({
    ...homeScenario(
      'home-tasks-' + count,
      '任务分页边界 · 3 个项目 / ' + count + ' 个任务',
      ['populated', 'pagination'],
      ['homeTaskBoundaryExpected']
    ),
    titleKey: 'homeTaskBoundary' as const,
    section: 'areaBoundaries' as const,
    group: 'homeTaskBoundaryGroup' as const,
    capabilityKeys: ['tryOpenProject', 'tryOpenTask', 'tryPagination'] as const,
    home: { projects: 3, tasks: count },
  })),
  {
    ...homeScenario(
      'home-many-projects',
      '大量项目 · ' + PREVIEW_HOME.projects + ' 个项目 / 1 个任务',
      ['populated', 'pagination'],
      ['homeManyProjectsExpected']
    ),
    titleKey: 'homeManyProjects',
    section: 'areaBoundaries',
    capabilityKeys: ['tryProjectActions', 'tryPagination', 'tryOpenProject'],
    home: { projects: PREVIEW_HOME.projects, tasks: 1 },
  },
  {
    ...homeScenario(
      'home-many-tasks',
      '大量任务 · 3 个项目 / ' + PREVIEW_HOME.tasks + ' 个任务',
      ['populated', 'pagination'],
      ['homeManyTasksExpected']
    ),
    titleKey: 'homeManyTasks',
    section: 'areaBoundaries',
    capabilityKeys: ['tryOpenProject', 'tryOpenTask', 'tryPagination'],
    home: { projects: 3, tasks: PREVIEW_HOME.tasks },
  },
  {
    ...homeScenario(
      'home-dense',
      '密集数据 · ' + PREVIEW_HOME.projects + ' 个项目 / ' + PREVIEW_HOME.tasks + ' 个任务',
      ['populated', 'pagination'],
      ['homeDenseExpected']
    ),
    titleKey: 'homeDense',
    section: 'areaBoundaries',
    capabilityKeys: ['tryOpenProject', 'tryOpenTask', 'tryPagination'],
    home: { projects: PREVIEW_HOME.projects, tasks: PREVIEW_HOME.tasks },
  },
  {
    ...homeScenario(
      'home-long-content',
      '长名称与长标题 · 3 个项目 / ' + (PREVIEW_HOME.taskPage + 1) + ' 个任务',
      ['populated', 'pagination'],
      ['homeLongContentExpected']
    ),
    titleKey: 'homeLongContent',
    section: 'areaBoundaries',
    capabilityKeys: ['tryLongContent', 'tryPagination', 'tryOpenTask'],
    home: { projects: 3, tasks: PREVIEW_HOME.taskPage + 1, content: 'long' },
  },
  {
    ...homeScenario(
      'home-cross-batch',
      '跨批读取 · 3 个项目 / ' + (PREVIEW_HOME.sessionPage + 1) + ' 个任务',
      ['populated', 'pagination'],
      ['homeCrossBatchExpected']
    ),
    titleKey: 'homeCrossBatch',
    section: 'areaBoundaries',
    capabilityKeys: ['tryCrossBatch', 'tryPagination', 'tryOpenTask'],
    home: { projects: 3, tasks: PREVIEW_HOME.sessionPage + 1 },
  },
  {
    ...homeScenario(
      'home-create',
      '创建项目 · 0 个项目 / 0 个任务',
      ['empty', 'created'],
      ['homeCreateExpected']
    ),
    titleKey: 'homeCreate',
    section: 'areaDaily',
    aliasOf: 'home-empty',
    capabilityKeys: ['tryEmptyLists', 'tryCreate'],
    home: { projects: 0, tasks: 0 },
  },
  {
    ...homeScenario(
      'home-open-project',
      '打开项目与返回 · 3 个项目 / 0 个任务',
      ['opened', 'reentered'],
      ['homeOpenProjectExpected']
    ),
    titleKey: 'homeOpenProject',
    section: 'areaDaily',
    aliasOf: 'home-no-tasks',
    capabilityKeys: ['tryTaskEmpty', 'tryOpenProject', 'tryCreate'],
    home: { projects: 3, tasks: 0 },
  },
  {
    ...homeScenario(
      'home-open-task',
      '打开任务与返回 · 3 个项目 / 3 个任务',
      ['opened', 'reentered'],
      ['homeOpenTaskExpected']
    ),
    titleKey: 'homeOpenTask',
    section: 'areaDaily',
    group: 'homeRegularGroup',
    capabilityKeys: ['tryOpenProject', 'tryOpenTask', 'tryProjectActions'],
    home: { projects: 3, tasks: 3 },
  },
  {
    ...homeScenario(
      'home-project-actions',
      '项目菜单与列表变更 · ' + (PREVIEW_HOME.projectPage + 1) + ' 个项目 / 1 个任务',
      ['renamed', 'pinned', 'archived', 'pagination'],
      ['homeProjectActionsExpected'],
      ['homeActionsLimitation']
    ),
    titleKey: 'homeProjectActions',
    section: 'areaBoundaries',
    aliasOf: 'home-projects-' + (PREVIEW_HOME.projectPage + 1),
    group: 'homeProjectBoundaryGroup' as const,
    capabilityKeys: ['tryProjectActions', 'tryPagination', 'tryOpenProject'],
    home: { projects: PREVIEW_HOME.projectPage + 1, tasks: 1 },
  },
  {
    ...homeScenario(
      'home-task-loading',
      '任务加载中',
      ['loading', 'populated'],
      ['homeTaskLoadingExpected']
    ),
    titleKey: 'homeTaskLoading',
    section: 'areaRecovery',
    capabilityKeys: ['tryTaskLoading'],
    home: { projects: 1, tasks: 1, read: 'delayed' },
  },
  {
    ...homeScenario(
      'home-task-retry',
      '任务读取失败后重试',
      ['error', 'retried', 'populated'],
      ['homeTaskRetryExpected']
    ),
    titleKey: 'homeTaskRetry',
    section: 'areaRecovery',
    capabilityKeys: ['tryTaskRetry'],
    home: { projects: 1, tasks: 1, read: 'failed' },
  },
  {
    ...homeScenario(
      'home-project-read-loading',
      '项目读取中',
      ['project-read-loading', 'project-read-loaded'],
      ['homeProjectReadLoadingExpected']
    ),
    titleKey: 'homeProjectReadLoading',
    section: 'areaRecovery',
    capabilityKeys: ['tryProjectReadLoading'],
    home: { projects: 1, tasks: 1, projectRead: 'delayed' },
  },
  {
    ...homeScenario(
      'home-project-read-failed',
      '项目读取失败与恢复',
      ['project-read-error', 'project-read-retried', 'project-read-recovered'],
      ['homeProjectReadFailedExpected']
    ),
    titleKey: 'homeProjectReadFailed',
    section: 'areaRecovery',
    capabilityKeys: ['tryProjectReadRecovery'],
    home: { projects: 1, tasks: 1, projectRead: 'failed' },
  },
]
