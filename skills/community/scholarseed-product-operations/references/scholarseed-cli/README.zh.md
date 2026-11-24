# ScholarSeed Bridge

[English](README.md) · **简体中文**

Bridge 调用前读取；本地执行和原生计划工具不需要本协议。
在当前会话 Shell 中运行 `scholarseed-cli <capability> <operation> --json '<请求 JSON>'`，不直接调用 HTTP。
指南中的 `{"capability":"…","operation":"…","request":{…}}` 是操作说明：
前两个字段映射为命令位置参数，只把 request 对象传入 --json。
较大或多行请求使用 `--request-file ./request.json`，或通过 --stdin 传业务 JSON。
请求文件必须是 UTF-8 JSON。相对路径以命令当前目录为基准，`cd` 后随之变化，也可使用绝对路径。
文件仍须位于授权工作目录内；拒绝 `..`、符号链接和 reparse point。请求正文中的业务路径字段语义不变。
文件读取失败会返回明确的 `bridge_request_file_*` 错误和 next_action，按提示检查路径、可读性或编码，不恢复凭据。
宿主自动绑定执行上下文；不得读取、打印、复制或手工传入凭据。
阻塞操作保持原命令进程并继续等待，不重新启动请求。
可能需要同请求重试的操作，开始前通过 `--call-id` 指定 UUID，仅对完全相同的输入复用；
结果未知的写操作不得自动重试，保留领域回执并报告不确定性。
外层 operation 选端点，内层 request.operation（若有）选变更。

用 `scholarseed-cli --help` 查看能力组，用 `scholarseed-cli <capability> --help` 查看组内操作。
目标操作的 `--help` 提供请求字段、类型、默认值、取值限制、前置条件、确认要求和经过验证的示例。
各级帮助均可离线查看。

```sh
scholarseed-cli artifact publish --help
```

使用真实标识构造请求，执行后检查回执。Serve 在执行时校验会话、权限和目标资源。
失败时根据 `error`、`validation_errors` 和 `next_action` 报告或纠正具体问题。
出现确认卡时等待用户的决定。
