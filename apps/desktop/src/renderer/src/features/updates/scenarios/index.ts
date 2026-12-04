import type { PreviewScenario } from '../../../../../pdfe/scenarios/contracts.ts'
import { scenario } from '../../../../../pdfe/scenarios/definition.ts'

export const ABOUT_SCENARIOS: readonly PreviewScenario[] = [
  scenario(
    'settings-about-states',
    '关于与更新',
    ['loaded', 'editing', 'saving', 'error'],
    ['真实关于页显示预览版本并保存自动下载偏好；官网、社群与手册外链被预览桥明确阻断并记录诊断。'],
    [
      '浏览器更新状态只是原桥的固定不可更新投影，不证明真实检查、下载、安装或更新服务可用；本切片不执行更新。',
      '真实产品新手引导按钮当前隐藏（源码注释），不造公开入口，也不把目录登记当作引导消费已通过。',
    ]
  ),
]
