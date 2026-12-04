import type { AccountSettingsPage, MainView } from '../navigation.ts'
import { PREVIEW_PROJECT_ID } from './constants.ts'
import type {
  PreviewAvailability,
  PreviewPage,
  PreviewScenario,
  PreviewTarget,
} from './scenarios/contracts.ts'
import {
  homeScenario,
  location,
  projectConversationLocation,
  sampleDocument,
  scenario,
} from './scenarios/definition.ts'
import {
  browserSurfaceScenarios,
  BROWSER_SCENARIOS,
} from '../renderer/src/features/browser/scenarios/index.ts'
import { HOME_SCENARIOS } from '../renderer/src/features/home/scenarios/index.ts'
import {
  LITERATURE_SCENARIOS,
  PROJECT_LITERATURE_SCENARIOS,
} from '../renderer/src/features/literature/scenarios/index.ts'
import {
  CONVERSATION_SCENARIOS,
  OUTPUTS_SCENARIOS,
} from '../renderer/src/features/assistant/scenarios/index.ts'
import {
  PROJECT_SCENARIOS,
  EXPLORER_SCENARIOS,
} from '../renderer/src/features/project/scenarios/index.ts'
import { FEEDBACK_SCENARIOS } from '../renderer/src/features/feedback-recorder/scenarios/index.ts'
import {
  REVIEW_SCENARIOS,
  FILES_SCENARIOS,
  MATERIAL_LIST_SCENARIOS,
} from '../renderer/src/features/resources/scenarios/index.ts'
import { CLOSE_SCENARIOS } from './scenarios/window.ts'
import { PERMISSION_SCENARIOS } from '../renderer/src/features/settings/scenarios/permissions.ts'
import { ACCOUNT_SCENARIOS } from '../renderer/src/features/settings/scenarios/account.ts'
import {
  PROJECT_LAYOUT_SCENARIOS,
  contentReadScenarios,
  CONTENT_READ_VIEWERS,
} from '../renderer/src/features/workbench/scenarios/index.ts'
import {
  MEMORY_SCENARIOS,
  HOME_MEMORY_REVIEW,
} from '../renderer/src/features/memory/scenarios/index.ts'
import { TRANSLATION_SCENARIOS } from '../renderer/src/features/translation/scenarios/index.ts'
import {
  ARCHIVES_SCENARIOS,
  PROJECT_ARCHIVE_SCENARIOS,
} from '../renderer/src/features/project/scenarios/archive.ts'
import { DEVELOPER_SCENARIOS } from '../renderer/src/features/settings/scenarios/developer.ts'
import { STORAGE_SCENARIOS } from '../renderer/src/features/settings/scenarios/storage.ts'
import { MODELS_SCENARIOS } from '../renderer/src/features/settings/scenarios/models.ts'
import { NOTIFICATIONS_SCENARIOS } from '../renderer/src/features/assistant/scenarios/notifications.ts'
import { ABOUT_SCENARIOS } from '../renderer/src/features/updates/scenarios/index.ts'
import {
  SCHEDULE_SCENARIOS,
  SCHEDULE_CREATED,
  SCHEDULE_CLARIFICATION,
  SCHEDULE_ARCHIVED_RUNS,
} from '../renderer/src/features/schedules/scenarios/index.ts'
import { PAPER_DISCOVERY, PAPER_SEARCH, PAPER_FULLTEXT } from './scenarios/discovery.ts'
import zh from './console/locales/zh.json' with { type: 'json' }
import { dialogPages } from './scenarios/dialogs.ts'
import { PROJECT_SEARCH_SCENARIO } from '../renderer/src/features/search/scenarios/index.ts'

export type { PreviewPage, PreviewScenario } from './scenarios/contracts.ts'

const PENDING = 'pending'
const VIEWER_LIMITATIONS: Readonly<Record<string, readonly string[]>> = {
  office: [
    'DOCX/PPTX/XLSX 使用本地只读预览，不加载 Office WASM 或请求系统字体权限；CSV 保留原生编辑。预览排版近似不证明与原生 Office 一致，仍须核实际可见内容。',
  ],
}
const REQUIREMENT_SOURCE =
  '本次 Goal：用户确认以现有产品的完整 Mock 功能为需求；产品经理、设计师与前端共用真实 UI，逐功能核对完整交互、适用页面状态及组件示例。场景目录不是完整性证明；真实服务、模型与原生能力单列验收边界。'
const HIDDEN_SETTINGS: readonly AccountSettingsPage[] = [
  'account',
  'preferences',
  'permissions',
  'shortcuts',
  'browser',
]
const DEVELOPMENT_PARAMETER = 'dev'
const COMPONENTS_DEVELOPMENT_ENTRY = 'components'
const FIXED_VIEWERS: Readonly<Record<string, MainView>> = {
  projects: 'projects',
  literature: 'literature',
}
const SURFACE_ENTRIES: Readonly<
  Record<string, { readonly target: PreviewTarget; readonly instructions: readonly string[] }>
> = {
  'project-form': {
    target: location('home'),
    instructions: ['打开场景后点击首页“新建项目”，显示真实项目表单。'],
  },
  menus: {
    target: { ...location('resource'), projectId: PREVIEW_PROJECT_ID },
    instructions: [
      '打开场景后点击项目顶栏的项目名称，展开真实项目菜单；其他文件及会话菜单仍需从所属控件触发。',
    ],
  },
  approval: {
    target: projectConversationLocation(),
    instructions: [
      '打开场景后在真实会话输入框提交消息，等待模拟审批，再通过真实审批控件允许或拒绝。',
    ],
  },
  feedback: {
    target: location('home'),
    instructions: [zh['dialogEntry_feedback-form']],
  },
  login: {
    target: location('home'),
    instructions: [
      '打开场景后点击侧栏底部头像，在真实账号菜单中选择登录；当前账号地址未配置，只展示真实无登录入口通知，不模拟授权成功。',
    ],
  },
}
const LIBRARY_ENTRIES: Readonly<Record<string, readonly string[]>> = {
  new_tab: [
    '打开场景后先点击项目侧栏“项目文件”进入工作区，再点击“新标签页”，在原选择页进入项目文件或项目资源管理器；使用远端产品新入口，不恢复旧侧栏布局。',
  ],
  library: ['打开场景后点击项目侧栏的“项目文件”，显示真实资料概览。'],
  'material-list': ['打开场景后点击“项目文件”，在资料概览中选择“资料”。'],
  'project-literature': ['打开场景后点击“项目文件”，在资料概览中选择“文献”。'],
  outputs: ['打开场景后点击“项目文件”，在资料概览中选择“任务产物”。'],
  explorer: [
    '打开场景后点击“项目文件” → “项目资源管理器”；选择文件后，可用工具栏“收起文件树”扩大预览区域，再用“展开文件树”返回目录。',
  ],
}

function viewerEntry(kind: string): PreviewTarget | null {
  if (kind === 'version_diff') return sampleDocument('markdown')
  if (kind === 'review') return { ...location('resource'), projectId: PREVIEW_PROJECT_ID }
  if (kind === 'literature_search') return location('literature')
  return (
    sampleDocument(kind) ??
    (FIXED_VIEWERS[kind]
      ? location(FIXED_VIEWERS[kind])
      : LIBRARY_ENTRIES[kind]
        ? { ...location('resource'), projectId: PREVIEW_PROJECT_ID }
        : null)
  )
}

const PRIMARY_BROWSE_LIMITATIONS = [
  '本切片仅验证入口与正常浏览；原通用场景声明的空态、加载、异常等要求仍保留待接入，不因增加消费关联视为整页全状态完成。',
]
const PRIMARY_BROWSE_SCENARIOS: Partial<Record<MainView, PreviewScenario>> = {
  projects: scenario(
    'projects-browse',
    '项目列表浏览与筛选',
    ['populated', 'filtered', 'no-match', 'opened'],
    ['通过原搜索筛选已有项目、显示无匹配，再点击原项目卡进入工作区。'],
    PRIMARY_BROWSE_LIMITATIONS
  ),
  resource: scenario(
    'resource-browse',
    '项目目录与文档浏览',
    ['populated', 'opened'],
    ['通过项目文件进入目录，点击同项目readme.md，在原工作区查看文档。'],
    PRIMARY_BROWSE_LIMITATIONS
  ),
  literature: scenario(
    'literature-browse',
    '文献库空库存浏览',
    ['empty', 'filtered'],
    ['显示真实空文献库；原搜索输入与清除保持空库存，不执行检索或导入。'],
    [
      ...PRIMARY_BROWSE_LIMITATIONS,
      '非空文献列表、详情与导入尚未在此场景模拟，不把空库浏览当作全功能覆盖。',
    ]
  ),
  skills: scenario(
    'skills-browse',
    '技能中心浏览与详情',
    ['populated', 'filtered', 'no-match', 'details'],
    ['通过真实技能中心搜索、切换我的技能并打开受审技能详情。'],
    [...PRIMARY_BROWSE_LIMITATIONS, '仅既有模拟技能库存和文档，不安装、运行技能或访问用户文件。']
  ),
}
const PRIMARY_INSTRUCTIONS: Partial<Record<MainView, readonly string[]>> = {
  home: [zh.homeEntry],
  projects: ['选择“项目列表浏览与筛选”，在原搜索框过滤并清除，再点击项目卡进入对应工作区。'],
  resource: [
    '选择“项目目录与文档浏览”，通过“项目文件→目录”打开同项目 readme.md，在原工作区查看文档；不额外挂载隐藏模块。',
  ],
  literature: [
    '空库存场景保留原搜索与清除；非空场景展示明确模拟的入库文献，使用原筛选、排序、详情、附件和笔记。目录、计数和变更由同一预览实例保存，重置后还原；不执行真实检索、下载或导入。',
  ],
  skills: ['选择“技能中心浏览与详情”，使用原搜索、我的技能标签和详情按钮；不运行或安装技能。'],
}

const SETTINGS_INSTRUCTIONS: Partial<Record<AccountSettingsPage, readonly string[]>> = {
  developer: [
    '选择明确的模拟场景后使用原开发者设置；所有 preview-only: 展示值不可认证，不复制到系统剪贴板。列表刷新会调用模拟托管准备，轮换会调用模拟刷新，但 ready/issued 均为 false、aligned 为 0，不证明真实签发或会话生效。',
  ],
  archives: [
    '远端归档设置直接展示项目，支持单项或批量恢复、摘登记；任务归档入口已移至所属项目侧栏。任务场景请在资料页面选择“当前项目归档任务”等场景，不恢复旧任务标签。',
  ],
  storage: [
    '打开真实数据存储页，查看虚拟数据位置与容器根；点击原“更改”按钮，从明确标注为模拟的目录选择器选择受审虚拟候选或取消。保存仅记录当前实例配置，不调用原生选择器或搬迁文件。失败后再次选择重试。',
  ],
  files: [
    '在真实资料库文件设置页修改版本数量或大小，失焦或按 Enter 由原界面自动保存；高级配置当前隐藏，本切片不执行历史清理。',
  ],
  models: [
    '通过正常模型设置入口的“模型服务”标签查看连接列表、搜索、详情与已选模型；空场景没有已保存连接，但保留真实界面的 ChatGPT 未添加入口。不点击测试连接、刷新模型、启停、保存或登录。',
  ],
  notifications: [
    '在真实通知页修改声音开关并重载核对；本切片不触发原生系统权限，也不宣称实际声音或桌面提醒已播放。',
  ],
  about: [
    '在真实关于页核对版本、修改自动下载偏好并重载；点击官网、社群和手册外链后，先用右上角关闭按钮关闭真实设置弹窗，再从预览控制台确认阻断诊断，不打开站外页面。',
  ],
}
const PROJECT_SEARCH: PreviewScenario = {
  ...scenario(
    PROJECT_SEARCH_SCENARIO.sceneId,
    zh[PROJECT_SEARCH_SCENARIO.titleKey],
    PROJECT_SEARCH_SCENARIO.states,
    [zh[PROJECT_SEARCH_SCENARIO.expectedKey]]
  ),
  titleKey: PROJECT_SEARCH_SCENARIO.titleKey,
  feature: PROJECT_SEARCH_SCENARIO.feature,
  expectedKeys: [PROJECT_SEARCH_SCENARIO.expectedKey],
  limitationKeys: [PROJECT_SEARCH_SCENARIO.limitationKey],
  target: { ...location(PROJECT_SEARCH_SCENARIO.entry), projectId: PREVIEW_PROJECT_ID },
  simulation: {
    projectSearch: PROJECT_SEARCH_SCENARIO.sample,
    literature: { seed: 'sample', read: 'normal', detail: 'normal', write: 'normal' },
  },
}

const PAGE_DEFINITIONS: readonly [MainView, string, string, string, PreviewAvailability][] = [
  ['home', '项目中心', 'app', 'src/renderer/src/features/home/HomeOverview.tsx', PENDING],
  ['conversation', '会话', 'assistant', 'src/renderer/src/shell/ConversationSurface.tsx', PENDING],
  ['projects', '项目列表', 'project', 'src/renderer/src/features/project/feature.tsx', PENDING],
  ['resource', '资料库', 'resources', 'src/renderer/src/features/resources/feature.tsx', PENDING],
  [
    'literature',
    '文献库',
    'literature',
    'src/renderer/src/features/literature/feature.tsx',
    PENDING,
  ],
  [
    'discovery',
    '论文发现',
    'literature',
    'src/renderer/src/features/literature/Discovery.tsx',
    PENDING,
  ],
  ['browser', '内置浏览器', 'browser', 'src/renderer/src/features/browser/feature.tsx', 'hidden'],
  ['skills', '技能中心', 'skills', 'src/renderer/src/features/skills/feature.tsx', PENDING],
]

const SETTINGS_SCENARIOS: Partial<Record<AccountSettingsPage, readonly PreviewScenario[]>> = {
  memory: MEMORY_SCENARIOS,
  translation: TRANSLATION_SCENARIOS,
  browser: BROWSER_SCENARIOS,
  archives: ARCHIVES_SCENARIOS,
  developer: DEVELOPER_SCENARIOS,
  storage: STORAGE_SCENARIOS,
  files: FILES_SCENARIOS,
  models: MODELS_SCENARIOS,
  notifications: NOTIFICATIONS_SCENARIOS,
  about: ABOUT_SCENARIOS,
}

const SETTINGS_DEFINITIONS: readonly [AccountSettingsPage, string, PreviewAvailability][] = [
  ['memory', '记忆', PENDING],
  ['translation', '翻译配置', PENDING],
  ['prompts', '提示词', PENDING],
  ['preferences', '偏好', 'hidden'],
  ['account', '账号', 'hidden'],
  ['models', '模型连接', PENDING],
  ['developer', '开发者', PENDING],
  ['browser', '浏览器设置', 'hidden'],
  ['files', '文件', PENDING],
  ['storage', '数据位置', PENDING],
  ['shortcuts', '快捷键入口', 'hidden'],
  ['about', '关于与更新', PENDING],
  ['notifications', '通知', PENDING],
  ['permissions', '权限入口', 'hidden'],
  ['archives', '归档会话', PENDING],
]

const ADDITIONAL_VIEWER_SCENARIOS: Readonly<Record<string, readonly PreviewScenario[]>> = {
  'project-literature': PROJECT_LITERATURE_SCENARIOS,
  'material-list': MATERIAL_LIST_SCENARIOS,
  explorer: EXPLORER_SCENARIOS,
  outputs: OUTPUTS_SCENARIOS,
}

const VIEWER_DEFINITIONS: readonly [string, string, string][] = [
  ['version_diff', '版本比较', 'workbench'],
  ['markdown', 'Markdown', 'workbench'],
  ['pdf', 'PDF', 'workbench'],
  ['table', '数据表', 'workbench'],
  ['code', '源码编辑', 'workbench'],
  ['image', '图片', 'workbench'],
  ['office', 'Office 文档与演示', 'workbench'],
  ['spreadsheet', '工作簿', 'workbench'],
  ['unsupported', '不支持的文件', 'workbench'],
  ['projects', '项目卡片', 'project'],
  ['new_tab', '项目新标签页', 'project'],
  ['library', '项目资料概览', 'project'],
  ['explorer', '项目浏览', 'project'],
  ['outputs', '会话产出', 'assistant'],
  ['project-literature', '项目文献', 'literature'],
  ['literature', '文献概览', 'literature'],
  ['literature_search', '文献搜索', 'literature'],
  ['material-list', '资料概览', 'resources'],
  ['review', '变更审查', 'resources'],
  ['browser', '浏览器原生内容', 'browser'],
]

const SURFACE_DEFINITIONS: readonly [string, string, string, string][] = [
  ['login', '登录与首次引导', 'account', 'src/renderer/src/App.tsx'],
  [
    'project-form',
    '项目新建与编辑',
    'project',
    'src/renderer/src/components/business/ProjectForm.tsx',
  ],
  ['menus', '项目、文件与会话菜单', 'shell', 'src/renderer/src/shell/ProjectMenu.tsx'],
  ['approval', '会话审批', 'assistant', 'src/renderer/src/components/business/Stream.tsx'],
  ['feedback', '反馈弹层', 'feedback', 'src/renderer/src/components/business/Feedback.tsx'],
  ['close', '关闭确认', 'shell', 'src/renderer/src/shell/Close.tsx'],
  ['error', '加载失败与错误边界', 'app', 'src/renderer/src/app/Error.tsx'],
]

const PRODUCT_PREVIEW_CATALOG: readonly PreviewPage[] = [
  ...PAGE_DEFINITIONS.map(([view, title, owner, source, availability]): PreviewPage => ({
    ...(view === 'projects' ? { navigation: 'hidden' as const } : {}),
    ...(view === 'home'
      ? { titleKey: 'pageProjectCenter' as const, entryInstructionKeys: ['homeEntry' as const] }
      : view === 'projects'
        ? { titleKey: 'areaProjects' as const }
        : {}),
    id: `page-${view}`,
    title,
    owner,
    source,
    entry: view,
    category: 'page',
    availability,
    implementation: 'surface',
    requirementSource: REQUIREMENT_SOURCE,
    target:
      availability === PENDING
        ? view === 'conversation'
          ? projectConversationLocation()
          : { ...location(view), ...(view === 'resource' ? { projectId: PREVIEW_PROJECT_ID } : {}) }
        : null,
    ...(view === 'browser'
      ? {
          host: { kind: 'browser' as const },
          isolationKey: 'browserSurfaceScope' as const,
          entryInstructions: [
            '在独立预览宿主操作原浏览器起始页、空白标签和地址栏；本入口不开放真实网页或生产浏览器导航。',
          ],
        }
      : {}),
    ...(PRIMARY_INSTRUCTIONS[view] ? { entryInstructions: PRIMARY_INSTRUCTIONS[view] } : {}),
    scenarios:
      view === 'home'
        ? [HOME_MEMORY_REVIEW, ...HOME_SCENARIOS]
        : view === 'browser'
          ? browserSurfaceScenarios('browser', ['empty', 'loading', 'populated', 'error'])
          : [
              ...(view === 'conversation'
                ? [...CONVERSATION_SCENARIOS, SCHEDULE_CREATED, SCHEDULE_CLARIFICATION]
                : view === 'projects'
                  ? PROJECT_SCENARIOS
                  : [
                      scenario(
                        `${view}-states`,
                        title,
                        ['empty', 'loading', 'populated', 'error'],
                        ['复用当前 renderer 页面展示数据与异常态。'],
                        [
                          '通用状态清单仍为待覆盖要求，不能从正常种子数据推断已实现空态、等待或错误模拟。',
                        ]
                      ),
                    ]),
              ...(PRIMARY_BROWSE_SCENARIOS[view] ? [PRIMARY_BROWSE_SCENARIOS[view]!] : []),
              ...(view === 'literature' ? LITERATURE_SCENARIOS : []),
              ...(view === 'discovery'
                ? [
                    PAPER_DISCOVERY,
                    {
                      ...PAPER_DISCOVERY,
                      id: 'paper-discovery-personalized',
                      titleKey: 'paperPersonalized' as const,
                      simulation: {
                        ...PAPER_DISCOVERY.simulation,
                        personalizedDiscovery: true as const,
                      },
                    },
                    ...PAPER_FULLTEXT,
                    PAPER_SEARCH,
                  ]
                : []),
              ...(view === 'resource'
                ? [
                    ...PROJECT_ARCHIVE_SCENARIOS,
                    ...PROJECT_LAYOUT_SCENARIOS,
                    ...(`page-${view}` === PROJECT_SEARCH_SCENARIO.pageId ? [PROJECT_SEARCH] : []),
                    SCHEDULE_ARCHIVED_RUNS,
                  ]
                : []),
            ],
  })),
  {
    id: 'page-schedules',
    title: zh.scheduleTitle,
    titleKey: 'scheduleTitle',
    owner: 'schedules',
    source: 'src/renderer/src/features/schedules/Page.tsx',
    entry: 'schedules',
    category: 'page',
    availability: PENDING,
    implementation: 'surface',
    requirementSource: '本次 Goal：复用源分支的定时任务界面，以 PDFE 隔离数据验证原型。',
    target: { ...location('schedules'), projectId: PREVIEW_PROJECT_ID },
    scenarios: SCHEDULE_SCENARIOS,
  },
  ...SETTINGS_DEFINITIONS.map(([page, title, availability]): PreviewPage => ({
    id: `settings-${page}`,
    title,
    owner: 'account',
    source: 'src/renderer/src/components/business/AccountPanel.tsx',
    entry: page,
    category: 'settings',
    availability,
    implementation: 'surface',
    requirementSource: REQUIREMENT_SOURCE,
    target: availability === PENDING ? location('home', page) : null,
    ...(HIDDEN_SETTINGS.includes(page)
      ? { host: { kind: 'settings' as const, page }, isolationKey: 'hiddenSettingsScope' as const }
      : {}),
    ...(SETTINGS_INSTRUCTIONS[page] ? { entryInstructions: SETTINGS_INSTRUCTIONS[page] } : {}),
    scenarios:
      SETTINGS_SCENARIOS[page] ??
      (page === 'account'
        ? ACCOUNT_SCENARIOS
        : page === 'permissions'
          ? PERMISSION_SCENARIOS
          : [
              scenario(
                `settings-${page}-states`,
                title,
                ['loaded', 'editing', 'saving', 'error'],
                ['通过原设置 UI 操作，模拟反馈明确且不写真实用户配置。'],
                HIDDEN_SETTINGS.includes(page)
                  ? ['共享真实设置内容，通过预览宿主独立展示；不改变真实产品隐藏导航策略。']
                  : availability === PENDING
                    ? []
                    : ['受策略或历史入口限制，尚无独立可展示导航目标。']
              ),
            ]),
  })),
  ...VIEWER_DEFINITIONS.map(([kind, title, owner]): PreviewPage => ({
    ...(kind === 'projects' ? { navigation: 'hidden' as const } : {}),
    id: `viewer-${kind}`,
    title,
    owner,
    source: `src/renderer/src/features/${owner}/feature.tsx`,
    entry: kind,
    category: 'viewer',
    availability: kind === 'browser' ? 'hidden' : PENDING,
    target: viewerEntry(kind),
    ...(kind === 'browser'
      ? {
          host: { kind: 'browser' as const },
          isolationKey: 'browserSurfaceScope' as const,
          entryInstructions: [
            '本 viewer 与浏览器页面使用同一原 Browser 组件和独立预览宿主，不伪造 WebContentsView、原生 frame 或外部网页。',
          ],
        }
      : {}),
    ...(CONTENT_READ_VIEWERS.includes(kind)
      ? {
          entryInstructions: [
            '正常场景通过文档深链展示原受审文件；读取等待场景从目录初次恢复，内容 GET 在途时显示 App 恢复进度且尚无 viewer，完成后显示同一文档。此进度不是 viewer 内部或 Dock loading，不采用关闭重开步骤；内容传输失败不等于格式解码或引擎故障。',
          ],
        }
      : kind === 'review'
        ? {
            entryInstructions: [
              '在当前项目的任务列表打开“设计协作演示”，从模拟历史恢复的审查卡片打开真实审阅页；卡片、文件与批次身份由同实例HTTP投影提供，不外挂隐藏面板。',
            ],
          }
        : kind === 'literature_search'
          ? {
              entryInstructions: [
                '等待正常启动恢复模拟历史检索标签，点击“模拟文献检索：可复现研究”查看真实结果、选择与详情；不恢复隐藏搜索发起入口或模拟登录。',
              ],
            }
          : kind === 'version_diff'
            ? {
                entryInstructions: [
                  '打开场景后点击真实文档工具栏的版本历史，在旧版本操作中选择比较；版本身份由同一模拟项目的历史契约提供，不在目录中伪造。',
                ],
              }
            : LIBRARY_ENTRIES[kind]
              ? { entryInstructions: LIBRARY_ENTRIES[kind] }
              : FIXED_VIEWERS[kind]
                ? {
                    entryInstructions: [
                      '打开场景后直接显示已有真实页面；此条目复用同名页面入口，不代表新增业务实现。',
                    ],
                  }
                : {}),
    implementation: 'surface',
    requirementSource: REQUIREMENT_SOURCE,
    scenarios:
      kind === 'new_tab'
        ? [
            scenario(
              'viewer-new_tab-states',
              title,
              ['opened', 'library', 'explorer', 'closed', 'reentered'],
              [
                '通过原工作区加号打开新标签页，选择项目文件或资源管理器后沿同一标签身份展示对应真实 viewer；关闭后通过原加号重新进入。',
              ],
              [
                '这是原产品本地选择页，没有独立加载或保存请求；不虚构服务故障，不将重新打开的新标签身份当作持久化恢复。',
              ]
            ),
          ]
        : kind === 'browser'
          ? browserSurfaceScenarios('viewer-browser', ['loading', 'loaded', 'error'])
          : kind === 'review'
            ? REVIEW_SCENARIOS.map((scene) => ({
                ...scene,
                limitations: [
                  ...scene.limitations,
                  '模块面板通过预览非模态容器展示；真实产品布局当前隐藏该面板，容器不作为生产导航布局一致的证据。',
                ],
              }))
            : [
                {
                  ...scenario(
                    `viewer-${kind}-states`,
                    title,
                    ['loading', 'loaded', 'error'],
                    LIBRARY_ENTRIES[kind] ||
                      FIXED_VIEWERS[kind] ||
                      ['version_diff', 'literature_search'].includes(kind)
                      ? ['经公开导航与真实交互进入所属视图，不绕过领域作用域或复制页面。']
                      : ['使用真实 viewer 加载匹配的模拟文件及文档身份。'],
                    [
                      ...(sampleDocument(kind === 'version_diff' ? 'markdown' : kind)
                        ? ['已绑定受审样本；仍需逐项运行消费测试，目录登记不证明全部状态已验证。']
                        : kind === 'literature_search'
                          ? [
                              '已声明受审模拟搜索数据；仍需真实消费测试确认，不代表真实检索服务可用。',
                            ]
                          : LIBRARY_ENTRIES[kind]
                            ? [
                                '此场景先打开所属项目；进入步骤需真实点击，不自动打开子视图，也不宣称非空文献或产物已模拟。',
                              ]
                            : FIXED_VIEWERS[kind]
                              ? ['复用现有页面导航；场景登记不证明非空数据或全部交互状态已验证。']
                              : [
                                  '尚未绑定样本项目与文档的稳定导航身份；不能只指定扩展名冒充可打开。',
                                ]),
                      ...(VIEWER_LIMITATIONS[kind] ?? []),
                      ...(kind === 'literature_search'
                        ? [
                            '仅消费模拟已完成历史任务，不执行真实文献检索、模型调用、登录或文献入库。',
                          ]
                        : []),
                    ]
                  ),
                  ...(kind === 'version_diff'
                    ? { simulation: { versionHistory: 'sample-change' as const } }
                    : kind === 'literature_search'
                      ? { simulation: { literatureSearch: 'results' as const } }
                      : {}),
                },
                ...(CONTENT_READ_VIEWERS.includes(kind) ? contentReadScenarios(kind, title) : []),
              ],
  })).map((page) => ({
    ...page,
    scenarios: [...page.scenarios, ...(ADDITIONAL_VIEWER_SCENARIOS[page.entry] ?? [])],
  })),
  ...SURFACE_DEFINITIONS.map(([id, title, owner, source]): PreviewPage => ({
    ...(id === 'project-form'
      ? {
          navigation: { parentPage: 'page-home', section: 'areaDaily' } as const,
          titleKey: 'homeProjectForm' as const,
          entryInstructionKeys: ['homeProjectFormEntry'] as const,
        }
      : {}),
    id: `surface-${id}`,
    title,
    owner,
    source,
    entry: id,
    category: 'surface',
    availability: PENDING,
    target: SURFACE_ENTRIES[id]?.target ?? null,
    ...(SURFACE_ENTRIES[id] ? { entryInstructions: SURFACE_ENTRIES[id].instructions } : {}),
    ...(id === 'feedback' ? { entryInstructionKeys: ['dialogEntry_feedback-form'] as const } : {}),
    ...(id === 'close' || id === 'error'
      ? {
          host: { kind: id },
          isolationKey: 'rendererDemo' as const,
          entryInstructions: [
            id === 'close'
              ? '在隔离宿主点击关闭演示，使用共享真实关闭弹层；回调仅记录 renderer 演示结果，不关闭窗口或模拟 Windows 生命周期。'
              : '点击触发渲染故障，由真实 ErrorBoundary 捕获；点击恢复按钮重建局部边界，不修改应用 Store。',
          ],
        }
      : {}),
    implementation: 'surface',
    requirementSource: REQUIREMENT_SOURCE,
    scenarios:
      id === 'project-form'
        ? [
            {
              ...homeScenario(
                'surface-project-form-states',
                title,
                ['closed', 'open', 'error'],
                ['homeProjectFormExpected']
              ),
              titleKey: 'homeProjectForm',
              capabilityKeys: ['tryCreate', 'tryEditProject'],
            },
          ]
        : id === 'approval'
          ? CONVERSATION_SCENARIOS.filter((item) => item.id === 'conversation-approval')
          : id === 'feedback'
            ? FEEDBACK_SCENARIOS
            : id === 'close'
              ? CLOSE_SCENARIOS
              : [
                  {
                    ...scenario(
                      `surface-${id}-states`,
                      title,
                      ['closed', 'open', 'error'],
                      ['通过所属真实 UI 的公开交互触发，不写临时 Store 状态。'],
                      ['临时弹层不属于持久化导航；须从所属页面触发。']
                    ),
                    ...(id === 'login' ? { simulation: { account: 'no-base' as const } } : {}),
                  },
                ],
  })),
  {
    id: 'development-components',
    title: '设计系统',
    titleKey: 'componentsEntry',
    owner: 'design',
    source: 'src/renderer/src/components/examples/ComponentsPage.tsx',
    entry: '?dev=components',
    category: 'development',
    availability: PENDING,
    target: location('home'),
    launch: { kind: 'components' },
    isolationKey: 'componentsDemoScope',
    entryInstructions: [
      '打开场景后通过已有 ?dev=components 开发入口展示真实组件示例；切回普通场景会移除开发入口参数。',
    ],
    implementation: 'surface',
    requirementSource: REQUIREMENT_SOURCE,
    scenarios: [
      {
        ...scenario(
          'components-principles',
          '设计原则',
          ['light', 'dark', 'zh', 'en', 'keyboard'],
          ['编辑并保存项目设计原则文档。'],
          ['仅修改设计原则文档。']
        ),
        titleKey: 'materialsPrinciples',
      },
      {
        ...scenario(
          'components-colors',
          'Variable management',
          ['light', 'dark', 'zh', 'en', 'keyboard'],
          ['Browse CSS tokens by category and switch the local preview theme.'],
          ['Read-only display of existing CSS tokens.']
        ),
        titleKey: 'materialsColors',
        expectedKeys: ['colorsExpected'],
        limitationKeys: ['colorsLimitation'],
      },
      ...(['components-states', 'components-atomic', 'components-business'] as const).map(
        (id, index) => ({
          ...scenario(
            id,
            ['会话组件', '原子组件', '业务组件'][index],
            ['light', 'dark', 'zh', 'en', 'keyboard'],
            ['复用已有开发组件入口与同一设计系统。'],
            ['组件示例不等于全页面或 Electron 产品验收。']
          ),
          titleKey: ['materialsConversation', 'materialsAtomic', 'materialsBusiness'][index] as
            'materialsConversation' | 'materialsAtomic' | 'materialsBusiness',
        })
      ),
    ],
  },
]

export const PREVIEW_CATALOG: readonly PreviewPage[] = [
  ...PRODUCT_PREVIEW_CATALOG,
  ...dialogPages(PRODUCT_PREVIEW_CATALOG),
]

export function previewLaunchUrl(current: URL, pageId: string): URL {
  const page = PREVIEW_CATALOG.find((candidate) => candidate.id === pageId)
  if (!page) throw new Error(`Unknown preview page: ${pageId}`)
  const url = new URL(current.href)
  url.searchParams.delete(DEVELOPMENT_PARAMETER)
  if (page.launch?.kind === 'components')
    url.searchParams.set(DEVELOPMENT_PARAMETER, COMPONENTS_DEVELOPMENT_ENTRY)
  return url
}
