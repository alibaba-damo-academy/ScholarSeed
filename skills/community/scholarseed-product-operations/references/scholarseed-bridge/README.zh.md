# ScholarSeed Bridge

[English](README.md) · **简体中文**

Bridge 调用前读取；本地执行和原生计划工具不需要本协议。
在当前会话 Shell 中运行 `scholarseed-bridge <capability> <operation> --json '<请求 JSON>'`，不直接调用 HTTP。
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

从 [contracts/](contracts/) 中只取顶层 capability、operation 与目标调用都匹配的完整 JSON 记录。
每个 <capability>.jsonl 的一行代表一个操作，不整份读取能力文件，不误匹配内层变更操作。
有 JSON 选择工具时精确选择；否则定位目标记录后完整读取该行，必要时分块读取。
不得截断 Schema、guidance 或 prerequisites；不为选择契约额外安装工具。选择只是本地读取，不是 Bridge 调用。

使用记录中的请求/响应 Schema、指导和前提。同发行版本的随包契约足够，不先调用帮助。
仅当操作缺失、版本可能不一致或宿主报告契约过期时，对目标操作调用 contract/describe：

```sh
scholarseed-bridge contract describe --json '{"target_capability":"artifact","target_operation":"publish"}'
```

使用真实标识并检查结果。Schema 或发现结果不授予权限、不跳过确认，也不是回执。
不得读取凭据、私有状态、设置文件或数据库来替代产品操作。工具不可用、操作失败或契约未读完时
报告实际缺口，不猜测、不绕过，也不宣称成功。
