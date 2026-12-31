# 开发交接文档（下个会话起点）

> 更新时间：2026-12-31 16:50 CST
> 项目目录：`D:\Dsworkstack\wocom-smart-customer`
> GitHub 仓库：https://github.com/MengFan-YY/wocom-smart-customer （public，`main` 分支）
> 下一步方向：**暂不接企业微信，用模拟入口继续做真实模型 API、输出限制/预设，知识库待定**

## 1. 一句话现状

薄 MVP 已完成并通过本地验证：节点服务、模拟消息、微信客服回调加解密与真实 API 客户端代码都在，12 个测试、类型检查和构建通过。

真实企业微信接入**不是代码没写完，而是被企业微信后台的域名主体校验卡住**：已认证企业的回调域名必须使用备案主体与公司一致或关联的域名。用户已明确“先暂停企微接入”，下一步准备在 `WECOM_ENABLED=false`、`LLM_PROVIDER=mock` 的本地模拟模式下，先接入真实大模型 API，并梳理输出限制、后加工和“预设”的设计。

**下个会话先做需求澄清，不要直接写代码。**

## 2. 文档阅读顺序

1. 本文
2. [产品设计文档](./PRODUCT_DESIGN.md) — 产品定位、首版边界、后续路线
3. [技术设计文档](./TECHNICAL_DESIGN.md) — 架构、模块、端口/模式、Cloudflare 与企微约束、TD-001～TD-009 技术决策
4. [README.md](./README.md) — 启动、配置、curl 示例、已知限制
5. [微信客服接入指南](./docs/wecom-kf-setup.md) — 后续重启企微接入时看，当前阶段不需要动
6. `.agents/skills/grilling/SKILL.md` — 用户上次用了 `/grilling`，要求先梳理思路；当前 DSH profile 无法通过 `skill` 工具加载它，可直接读取文件

项目根目录的 `AGENTS.md` 是用户加入的协作规范（简体中文、测试、高风险操作确认等），继续遵守。

## 3. 已完成内容

### 3.1 薄 MVP 代码

- Node.js + TypeScript + Express 5，运行时依赖仅 `express`、`fast-xml-parser`。
- `GET /healthz`：健康检查。
- `POST /dev/simulate`：仅 `WECOM_ENABLED=false` 且 `NODE_ENV !== production` 时可用，接收 `{"text":"..."}`，当前直接调用 LLM 并返回 `{"reply":"..."}`。
- `GET/POST /webhooks/wecom/kf`：仅 `WECOM_ENABLED=true` 时启用；完成验签、AES 解密、URL 验证、立即 ACK `success`，然后异步 `sync_msg` → 过滤微信客户文本 → 内存去重 → 模型 → `send_msg`。
- `gettoken` 内存缓存及 40014/42001 刷新重试；`sync_msg` 分页、游标；`send_msg` 文本发送。
- 过滤启动前旧消息、按 `msgid` 去重、同 `open_kfid` 串行队列。
- 模型层：`mock` 与 `openai-compatible` 两种 provider；当前配置使用 `mock`。
- 12 个自动化测试通过，`npm run typecheck`、`npm run build` 通过。

关键源码：`src/app.ts`、`src/config.ts`、`src/flow.ts`、`src/llm.ts`、`src/server.ts`、`src/wecom/*`；测试在 `test/*.test.ts`。

### 3.2 文档与提交

- 已提交并推送到 `origin/main`；交接前最新提交为 `2951873 chore: add Matt Pocock agent skills`（这次新增本文档后会有新提交）。
- 已有文档：`PRODUCT_DESIGN.md`、`TECHNICAL_DESIGN.md`、`docs/wecom-kf-setup.md`、`README.md`。
- 技术设计文档已记录 TDs：Node/TS/Express、薄接入架构、内存状态、Mock/OpenAI 兼容模型、Cloudflare Tunnel、3100 独立实例、企微后台配置顺序、域名主体校验限制、Agent Skills 引入。

## 4. 企业微信：当前阻塞与结论（不要重复踩坑）

### 4.1 当前阻塞

企业微信企业已认证时，接收消息服务器 URL 的域名必须：

- 已完成 ICP 备案；
- 备案主体与当前企业主体相同或有关联关系。

否则后台保存会直接失败：

> 域名主体校验未通过，需配置备案主体与当前企业主体相同或有关联关系的域名

`trycloudflare.com`、`lhr.life` 等随机隧道域名均不满足；用户已经实测保存失败。Cloudflare Quick Tunnel 还遇到持续 429 限流；localhost.run 最终拿到了 200 但被域名主体校验拦截。**免费随机隧道方案已经停止，不要继续尝试。**

### 4.2 正确后台顺序

`设置接收消息服务器 URL / 可信域名` → `企业可信 IP` → `可调用接口的应用` → `通过 API 管理客服账号` → `获取测试客服入口`。

之前先点「可调用接口的应用」会提示未配置可信 IP；可信 IP 又要求先配置 URL/可信域名。这个依赖顺序已写入接入指南。

### 4.3 目前本地已有的企微配置

- 用户是企微管理员，已把 CorpID、自建应用 Secret、回调 Token、EncodingAESKey 填进本地 `.env`；这四项均为真实值，**绝不能提交或打印到聊天**。
- 之前还核对过本机公网出口 IP 为 `117.64.68.240`（2026-12-31 15:00 左右），出口 IP 可能变化；后续重启企微接入时再重新核对。
- 用户手头没有公网服务器，公司是否有可用备案域名还不确定，需要向 IT 确认。可行路线只有：企业备案域名 + 公网服务器部署，或企业备案域名 + Cloudflare Named Tunnel（需 Cloudflare 账号、DNS 权限、企业 IT 同意），或换未认证测试企业做原型（仅测试环境，以企微后台实际校验为准）。

## 5. 下一阶段目标与未决问题

用户在 2026-12-31 16:34 左右的最新意图：

> 先不接企业微信，把企微部分放着，继续用 `/dev/simulate` 模拟入口；先接入真实大模型 API，梳理模型输出限制和后加工、预设之类的思路（知识库之类的也先讨论）。

下面是**尚未确认**的事项；下个会话应先按 `grilling` 技能的格式逐题澄清，未达成共识前不要动代码：

1. **真实模型供应商与 Key**：推荐候选 `qwen-flash`（阿里云百炼，2026-12-31 核对：短对话档输入约 ¥0.15/百万 tokens、输出约 ¥1.5/百万 tokens；新用户免费额度、地域和活动以控制台为准）；`deepseek-flash` 也是官方模型（空闲约 ¥1/¥4，高峰约 ¥2/¥8 每百万输入/输出；默认开启思考模式，要关闭以降低延迟/费用）；`GLM-4.7-Flash` 官方价格页标为免费，可试水但配额/稳定性以平台为准。价格可能变化。
2. **“预设”具体指什么**：是 system prompt 人设/风格、场景化提示词包、模型参数（温度、max tokens、非思考模式），还是固定回复模板/多套客服角色？未确认。
3. **首个业务场景**：目标客群、典型问题 3～5 个、不该回答的问题、期望语气和长度。目前业务仍不清晰；可先用测试/虚构 FAQ 验证技术链路，或等真实业务资料。
4. **输出限制分层**：技术底线（空回复、超长、异常、格式、兜底）、通用安全过滤（敏感词、提示注入）、业务规则（禁答范围、固定话术、转人工条件）各做到哪一层？此前用户口头倾向“先做技术与格式底线”，但没有形成最终方案。
5. **回复格式与长度**：例如最多字数/字节、纯文本还是允许 Markdown/列表、是否允许链接、失败兜底话术；尚未确定。
6. **模型失败/空回复时**：目前 `/dev/simulate` 返回 502，企微流程只记日志不发送兜底；下一阶段是否统一由共享回复管线返回兜底，需要确认。
7. **知识库是否本期做**：此前用户倾向“先做模型和输出处理，知识库下一阶段”，但最新表述提到“知识库之类的”，需要确认。若做，先要业务文档；轻量方案可先考虑本地关键词/BM25，再评估向量检索，别一开始上向量库。
8. **单轮还是多轮**：当前是单轮、无聊天历史；是否维持到本阶段结束需要确认。
9. **验收方式**：手工 curl？固定问题集/回归样例？可接受的单次回复、费用上限？还没有确定。

此前用户在一次选择中选过“暂时继续用 Mock”“先做技术与格式底线”“知识库下一阶段”，但随后未批准方案就转向了 Agent Skills 引入；最新又提出“先去接入大模型业务 API”。这些只能作为讨论起点，**不要当成最终已批准方案**。

## 6. 当前代码与新需求的差距

现有 `openai-compatible` provider 已能支持基本切换：

```env
LLM_PROVIDER=openai-compatible
LLM_BASE_URL=...
LLM_MODEL=...
LLM_API_KEY=...
```

但为了下一阶段至少要处理：

- `OpenAiCompatibleProvider` 目前只发送 `model`、`messages`、`stream:false`；没有 `max_tokens`、思考模式开关、温度等参数。
- `/dev/simulate` 与企微 `MessageFlow` 各自调用模型，未共享统一“回复管线”；加输出限制/知识库/预设前应先抽出共享服务，避免行为分叉。
- 后处理目前只有 `trim()`；没有长度硬截断、空回复统一策略、兜底文案、敏感词/格式清理、元数据返回等。
- 没有 system prompt 预设包或配置层；目前只有单个 `LLM_SYSTEM_PROMPT` 环境变量。
- 没有知识库、Embedding、检索或聊天历史/会话持久化。
- 没有真实模型调用的评测用例或回归基线。

建议的最小实现边界（需用户确认后才执行）：先用 `LLM_PROVIDER=mock` 保持自动化测试离线；真实 API 通过环境变量切换；先抽共享回复管线，再加技术型输出限制和可配置预设，知识库另开阶段。

## 7. 本机当前状态与敏感信息

2026-12-31 16:49 CST 快照：

- Git 工作区在交接文档写入前是干净的，`main` 与 `origin/main` 同步。
- 端口 `3000`：仍有一个旧的 `npm run dev`（tsx）进程在跑（可能是旧配置加载的 Mock 模式）；下一阶段开始前建议**停止并重启**，以确保读到当前 `.env`。
- 端口 `3100`：空闲。
- 没有 cloudflared / ssh 隧道进程；没有有效的公网回调地址。
- `.env` 当前关键配置：

```env
NODE_ENV=development
HOST=127.0.0.1
PORT=3000
WECOM_ENABLED=true
LLM_PROVIDER=mock
LLM_BASE_URL=http://127.0.0.1:11434/v1
LLM_MODEL=qwen3:4b
```

- `.env` 中 `WECOM_CORP_ID`、`WECOM_APP_SECRET`、`WECOM_CALLBACK_TOKEN`、`WECOM_CALLBACK_ENCODING_AES_KEY` 已有真实值；`LLM_API_KEY` 为空。**不要打印 `.env`，不要提交；`.env` 已被 Git 忽略。**
- 要恢复本地模拟测试，必须先把 `.env` 的 `WECOM_ENABLED` 改为 `false` 并重启开发服务；否则 `/dev/simulate` 不会挂载，会返回 404。
- 本机可执行工具：Node 26.15.1、npm 11.21.3、Git 2.56.1、gh 2.108.0（已登录）、cloudflared 2026.12.2（`%LOCALAPPDATA%\wocom-smart-customer\bin\cloudflared.exe`，当前离线不需要用）；Ollama 未安装。

## 8. Agent Skills 状态

- 已全量安装 `mattpocock/skills` 到 `.agents/skills/`：39 个技能、114 个文件；根目录有 `skills-lock.json`（39 条，来源固定提交 `558baad362af1352fb24c7998d758ba15ed8d581`，安装工具 `skills@1.13.1`）。
- 来源 MIT；未改运行时依赖/业务代码；未运行 `setup-matt-pocock-skills` 等初始化技能。
- 其中 24 个技能设置了 `disable-model-invocation: true`；15 个模型可自动调用。
- 当前 DSH 0.4.0-rc.2 的 `desktop` profile **没有启用文件系统技能提供方**：在当前会话和新建子代理里调用 `skill("tdd")` 都返回未知，所以不要假定 DSH 能自动加载它们。
- `skills` CLI 列出的安装目标为 Codex、GitHub Copilot；如果想在 DSH 中使用，需要单独在 profile 中启用 `@deepseek-ai/dsh-skill-filesystem`（DSH profile 配置变更，本次未做）。
- 用户点过 `/grilling`；可以直接阅读 `.agents/skills/grilling/SKILL.md` 按轮次提问。不要修改 DSH profile，除非用户明确要求。

## 9. 下个会话建议步骤

1. 读本文和 README/技术设计文档，运行只读状态检查：`git status -sb`。
2. 确认继续方向：**先不碰企业微信**；在 `.env` 将 `WECOM_ENABLED` 设为 `false`，重启 `npm run dev`，验证：

   ```powershell
   Invoke-RestMethod -Method Get -Uri 'http://127.0.0.1:3000/healthz'
   $body = @{ text = '你好' } | ConvertTo-Json
   Invoke-RestMethod -Method Post -Uri 'http://127.0.0.1:3000/dev/simulate' -ContentType 'application/json; charset=utf-8' -Body ([System.Text.Encoding]::UTF8.GetBytes($body))
   ```

3. 使用 grilling 方式确认第 5 节的未决问题，特别是模型供应商/Key、“预设”含义、业务场景、输出限制和知识库是否本期做。**在用户明确确认前不要改代码。**
4. 达成共识后实现，并同步更新 `TECHNICAL_DESIGN.md`（新增 ADR）与 `PRODUCT_DESIGN.md`（如范围变化）、运行测试、提交并推送。

### 可直接粘贴到新会话的开场白

```text
继续 wocom-smart-customer 项目。先阅读 HANDOFF.md、PRODUCT_DESIGN.md、TECHNICAL_DESIGN.md 和 README.md。

当前决定：先不接入企业微信，继续用本地模拟入口 /dev/simulate。先按 grilling 方式帮我理清：接入真实大模型 API 替换 mock、模型输出限制/后加工、提示词预设、知识库是否本期做的思路。先不要改代码，等我们达成一致并确认方案后再实施。

注意：本地 .env 里有真实企微凭据，不要打印或提交；开始前把 WECOM_ENABLED 切回 false 并重启 dev 服务。Agent skills 已在 .agents/skills，但当前 DSH profile 不能通过 skill 工具加载，可按需直接读文件。
```
