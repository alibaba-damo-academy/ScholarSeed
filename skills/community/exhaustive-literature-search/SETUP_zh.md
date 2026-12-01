# 在书深中运行

使用内置的 `scholarseed-skill-python`，无需另装依赖。书深会话登录后
分别提供 PaperHub 与书深决策网关凭证，两者不能互换。

## 评分后端

| 后端 | 模型 | 启动环境配置 |
| --- | --- | --- |
| `scholarseed`（默认） | `decision-model` | 书深提供 `SCHOLARSEED_ACCOUNT_TOKEN` |
| `bailian`（显式选择） | `decision-model` | `BAILIAN_API_KEY`、北京站 `BAILIAN_WORKSPACE_ID`；可选 `BAILIAN_MODEL=decision-model-preview` |
| `jev`（显式选择） | Typesafe `jev-latest` | `JEV_API_KEY` |

外部凭证只放在启动桌面端的可信环境中，不写入提示词、项目文件或命令参数。
提示词可写“这次穷尽检索用百炼评分”。续跑沿用原后端；要换后端则新建检索。
凭证缺失或题型不受支持时，不自动切换后端，也不把未评分论文标为已确认。

`scholarseed-skill-python <skill-dir>/tools/doctor.py --scoring-backend <backend>`
在 `decision.credential_ready` 中报告评分配置是否就绪。离线退出码只表示
Python 版本是否受支持；`--live` 只探测检索来源。两种模式都不调用评分端点。
检索来源不可用时保留失败记录，
并使用其他允许来源。OpenAlex 带凭证时检查免费配额；arXiv 无需密钥。
公网搜索使用 `web-search` 技能。

运行状态、来源回执和导出文件保存在当前会话工作区，不写入技能安装目录。
命令见[工作流](references/workflow.md)，交付见[输出契约](references/output-schema.md)。
宿主无法监督 watcher 时，保留运行命令或执行 `delivery.py finish`；
没有 watcher 回执不得声称截止交付受监督。
