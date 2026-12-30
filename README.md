# wocom-smart-customer

基于企业微信（微信客服）能力的 AI 智能客服。

> 当前阶段：基础环境初始化完成。业务需求与技术方案待确认，暂未引入框架、依赖或预设目录结构。

## 已完成的基础配置

- 已安装 Node.js LTS、npm 与 Git，并完成仓库初始化。
- 仓库默认分支为 `main`。
- 通过 `.editorconfig` 和 `.gitattributes` 统一编码、缩进与换行约定。
- 通过 `.gitignore` 排除依赖、构建产物、日志、缓存、IDE 配置及本地环境变量。
- 新增最小化的 `package.json`，仅声明项目元数据与 Node.js 版本要求，不包含任何依赖。

## 本地环境要求

| 工具 | 要求 | 当前开发环境 |
| --- | --- | --- |
| Node.js | `>= 24` | v26.15.1 (LTS) |
| npm | 随 Node.js 安装 | 11.21.3 |
| Git | 2.x | 2.56.1 |

> 在 Windows 上如遇 `npm.ps1` 被执行策略拦截，可执行：
> `Set-ExecutionPolicy -Scope CurrentUser -ExecutionPolicy RemoteSigned`

## 当前目录

```text
.
├── .editorconfig
├── .gitattributes
├── .gitignore
├── README.md
└── package.json
```

## 后续步骤

1. 梳理业务需求、使用场景与企业微信客服接入范围。
2. 确定技术方案、系统架构与部署方式。
3. 按方案补充源码目录、依赖、配置模板与开发脚本。
4. 配置企业微信与 AI 服务凭据；本地密钥只放在 `.env`（已被忽略），并提供不含真实值的 `.env.example`。
