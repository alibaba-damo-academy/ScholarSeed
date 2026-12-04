import type { PreviewScenario } from '../../../../../pdfe/scenarios/contracts.ts'
import { scenario } from '../../../../../pdfe/scenarios/definition.ts'

export const TRANSLATION_SCENARIOS: readonly PreviewScenario[] = [
  scenario(
    'translation-settings',
    '翻译配置与服务选择',
    ['loaded', 'editing', 'saved', 'installed'],
    ['配置翻译提示词、默认服务及划词开关；通过隔离演示适配器验证配置与语言包操作。'],
    ['不连接在线服务，不下载语言包，不保存真实凭据；仅为 PDFE Mock。']
  ),
  scenario(
    'translation-toolbar-disabled',
    '划词工具条关闭',
    ['disabled', 'preference-retained'],
    ['划词自动翻译置灰但保留用户选择，重新开启工具条后恢复生效。'],
    ['工具条状态只属于当前模拟实例。']
  ),
  scenario(
    'translation-verification-failed',
    '在线服务验证失败',
    ['pending', 'failed', 'retry'],
    ['显式模拟持续验证失败，保留演示输入并允许重试；不会标为已配置。'],
    ['场景切换前始终失败，不按请求次数伪造恢复。']
  ),
  scenario(
    'translation-installation-failed',
    '离线语言包安装失败',
    ['pending', 'failed', 'retry'],
    ['显式模拟持续安装失败，失败语言包不进入可用语言列表。'],
    ['不下载文件，不改变真实离线能力。']
  ),
]
