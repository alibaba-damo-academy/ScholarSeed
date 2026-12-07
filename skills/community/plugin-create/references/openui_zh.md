# 编写 OpenUI 组件

书深内置组件能满足需求时，用 schema 3 编写固定布局。需要新的组件名或领域视图时，[定义自定义 OpenUI 组件](custom_zh.md)，将渲染器随插件的隔离入口打包。两种方式都由生成的 Skill 读取来源、准备业务数据；用户决策和授权走[对应的原生操作](interaction.md)。

## 选择展示方式

- 从用户第一眼要做的事出发：用 `TextContent` 展示结论，用表格核对精确值，用柱状图比较类别，用折线图展示有序趋势。先说明该看什么，把单位和来源定位放在对应数值旁。见[首屏设计指南](DESIGN.md)。
- 调用 `component/catalog`，传 `{include_ui: true, ui_mode: "declarative"}` 读取宿主组件签名。需要核对子组件、枚举或参数类型时，传 `ui_detail: "schema"`。

## 编写布局和数据契约

根 `.scholarseed-plugin.json` 使用 `schema: 3`，登记包内路径，例如 `["components/summary/component.json"]`。注册文件里的路径相对于组件目录，不能离开该目录：

```json
{
  "id": "summary",
  "slot": "sample.summary",
  "layout": {"format": "openui-lang", "version": 1, "path": "layout.openui"},
  "input_schema": "input.schema.json",
  "preview": "example.json",
  "requests": ["requests/display.json"],
  "bindings": {"resultSummary": "summary"}
}
```

在 `layout.openui` 中写纯文本，不放 Markdown 围栏：

```text
root = Conversation([body])
body = TextContent(resultSummary)
resultSummary = ""
```

- 把 `root` 写在最前面，各内容块和数据系列单独命名。允许向前引用；每个名称必须唯一、可解析、能从 `root` 到达，且不能形成环。
- 参数按宿主签名排序，以逗号分隔；数组用方括号，字符串用双引号。尾部可选参数可省略；跳过中间参数时，只有该位置接受 `null` 才能填 `null`。
- 保存完整布局，使用已注册的组件调用、引用、标量和数组。用实际负责渲染的宿主注册表做校验。

绑定键 `resultSummary` 是布局中的字面量占位，绑定值 `summary` 是 `input.schema.json` 的顶层必填字段，须声明具体的标量类型或字面值数组类型。占位不是默认值。类型不足以说明含义时，在 Schema 描述里补上单位和语义。表格的各列数组应来自同一份有序行记录，并在业务流程中检查对齐。

## 校验样例和发布

将组件的校验样例命名为 `example.json`，通过描述符的 `preview` 字段引用（仅用于打包静态校验，不提供安装前交互预览界面）。例如：`{"data":{"summary":"审阅期限从 7 天增加到 12 天（§2.1）。"},"responses":{}}`。再用一组能改变结果的数据，例如长标签、有效的空结果或变化后的排序。图表先写清预期显示的单位、系列和顺序。

请求示例保存内层请求对象。运行时调用 `scholarseed-cli component display --json '<request JSON>'`，传入 `{request_id, slot, title, data}`。使用已安装的私有槽位，每个新结果用新 ID，`data` 只传符合输入 Schema 的业务 JSON。完整 OpenUI 文档走独立的 `conversation.ui` 槽位。

按[测试指南](testing.md)用独立预期和同一个 ZIP 核验。失败时先修最先出错的边界：

| 失败情况 | 优先核对 |
| --- | --- |
| 资源缺失或被拒绝 | 根引用、组件目录内相对路径与 ZIP 成员。 |
| Lang 或注册表拒绝 | 用同一注册表重放完整输入，找到首个出错的语句，核对名称、参数顺序和允许的子组件类型。 |
| 绑定或数据不匹配 | 占位 → Schema 必填字段 → 预览和实际请求；核对类型、单位和行列对齐。 |
| 包检查过了但结果没渲染 | 分别核对安装启用状态、槽位、展示回执与 Desktop 实际结果。 |
