import type { PreviewScenario } from '../../../../../pdfe/scenarios/contracts.ts'
import { scenario } from '../../../../../pdfe/scenarios/definition.ts'

export const ACCOUNT_SCENARIOS: readonly PreviewScenario[] = [
  {
    ...scenario(
      'settings-account-states',
      '账号地址未配置',
      ['loaded', 'error'],
      ['使用真实账号页显示账号地址未配置，不静默模拟登录成功。'],
      ['不连接真实账号服务，不执行授权、登录或资料修改。']
    ),
    simulation: { account: 'no-base' },
  },
  {
    ...scenario(
      'settings-account-ready',
      '账号模拟资料',
      ['loaded'],
      ['真实账号客户端消费当前实例的模拟协作账号资料，明确区别于真实用户。'],
      ['仅受审只读模拟资料，不代表真实账号登录、凭据、昵称、手机号或密码修改能力。']
    ),
    simulation: { account: 'ready' },
  },
  {
    ...scenario(
      'settings-account-pending',
      '账号资料等待',
      ['loading', 'loaded'],
      ['有界等待真实 HTTP 模拟响应，显示资料加载状态后呈现模拟账号。'],
      ['等待不代表真实账号服务耗时，不执行远程认证或资料修改。']
    ),
    simulation: { account: 'delayed' },
  },
  {
    ...scenario(
      'settings-account-failed',
      '账号查询失败',
      ['loading', 'error', 'retry-failed'],
      ['模拟查询持续失败；原刷新或重试入口仍显示真实错误，不按调用次数伪造成功。'],
      ['不代表真实账号故障或恢复，不执行账号资料修改。']
    ),
    simulation: { account: 'failed' },
  },
  {
    ...scenario(
      'settings-account-anonymous',
      '账号未登录',
      ['loaded', 'unauthorized'],
      ['保留模拟服务地址但不给本地能力，沿真实未登录分支显示提示。'],
      ['不使用真实账号凭据或假 JWT，不开放网页授权与资料修改。']
    ),
    simulation: { account: 'anonymous' },
  },
]
