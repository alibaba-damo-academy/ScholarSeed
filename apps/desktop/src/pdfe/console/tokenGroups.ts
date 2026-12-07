import type { PdfeTranslate } from './collaboration'

type TokenRow = { names: string[]; base: string; description: string }
type TokenGroup = { tab: string; label: Parameters<PdfeTranslate>[0]; rows: TokenRow[] }

// Design directory metadata. Names and values are confirmed against the project CSS at runtime.
export const TOKEN_GROUPS: TokenGroup[] = [
  {
    tab: 'color',
    label: 'colorsText',
    rows: [
      {
        names: ['--text-primary'],
        base: 'text-9',
        description: '用于主要内容，如正文和主要标题。',
      },
      {
        names: ['--text-secondary'],
        base: 'text-8',
        description: '用于次要内容，如说明文字和补充信息。',
      },
      {
        names: ['--text-tertiary'],
        base: 'text-7',
        description: '用于辅助或弱化内容，如非选中导航的文字。',
      },
      { names: ['--text-placeholder'], base: 'text-6', description: '用于输入提示等占位内容。' },
      { names: ['--text-disabled'], base: 'text-4', description: '用于不可用控件的文字。' },
    ],
  },
  {
    tab: 'color',
    label: 'colorsFill',
    rows: [
      {
        names: ['--bg-white-default'],
        base: 'static-white',
        description: '背景／填充；白色系表面的默认状态，深色主题使用对应深色表面。',
      },
      { names: ['--bg-white-hover'], base: 'fill-2', description: '白色系背景的悬停状态。' },
      { names: ['--bg-white-active'], base: 'fill-4', description: '白色系背景的按下／选中状态。' },
      { names: ['--bg-white-disable'], base: 'fill-2', description: '白色系背景的禁用状态。' },
      {
        names: ['--bg-gray-default'],
        base: 'fill-2',
        description: '背景／填充；用于暖灰底色的默认状态。',
      },
      {
        names: ['--bg-gray-light-default'],
        base: 'fill-1',
        description: '背景／填充；用于较轻的暖灰表面。',
      },
      { names: ['--bg-gray-hover'], base: 'fill-4', description: '暖灰背景的悬停状态。' },
      { names: ['--bg-gray-active'], base: 'fill-6', description: '暖灰背景的按下／选中状态。' },
    ],
  },
  {
    tab: 'color',
    label: 'colorsLine',
    rows: [
      {
        names: ['--divider-default'],
        base: 'text-1 / line-1',
        description: '用于表格、列表、面板和内容分隔；当前卡片描边也统一使用此色。',
      },
      {
        names: ['--border-default'],
        base: 'line-2',
        description: '用于输入框、按钮等控件的轮廓；内容分隔使用 divider-default。',
      },
      {
        names: ['--pophover-default'],
        base: 'static-transparent',
        description: '用于 Switch 关闭态的细描边；深色主题提供轻微轮廓。',
      },
      {
        names: ['--icon-outline-muted'],
        base: 'text-5 / line-5',
        description: '用于辅助／弱化的线性图标。',
      },
      {
        names: ['--icon-fill-default'],
        base: 'text-6 / line-6',
        description: '用于实心图标的默认前景色。',
      },
      {
        names: ['--icon-outline-default'],
        base: 'text-7 / line-7',
        description: '用于线性图标的默认前景色；描边按钮与次要按钮的可用图标也使用此色。',
      },
    ],
  },
  {
    tab: 'color',
    label: 'colorsBrand',
    rows: [
      { names: ['--brand-bg-default'], base: 'brand-6', description: '主题色的默认背景／填充。' },
      { names: ['--brand-bg-hover'], base: 'brand-7', description: '主题色背景的悬停状态。' },
      {
        names: ['--brand-bg-active'],
        base: 'brand-8',
        description: '主题色背景的按下／选中状态。',
      },
      { names: ['--brand-bg-disabled'], base: 'brand-3', description: '主题色背景的禁用状态。' },
      {
        names: ['--brand-light-bg-default'],
        base: 'brand-1',
        description: '主题色浅淡背景的默认状态。',
      },
      {
        names: ['--brand-light-bg-hover'],
        base: 'brand-2',
        description: '主题色浅淡背景的悬停状态。',
      },
      {
        names: ['--brand-light-bg-active'],
        base: 'brand-3',
        description: '主题色浅淡背景的按下／选中状态。',
      },
      {
        names: ['--brand-text-primary'],
        base: 'brand-7',
        description: '主题色的主要文字或图标前景。',
      },
      {
        names: ['--brand-text-placeholder'],
        base: 'brand-4',
        description: '主题色的占位或弱化提示内容。',
      },
    ],
  },
  {
    tab: 'color',
    label: 'colorsSuccess',
    rows: [
      {
        names: ['--success-bg-default'],
        base: 'success-6',
        description: '成功色的默认背景／填充。',
      },
      { names: ['--success-bg-hover'], base: 'success-7', description: '成功色背景的悬停状态。' },
      {
        names: ['--success-bg-active'],
        base: 'success-8',
        description: '成功色背景的按下／选中状态。',
      },
      {
        names: ['--success-bg-disabled'],
        base: 'success-3',
        description: '成功色背景的禁用状态。',
      },
      {
        names: ['--success-light-bg-default'],
        base: 'success-1',
        description: '成功色浅淡背景的默认状态。',
      },
      {
        names: ['--success-light-bg-hover'],
        base: 'success-2',
        description: '成功色浅淡背景的悬停状态。',
      },
      {
        names: ['--success-light-bg-active'],
        base: 'success-3',
        description: '成功色浅淡背景的按下／选中状态。',
      },
      {
        names: ['--success-light-border'],
        base: 'success-3',
        description: '成功色的浅色边框／轮廓。',
      },
      {
        names: ['--success-text-primary'],
        base: 'success-7',
        description: '成功色的主要文字或图标前景。',
      },
      {
        names: ['--success-text-placeholder'],
        base: 'success-4',
        description: '成功色的占位或弱化提示内容。',
      },
    ],
  },
  {
    tab: 'color',
    label: 'colorsNotice',
    rows: [
      { names: ['--notice-bg-default'], base: 'notice-6', description: '提示色的默认背景／填充。' },
      { names: ['--notice-bg-hover'], base: 'notice-7', description: '提示色背景的悬停状态。' },
      {
        names: ['--notice-bg-active'],
        base: 'notice-8',
        description: '提示色背景的按下／选中状态。',
      },
      { names: ['--notice-bg-disabled'], base: 'notice-3', description: '提示色背景的禁用状态。' },
      {
        names: ['--notice-light-bg-default'],
        base: 'notice-1',
        description: '提示色浅淡背景的默认状态。',
      },
      {
        names: ['--notice-light-bg-hover'],
        base: 'notice-2',
        description: '提示色浅淡背景的悬停状态。',
      },
      {
        names: ['--notice-light-bg-active'],
        base: 'notice-3',
        description: '提示色浅淡背景的按下／选中状态。',
      },
      {
        names: ['--notice-light-border'],
        base: 'notice-3',
        description: '提示色的浅色边框／轮廓。',
      },
      {
        names: ['--notice-text-primary'],
        base: 'notice-7',
        description: '提示色的主要文字或图标前景。',
      },
      {
        names: ['--notice-text-placeholder'],
        base: 'notice-4',
        description: '提示色的占位或弱化提示内容。',
      },
    ],
  },
  {
    tab: 'color',
    label: 'colorsWarning',
    rows: [
      {
        names: ['--warning-bg-default'],
        base: 'warning-6',
        description: '警示色的默认背景／填充。',
      },
      { names: ['--warning-bg-hover'], base: 'warning-7', description: '警示色背景的悬停状态。' },
      {
        names: ['--warning-bg-active'],
        base: 'warning-8',
        description: '警示色背景的按下／选中状态。',
      },
      {
        names: ['--warning-light-bg-default'],
        base: 'warning-1',
        description: '警示色浅淡背景的默认状态。',
      },
      {
        names: ['--warning-light-bg-hover'],
        base: 'warning-2',
        description: '警示色浅淡背景的悬停状态。',
      },
      {
        names: ['--warning-light-border'],
        base: 'warning-3',
        description: '警示色的浅色边框／轮廓。',
      },
      {
        names: ['--warning-text-primary'],
        base: 'warning-7',
        description: '警示色的主要文字或图标前景。',
      },
      {
        names: ['--warning-text-placeholder'],
        base: 'warning-4',
        description: '警示色的占位或弱化提示内容。',
      },
    ],
  },
  {
    tab: 'color',
    label: 'colorsError',
    rows: [
      { names: ['--error-bg-default'], base: 'error-6', description: '错误色的默认背景／填充。' },
      { names: ['--error-bg-hover'], base: 'error-7', description: '错误色背景的悬停状态。' },
      {
        names: ['--error-bg-active'],
        base: 'error-8',
        description: '错误色背景的按下／选中状态。',
      },
      { names: ['--error-bg-disabled'], base: 'error-3', description: '错误色背景的禁用状态。' },
      {
        names: ['--error-light-bg-default'],
        base: 'error-1',
        description: '错误色浅淡背景的默认状态。',
      },
      {
        names: ['--error-light-bg-hover'],
        base: 'error-2',
        description: '错误色浅淡背景的悬停状态。',
      },
      {
        names: ['--error-light-bg-active'],
        base: 'error-3',
        description: '错误色浅淡背景的按下／选中状态。',
      },
      { names: ['--error-light-border'], base: 'error-3', description: '错误色的浅色边框／轮廓。' },
      {
        names: ['--error-text-primary'],
        base: 'error-7',
        description: '错误色的主要文字或图标前景。',
      },
      {
        names: ['--error-text-placeholder'],
        base: 'error-4',
        description: '错误色的占位或弱化提示内容。',
      },
    ],
  },
  {
    tab: 'color',
    label: 'colorsHelp',
    rows: [
      { names: ['--help-bg-default'], base: 'help-6', description: '帮助色的默认背景／填充。' },
      { names: ['--help-bg-hover'], base: 'help-7', description: '帮助色背景的悬停状态。' },
      { names: ['--help-bg-active'], base: 'help-8', description: '帮助色背景的按下／选中状态。' },
      {
        names: ['--help-light-bg-default'],
        base: 'help-1',
        description: '帮助色浅淡背景的默认状态。',
      },
      {
        names: ['--help-light-bg-hover'],
        base: 'help-2',
        description: '帮助色浅淡背景的悬停状态。',
      },
      {
        names: ['--help-text-primary'],
        base: 'help-7',
        description: '帮助色的主要文字或图标前景。',
      },
      {
        names: ['--help-text-placeholder'],
        base: 'help-4',
        description: '帮助色的占位或弱化提示内容。',
      },
    ],
  },
  {
    tab: 'color',
    label: 'colorsLink',
    rows: [
      { names: ['--link'], base: 'notice-6', description: '用于可点击链接的默认文字颜色。' },
      { names: ['--link-hover'], base: 'notice-7', description: '用于链接的悬停状态。' },
      { names: ['--link-active'], base: 'notice-8', description: '用于链接的按下状态。' },
    ],
  },
  {
    tab: 'color',
    label: 'tokensStatic',
    rows: [
      {
        names: ['--static-white'],
        base: 'static-white',
        description: '恒定白色，不随主题切换；需要固定白色时使用。',
      },
      {
        names: ['--static-black'],
        base: 'static-black',
        description: '恒定黑色，不随主题切换；需要固定黑色时使用。',
      },
      {
        names: ['--static-transparent'],
        base: 'static-transparent',
        description: '透明色，用于保留透明背景或描边占位。',
      },
    ],
  },
  {
    tab: 'color',
    label: 'tokensOther',
    rows: [
      {
        names: ['--other-balloon'],
        base: 'other-balloon',
        description: '用作 Tooltip 提示气泡的背景。',
      },
      {
        names: ['--other-mask'],
        base: 'other-mask',
        description: '半透明遮罩色；项目中用于图片预览的叠加控件背景。',
      },
      { names: ['--other-white-overlay-1'], base: 'other-white-overlay-1', description: '' },
      {
        names: ['--other-overlay-1'],
        base: 'other-overlay-1',
        description: '次要按钮的默认半透明背景。',
      },
      {
        names: ['--other-overlay-2'],
        base: 'other-overlay-2',
        description: '次要按钮的悬停半透明背景。',
      },
      {
        names: ['--other-overlay-3'],
        base: 'other-overlay-3',
        description: '次要按钮的按下半透明背景。',
      },
    ],
  },
  {
    tab: 'color',
    label: 'colorsGradient',
    rows: [
      { names: ['--gradient-bg-default'], base: 'gradient-6', description: '' },
      { names: ['--gradient-bg-hover'], base: 'gradient-7', description: '' },
      { names: ['--gradient-bg-press'], base: 'gradient-8', description: '' },
      { names: ['--gradient-bg-disable'], base: 'gradient-3', description: '' },
      { names: ['--gradient-border'], base: 'gradient-6', description: '' },
      { names: ['--gradient-light-bg'], base: 'gradient-1', description: '' },
      { names: ['--gradient-text-highlight-1'], base: 'gradient-8', description: '' },
      { names: ['--gradient-text-highlight-2'], base: 'gradient-10', description: '' },
      { names: ['--gradient-text-loading'], base: 'gradient-9', description: '' },
    ],
  },
  {
    tab: 'space',
    label: 'tokensSpace',
    rows: [
      { names: ['--space-0'], base: 'space-0', description: '' },
      { names: ['--space-1'], base: 'space-1', description: '多用于图标与描述文字之间的间隔。' },
      {
        names: ['--space-2'],
        base: 'space-2',
        description: '多用于同一模块内不同内容之间的间距。',
      },
      { names: ['--space-3'], base: 'space-3', description: '多用于不同模块之间的间距。' },
      { names: ['--space-4'], base: 'space-4', description: '多用于内容与屏幕左右边缘的间距。' },
      { names: ['--space-5'], base: 'space-5', description: '多用于内容与屏幕左右边缘的间距。' },
      { names: ['--space-6'], base: 'space-6', description: '' },
    ],
  },
  {
    tab: 'type',
    label: 'tokensFont',
    rows: [
      {
        names: ['--font-display-lv4', '--lh-display-lv4'],
        base: 'Display-4',
        description: '用于超大运营标题；字号与行高成对使用。',
      },
      {
        names: ['--font-display-lv3', '--lh-display-lv3'],
        base: 'Display-3',
        description: '用于大号运营标题；字号与行高成对使用。',
      },
      {
        names: ['--font-display-lv2', '--lh-display-lv2'],
        base: 'Display-2',
        description: '用于中号运营标题；字号与行高成对使用。',
      },
      {
        names: ['--font-display-lv1', '--lh-display-lv1'],
        base: 'Display-1',
        description: '用于小号运营标题；字号与行高成对使用。',
      },
      {
        names: ['--font-headline', '--lh-headline'],
        base: 'Headline',
        description: '用于大标题；字号与行高成对使用。',
      },
      {
        names: ['--font-title', '--lh-title'],
        base: 'Title',
        description: '用于中标题；字号与行高成对使用。',
      },
      {
        names: ['--font-subhead', '--lh-subhead'],
        base: 'Subhead',
        description: '用于小标题；字号与行高成对使用。',
      },
      {
        names: ['--font-body-lv2', '--lh-body-lv2'],
        base: 'Body-2-Paragraph',
        description: '用于正文段落；此令牌对应 14px 字号、22px 行高。',
      },
      {
        names: ['--font-body-lv1', '--lh-body-lv1'],
        base: 'Body-1',
        description: '用于常规小号正文；项目也用于日期等次要信息。',
      },
      {
        names: ['--font-caption', '--lh-caption'],
        base: 'Caption',
        description: '用于补充文字或备注；字号与行高成对使用。',
      },
    ],
  },
  {
    tab: 'type',
    label: 'tokensWeight',
    rows: [
      { names: ['--fw-light'], base: 'light', description: '' },
      { names: ['--fw-regular'], base: 'regular', description: '客户端常规文字默认字重 400。' },
      {
        names: ['--fw-medium'],
        base: 'medium',
        description:
          '用于加重或强调文字，默认字重 500；标题、导航、控件和 Markdown 加重文字均遵循此规则。',
      },
    ],
  },
  {
    tab: 'radius',
    label: 'tokensRadius',
    rows: [
      { names: ['--radius-1'], base: 'radius-1', description: '' },
      { names: ['--radius-2'], base: 'radius-2', description: '用于 mini 基础组件，如 Tag。' },
      { names: ['--radius-3'], base: 'radius-3', description: '' },
      {
        names: ['--radius-4'],
        base: 'radius-4',
        description: '用于原子级基础组件，如按钮、选择器、气泡。',
      },
      {
        names: ['--radius-6'],
        base: 'radius-6',
        description: '用于复合组件，如消息对话、卡片、下拉框。',
      },
      {
        names: ['--radius-8'],
        base: 'radius-8',
        description: '用于容器类组件，如模态、画布、侧边栏。',
      },
      { names: ['--radius-10'], base: 'radius-10', description: '用于超大型展示组件。' },
      { names: ['--radius-12'], base: 'radius-12', description: '' },
      {
        names: ['--radius-circle'],
        base: 'radius-circle',
        description: '用于圆形组件；宽高相等时形成正圆。',
      },
    ],
  },
  {
    tab: 'icon',
    label: 'tokensIcon',
    rows: [
      {
        names: ['--icon-6'],
        base: 'iconsize-6',
        description: '12px 图标搭配 10px 文字；项目变量名为 icon-6。',
      },
      {
        names: ['--icon-7'],
        base: 'iconsize-7',
        description: '14px 图标搭配 12px 文字；项目变量名为 icon-7。',
      },
      {
        names: ['--icon-8'],
        base: 'iconsize-8',
        description: '16px 图标搭配 14px 文字；项目变量名为 icon-8。',
      },
      {
        names: ['--icon-9'],
        base: 'iconsize-9',
        description: '18px 图标搭配 16px 文字；项目变量名为 icon-9。',
      },
      { names: ['--icon-10'], base: 'iconsize-10', description: '' },
    ],
  },
  {
    tab: 'color',
    label: 'tokensShadow',
    rows: [
      {
        names: ['--shadow-1-center'],
        base: 'shadow-1-center',
        description: '用于组件悬停，如双表格和树拖动；常规中心投影。',
      },
      {
        names: ['--shadow-1-up'],
        base: 'shadow-1-up',
        description: '用于组件悬停，如双表格和树拖动；向上投影。',
      },
      {
        names: ['--shadow-1-down'],
        base: 'shadow-1-down',
        description: '用于组件悬停，如双表格和树拖动；向下投影。',
      },
      {
        names: ['--shadow-1-left'],
        base: 'shadow-1-left',
        description: '用于组件悬停，如双表格和树拖动；向左投影。',
      },
      {
        names: ['--shadow-1-right'],
        base: 'shadow-1-right',
        description: '用于组件悬停，如双表格和树拖动；向右投影。',
      },
      {
        names: ['--shadow-2-center'],
        base: 'shadow-2-center',
        description: '用于下拉类组件，如下拉菜单、气泡确认框和选择器；常规中心投影。',
      },
      {
        names: ['--shadow-2-up'],
        base: 'shadow-2-up',
        description: '用于下拉类组件，如下拉菜单、气泡确认框和选择器；向上投影。',
      },
      {
        names: ['--shadow-2-down'],
        base: 'shadow-2-down',
        description: '用于下拉类组件，如下拉菜单、气泡确认框和选择器；向下投影。',
      },
      {
        names: ['--shadow-2-left'],
        base: 'shadow-2-left',
        description: '用于下拉类组件，如下拉菜单、气泡确认框和选择器；向左投影。',
      },
      {
        names: ['--shadow-2-right'],
        base: 'shadow-2-right',
        description: '用于下拉类组件，如下拉菜单、气泡确认框和选择器；向右投影。',
      },
      {
        names: ['--shadow-3-center'],
        base: 'shadow-3-center',
        description: '用于警示或弹窗类组件，如全屏提示和消息通知；常规中心投影。',
      },
      {
        names: ['--shadow-3-up'],
        base: 'shadow-3-up',
        description: '用于警示或弹窗类组件，如全屏提示和消息通知；向上投影。',
      },
      {
        names: ['--shadow-3-down'],
        base: 'shadow-3-down',
        description: '用于警示或弹窗类组件，如全屏提示和消息通知；向下投影。',
      },
      {
        names: ['--shadow-3-left'],
        base: 'shadow-3-left',
        description: '用于警示或弹窗类组件，如全屏提示和消息通知；向左投影。',
      },
      {
        names: ['--shadow-3-right'],
        base: 'shadow-3-right',
        description: '用于警示或弹窗类组件，如全屏提示和消息通知；向右投影。',
      },
      {
        names: ['--shadow-aidialog-1'],
        base: 'shadow-4',
        description: '用于轻量级 AI 产品主会话框。',
      },
      {
        names: ['--shadow-aidialog-2'],
        base: 'shadow-5',
        description: '用于较大尺寸的 AI 产品主会话框。',
      },
      {
        names: ['--focus-default'],
        base: 'focus-default',
        description: '用于输入框默认焦点描边。',
      },
      { names: ['--focus-ring'], base: 'focus-ring', description: '用于输入框焦点高亮描边。' },
      {
        names: ['--focus-error'],
        base: 'focus-error',
        description: '用于输入框错误状态的焦点描边。',
      },
    ],
  },
]
