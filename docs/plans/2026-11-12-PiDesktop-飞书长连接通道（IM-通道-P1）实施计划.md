# PiDesktop 飞书长连接通道（IM 通道 P1）实施计划

> 依据：`docs/IM通道调研（成熟Agent实现与PiDesktop方案）.md` 第 6/7 节（该调研文档已于 2026-12-11 删除，结论摘要见 `docs/迭代记录/2026-11.md` 的「IM 通道预研」条目）；已与用户对齐 4 项决策。
> 本计划自包含，实施者可只凭本文完成工作。

## 0. 决策（已与用户确认）

| 问题 | 决定 |
| --- | --- |
| IM 会话默认权限 | `workspace`（写工作区自动放行，bash/ssh/浏览器逐次确认）；可在设置页改 |
| 会话映射 | **每个飞书会话（私聊/群）各自一个独立 PiDesktop 话题**，首个消息自动建会话，之后按 `sessionPath` 复用 |
| 本批范围 | **只做私聊**（`chat_type === "p2p"`）；群聊事件记日志后丢弃，P1.5 再做 |
| 审批呈现 | **卡片按钮 + `/allow` `/deny` 文本指令双通道**（卡片正文里同时写出指令码作为回退） |

## 1. 目标与非目标

**目标**：PiDesktop 内置「飞书消息通道」——用户在飞书私聊机器人，消息进入对应的 PiDesktop 话题，Agent 用本机工具干活，答案回到飞书；工具需要确认时在飞书出审批卡片，手机点一下即可。

**非目标（本批不做）**：群聊/@提及、图片与文件双向、飞书卡片流式（CardKit `streaming_mode`）、配对码审批 UI、其他平台（Telegram/Slack）、开机自启、消息队列持久化跨重启。

## 2. 关键事实（已从官方 SDK 源码与官方文档核实）

### 2.1 长连接协议（来源：`larksuite/node-sdk` 的 `ws-client/*.ts` 官方实现）
- 握手：`POST https://open.feishu.cn/callback/ws/endpoint`，body `{AppID, AppSecret}`，header `locale: zh`；响应 `{code, data:{URL, ClientConfig:{PingInterval, ReconnectCount, ReconnectInterval, ReconnectNonce}}, msg}`；`URL` 的 query 里带 `device_id` 与 `service_id`。
- 帧：protobuf `pbbp2.Frame`，字段 `1 uint64 SeqID`、`2 uint64 LogID`、`3 int32 service`、`4 int32 method`（0=control，1=data）、`5 repeated Header{1 string key, 2 string value}`、`8 bytes payload`。
- 心跳：每 `PingInterval` 秒发一帧 `{headers:[{key:"type",value:"ping"}], service:Number(service_id), method:0, SeqID:0, LogID:0}`；收到 control 帧 `type=pong`（payload 是 JSON）时更新 Ping/Reconnect 配置。
- 事件帧：`method=1`，headers 含 `type=event`、`message_id`、`sum`、`seq`、`trace_id`；分片按 `message_id` 聚合（`seq` 从 0，`sum` 为片数），拼完 `JSON.parse` 得到事件体。
- 回执（ACK）：**把收到的同一帧原样回发**，追加 header `{key:"biz_rt", value:"<耗时ms>"}`，payload 换成 `JSON.stringify({code:200, data?: base64(处理结果)})`。不回 ACK 平台会重投。
- 卡片回调：同一连接上 `type=card` 的帧，payload 是 `card.action.trigger` 回调体；ACK 的 `data` 字段放 `base64(JSON.stringify({toast?, card?}))`，即可就地提示/换卡。
- 重连：`close/error` 后按 `ReconnectInterval × (随机抖动 ReconnectNonce)` 退避重连；加「3×PingInterval 无任何入站帧 ⇒ terminate 并重连」看门狗（官方 SDK 的 `pingTimeout` 同思路）。

### 2.2 OpenAPI（官方文档）
- 取 token：`POST /open-apis/auth/v3/tenant_access_token/internal`，body `{app_id, app_secret}` → `{code, tenant_access_token, expire}`；有效期 2h，剩余 <30min 才会换新。
- 发消息：`POST /open-apis/im/v1/messages?receive_id_type=chat_id`，body `{receive_id, msg_type, content}`（`content` 是 JSON 字符串）；`msg_type=text` 时 `{"text":"..."}`；`interactive` 时是卡片 JSON。**同一用户/群 5 QPS**，卡片体 ≤30KB。
- 更新卡片：`PATCH /open-apis/im/v1/messages/:message_id`，body `{content: JSON.stringify(card)}`；要求卡片的 `config.update_multi: true`（前后都必须有）；单条消息 5 QPS；仅限 14 天内。
- 事件体：`{schema, header:{event_id, event_type:"im.message.receive_v1", ...}, event:{sender:{sender_id:{open_id}, sender_type}, message:{message_id, chat_id, chat_type:"p2p"|"group", message_type:"text"|..., content:"{\"text\":\"...\"}", mentions?, thread_id?}}}`。官方提示：**去重请用 `message_id`，不要依赖 `event_id`**。
- 卡片回调体：`{schema:"2.0", header:{event_type:"card.action.trigger", event_id}, event:{operator:{open_id}, action:{value:{...}, tag:"button", name}, host:"im_message", context:{open_message_id, open_chat_id}}}`；需在开发者后台「事件与回调 → 卡片回传交互」里添加（长连接模式无需 URL）。

### 2.3 卡片 JSON（用 1.0 结构，兼容所有客户端）
```json
{"config":{"wide_screen_mode":true,"update_multi":true},
 "header":{"title":{"tag":"plain_text","content":"PiDesktop · 正在处理"},"template":"blue"},
 "elements":[{"tag":"markdown","content":"..."},
   {"tag":"action","actions":[{"tag":"button","text":{"tag":"plain_text","content":"允许一次"},
     "type":"primary","value":{"k":"perm:1","d":"allow-once"}}]}]}
```

## 3. 架构

```
飞书 ──WS 长连接──▶ feishu-ws（帧编解码/心跳/分片/ACK/重连）
                        │ 事件体
                        ▼
                  feishu-channel（归一化 ImInbound / 渲染 ImOutbound）
                        ▼
                  im-gateway（白名单 → 会话键 → 绑定/建会话 → 投递 → 回执/审批）
                    │  RuntimeCommand                    ▲ RuntimeMessage
                    ▼                                    │
              Pi 运行时（pi-runtime.ts）：im.session.ensure / im.prompt / im.abort
              + IM sink（subscribe 侧，700ms 合并）+ 队列 + 权限超时
                        ▼
                  AgentSession（工具、记忆、权限、浏览器/SSH…）
```

**为什么主进程放网关**：凭据（safeStorage）、设置、生命周期、IPC 都在主进程；通道 QPS 很低。**不选独立 CLI 网关**：两个进程同时写同一会话 JSONL 有损坏风险。

## 4. 数据与协议

### 4.1 设置（`src/shared/protocol.ts`）
```ts
export interface ImSettings {
  /** 总闸；缺省 false（未配置的安装不建任何连接） */
  enabled: boolean;
  channels: ImChannelConfig[];
}
export interface ImChannelConfig {
  id: string;                      // "feishu"
  kind: "feishu";                  // P1 唯一取值
  enabled: boolean;
  label?: string;
  appId: string;
  appSecretConfigured?: boolean;   // 只读回标记；明文在 credentials.json
  domain?: string;                 // 缺省 open.feishu.cn（Lark 用 open.larksuite.com）
  allowFrom: string[];             // 飞书 open_id（ou_...）白名单
  accessMode: AccessMode;          // 缺省 workspace
  workspace?: string;              // 缺省 defaultWorkspace / lastWorkspace
  agentId?: string;                // 缺省 currentAgentId
  approvalTimeoutMs?: number;      // 缺省 600000
  ack?: boolean;                   // 缺省 true：先回一条「已收到」
}
```
- 落盘：`settings.json` 的 `im` 字段；`normalizeIm(value)` 是唯一读入口（`src/main/settings.ts`），**必须在 `migrateSettings` 里读回**（漏读 = 下次任意设置写入把它抹掉，仓库已有多次同类事故）。
- 密钥：`credentials.json` 的 `im.feishu.<channelId>` 条目，复用 `saveCredential/deleteCredential`（`src/main/index.ts` 已有）；`settings.json` 只留 `appSecretConfigured`。
- 命令：**主进程独占**（照 `handleIntranetStoreCommand` 的先例），不转发 utility：
  `im.channel.save`（含 secret，存完回推 `im.status`）、`im.channel.delete`、`im.channel.test`（取 token + bot info，返回结果）、`im.status`（请求当前状态）。
  渲染端 → 主进程仍走现有 `window.piDesktop.send`；结果用 `RuntimeMessage`（`im.status` / `im.test-result`）回推。

### 4.2 运行时命令 / 事件（`RuntimeCommand` / `RuntimeMessage` 联合类型）
```ts
// 命令（main → utility）
| { type: "im.session.ensure"; requestId: string; sessionKey: string; title: string;
    sessionPath?: string; workspace?: string; agentId?: string; accessMode: AccessMode; approvalTimeoutMs?: number }
| { type: "im.prompt"; sessionId: string; text: string }
| { type: "im.abort"; sessionId: string }

// 事件（utility → main）
| { type: "im.session.ready"; requestId: string; sessionKey: string; sessionId?: string; sessionPath?: string;
    created: boolean; error?: string }
| { type: "im.turn"; sessionId: string; phase: "start" | "queued" | "end";
    status?: "ok" | "error" | "aborted"; text?: string; error?: string }
| { type: "im.delta"; sessionId: string; text: string }   // 700ms 合并的全量文本（当前 assistant 消息）
```
主进程在 `runtimeProcess.on("message")` 里先喂 `imGateway.handleRuntimeMessage(message)`；`im.session.ready` / `im.turn` / `im.delta` **不转发渲染端**（内部协议）。

### 4.3 会话来源
`SessionOrigin` 扩为 `{ kind: "automation"; … } | { kind: "im"; channelId: string; sessionKey: string; peerId: string; displayName?: string }`；`normalizeSessionOrigin` 相应接受 `im`（其它字段净化规则不变）。`isAutomationSessionSummary` 不动 ⇒ **IM 会话默认在话题列表可见**（与自动化会话相反），标题写 `飞书 · <open_id 前 8 位>`，用户可自行改名。

### 4.4 持久化状态
`<userData>/pidesktop-im.json`（应用级，与 settings/credentials 同目录；**不放 agentDir**，避免再复制一份 agentDir 解析逻辑）：
```json
{ "version": 1,
  "bindings": { "feishu:feishu:p2p:ou_xxx": { "sessionPath": "...", "chatId": "oc_...", "openId": "ou_...", "createdAt": 0, "lastSeenAt": 0 } },
  "seen": { "feishu:feishu": ["om_..."] } }
```
`seen` 是 500 条 LRU（按 `message_id` 去重；官方明确不要用 event_id）。原子写（tmp+rename），坏文件当空处理。

## 5. 逐文件改动

### 5.1 新增（后端）
| 文件 | 内容 |
| --- | --- |
| `src/shared/im.ts` | 共享纯逻辑：`imSessionKey()`、`parseImSettings()`（渲染端/主进程共用校验）、`splitMarkdown(text, max)`（按围栏/段落边界切片）、`formatImApprovalCode()` |
| `src/main/im-proto.ts` | pbbp2 帧编解码（varint + length-delimited 手写，约 120 行）；`encodeFrame/decodeFrame`，`PbHeader` |
| `src/main/im-feishu-ws.ts` | WS 客户端：握手 → 连接 → ping/pong → 分片合并 → 事件/卡片分发 → ACK → 指数退避重连 + 无入站看门狗。socket/HTTP 可注入（测试用 fake），不直接读 settings |
| `src/main/im-feishu-api.ts` | OpenAPI 客户端：token 缓存（`expire-5min`）、`sendText`、`sendCard`、`patchCard`、`botInfo`；`fetch` 与 `now` 可注入；错误统一成 `{ ok:false, code, message }` |
| `src/main/im-feishu-channel.ts` | 事件归一化：`im.message.receive_v1` → `ImInbound`（只收 `chat_type==="p2p"`、非 bot 发送、`message_type==="text"`）；出站：答案 → 卡片（≤20K 字符，超长切片）、审批 → 审批卡片、错误 → 文本；`/allow` `/deny` `/new` `/stop` `/status` 指令解析 |
| `src/main/im-gateway.ts` | 生命周期（start/stop/restart/status）、白名单、会话键与绑定、`ensure`/`prompt` 调用、ACK 与回执、审批请求 → 卡片 → 回调 → `permission.resolve`、错误兜底 |
| `src/main/im-store.ts` | `pidesktop-im.json` 读写（bindings + seen LRU），原子写 |

### 5.2 修改（后端）
| 文件 | 改动 |
| --- | --- |
| `src/shared/protocol.ts` | `ImSettings`/`ImChannelConfig`；`DesktopSettings.im?`；`SessionOrigin` 加 `im` 分支；`RuntimeCommand` 加 3 条 `im.*`；`RuntimeMessage` 加 3 条 `im.*` + `im.status`/`im.test-result` |
| `src/shared/session-origin.ts` | `normalizeSessionOrigin` 支持 `kind:"im"`；导出通用别名 `SESSION_ORIGIN_CUSTOM_TYPE`（保留旧名以免改调用点） |
| `src/main/settings.ts` | `normalizeIm`；`defaultSettings` 不含 `im`（缺省未配置）；`migrateSettings` 读回 `im: normalizeIm(source.im)` |
| `src/main/index.ts` | ① `handleImCommand()`（save/delete/test/status，主进程独占，照 intranet 先例）；② `startRuntime()` 之后 `startImGateway()`，`before-quit` 里 `imGateway?.dispose()`；③ `runtimeProcess.on("message")` 开头把消息喂给网关并放行内部 `im.*` 事件；④ 便捷函数 `imGatewayStatus()` 供 bootstrap（`DesktopBootstrap` 加 `imStatus?`） |
| `src/main/permission-broker.ts` | `PermissionBrokerRequest` 加可选 `timeoutMs`；超时 → `resolve(id, "deny")` 并 emit dismiss（保留 `pending` 清理，幂等） |
| `src/main/runtime-permissions.ts` | deps 加 `permissionTimeoutMs?: () => number \| undefined`，透传给 broker |
| `src/main/pi-runtime.ts` | ① `SessionRuntimeRecord` 加 `im?: { approvalTimeoutMs?: number }`；② `createSession` 支持 IM 来源（复用现有 `sessionOrigin`，日志文案改成通用）；③ 新命令 `im.session.ensure`（有 `sessionPath` 就走现有「按路径重开」逻辑 + `skipActivate/unattended/accessModeOverride`，否则新建）、`im.prompt`（忙则入队，队列上限 3）、`im.abort`；④ sink：`imSessions: Set<sessionId>`，`handleSessionEvent` 的 `message_update` 做 700ms 合并发 `im.delta`，`agent_start/agent_end/agent_settled` 发 `im.turn`；⑤ 队列在 `agent_end` 后排空 |

### 5.3 新增（前端）
| 文件 | 内容 |
| --- | --- |
| `src/renderer/src/ImChannelSettings.tsx` | 设置页「消息通道」：总开关、飞书卡（启用/App ID/App Secret（掩码）/白名单/访问模式/工作区/审批超时/回执开关/保存/测试连接）、状态徽标（未启用/连接中/已连接/失败+错误）、折叠的「飞书后台配置步骤」 |
| `src/renderer/src/ImChannelSettings.test.tsx` | 渲染 + 保存负载 + 测试连接 + 状态徽标 + 白名单解析 |

修改：`App.tsx`（import + tab 按钮 + 分支，tab id `"im"`）、`styles.css`（`.im-channel-*`）、`demo-api.ts`（演示环境如实降级：「演示环境不会发起真实飞书连接」）。

### 5.4 主题契约五处镜像
新增 pane `im-channel-settings`（42→**43**）与控件 `im-channel-enable` `im-feishu-enabled` `im-feishu-appid` `im-feishu-secret` `im-feishu-allowfrom` `im-feishu-access` `im-feishu-workspace` `im-feishu-save` `im-feishu-test`（129→**138**），同步：
1. `AGENTS.md` 2. `docs/theme-guide.md` 3. `resources/skills/pidesktop-theme-creator/SKILL.md`（含计数）4. `.../references/variables.md`（含计数）5. `.../scripts/check_theme.py`。

## 6. 行为规格

### 6.1 入站
1. 去重：`message_id` 命中 `seen` → 直接 ACK 跳过。
2. 过滤：`sender_type === "app"`（别的机器人）丢弃；`chat_type !== "p2p"` 记日志丢弃（本批）。
3. 白名单：`allowFrom` 为空 → 回一条「未配置授权」并打印 open_id；不在名单 → 回一条含 open_id 的授权提示（同一 open_id 10 分钟最多一次），**不建会话**。
4. 指令：`/new`（解绑并新建）、`/stop`（`im.abort`）、`/status`（当前会话/模型/忙碌）、`/allow <code>`、`/deny <code>`；其余按普通消息。
5. 绑定：`imSessionKey = feishu:<channelId>:p2p:<open_id>`；有 `sessionPath` 且文件存在 → `im.session.ensure` 复用；否则新建（标题 `飞书 · <open_id 前8位>`，工作区取配置或默认）。
6. 先 ACK 平台帧（避免重投），再异步处理；若 `ack !== false`，回一条「已收到，正在处理…」。

### 6.2 出站
- 进度：处理中把 `im.delta` 节流后 `patchCard` 到同一条状态卡（**≥1.5s 一次、最多 20 次**；卡片 `update_multi:true`）。
- 收尾：最后一次 `patchCard` 写完整答案；**若 patch 失败**（非 0 code / 网络错误）→ 改发新卡片（保证答案一定送达）。
- 长答案：>20,000 字符按 markdown 边界切片，多张卡片。
- 出错：发文本（`执行失败：<message>`）；`aborted` 发「已停止」。

### 6.3 审批
- 收到 `permission` 消息且 `sessionId` 在 IM 绑定中 → 发审批卡片：工具名、`summary`、风险、`/allow <code>` 与 `/deny <code>`、三个按钮（允许一次 / 本会话信任 / 拒绝）。
- 回调 → `perm:<code>:<decision>` → `permission.resolve`；文本指令同路径。**先到先得**（broker 幂等）。
- 超时：由 `PermissionBroker` 的新 `timeoutMs` 处理（IM 会话 `approvalTimeoutMs`，缺省 10 分钟）→ 自动 deny，并发一条「审批超时，已拒绝」。
- 卡片回调失败（后台未开卡片回传交互）自动降级为文本审批消息（正文含指令码）。

### 6.4 连接与状态
- 启动：`settings.im.enabled && channel.enabled && appSecret 存在` 才连；否则状态「未启用」。
- 状态机：`disabled | connecting | connected | error(message)`；变化时推 `im.status` 给渲染端。
- 重连：指数退避（1s→2s→4s…上限 60s）+ 抖动；失败原因进状态与日志（`post({type:"log"})`）。
- 看门狗：`3 × PingInterval` 无入站帧 → 主动 terminate 重连。
- 退出/改配置：`dispose()` 关 socket、清定时器。

## 7. 安全边界（写进代码注释与设置页文案）
- 默认 `enabled=false`、默认 `accessMode=workspace`、白名单为空即不服务任何消息。
- 群聊本批不处理；不做「任何人可私聊」模式。
- 审批超时自动拒绝（防挂死）；`session.ask_user` 类工具在 IM 会话里不注入（复用 `unattended`）。
- 明文 secret 只进 `credentials.json`（safeStorage），永不进日志与 settings.json。
- 提醒：**应用没运行 = 通道离线**（桌面软件现实），设置页明写。

## 8. 测试（全部离线，无真实租户）

| 文件 | 覆盖 |
| --- | --- |
| `src/main/im-proto.test.ts` | 帧编解码往返；**与 protobufjs 生成的 golden bytes 对比**（只在测试里用 `node_modules/protobufjs` 现算一条基准，避免硬编码错误）；坏帧不抛崩 |
| `src/main/im-feishu-ws.test.ts` | 握手请求体；ping 帧形状；pong 更新间隔；分片乱序合并；ACK 回包（biz_rt + code 200）；`sum/seq` 非法帧被拒；无入站看门狗触发重连；重复 close 不重入 |
| `src/main/im-feishu-api.test.ts` | token 缓存与提前刷新；5 QPS 限速器；sendText/sendCard/patchCard 的 URL、query、body；非 0 code 归一成错误；14 天/30KB 超限前置校验 |
| `src/main/im-feishu-channel.test.ts` | 事件归一化（p2p/群/机器人/非文本）；卡片 JSON 形状；答案切片（围栏不被切断）；`/allow` `/deny` 解析 |
| `src/main/im-gateway.test.ts` | 白名单拒绝不建会话；去重；绑定复用 vs 新建；ACK 顺序；审批卡片 → 回调 → `permission.resolve` 载荷；超时文案；发送失败回退新卡片 |
| `src/main/im-store.test.ts` | 原子写、坏文件容错、seen LRU 上限 |
| `src/main/im-settings.test.ts` | `normalizeIm` 各字段净化；`migrateSettings` 读回（写—读往返，防"漏读被抹"） |
| `src/main/im-wiring.test.ts` | 源码断言：index.ts 有 `startImGateway`/`dispose`/内部事件不转发；pi-runtime 有 `im.session.ensure`/`im.prompt`/sink；broker 有 `timeoutMs`；主题五处镜像含新 pane/control 与计数 43/138 |
| `src/renderer/src/ImChannelSettings.test.tsx` | 保存载荷（secret 不落 settings）、白名单逗号/换行解析、测试连接结果、状态徽标、演示降级 |

验证门槛：`npm test` 全绿 + `npm run build` 全绿；关键改动做**反向验证**（删实现看测试转红）至少 3 处（去重、ACK 回包、审批超时）。

## 9. 实施顺序（两个本地提交）

1. `feat(im)` 后端：shared/im + im-proto + feishu-ws/api/channel + gateway + store + settings/protocol/session-origin + runtime 命令/sink/队列 + broker 超时 + 全部后端测试。**先跑通 `npm test`。**
2. `feat(im)` 前端：ImChannelSettings + App tab + styles + demo + 主题五处镜像 + 渲染端测试 + `npm run build`。
3. 追加迭代记录条目（`docs/迭代记录/2026-11.md` 当日小节），报告与计划不提交（仓库口径：分析文档不入库）。
4. 不 push、不打 tag、不改版本号。

## 10. 风险与未覆盖
1. **无真实租户可端到端验证**：协议层已按官方 SDK 源码 1:1 复刻并单测，但「真飞书账号能否连上」需用户在设置页点「测试连接」复核；失败时状态徽标显示原始 code/message。
2. **卡片回传交互需后台开通**：未开通时按钮无效（卡片正文已写 `/allow <code>` 回退）；设置页步骤里明确这一步。
3. **`ws` 依赖**：`node_modules` 已有 8.21.3（pi-ai → @google/genai 传递依赖）。实施时用 `npm install ws@8.21.3 --save --prefer-offline` 显式声明；若离线安装失败，退回 Node 22 全局 `WebSocket`（同 SDK 语义，仅缺自定义 agent）。
4. **卡片更新次数**：官方未写隐性上限，探到的是「5 QPS/条」；本实现限制 20 次且最终失败即改发新消息，不依赖更新成功。
5. **长连接被平台限流/踢线**：按 `ReconnectNonce` 抖动退避；连续失败 5 次进 `error` 状态并停止（避免无限重连刷日志）。
6. **会话内存**：IM 会话按需打开、进 `liveSessions` 后与其他会话一样受 `MAX_PARKED_SESSIONS=6` 回收；绑定只存 `sessionPath`，回收后下次消息自动重开。
7. **`session.prompt` 忙则抛错**：由运行时侧队列兜住（上限 3，超出回「上一条还在处理」）。

## 11. 验收清单
- [ ] 设置页「消息通道」可见，保存后 `settings.im` 落盘、secret 进 `credentials.json`（`settings.json` 无明文）
- [ ] 点「测试连接」能取到 token 并显示 bot 名称（或显示明确错误）
- [ ] 飞书私聊发消息 → 桌面出现 `飞书 · xxxxxxxx` 话题并开始执行（用户在真机验证）
- [ ] 需要确认的工具调用 → 飞书收到审批卡片，点「允许一次」后继续；`/deny` 同样生效
- [ ] 答案回到飞书；超过 20K 字符切片；执行失败有错误文案
- [ ] `npm test` / `npm run build` 全绿；新增测试 ≥ 60 例
