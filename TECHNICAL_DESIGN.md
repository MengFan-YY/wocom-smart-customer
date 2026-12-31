# 技术设计文档：企业微信 AI 智能客服（薄 MVP）

> 文档状态：随实现持续更新  
> 版本：v0.3
> 更新日期：2026-12-31
> 关联文档：[产品设计文档](./PRODUCT_DESIGN.md) · [微信客服接入指南](./docs/wecom-kf-setup.md) · [README](./README.md)

## 1. 文档目的与维护规则

本文记录当前已落地的技术架构、模块边界、运行模式、外部依赖、部署入口和技术决策，供后续开发和运维查阅。

**维护规则：** 任何涉及技术栈、依赖、模块边界、对外接口、数据与状态、运行模式、端口、环境变量、外部服务（模型、隧道、部署）或安全策略的变更，必须在同一次变更中更新本文件，并在“技术决策与变更记录”中登记。尚未登记的方案不视为已落地。

## 2. 当前范围

薄 MVP 只验证：**收到微信客户文本 → 调用模型 → 通过微信客服回复**，并保留本地模拟测试能力。

已实现：

- 微信客服回调 URL 验证、签名校验、AES 解密。
- 回调事件异步处理：`sync_msg` 拉取、过滤客户文本、`msgid` 去重、模型回复、`send_msg` 发送。
- `gettoken` 内存缓存与 40014/42001 token 失效刷新重试。
- Mock 模型与 OpenAI 兼容模型两种实现。
- `WECOM_ENABLED` 与 `LLM_PROVIDER` 两个独立配置开关。
- 本地模拟接口、健康检查、自动化测试。

明确不在当前范围：持久化、失败重试、消息投递状态、图片/语音等富消息、多轮上下文、知识库、业务提示词、人工转接、会话分配、多实例和生产监控。完整产品边界见产品设计文档。

## 3. 架构总览

### 3.1 代码结构

```text
src/
├── app.ts              Express 应用、路由、模式切换、运行时依赖装配
├── config.ts           环境变量读取与校验
├── flow.ts             回调异步消息流程、内存 cursor/去重、同客服账号串行队列
├── llm.ts              Mock 与 OpenAI 兼容模型适配器
├── log.ts              控制台结构化日志与日志接口
├── server.ts           加载 .env、启动监听、优雅退出
└── wecom/
    ├── client.ts       gettoken / sync_msg / send_msg 客户端
    ├── crypto.ts       回调签名与加解密
    └── xml.ts          回调 XML 解析与字段读取
```

### 3.2 运行时数据流

生产目标链路：

```text
微信客户
  → 企业微信微信客服
  → 企业微信回调 POST /webhooks/wecom/kf
  → 验签、解密，立即返回 200 success
  → 后台按 open_kfid 串行：
       sync_msg(token, cursor, open_kfid)
       → 仅取 origin=3 且 msgtype=text
       → 跳过启动前旧消息、按 msgid 去重
       → 模型生成回复
       → send_msg 发送文本
```

本地模拟链路：

```text
curl / PowerShell
  → POST /dev/simulate（仅 development/test 且 WECOM_ENABLED=false）
  → 模型
  → 直接返回 { reply }
```

### 3.3 本机联调拓扑（临时，进行中）

为避免把 Mock 模式下的 `/dev/simulate` 通过公网暴露，联调时本机使用两个服务实例。2026-12-31 已恢复联调：3000 仍为本地 Mock 开发实例；3100 已按 `.env` 中的真实模式凭据重启（模型仍为 Mock）；Cloudflare Quick Tunnel 因 429 限流暂未建立公网入口。

| 实例 | 监听 | 模式来源 | 用途 | 公网可达 |
| --- | --- | --- | --- | --- |
| 本地开发实例 | `127.0.0.1:3000` | 启动时读取的旧 `.env`（development、mock；之后修改 `.env` 未重启） | 本地模拟测试 | 否 |
| 公网入口实例 | `127.0.0.1:3100` | 环境变量覆盖 `NODE_ENV=production`、`PORT=3100`、`HOST=127.0.0.1`；`WECOM_ENABLED` 等来自 `.env`（当前 `true`、Mock 模型） | 接收 Cloudflare 转发的企业微信回调 | 预期经 Cloudflare Tunnel；当前因 429 未建立 |

说明：

- Node 的 `process.loadEnvFile` 不会覆盖已存在的进程环境变量，因此 3100 实例可用环境变量覆盖 `NODE_ENV` 和 `PORT`，同时继续读取 `.env` 里的 `WECOM_ENABLED`、`LLM_PROVIDER` 等配置。
- 3100 实例已于 2026-12-31 按 `.env` 的 `WECOM_ENABLED=true` 重启为真实模式，模型为 `LLM_PROVIDER=mock`；本地验证 `/healthz` 返回 200、`/dev/simulate` 返回 404、无参数回调 GET 返回 400（真实回调路由已激活）。
- 两个实例不共享内存状态；仅公网入口实例处理真实回调。该双实例拓扑仅用于首轮真实联调，不是生产部署方案。

## 4. 技术栈

| 项目 | 选择 | 说明 |
| --- | --- | --- |
| 运行时 | Node.js 26.15.1（要求 `>=24`） | 使用内置 `fetch`、`crypto`、`node:test`、`process.loadEnvFile` |
| 语言 | TypeScript 7.x，ESM，严格模式 | `tsc --noEmit` 做类型检查，`tsc -p tsconfig.build.json` 输出 `dist/` |
| Web 框架 | Express 5.x | 仅承担 HTTP 路由和请求解析 |
| 运行时依赖 | `express`、`fast-xml-parser` | 不引入数据库、ORM、日志框架或参数校验库 |
| 开发依赖 | `typescript`、`tsx`、`@types/express`、`@types/node` | `tsx` 用于开发监听和测试 |
| 测试 | Node 内置 `node:test`，经 `tsx` 运行 | 不访问真实网络 |
| 外部隧道 | Cloudflare Tunnel（当前 Quick Tunnel） | 临时公网 HTTPS 入口，非生产级 |
| 模型 | `mock` + OpenAI 兼容适配器 | 当前联调使用 `mock`，正式模型待选定 |

## 5. 配置与运行

### 5.1 核心环境变量

| 变量 | 默认/取值 | 说明 |
| --- | --- | --- |
| `NODE_ENV` | `development` | `production` 时不挂载模拟接口 |
| `HOST` / `PORT` | `127.0.0.1` / `3000` | 默认只监听本机 |
| `WECOM_ENABLED` | `false` | `true` 时启用真实回调与企微 API，并关闭模拟接口 |
| `WECOM_CORP_ID` | 无 | 企业 ID |
| `WECOM_APP_SECRET` | 无 | 专用自建应用 Secret |
| `WECOM_CALLBACK_TOKEN` | 无 | 回调签名 Token（1-32 位字母或数字） |
| `WECOM_CALLBACK_ENCODING_AES_KEY` | 无 | 回调 AES Key（43 位字母或数字） |
| `LLM_PROVIDER` | `mock` | `mock` 或 `openai-compatible` |
| `LLM_BASE_URL` / `LLM_MODEL` | Ollama 示例值 | `openai-compatible` 时必填 |
| `LLM_API_KEY` | 空 | 可空，兼容本地 Ollama |
| `LLM_SYSTEM_PROMPT` | 简洁客服助手提示 | 单轮系统提示词 |

`.env` 被 Git 忽略；真实密钥只填写在本机或部署环境，不进入仓库。示例见 `.env.example`。

### 5.2 运行命令

```powershell
npm run dev        # tsx watch src/server.ts，本地开发
npm test           # 自动化测试
npm run typecheck  # 类型检查
npm run build      # 输出 dist/
npm start          # node dist/server.js
```

### 5.3 对外 HTTP 接口

| 方法与路径 | 条件 | 行为 |
| --- | --- | --- |
| `GET /healthz` | 始终 | 返回 `{ "status": "ok" }` |
| `POST /dev/simulate` | `WECOM_ENABLED=false` 且非 production | JSON `{ "text": "..." }` → `{ "reply": "..." }`，不调用企微 |
| `GET /webhooks/wecom/kf` | `WECOM_ENABLED=true` | 校验签名、解密并返回 `echostr` 明文；缺失参数 400，验签/解密失败 403 |
| `POST /webhooks/wecom/kf` | `WECOM_ENABLED=true` | 解析加密 XML，验签解密后立即返回 200 `success`；格式错误 400，验签失败 403 |

## 6. 微信客服接入

- **凭据**：企业 CorpID + 专用自建应用 Secret（不是旧版系统应用 Secret）。后台需把自建应用配置为微信客服“可调用接口的应用”，并将专用测试客服账号交给 API 管理。
- **后台配置顺序**：接收消息服务器 URL（或可信域名）→ 企业可信 IP → 可调用接口的应用 → API 管理的客服账号。顺序颠倒会分别出现“未配置可信 IP”或“请先设置可信域名/接收消息服务器 URL”的提示，详见接入指南。
- **回调**：`kf_msg_or_event` 只是事件通知，不包含消息正文；正文通过 `sync_msg` 拉取。服务端解析出 `Token` 与 `OpenKfId` 后入队处理。
- **签名与加解密**：SHA1 字典序拼接签名；AES-256-CBC、32 字节 PKCS#7 填充；解密后校验 `receiveid == CorpID`。实现遵循官方[加解密方案](https://developer.work.weixin.qq.com/document/path/90968)。
- **异步应答**：回调 POST 在入队后立即返回 `success`，不在请求内等待模型；GET 验证同步完成，返回无 BOM/换行的明文。
- **拉取**：`gettoken` 缓存在内存并提前 5 分钟刷新；`sync_msg` 用回调 Token 和内存 cursor 拉取，按 `has_more` 循环；同一 `open_kfid` 用 Promise 链串行。
- **过滤**：只处理 `origin=3` 且 `msgtype=text` 的客户文本；启动前的旧消息跳过；`msgid` 进入内存集合去重；模型空回复或失败不发送兜底消息。
- **发送限制**：遵守企微 48 小时/5 条和会话状态限制；`send_msg` 成功仅代表受理，不代表送达。当前不处理 `msg_send_fail` 事件。
- **接口与限制详情**：见 [微信客服接入指南](./docs/wecom-kf-setup.md)。

## 7. 模型适配

适配接口为 `LlmProvider.generateReply(text)`：

- `mock`：返回 `[MOCK] 收到：{text}`，不联网，适合本地和真实企微链路的免费联调。
- `openai-compatible`：请求 `{LLM_BASE_URL}/chat/completions`，单轮 system + user，非流式；30 秒超时；不发送工具、不保存多轮。

模型决策状态：

- 当前选择：**先用 Mock 跑通真实企微链路**。
- 待选便宜模型：推荐候选 `qwen-flash`（阿里云百炼，价格和免费额度以控制台为准）；`deepseek-flash` 也可用，但默认开启思考模式，接入时需关闭思考；`GLM-4.7-Flash` 可作为免费试水候选。最终选型确定后须在此登记。

## 8. 公网入口：Cloudflare Tunnel

### 8.1 已落地内容

- 本机 `cloudflared` 版本：`2026.12.2`，来自 Cloudflare 官方发布，已通过 Windows Authenticode 签名校验（签名者 `Cloudflare, Inc.`）。
- 本地路径：`%LOCALAPPDATA%\wocom-smart-customer\bin\cloudflared.exe`（不在仓库中）。
- SHA-256：`6957105ACAF646BD45A85F651057BDE93738A7124DC41D6324F8ABFE530A7264`。
- 使用的隧道模式：**Cloudflare Quick Tunnel（临时、免账号）**，指向本机 `http://127.0.0.1:3100`。
- 启动命令（恢复时复用）：

```powershell
& "$env:LOCALAPPDATA\wocom-smart-customer\bin\cloudflared.exe" `
  tunnel --url http://127.0.0.1:3100 --no-autoupdate --protocol http2
```

> 注意：当前使用的是 Quick Tunnel，不是 Named Tunnel。Named Tunnel 需要 Cloudflare 账号和自有域名，尚未启用；具备条件后按下节升级。

### 8.2 临时入口与本轮状态

- 上一轮临时公网地址（已失效）：`https://doug-obtained-legends-herbs.trycloudflare.com`。每次重启隧道都会生成新地址，旧地址不可继续使用。
- 上一轮回调 URL（已失效，未在企微后台保存）：`https://doug-obtained-legends-herbs.trycloudflare.com/webhooks/wecom/kf`
- 当前状态（2026-12-31 15:10 CST）：**恢复联调中，等待 Cloudflare Quick Tunnel 限流解除**。3100 实例已以真实模式运行、模型为 Mock；`.env` 中四项企微凭据已填写并通过格式校验；3000 端口本地 Mock 开发实例保持运行。当前尚无有效的公网回调 URL。
- 2026-12-31 限流记录：15:00:26、15:02:06、15:08:30 CST 三次创建 Quick Tunnel 均在 provisioning 阶段返回 `HTTP 429`；按约 10/20/30 分钟退避等待后再试。该问题为 Cloudflare 无账号 Quick Tunnel 的 IP 级创建限流，不代表应用配置错误。
- 2026-12-30 已验证记录：`cloudflared` 曾成功注册隧道连接，域名约在启动 11 分钟后由公共 DNS 解析到 Cloudflare 边缘 IP；经 Cloudflare 边缘与外部网络访问 `/healthz` 均返回 200，`POST /dev/simulate` 返回 404；当时企微未启用，回调路由按预期返回 404。
- 2026-12-30 已知问题：Cloudflare 社区反馈新 Quick Tunnel 域名可能延迟数分钟到十余分钟才出现在 DNS；期间会出现 NXDOMAIN。处理方式是保持隧道进程运行、避免反复重启，等公共 DNS 能解析后再验证/配置回调。参见 [cloudflared issue #1835](https://github.com/cloudflare/cloudflared/issues/1835)。
- 后续步骤：Quick Tunnel 分配新 URL → 等待公共 DNS 解析并验证 `/healthz` → 管理员在「设置 API 接收」填入 `https://<新域名>/webhooks/wecom/kf` 并保存，服务返回验签成功 → 在应用「企业可信 IP」加入当前出口 IP → 回到「可调用接口的应用」选择自建应用 → 将专用测试客服账号加入 API 管理 → 获取客服二维码/链接并用微信测试。

### 8.3 引入原因与风险

引入原因：真实企业微信回调要求公网 HTTPS 地址，本机开发环境没有公网 IP/域名；Quick Tunnel 可零成本、无账号地提供临时 HTTPS 入口，适合首轮真机联调。

风险与边界：

- 无可用性保证，URL 每次重启变化；仅用于测试，不用于生产。
- 隧道进程停止或电脑休眠会导致回调不可达。
- 当前公网入口实例使用 `NODE_ENV=production`，不挂载 `/dev/simulate`，避免模拟接口暴露；真实回调仍必须通过签名校验和解密。
- 本机出口 IP（企微 API 调用方）在 2026-12-31 15:00 核对为 `117.64.68.240`（较 2026-12-30 的 `15.152.191.164` 已变化）；需在企业可信 IP 中配置当前值。隧道本身不改变该出口 IP。
- Cloudflare 边缘终止 TLS，能看到回调请求的元数据及密文；本机到企微/模型的出站请求不经过隧道。
- 已知 Quick Tunnel DNS 发布延迟与创建限流（HTTP 429）；若需要稳定入口，应升级 Named Tunnel 或使用公网服务器部署。

### 8.4 Named Tunnel 升级路径（待采用）

当具备 Cloudflare 账号和自有域名时：

1. 在 Cloudflare 托管域名并创建 Named Tunnel；
2. 为该隧道配置指向 `http://127.0.0.1:3100` 的 ingress 和固定子域名 DNS；
3. 使用 `cloudflared tunnel run` 或 Windows 服务方式常驻；
4. 将本文“当前隧道模式/入口地址”更新，并把新回调 URL 更新到企微后台。

Named Tunnel 能解决随机 URL 和 Quick Tunnel DNS 延迟问题，但仍需要保持本机/服务器和隧道进程在线；正式规模运行更建议部署到公网服务器。

## 9. 安全与数据处理

- 密钥只放 `.env` / 部署环境，`.env` 已被忽略；`.env.example` 不含真实值。
- 回调接口只接受有效签名并校验 CorpID；不依赖来源 IP，也不在日志打印 Token、Secret、API Key 或消息正文。
- 日志包含事件名、消息 ID、客服账号 ID、错误码等排障字段。
- 模拟接口只在非 production 且未启用企微时存在；默认监听 `127.0.0.1`。
- 当前为内存状态、不保存聊天内容；重启、进程异常和未开启回调期间的边界见产品设计和技术限制。
- 公网入口经 Cloudflare 临时隧道；若处理真实客户数据，需评估第三方网络路径和企业合规要求。

## 10. 测试与验证

自动化测试命令：

```powershell
npm test
npm run typecheck
npm run build
```

测试覆盖（12 个测试）：

- 官方样例的签名与 AES 解密向量、篡改签名、错误 CorpID、非法 EncodingAESKey。
- Mock/真实模式切换、生产环境隐藏模拟接口。
- 回调 URL 验证、无效签名拒绝。
- 回调慢模型场景下先应答、分页/空页继续、旧消息/非客户消息过滤、重复 `msgid` 去重。
- WeCom API 客户端请求格式、token 缓存、42001 刷新重试。
- OpenAI 兼容模型请求格式。

已验证的本地手工步骤：

- `GET /healthz` → `{"status":"ok"}`。
- `POST /dev/simulate` 中文消息 → `{"reply":"[MOCK] 收到：你好，我想咨询一下"}`。
- 模拟模式下 `/webhooks/wecom/kf` → 404。
- 3100 公网入口实例：2026-12-30 验证过 `/healthz` 200、`/dev/simulate` 404、企微未启用时回调 404。
- 2026-12-31 重启 3100 真实模式实例（Mock 模型）：`/healthz` 200、`/dev/simulate` 404、无参数回调 GET 400；本地回调路由已激活，公网回调待隧道恢复。

真实微信客服端到端联调尚未完成，当前阻塞为 Quick Tunnel 429 限流；之后还需企微后台完成回调 URL 保存、企业可信 IP、可调用接口应用和 API 管理测试客服账号。

## 11. 已知限制与技术债

- 状态只在内存中：cursor、msgid 去重、处理队列均不持久化；重启不补发，且只处理启动后的新消息。
- 单进程设计，不支持多实例并发消费同一客服账号。
- 不自动重试网络错误/5xx，不处理发送失败事件，不做投递确认。
- 仅支持纯文本、单轮、Mock/OpenAI 兼容同步对话；无业务提示词和输出策略。
- 无后台管理界面、无监控告警、无生产部署脚本和 HTTPS 终止配置。
- 临时隧道不是生产入口；Quick Tunnel 存在域名发布延迟、创建限流（HTTP 429）和随机域名问题。

后续建议按优先级：

1. 获取企微配置，完成真实回调与真实微信会话验证；
2. 选定便宜模型并切换（候选见第 7 节）；
3. 需要稳定测试或上线时，升级 Named Tunnel 或部署到公网服务器；
4. 再按产品阶段补持久化、失败重试、状态追踪、业务提示词和知识库。

## 12. 技术决策与变更记录

| 日期 | 编号 | 变更/决策 | 原因与影响 |
| --- | --- | --- | --- |
| 2026-12-30 | TD-001 | 建立 Node.js + TypeScript + Express 5 薄后端，运行时依赖仅 `express`、`fast-xml-parser` | 降低 MVP 基础设施复杂度，同时保留类型检查；不引入数据库和大型框架 |
| 2026-12-30 | TD-002 | 微信客服接入采用“回调验签解密 → 立即应答 → 异步 `sync_msg` → 模型 → `send_msg`” | 回调是通知而非正文，且回调有 1 秒/5 秒时限；避免在回调请求内等待模型 |
| 2026-12-30 | TD-003 | 状态与去重先放内存，不持久化 | 符合薄 MVP 范围；代价是重启丢状态、停机消息不补发，后续升级需替换 |
| 2026-12-30 | TD-004 | 模型层采用 `mock` 与 OpenAI 兼容双实现，当前先用 Mock 联调企微 | 不买 API 也能验证真实微信收发；实际模型选型待定 |
| 2026-12-30 | TD-005 | 引入 Cloudflare Tunnel 作为临时公网回调入口：本机用户目录安装 `cloudflared`，当前采用 Quick Tunnel（HTTP/2）指向 `127.0.0.1:3100` | 本地无公网 IP/域名时可获得临时 HTTPS；Named Tunnel 因缺少账号/域名尚未启用，属于后续升级方向 |
| 2026-12-30 | TD-006 | 公网入口使用独立进程（`NODE_ENV=production`、3100 端口），与 3000 端口本地 Mock 开发实例分离 | 避免将 `/dev/simulate` 暴露到公网；真实回调只经 3100 进入。属于首轮联调的临时拓扑 |
| 2026-12-31 | TD-007 | 记录企业微信后台的强制配置依赖并重排接入步骤：配置接收消息服务器 URL/可信域名 → 企业可信 IP → 可调用接口的应用 → API 管理的客服账号 | 后台实际校验导致“先选可调用应用”会提示未配置可信 IP，而可信 IP 又要求先有接收 URL/可信域名；接入指南已据此调整 |

后续新增技术变更时，按相同格式追加记录，并同步更新本文相关章节。
