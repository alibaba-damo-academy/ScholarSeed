# GitHub CI 与打包

[English](CI.md) | 简体中文

## 工作流

| 工作流 | 触发方式 | 产物与校验 |
| --- | --- | --- |
| CI | PR、main 推送 | 编译公开源码并检查分发契约；独立检查工作流语法及制品筛选逻辑 |

打包工作流已全部移除：`signed-macos.yml`、手动 `release.yml` 及已停用的 `package.yml`。仓库不再通过 GitHub Actions 构建、签名或发布安装包，`ci.yml` 是唯一保留的工作流。

## Windows

Windows 开发包矩阵及构建步骤当前已注释，不执行 Windows 打包；取消注释后才会恢复。正式 Windows 包仍需项目专用签名客户端、可达签名服务、更新载荷签名及组件分发配置；Apple 的五项 Secrets 不提供这些能力。本次回流不将 Windows 开发包认定为生产签名包。

## 本地检查

```bash
actionlint .github/workflows/*.yml
node --test .github/scripts/*.test.cjs
```

完整源码编译与分发契约命令见 `workflows/ci.yml`。语法、单测或编译通过不代表任何打包入口已被验收；本仓库 Actions 已不承担打包。
