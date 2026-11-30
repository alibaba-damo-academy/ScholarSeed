# 下载运行时维护

[English](download-runtime-maintenance.md)

## 下载与浏览器边界

非 arXiv 论文仍由 paper-dl 解析、下载、报告和验证，不改用 Serve 下载链路。
Desktop 只提供内置浏览器租约、限定范围的 CDP 连接和浏览器下载文件交接。
交互与 `autodev` 模式均不启动外部 Chrome、Edge 或无头 Chromium；
Desktop 不可用时报告环境错误，不回退到外部浏览器。

产品使用 `SCHOLARSEED_PYTHON` 指定的解释器运行 `-m paper_dl`。
显式 `PAPER_DL_EXECUTABLE` / `PAPER_DL_ROOT` 只覆盖下载器。
不得在运行中安装依赖或换环境。`PAPER_DL_CONFIG`、`PAPER_DL_EMAIL`、
`PAPER_DL_PAPER_TIMEOUT`、`PAPER_DL_BATCH_TIMEOUT` 保持原有语义；
单篇上限为 120 秒，Zotero 必须为 `off`。

交互开发可在 bash/zsh 中 source [环境预设](../config/paid-download.env)，或在
PowerShell 中点载入[对应预设](../config/paid-download.ps1)。两者都只清除当前
Shell 中已停用的外部浏览器配置，不保存登录凭据。

## Profile 与资源归属

授权后的批次复用专用 Electron 持久分区。分区与普通浏览器隔离，并保留机构登录态。
Desktop 在内存中一次只分配一个下载租约。任务目录内的清理记录仅保存尝试编号、
浏览器配置指纹和已登记的下载进程。CDP 地址、凭证和临时路径留在运行时。
paper-dl 缓存及工作文件保留在临时目录。
Skill 不写入 `~/.paper-dl`。若沙箱限制连接 Desktop 的本机回环服务，用户确认本批后，
在内置下载命令首次执行前提交宿主单次审批。审批覆盖整条命令及其子进程，不只是端口。
不为自定义下载器申请提权，也不将本批确认沿用到后续批次。权限已足够时正常执行；
需要审批但宿主不支持或已拒绝时，不启动本批。
同一实例内占用时最多等待 30 秒，
不切换 profile 或接管其他批次。

适配器在申请租约前向 Serve 自动取得签名范围。Serve 校验当前任务与已记录的全文授权。
签名范围将侧边浏览器绑定到发起会话；CDP 启动时显示控制状态，出现实时登录或验证码提示时更新状态栏。
签名范围和会话的私有客户端凭证都不写入日志或产物。

`PAPER_DL_CDP_STARTUP_TIMEOUT` 默认 15 秒，由内置浏览器启动期间的请求共享，包括申请授权
范围和取得租约。启动完成后，心跳等常规请求仍使用 10 秒超时。

不要设置 `PAPER_DL_CDP_ENDPOINT`、`PAPER_DL_CDP_PROFILE`、`PAPER_DL_PROFILE`、
`PAPER_DL_CHROME_EXECUTABLE`、`PAPER_DL_PROFILE_TEMPLATE`、
`PAPER_DL_AUTO_LAUNCH_CHROME`；适配器会拒绝外部浏览器选择。
`SCHOLARSEED_DOWNLOAD_BROWSER` 是宿主继承的私有能力，禁止复制、打印或写入产物。

活动适配器续租，并持有原 paper-dl 进程的私有输入管道。仅当前机构登录提示可以转发一次重试或跳过。
每组最多等待 3 分钟，累计最多 10 分钟，与下载执行时间分开计算。未解决条目保留文章 URL；
登录超时不记为机构无权限。
完成、取消和显式放弃仅清理已登记进程、租约页面、连接及临时文件，保留登录态、书深窗口
及普通标签页。清理未确认时保留任务记录，待该任务完成恢复后再试。

下载页面及 cookie 不暴露给普通 Agent 或公共 CDP。浏览器下载先写私有暂存，
再经固定目录句柄、禁止覆盖的文件交接提供给 paper-dl，单文件上限为 512 MiB；
不替代 paper-dl 的下载、缓存或 PDF 验证。输出和暂存报告发布前移除连接能力信息。

| 行为 | macOS | Windows |
| --- | --- | --- |
| 浏览器/profile | 内置 Electron 持久 partition | 相同归属及隔离 |
| 下载器取消 | 登记的进程组 | 登记的 Job/进程归属 |
| 登录与结束确认 | 继承私有 stdin 管道，不需 TTY | 继承私有 stdin 管道，不需控制台 |
| 文件交接 | 相对目录描述符，不跟随链接 | 相对目录句柄，不穿透重解析点 |
| 恢复 | 重新授权和连接，保留已核验的 PDF | 相同行为 |

Windows 必须单独完成原生构建、真实下载、登录及取消验证，macOS 结果不能替代。

## 检查与恢复

在相同 Desktop 环境中使用：

```bash
scholarseed-skill-python "$SKILL_DIR/scripts/embedded.py" status --run-dir "$RUN_DIR"
scholarseed-skill-python "$SKILL_DIR/scripts/embedded.py" abandon --run-dir "$RUN_DIR"
```

活动适配器停止后，按用户指示执行放弃操作。手工 PDF 验证、失败重试及跳过剩余论文
使用 `download_recovery.py`。暂停任务重试时重新授权、建立浏览器连接，沿用机构登录态，
只处理尚无已核验 PDF 的可重试论文。异常中断后，在同一 Desktop 配置下为当前任务授权，
再清理身份已确认的下载进程，等待浏览器确认释放。

遇到带旧下载池引用的任务，先检查对应的旧槽位记录、执行锁和已登记进程。无法确认旧任务
已结束时，通过原来的控制方式关闭旧 Desktop 和下载进程，再重试该任务的恢复。
保留旧记录供诊断。其他任务可以独立使用浏览器。

旧 `browser_pool.py` CLI 仅供明确维护历史外部浏览器租约，不用于内置任务启动浏览器
或创建登录模板。恢复时保留旧记录和锁。

## 可选翻译器

随包 paper-dl 不含 Zotero translator 源码或生成适配器，常规下载不启用。
只有明确选择、审阅过且位于仓库/技能/运行目录外的目录，才可通过
`PAPER_DL_CONFIG` 的 `browser.translators_dir` 使用。代码在浏览器内执行并保留上游许可，
禁止启用未经审阅的代码。
