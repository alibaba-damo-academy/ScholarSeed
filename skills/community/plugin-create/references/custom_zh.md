# 定义自定义 OpenUI 组件

需要证据徽章、置信度提示或领域对比视图时，在插件内定义自己的 OpenUI 组件库。[证据徽章模板](../templates/custom-openui/view.jsx)定义了 `EvidenceBadge` 组件，并用它渲染 [Lang 布局](../templates/custom-openui/layout.openui)。

## 设计组件契约

1. 用 `defineComponent` 定义唯一名称、简短用途、按 Lang 参数顺序排列的 Zod props 和 React 视图，必填参数在前。容器用 `Child.ref` 声明允许的子组件，以 `renderNode` 渲染。通过 `createLibrary` 注册根组件和布局调用的全部组件；解析与渲染使用同一个库。
2. 布局放在 `layout.openui`。用 `window.plugin.onState` 读取 `data`、`language` 和 `theme`。先校验数据，再把值序列化为 Lang 字面量，填入布局的命名变量。文件路径、组件名和 Lang 表达式由插件源码决定。
3. 在宿主提供的 `#root` 内渲染，跟随宿主的明暗主题和语言，检查窄窗口里的文案、单位和状态。组件管理本地界面状态，业务操作和用户决策走[对应宿主契约](interaction.md)。

每次渲染都必须无条件、按相同顺序调用 React Hook。所有 Hook 放在加载中、数据无效等提前返回之前；数据尚未到达时安全计算派生值。真实挂载组件，检查初始空状态到有效宿主数据、后续状态更新以及无效数据的转换。语法检查和打包成功不能验证这些过程。

交互编辑器复用[交互脚手架](interaction.md#start-from-the-interaction-scaffold)。外层组件接收并校验宿主数据，再挂载编辑器。编辑器第一次渲染就用输入和草稿初始化完整状态。Effect 用于订阅宿主，首帧读取的数据在渲染时就要准备好。

## 构建和注册

将模板复制到可编辑插件源码的 `components/evidence-badge/`。在 `work/` 下创建干净的构建目录（例如 `work/evidence-badge-build/`，不含旧 `entry.js`），放入 `package.json`、`view.jsx` 和 `layout.openui`（重建时一并放入 `package-lock.json`）的副本，统一指定会话内可写的 npm 缓存目录 `../_npm-cache`（位于 `work/` 下、插件源码目录外），再按序执行：

```sh
rm -f entry.js
npm install --ignore-scripts --no-audit --cache ../_npm-cache --registry=https://registry.npmjs.org/ &&
npm run build &&
node --check entry.js
```

使用 npm 官方源，或选用一个受支持的国内镜像：`https://registry.npmmirror.com/`、`https://mirrors.cloud.tencent.com/npm/`。命令行必须同时显式传入 `--cache ../_npm-cache` 与所选 `--registry`，不得依赖会话工作区外的用户级默认 npm 缓存。禁止将 `npm` 或构建命令通过未启用 `pipefail` 的 `| tail` 等管道过滤，以免吞掉非零退出码或截断首段错误原因（在 PowerShell 中须先清理旧 `entry.js` 并在每步后检查 `$LASTEXITCODE`）。若依赖安装失败，必须立即停在该步骤并说明实际失败原因，不得继续运行 `npm run build`、复用旧 `entry.js`、打包 ZIP 或发布待安装卡。

三步全部成功后，再把 `entry.js` 和生成的 `package-lock.json` 复制回源码目录；后续通过 `npm ci --ignore-scripts --cache ../_npm-cache --registry=<所选源>` 从锁文件重建。连接不到依赖源时，若 `../_npm-cache` 已包含锁定的全部依赖，就用 `npm ci --offline --ignore-scripts --cache ../_npm-cache`；否则在有访问权限的环境构建，带回已核验的入口和锁文件。保留随包依赖要求附带的许可声明。插件不携带 `node_modules`、构建缓存、开发服务或远程脚本。

用可执行组件登记（`schema: 2`）：把下面的对象加入根描述文件的 `components` 列表。宿主版本范围查当前作者契约，槽位使用本插件的私有名称。这个纯展示组件的插件 `capabilities` 设为 `[]`。

```json
{
  "id": "evidence-badge",
  "slot": "review.evidence-count",
  "entry": "components/evidence-badge/entry.js",
  "preview": "components/evidence-badge/example.json",
  "input_schema": {
    "type": "object",
    "additionalProperties": false,
    "required": ["label", "count"],
    "properties": {
      "label": {"type": "string", "minLength": 1},
      "count": {"type": "integer", "minimum": 0, "maximum": 9007199254740991}
    }
  }
}
```

## 校验和运行

- 在由 `preview` 引用的[校验样例](../templates/custom-openui/example.json)中填入易识别的值（模板用 7）。将[请求示例](../templates/custom-openui/requests/display.json)的槽位改为登记值后做请求校验。安装启用后，通过 `component/display` 发送不同数量并核对渲染结果。覆盖错误类型、长标签和可见的解析提示。
- 参数或引用报错时，用插件自己的组件库重放完整 Lang。解析通过但后台渲染或安装后界面空白时，核对入口是否在隔离沙箱中执行、是否从 `window.plugin` 收到状态。参照[测试指南](testing.md)完成打包和运行核验。
