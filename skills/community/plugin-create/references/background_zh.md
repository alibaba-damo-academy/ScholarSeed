# 交付前后台渲染

私有可执行展示组件打包后，在发布安装卡前运行后台渲染。使用待交付 ZIP、描述符中的组件 ID 和有代表性的业务数据。在任务工作目录保存验证请求：

```json
{
  "package": "plugin.zip",
  "component": "result",
  "data": {"title": "代表性业务结果"},
  "readySelector": ".result-title",
  "checks": [{"name": "基准位置对齐", "selectors": [".reference-line", ".reference-label"], "tolerance": 1}]
}
```

`readySelector` 应指向只在样例结果就绪后才出现的可见元素。每条横向对齐检查的 `checks[].selectors` 至少填写两个 CSS 选择器，分别指向要比较的可见元素，即使这些元素共用一个类名。检查比较所有匹配元素的横向中心坐标，容差单位为 CSS 像素。

在当前 Desktop 对话中运行 `scholarseed-cli plugin verify-render --request-file ./work/render.json --output-dir ./work/render-result`，每次运行使用新输出目录。查看 JSON 回执和 `component.png`，核对影响读数的布局关系。已运行的 Desktop 在隐藏的插件沙箱内加载候选包并提供样例状态，写入类宿主操作不可用。退出码 1 表示渲染后的检查失败，退出码 2 表示请求失败、渲染器不可用或渲染失败。CLI 若指出某个请求字段有误，修正该字段后用同一个 ZIP 重试。候选包本身有问题时才重新构建。渲染器不可用时记录错误和未覆盖的浏览器检查。

需要适配窄宽度时，用同一 ZIP 和样例数据在常用宽度和目标宽度各渲染一次。省略 `viewport` 时默认使用 900×720，也可将 `viewport.width` 设置为 1 到 4096 之间的整数，单位为 CSS 像素。Desktop 并排 Canvas 的组件最小宽度见 [DESIGN.md](DESIGN.md)。如果已知问题出现时的宽度，也覆盖该宽度。核对结果中的实际 `viewport`，即使对齐检查通过，也要逐张查看截图，确认标签和数值对应清楚，关键内容完整可读。

记录输入、ZIP 摘要和观察到的结果。Desktop 不提供安装前交互预览，隐藏沙箱窗口仅做只读渲染检查，不会产生用户交互或宿主回执；真实交互与回执须在安装并启用插件后用真实数据另行验收。跨来源匹配流程要覆盖有效匹配和一个关键字段不符的反例，确认后者标为未匹配或待核实，并保留来源定位。
