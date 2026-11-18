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

`readySelector` 应指向只在样例结果就绪后才出现的可见元素。如果结果依赖横向对齐，填写要测量的 CSS 选择器和 CSS 像素容差。每个选择器都必须匹配可见元素，检查比较所有匹配元素的横向中心坐标。

运行 `node <技能目录>/scripts/verify.cjs ./work/render.json ./work/render-result`，每个候选包使用新输出目录。查看 JSON 和 PNG，核对影响读数的布局关系。Desktop 在隐藏的插件沙箱内加载候选包并提供样例状态，写入类宿主操作不可用。退出码 1 表示渲染后的检查失败，退出码 2 表示请求、启动或渲染失败。修复后用新包重跑。如果宿主能力不可用，记录错误和未覆盖的浏览器检查。

记录输入、ZIP 摘要和观察到的结果。安装后在产品中使用真实数据另行验收。跨来源匹配流程要覆盖有效匹配和一个关键字段不符的反例，确认后者标为未匹配或待核实，并保留来源定位。
