# wocom-smart-customer

基于企业微信「微信客服」能力的 AI 智能客服后端服务。

当前版本是薄 MVP：先打通 **收到客户文本 → 调用模型 → 通过微信客服回复** 的最短链路，并提供本地模拟接口，方便在没有企业微信凭据、没有购买模型 API 时验证。

当前进度、阻塞点和下一步方向先看 [HANDOFF.md](./HANDOFF.md)。产品方向与首版边界见 [PRODUCT_DESIGN.md](./PRODUCT_DESIGN.md)；技术架构、运行拓扑和变更记录见 [TECHNICAL_DESIGN.md](./TECHNICAL_DESIGN.md)；真实接入前的后台配置见 [微信客服接入指南](./docs/wecom-kf-setup.md)。

## 当前功能

- Node.js + TypeScript + Express 后端，提供健康检查。
- 微信客服回调 URL 验证、签名校验与消息解密。
- 收到 `kf_msg_or_event` 后立即应答，再异步调用 `kf/sync_msg` 拉取消息。
- 只回复微信客户发来的文本消息，调用 `kf/send_msg` 发送文本回复。
- 使用内存中的 `open_kfid → cursor` 和 `msgid` 集合做基础游标与去重。
- 支持两种模型：`mock`（不联网）和 `openai-compatible`（可接 Ollama / DeepSeek）。
- 未启用真实企微时，提供本地模拟接口 `POST /dev/simulate`。

## 环境要求

| 工具 | 要求 | 当前开发环境 |
| --- | --- | --- |
| Node.js | `>= 24` | v26.15.1 (LTS) |
| npm | 随 Node.js 安装 | 11.21.3 |
| Git | 2.x | 2.56.1 |

## 快速开始

```powershell
# 1. 安装依赖
npm install

# 2. 创建本地配置（.env 已被 Git 忽略）
Copy-Item .env.example .env

# 3. 启动开发服务
npm run dev
```

默认监听 `http://127.0.0.1:3000`。另开一个终端进行验证：

```powershell
# 健康检查
Invoke-RestMethod -Method Get -Uri 'http://127.0.0.1:3000/healthz'

# 模拟一条客户消息，查看模型回复
$body = @{ text = '你好，我想咨询一下' } | ConvertTo-Json
Invoke-RestMethod -Method Post `
  -Uri 'http://127.0.0.1:3000/dev/simulate' `
  -ContentType 'application/json; charset=utf-8' `
  -Body ([System.Text.Encoding]::UTF8.GetBytes($body))
```

默认使用 `mock` 模型，预期返回：

```json
{ "reply": "[MOCK] 收到：你好，我想咨询一下" }
```

如果使用 Git Bash / curl：

```bash
curl -sS -X POST http://127.0.0.1:3000/dev/simulate \
  -H 'Content-Type: application/json' \
  --data '{"text":"hello"}'
```

## 两种运行模式

`.env` 中的 `WECOM_ENABLED` 控制真实企业微信链路：

- `WECOM_ENABLED=false`（默认，模拟模式）
  - 不向企业微信发起任何请求。
  - `/webhooks/wecom/kf` 返回 404。
  - 仅当 `NODE_ENV` 不是 `production` 时提供 `/dev/simulate`。
- `WECOM_ENABLED=true`（真实模式）
  - 必须配置 `WECOM_CORP_ID`、`WECOM_APP_SECRET`、`WECOM_CALLBACK_TOKEN`、`WECOM_CALLBACK_ENCODING_AES_KEY`，否则启动失败。
  - 挂载 `GET/POST /webhooks/wecom/kf`，不再提供模拟接口。
  - 使用真实 `gettoken`、`sync_msg`、`send_msg`。

>`NODE_ENV=production` 时不会挂载模拟接口。模拟模式默认只监听本机，不要把模拟端口通过隧道暴露到公网。

## 模型配置

模型通过 `LLM_PROVIDER` 切换，业务代码不需要修改。

### Mock 模型

```env
LLM_PROVIDER=mock
```

用于不联网的本地测试；也可以在 `WECOM_ENABLED=true` 时搭配真实企微使用，先免费验证微信客服收发链路。

### 本地免费模型（Ollama）

本机（16GB 内存、GTX 1660 Super）建议先尝试 `qwen3:4b`，显存更宽裕；如需更高质量可再尝试 `qwen3:8b`。

Ollama 需要单独安装并拉取模型，本项目不自动安装。安装并启动后：

```powershell
ollama pull qwen3:4b
```

然后在 `.env` 中修改并重启服务：

```env
LLM_PROVIDER=openai-compatible
LLM_BASE_URL=http://127.0.0.1:11434/v1
LLM_MODEL=qwen3:4b
LLM_API_KEY=
```

### DeepSeek（购买后）

DeepSeek 通过 OpenAI 兼容接口接入，只需要改配置，不需要改代码：

```env
LLM_PROVIDER=openai-compatible
LLM_BASE_URL=https://api.deepseek.com/v1
LLM_MODEL=<DeepSeek 控制台中的实际模型 ID>
LLM_API_KEY=<你的 API Key>
```

模型 ID 和接口地址以购买后控制台/官方文档为准；本项目不写死 `deepseek-flash` 或其他具体型号。

## 接入真实微信客服

真实联调前，请先阅读 [微信客服接入指南](./docs/wecom-kf-setup.md)。需要特别确认：

- 后台配置有前置顺序：先配置接收消息服务器 URL（或可信域名），再配置企业可信 IP，之后才能选择「可调用接口的应用」并把客服账号加入 API 管理。顺序颠倒会提示未配置可信 IP，或要求先设置可信域名/接收消息 URL。
- 使用一个**独立的自建应用**，并在「微信客服 → API → 可调用接口的应用」中配置它。
- 使用该自建应用的 Secret，不是旧版「微信客服系统应用 Secret」。
- 在「通过 API 管理微信客服账号」中只添加**专用测试客服账号**；接管后官方原生接待规则会暂时失效。
- 自建应用「接收消息 → 设置 API 接收」的回调地址填写：
  `https://<企业已备案域名>/webhooks/wecom/kf`
- **域名主体要求**：已认证企业的回调域名必须完成 ICP 备案，且备案主体与企业主体相同或有关联，否则保存时提示「域名主体校验未通过」。`trycloudflare.com`、`lhr.life` 等临时隧道域名不满足要求，需要企业域名 + 公网服务器部署（或绑定企业域名的 Named Tunnel）。
- 代码回调依赖公网 HTTPS 地址，本机 `localhost` 不能直接接收企业微信回调。
- 如接口提示 IP 不在白名单（常见错误码 60020），在应用详情中配置企业可信 IP；如提示 60030，检查接待人员是否在应用可见范围内。

### 回调接口返回值

- `GET /webhooks/wecom/kf`：验证签名并返回解密后的 `echostr` 明文，不加引号、BOM 或换行。
- `POST /webhooks/wecom/kf`：验签解密成功后立即返回 HTTP 200 纯文本 `success`，同步与模型调用在后台进行；非法签名返回 403，格式错误返回 400。

## 测试与构建

```powershell
npm test
npm run typecheck
npm run build
npm start
```

- `npm test` 使用 Node 内置测试运行器，不访问真实网络，覆盖官方向量加解密、回调验签、模式切换、分页、去重、慢模型不阻塞回调应答、API 客户端与模型适配器。
- `npm run build` 输出到 `dist/`，`npm start` 运行编译后的服务。

## AI 辅助技能（Agent Skills）

本项目全量引入了 [mattpocock/skills](https://github.com/mattpocock/skills)（MIT），这些是给编程 agent 使用的工作流技能，**不参与 Node 服务运行，也不属于运行时依赖**。

- 技能目录：`.agents/skills/`（39 个技能）
- 锁文件：`skills-lock.json`（version 2），来源固定在提交 `558baad362af1352fb24c7998d758ba15ed8d581`
- 安装工具：`skills@1.13.1`，安装时关闭遥测
- 当前 `skills` CLI 列出的目标 agent：Codex、GitHub Copilot（读取项目 `.agents/skills` 的其它客户端也可使用）
- **DeepSeek Harness 当前 profile 尚未启用文件系统技能提供方**，所以本机会话的 `skill` 工具暂时无法加载这些项目技能；需要单独在 DSH profile 中启用 `@deepseek-ai/dsh-skill-filesystem`，属于额外的 DSH 配置变更。
- 部分技能（24 个）设置了 `disable-model-invocation: true`，不会被模型自动调用，需要显式调用。
- `setup-matt-pocock-skills` 等初始化技能本次未运行；它们会引入额外的文档/流程配置，使用前应单独确认。

固定版本更新命令（执行前先查看上游差异）：

```powershell
$env:DISABLE_TELEMETRY='1'
$env:DO_NOT_TRACK='1'
npx --yes skills@1.13.1 update
```

详细清单、验证记录和取舍见 [技术设计文档](./TECHNICAL_DESIGN.md) 的“Agent 技能工具链”章节。

## 首版已知限制

- 单进程运行；cursor 和已处理 `msgid` 只保存在内存中。
- 服务重启后 cursor 和去重状态清空；为避免重复回复，代码只处理 `send_time` 不早于本次启动时间的消息，停机期间的消息不补发。
- 不处理图片、语音、文件、菜单、系统事件；不处理发送失败事件。
- 网络错误和企微接口错误不做自动重试；发送失败只记录日志，不会自动重发。
- 模型返回空内容或调用失败时不发送兜底话术；只做单轮文本回复。
- 不保存消息正文；日志只记录消息 ID、客服账号 ID 和错误信息，不记录 Token、Secret 或消息内容。
- 不支持人工转接、会话状态管理、欢迎语、多轮上下文、知识库和模型输出业务约束。
- 真实微信客服端到端联调尚未进行，需要有效凭据、企业已备案域名和公网 HTTPS 回调地址。

这些限制属于薄 MVP 的明确边界，不代表生产可用程度。

## 目录结构

```text
.
├── src/
│   ├── app.ts            # Express 路由、模式切换、运行时装配
│   ├── config.ts         # 环境变量读取与校验
│   ├── flow.ts           # 回调异步拉取、过滤、去重、模型与发送
│   ├── llm.ts            # Mock / OpenAI 兼容模型
│   ├── log.ts            # 控制台结构化日志
│   ├── server.ts         # 启动入口
│   └── wecom/
│       ├── client.ts     # gettoken / sync_msg / send_msg
│       ├── crypto.ts     # 回调验签与加解密
│       └── xml.ts        # 回调 XML 读取
├── test/
├── docs/
├── .agents/skills/       # Matt Pocock Agent Skills（39 个，AI 工具使用）
├── HANDOFF.md            # 跨会话交接文档
├── .env.example
├── PRODUCT_DESIGN.md
├── TECHNICAL_DESIGN.md
├── skills-lock.json      # Agent Skills 来源与完整性锁
└── AGENTS.md
```
