# 微信客服接入指南（MVP）

本文记录本项目接入企业微信「微信客服」所需的后台配置、密钥、回调与接口约束。具体后台名称可能随企业微信版本调整，以管理后台实际页面和官方文档为准。

## 1. 官方资料

- [微信客服概述](https://developer.work.weixin.qq.com/document/path/94638)
- [接收消息和事件](https://developer.work.weixin.qq.com/document/path/94670)
- [发送消息](https://developer.work.weixin.qq.com/document/path/94677)
- [发送欢迎语等事件响应消息](https://developer.work.weixin.qq.com/document/path/95122)
- [获取 access_token](https://developer.work.weixin.qq.com/document/path/91039)
- [回调配置](https://developer.work.weixin.qq.com/document/path/90930)
- [加解密方案说明](https://developer.work.weixin.qq.com/document/path/90968)

## 2. 接入前提

- 企业已开通微信客服，并有企业微信管理员权限。
- 准备一个仅用于测试的微信客服账号；不要直接把正式客服账号加入 API 管理。
- 准备一个公网可访问的 HTTPS 地址，回调路径为 `/webhooks/wecom/kf`。
- **域名主体要求（2026-12-31 实测）**：若企业已认证，接收消息服务器 URL 的域名 ICP 备案主体必须与当前企业主体相同或有关联，否则后台会拦截保存并提示「域名主体校验未通过，需配置备案主体与当前企业主体相同或有关联关系的域名」。`trycloudflare.com`、`lhr.life` 等临时隧道域名不满足条件，不能用于真实回调。
- 需要使用企业自有或关联的已备案域名，并准备可访问该域名的 HTTPS 入口（例如部署到公网服务器，或将该域名接入 Named Tunnel）。若企业未认证，以管理后台是否允许公网 IP 形式接收回调为准。

本机开发环境目前不具备已备案企业域名，真实回调联调需待域名/服务器条件具备后继续。此前评估过的临时隧道、限流与域名校验记录见 [技术设计文档](../TECHNICAL_DESIGN.md)。

### 关于回调地址

企业微信会从公网访问回调 URL，因此本机 `http://127.0.0.1:3000` 或 `http://localhost:3000` 不能直接作为真实回调地址。已认证企业必须使用备案主体一致或有关联的域名，并通过公网 HTTPS 入口访问到真实模式的后端服务。

## 3. 后台配置步骤

### 3.1 获取企业 ID

企业微信管理后台 →「我的企业」→「企业信息」→「企业 ID」。

对应环境变量：`WECOM_CORP_ID`。

### 3.2 创建专用自建应用并获取 Secret

应用管理 → 自建 → 创建应用。创建后：

- 记录应用的 `AgentId`（仅用于核对，本项目暂不需要单独配置）。
- 查看并记录应用 `Secret`，对应环境变量：`WECOM_APP_SECRET`。
- 确保应用处于启用状态。
- 如果后续使用接待人员，确保其在该应用的可见范围内。

> 这里的 Secret 是自建应用的 Secret。自 2023-12-01 起，不再支持通过旧版系统应用 Secret 调用微信客服接口。

### 3.3 配置回调地址（必须先完成）

> **重要顺序：** 企业微信后台存在前置依赖：未配置「可信域名」或「接收消息服务器 URL」时，不能配置企业可信 IP；未配置企业可信 IP 时，不能把自建应用选为「可调用接口的应用」。因此请按 3.3 → 3.4 → 3.5 的顺序操作，不要先去选「可调用接口的应用」。
>
> **域名要求：** 已认证企业的回调域名必须已完成 ICP 备案，且备案主体与企业主体相同或有关联；否则保存时报「域名主体校验未通过」。临时隧道域名无法继续。

进入自建应用 →「接收消息」→「设置 API 接收」，填写：

| 配置项 | 说明 | 环境变量 |
| --- | --- | --- |
| URL | `https://<企业已备案域名>/webhooks/wecom/kf` | 无（在后台填写） |
| Token | 后台随机生成或自定义，1-32 位字母或数字 | `WECOM_CALLBACK_TOKEN` |
| EncodingAESKey | 后台随机生成，43 位字母或数字 | `WECOM_CALLBACK_ENCODING_AES_KEY` |

操作顺序：

1. 确保 `.env` 中的 `WECOM_CORP_ID`、`WECOM_APP_SECRET`、`WECOM_CALLBACK_TOKEN`、`WECOM_CALLBACK_ENCODING_AES_KEY` 已填写，`WECOM_ENABLED=true`，公网 HTTPS 入口（如隧道）已启动，服务正在运行。
2. 在后台生成 Token 和 EncodingAESKey 后，先复制到 `.env`，确保后台与服务使用的 Token、EncodingAESKey、CorpID 完全一致。
3. 在后台填入 URL 并点击保存。企业微信会立即发起一次 GET 验证，只有服务返回正确的明文 `echostr` 才算保存成功。
4. 保存成功后再进入 3.4。若保存失败，先按第 8 节排查，不要反复尝试后续步骤。

### 3.4 配置企业可信 IP

前置条件：已完成 3.3 并成功保存回调配置；如果页面仍提示「请先设置可信域名或设置接收消息服务器 URL」，请返回 3.3。

在应用详情的「企业可信 IP」中添加服务器实际访问企业微信接口的公网出口 IP，并保存。2026-12-31 本机联调时检测到的出口 IP 为 `117.64.68.240`；出口 IP 可能随网络变化，正式环境应使用固定公网 IP。如果后续接口返回 60020，需要重新核对并更新。

### 3.5 将自建应用配置为微信客服可调用接口的应用

在完成 3.3 和 3.4 后，进入应用管理 →「微信客服」→ 点击「API」→「可调用接口的应用」→ 选择刚才创建的自建应用。

此时页面应能正常保存；如果仍提示未配置可信 IP，请检查 3.4 是否已保存成功。未完成这一步时，调用 `kf/sync_msg`、`kf/send_msg` 等接口通常会被拒绝。

### 3.6 设置通过 API 管理的客服账号

在「微信客服」→「通过 API 管理微信客服账号-企业内部开发」中，只添加一个**专用测试客服账号**。

设置成功后：

- 该客服账号的客户消息和接待人员消息/事件会通过 API 回调；
- 该账号原先在官方后台配置的原生接待规则会暂时不生效；
- 需要通过本服务或 API 来收发消息，否则客户可能无人接待。

因此不要直接接管正式客服账号。测试完成、准备切换正式账号前，应再次确认业务接管方案。

### 3.7 检查接待人员可见范围

如果客服账号对应的接待人员不在自建应用可见范围内，接口可能返回错误码 60030。进行 API 接管测试时，应将相关接待人员加入应用可见范围，或使用不需要接待人员的专用测试配置。

### 3.8 获取测试客服入口

在微信客服管理后台获取该测试客服账号的客服链接或二维码。用微信扫码或点击链接进入客服会话后发送文本消息，才属于真实的“微信添加企微客服并发起咨询”测试。

## 4. 环境变量对应关系

```env
WECOM_ENABLED=true
WECOM_CORP_ID=<企业 ID>
WECOM_APP_SECRET=<自建应用 Secret>
WECOM_CALLBACK_TOKEN=<接收消息配置的 Token>
WECOM_CALLBACK_ENCODING_AES_KEY=<接收消息配置的 EncodingAESKey>
```

无需购买模型 API 也可以先把 `LLM_PROVIDER=mock`，验证真实微信客服收消息和发消息链路；此时客户收到的回复会带有 `[MOCK]` 前缀，只适合测试账号。

完整配置项见项目根目录 [`.env.example`](../.env.example)。

## 5. 回调机制与格式

### 5.1 回调不是消息正文

客户发送消息、接待人员回复或发生会话事件时，企业微信向回调 URL 发送的是 `kf_msg_or_event` 事件通知，只包含：

- `Token`：用于调用 `sync_msg` 拉取消息的临时凭证，10 分钟内有效；
- `OpenKfId`：有新消息的客服账号 ID。

真正的消息正文需要通过 `kf/sync_msg` 主动拉取。发送回复也不能放在回调响应里，而要调用 `kf/send_msg`。

### 5.2 回调验证 GET

```text
GET /webhooks/wecom/kf?msg_signature=...&timestamp=...&nonce=...&echostr=...
```

处理要求：

1. 使用配置的 Token、`timestamp`、`nonce`、`echostr` 计算签名并与 `msg_signature` 比较。
2. 用 EncodingAESKey 解密 `echostr`。
3. 校验解密得到的 `receiveid` 等于企业 CorpID。
4. 在 1 秒内返回解密后的明文，不带引号、BOM 或换行。

本项目使用 `src/wecom/crypto.ts` 完成签名、AES-256-CBC 解密和 CorpID 校验。

### 5.3 回调事件 POST

请求体是加密 XML，外层格式类似：

```xml
<xml>
  <ToUserName><![CDATA[企业CorpID]]></ToUserName>
  <AgentID><![CDATA[1000002]]></AgentID>
  <Encrypt><![CDATA[加密后的消息]]></Encrypt>
</xml>
```

签名参数 `msg_signature`、`timestamp`、`nonce` 在 URL 查询参数中。解密后的明文事件 XML 类似：

```xml
<xml>
  <ToUserName><![CDATA[企业CorpID]]></ToUserName>
  <CreateTime>1700000000</CreateTime>
  <MsgType><![CDATA[event]]></MsgType>
  <Event><![CDATA[kf_msg_or_event]]></Event>
  <Token><![CDATA[拉取消息用Token]]></Token>
  <OpenKfId><![CDATA[wkxxxxxxx]]></OpenKfId>
</xml>
```

本项目在验证和解析后立即返回 HTTP 200 纯文本 `success`，再在后台串行处理该 `open_kfid` 的拉取、模型调用和发送。

### 5.4 签名与加解密规则

- 签名：`sha1(sort(token, timestamp, nonce, msg_encrypt))`，四项按字典序排序后拼接，结果转小写十六进制。
- 密钥：`AESKey = Base64_Decode(EncodingAESKey + "=")`，得到 32 字节。
- 加密：AES-256-CBC，IV 为 AESKey 前 16 字节，PKCS#7 填充至 32 字节倍数。
- 明文结构：`random(16B) + msg_len(4B 网络字节序) + msg + receiveid`。
- `receiveid` 在本项目场景下必须等于企业 CorpID。

## 6. 服务端接口格式

以下接口由后端调用企业微信，基础地址为 `https://qyapi.weixin.qq.com`。

### 6.1 获取 access_token

```http
GET /cgi-bin/gettoken?corpid=ID&corpsecret=SECRET
```

使用企业 CorpID 和专用自建应用 Secret。`expires_in` 通常为 7200 秒。本项目会在内存中缓存并提前刷新，发生 40014/42001 时刷新一次。token 不会写入日志。

### 6.2 读取消息

```http
POST /cgi-bin/kf/sync_msg?access_token=ACCESS_TOKEN
Content-Type: application/json
```

请求体示例：

```json
{
  "cursor": "上一次返回的 next_cursor",
  "token": "回调事件中的 Token",
  "limit": 1000,
  "open_kfid": "wkxxxxxxx"
}
```

要点：

- 首次拉取可不传 `cursor`；回调事件中的 `Token` 有效期约 10 分钟。
- 可读取最近 3 天的消息和事件；`next_cursor` 用于增量拉取，应保存后下次传入。
- 必须按 `has_more` 决定是否继续，不能仅凭 `msg_list` 为空就停止。
- `origin=3` 为微信客户发送的消息，4 为系统事件消息，5 为接待人员在企业微信客户端发送的消息。本项目只回复 `origin=3` 的文本消息，并忽略其他来源。
- 实现仅在内存保存 cursor；服务重启后会重新从最近 3 天内拉取，并跳过启动之前的旧消息。

### 6.3 发送消息

```http
POST /cgi-bin/kf/send_msg?access_token=ACCESS_TOKEN
Content-Type: application/json
```

文本消息请求体示例：

```json
{
  "touser": "客户 external_userid",
  "open_kfid": "wkxxxxxxx",
  "msgtype": "text",
  "text": {
    "content": "您好，请问有什么可以帮您？"
  }
}
```

重要限制：

- 仅当客户处于「新接入待处理」或「由智能助手接待」状态时可发送；
- 客户主动发消息后 48 小时内，最多可发 5 条；客户继续发消息后可再次下发；
- 文本内容最长 2048 字节，超出会被截断；
- `send_msg` 返回成功只表示接口受理，不代表最终送达；发送失败事件会通过 `sync_msg` 返回。当前 MVP 暂不处理这类失败事件。

本项目对每条客户文本最多生成并发送一条回复，由内存去重集合避免重复回调导致重复回复。

## 7. 上线前检查清单

- [ ] 使用专用测试客服账号，并确认原生接待规则的影响。
- [ ] `WECOM_APP_SECRET` 来自专用自建应用。
- [ ] 回调域名已完成 ICP 备案，备案主体与企业主体相同或有关联。
- [ ] 回调 URL 公网 HTTPS 可访问。
- [ ] 后台 Token / EncodingAESKey 与 `.env` 完全一致。
- [ ] 先保存回调配置，且 GET 验证成功。
- [ ] 再保存企业可信 IP（检查出口 IP 是否为最新值）。
- [ ] 再将自建应用配置为「可调用接口的应用」。
- [ ] 再将测试客服账号加入 API 管理，并确认接待人员可见范围。
- [ ] 获取测试客服链接或二维码。
- [ ] 先用 `LLM_PROVIDER=mock` 验证真实企微收发链路。
- [ ] 再切换本地 Ollama 或 DeepSeek，验证模型回复。
- [ ] 不把 `.env`、Secret、API Key 提交到仓库或发到公开聊天。

## 8. 常见问题

- **选择「可调用接口的应用」时提示应用未配置可信 IP**：这是前置依赖，不是应用本身故障。先按 3.3 配置并保存接收消息服务器 URL，再按 3.4 配置企业可信 IP，最后回到 3.5 选择该应用。
- **配置企业可信 IP 时提示先设置可信域名或接收消息服务器 URL**：先完成 3.3 并确保回调配置保存成功；如果回调保存失败，优先检查服务是否真实模式运行、公网 URL 是否可达、Token/EncodingAESKey/CorpID 是否一致。
- **保存回调 URL 时提示「域名主体校验未通过，需配置备案主体与当前企业主体相同或有关联关系的域名」**：当前使用域名不满足企业微信的主体校验要求，通常是临时隧道域名或第三方域名。已认证企业需改用本企业或关联主体备案的域名；请勿继续尝试随机隧道域名。
- **回调保存时验证失败**：检查服务是否在运行、URL 路径是否为 `/webhooks/wecom/kf`、Token/EncodingAESKey/CorpID 是否与后台一致、隧道是否把请求转发到服务端口。
- **能收到回调但拉取消息报错**：检查自建应用是否配置为可调用接口应用、客服账号是否加入 API 管理、应用 Secret 是否正确。
- **接口返回 60020**：配置企业可信 IP。
- **接口返回 60030**：检查接待人员是否在应用可见范围内。
- **本地模拟接口 404**：确认 `WECOM_ENABLED=false` 且 `NODE_ENV` 不是 `production`。
- **发送报错或客户收不到回复**：检查是否超过 48 小时或 5 条限制、客服账号是否仍处于 API 可回复状态；MVP 不会自动重试或兜底发送。
