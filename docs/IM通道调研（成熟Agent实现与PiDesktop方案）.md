# IM 通道调研：成熟 Agent 软件怎么接即时通讯，PiDesktop 该怎么落地

> 调研日期：2026-11-11　｜　目的：为 PiDesktop（ChatAnyTime）新增「IM 通道」能力做技术选型与架构预案
> 取证方式：腾讯元宝搜索 + 一手官方文档抓取（OpenClaw / Slack / Telegram / 飞书 / 企业微信 / Kiro Crew / CopilotKit / GAIA / LangBot）+ 本仓库代码通读
> 置信度约定：**✅ 官方文档原文** / **◐ 二手技术文章或产品文档，未逐条对官方复核** / **⚠️ 实现前必须复核**

---

## 0. 结论摘要（先看这 8 条）

1. **成熟产品的共识架构是「一个常驻网关 + N 个通道适配器 + 一层会话映射」**，而不是在每个平台里各写一套 Agent。OpenClaw、GAIA、CopilotKit bot、LangBot、Kiro Crew、DuMate/Hermes 全是这个形状；差异只在「网关跑在哪」和「适配器契约多厚」。
2. **通道适配器只做三件事**：把平台事件归一化成统一入站消息、把统一出站消息渲染成平台方言、声明自己的能力矩阵（能否编辑/流式/按钮/文件/表情）。业务逻辑（谁在说话、落到哪个会话、能不能用工具）全在通道之外。
3. **入站默认必须是「拒绝优先」**：未知发送者不回内容、只回一个配对码，由主人审批。OpenClaw 的配对码是 8 位大写（去掉 0O1I 易混字符）、1 小时过期、每账号最多 3 条待审；Kiro Crew 是显式用户 ID 白名单，空列表 = 谁也不服务。**「一个网关 = 一个信任边界」，它们都明确不把单实例当多租户隔离**。
4. **会话映射是稳定键，不是消息 ID**：`telegram:group:-100…:topic:42`、`slack:{thread_ts}`、`discord:{agent}:direct:{user}` 这类键才是会话身份；同一键的消息进同一会话，消息 ID 只用于幂等去重。
5. **出站渲染必须按平台能力降级**：能原生流式的（Slack 的 `chat.startStream`、飞书 CardKit）走真流式；只能编辑的（Telegram/Discord）按平台限速节流编辑；连编辑都不行的（WhatsApp Cloud）只发一次最终消息。GAIA 把这些做成了每平台一张 `STREAMING_DEFAULTS` 表（discord 1200ms 不流式、slack 1500ms、telegram 1000ms、whatsapp 2000ms 不流式）。
6. **审批（HITL）必须能在手机上点，并且超时自动拒绝**：Telegram inline keyboard / Slack Block Kit / Discord 按钮，Kiro 的交互式审批 **2 小时超时自动 reject**，桌面端与 IM 端「先点到的生效」。反面教材：早期 Rust 桥只发纯文本「回复 `/approve abc12345`」，运维经常漏掉审批。
7. **平台重投是常态，幂等是第一公民**：Slack 3 秒内不 200 就重试至多 3 次（失败率 >95% 会临时停订阅）、企微 5 秒超时重试 3 次、飞书/钉钉长连接也有 `event_id` 重投；正确姿势是「先 ack → 再异步处理 → 用 event_id/msgid/update_id 去重」。
8. **对 PiDesktop 的推荐**：主进程放「通道网关 + 绑定存储」，Pi 运行时（`pi-runtime.ts`）加「会话 sink + 两个新命令」，**先做 Telegram（长轮询，零公网）再做飞书（长连接，国内可用）**；群聊与文件、多用户放到 P2。桌面应用不常开这个前提必须正视（托盘常驻 + 可选开机自启 + 断线补偿）。

---

## 1. 调研范围与取证方式

| 类别 | 对象 | 为什么看它 |
| --- | --- | --- |
| 通道最多的开源 Agent | **OpenClaw**（Clawdbot） | 20+ 通道、配对/白名单/群组门禁/多 Agent 路由最完整 |
| 产品化程度最高的桌面/CLI Agent | **Kiro Crew** | 与 PiDesktop 同形态（本地 Agent + IM 接口），文档详尽到每个配置键 |
| 团队级 Agent 平台 | **GAIA** | 代码级共享适配器基类 + SSE 流式转发 + 每平台节流表 |
| SDK 化平台无关层 | **CopilotKit `@copilotkit/bot`** | 能力门控 + 「降级不抛错」契约 + Slack 原生流式 |
| 多平台机器人框架 | **LangBot / DuMate（Hermes）** | 适配层 / 流水线 / 节点三层解耦的规模化做法 |
| CLI 直连桥 | **Claude Code Telegram 系列**（`claude -p --resume`、Agent SDK + grammY） | 最小可行实现，几百行就能跑通，适合验证链路 |
| 平台官方文档 | Telegram Bot API/FAQ、Slack（Socket Mode / `chat.startStream` / Events API）、飞书（长连接 / CardKit 流式）、企业微信（接收消息）、Discord | 限速、长度、超时、重试、幂等键的唯一权威来源 |

---

## 2. 五种实现范式

### 2.1 范式 A：常驻网关 + 通道适配器（主流，推荐抄）

```
IM 平台 ──事件──▶ 通道适配器（每平台一个）
                     │  归一化：{channel, accountId, peer, thread, sender, text, attachments}
                     ▼
                 路由/鉴权层：白名单/配对 → 会话键 → 绑定的 Agent 会话
                     ▼
                 Agent 运行时（Pi / Claude Agent SDK / 自研）
                     ▲
                     │  统一出站：{kind: text|tool|approval|question, 增量 or 全量}
                 渲染层：能力矩阵决定 编辑/流式/分片/Markdown 降级
                     ▼
                 IM 平台 API（带节流与重试）
```

- **OpenClaw**：`channels/*`（whatsapp/telegram/discord/slack/feishu/imessage/signal/…）→ **Gateway（路由器）** → agent / hooks / plugins / MCP / cron / webchat。配置在 `~/.openclaw/openclaw.json`，状态在 `state/openclaw.sqlite`，配对队列与已批准发送者都是 SQLite 行。（✅ docs.openclaw.ai）
- **GAIA**：`apps/bots/{discord,slack,telegram,whatsapp}` 各自只做平台 SDK 接线，业务全在共享库 `@gaia/shared`：`BaseBotAdapter`（模板方法：`initialize/registerCommands/registerEvents/start/stop`）、`GaiaClient`（统一带 `X-Bot-API-Key / X-Bot-Platform / X-Bot-Platform-User-Id`，SSE 流式 + 401 重试 + 12 分钟 token 缓存）、`handleStreamingChat`（按平台节流编辑、识别 `<NEW_MESSAGE_BREAK>` 主动分段）、统一 `BotCommand` 跨平台注册。（◐ deepwiki 源码级摘要）
- **CopilotKit**：`createBot({ adapters: [slack(...), discord(...), telegram(...)], agent: (threadId) => … })`——**一个 thread 一个 agent 实例**，平台差异被适配器吞掉；UI 用一套 JSX 词汇（`@copilotkit/bot-ui`）在不同平台渲染成 Block Kit / Components v2 / HTML；设计不变量是「**degrade, never throw** + 能力门控」。（◐）
- **LangBot**：平台适配层 → 流水线（pipeline）→ 模型/Agent；「一个机器人绑一条流水线，一条流水线可绑多个机器人」，把「渠道」和「业务」解耦到可配置粒度。（◐）
- **Kiro Crew**：Settings → Messaging Channels 面板管理 Slack/Telegram/Discord，进程内网关维护连接；token 放 `~/.kiro/crew/.env`，非密钥配置放 `config.json`，`kirocrew doctor` 做诊断。（◐）

**优点**：新增一个平台只写一个适配器；会话/鉴权/审批/限速只有一份；可统一审计。
**代价**：适配器契约要先设计好，否则每个平台的特例都会往核心里渗（能力矩阵就是为此存在的）。

### 2.2 范式 B：CLI/SDK 无头进程 + IM 桥（最小可行，适合验证）

- 典型代码量：几百行。核心就是一次子进程调用：
  ```bash
  claude -p "<prompt>" [--resume <session_id>] --output-format json
  ```
  `session_id` 按聊天存一份 `{chat_id: session_id}` 的 JSON 文件；`/new` 清掉、`/stop` 取消当前 asyncio 任务、其余消息原样转发给 CLI。（✅ jerr.ai 2026-07 实践文）
- 更完整的一档用 **Claude Agent SDK**（Bun + grammY）：流式回复 + 工具状态、忙碌时消息排队、inline 按钮（`ask_user`）、`/resume`、git worktree、白名单/限速/路径校验/审计日志。
- 同类还有 **Codex app-server / Gemini CLI 无头模式**：都是「JSONL over stdio」的成熟嵌入协议；Pi 自己的 SDK 也内置了 **RPC 模式**（`prompt / steer / follow_up / abort / new_session …` + `extension_ui_request/response`），见 `node_modules/@earendil-works/pi-coding-agent/dist/modes/rpc/rpc-types.d.ts`（✅ 本地包）。

**优点**：一天能跑通；不动宿主架构。
**代价**：没有真流式（只有最终 JSON）、没有审批交互、进程常驻/重启/并发都要自己兜。**这是验证链路的好起点，不是产品形态。**

### 2.3 范式 C：长连接优先（免公网，桌面/内网场景的最优解）

| 平台 | 长连接方式 | 关键事实 |
| --- | --- | --- |
| Telegram | `getUpdates` 长轮询（`timeout=30`） | 一旦设了 webhook 就不能长轮询；用 `offset = last_update_id + 1` 确认已处理（✅ Bot FAQ） |
| Slack | **Socket Mode**：`apps.connections.open` 拿动态 WSS，App-level token `xapp-` | 无需公网 Request URL；只有 granular permissions 应用可用；不建议市场分发（✅ docs.slack.dev） |
| Discord | Gateway WebSocket + intents，出站走 REST | 无需公网；interaction 仍要 3 秒内响应（◐） |
| 飞书 | WSS 长连接（`wss://msg-frontier.feishu.cn`），App ID/Secret 换 token 后建连 | 后台把事件订阅切「使用长连接接收」，Request URL 留空；免公网/免证书/免穿透（◐） |
| 钉钉 | **Stream 模式**（WSS） | 免公网、免签名解密；多实例部署要自己去重（◐） |
| 企微 / WhatsApp Cloud | ❌ 只能公网回调 | 见 2.4 |

**这就是桌面软件的甜点区**：用户家里/公司内网的电脑，不需要公网 IP、不需要证书、不需要备案。

### 2.4 范式 D：Webhook 回调（需要公网入口）

- **Slack Events API**：3 秒内必须 200，否则重试至多 3 次；60 分钟内失败率 >95% 会**临时停掉事件订阅**并给开发者发邮件；`url_verification` 握手要回显 challenge；签名按 `v0:timestamp:body` HMAC-SHA256。（✅ api.slack.com）
- **企业微信**：AES 加密 XML POST 到应用 URL；**5 秒收不到响应就断开并重试，共 3 次**；http 头 200 才算成功；**按 `MsgId` 排重**（事件类按 `FromUserName + CreateTime`）；来不及处理可以**直接回空串**（平台不重试），随后用发消息接口异步回复。（✅ 清华企业微信文档 / ◐ 实践文）
- **Telegram webhook**：必须有效 SSL（自签需上传证书），端口只支持 443/80/88/8443，不支持重定向；防伪造用「URL 里带 secret path」。（✅ Bot FAQ）
- **WhatsApp Cloud API**：Meta 官方，需 Business 账号 + 独立号码 + 公网 HTTPS webhook；按 business portfolio 计「24h 内唯一收件人数」档位（250 → 2,000 → 10,000 → 100,000）。**Cloud API 不能编辑已发消息**。

**结论**：需要公网入口的通道，对「个人桌面软件」是劣化选项——要么用户自己搞穿透，要么我们把服务暴露到公网（安全面陡增）。放到 P2。

### 2.5 范式 E：非官方协议（个人号）——评估结论：不做

| 方式 | 原理 | 稳定性 | 封号风险 |
| --- | --- | --- | --- |
| 官方 API（企微/公众号/服务号） | 官方 Webhook | 高 | 无 |
| 协议模拟（如 WhatsApp Baileys、微信 iPad/PC 协议） | 逆向私有协议 | 中 | **中—高**（新号/陌生人消息尤其危险） |
| 客户端 Hook（DLL 注入） | 改客户端内存 | 极低（跟版本死锁） | **最高** |
| UI 自动化 | 模拟点击/输入 | 中 | 最低，但必须前台、效率差 |

WhatsApp 的两条路也是同一个取舍：Baileys 扫码即用、无需公网、支持个人号与群，但**非官方、有封号风险**；Cloud API 是生产路径但要资质与公网 webhook。
**给 PiDesktop 的结论**：只做官方/准官方通道；个人微信/个人 WhatsApp 不进产品（可留给「用户自担风险的插件」这种远期形态）。

---

## 3. 七个必答题（设计时逐条回答）

### 3.1 适配器契约与能力矩阵

必须显式声明能力，而不是「try 一下不行就算」：

```ts
type ImCapabilities = {
  edit: boolean;            // 能否编辑已发送消息（Telegram/Discord ✅，WhatsApp Cloud ❌）
  streaming: "native" | "edit" | "none";  // native=平台自带流式（Slack/飞书 CardKit）
  maxChars: number;         // telegram 4096 / discord 2000 / slack stream 12000
  markdown: "native" | "subset" | "html" | "none";
  buttons: number;          // 一条消息最多几个按钮（Discord 参考实现限制 3）
  threads: boolean;         // 是否有线程/话题概念
  attachments: "both" | "in" | "out" | "none";
  reactions: boolean;
};
```

参考数据：GAIA 的 `STREAMING_DEFAULTS`（✅ 源码摘要）——`discord 1200ms / streaming:false`、`slack 1500ms / true`、`telegram 1000ms / true`、`whatsapp 2000ms / false`；CopilotKit 的「能力门控 + 降级不抛错」；Slack 原生流式 `chat.startStream / appendStream / stopStream`（✅ 官方：单条流上限 **12,000 字符**、**50 个 task**、**10 分钟**总时长，Tier 2 限流）。

### 3.2 会话映射（最容易做错的一块）

- **会话键 = (channel, accountId, peerKind, peerId, threadId)**，不是消息 ID、不是用户 ID。
  - OpenClaw 的例子：`agent:main:telegram:group:-1001234567890:topic:42`、`agent:main:discord:channel:123456:thread:987654`；Slack/Discord 线程在键尾追加 `:thread:<id>`；Telegram forum topic 用 `:topic:<id>`。（✅）
  - Kiro Crew：`slack:{thread_ts}`、`discord:{agent}:direct:{user}`，并给会话加**空闲超时（默认 30 分钟）**。（◐）
  - CopilotKit：一个 `threadId` 一个 agent 实例。（◐）
- **作用域策略必须可配**（OpenClaw 的默认值很适合抄）：
  | 配置 | 取值 | 含义 |
  | --- | --- | --- |
  | `dmScope` | `main` / `per-peer` / `per-channel-peer` / `per-account-channel-peer` | 私聊是否都并进主会话；多人都能私聊时必须按 peer 拆 |
  | `groupScope` | `per-group`（默认）/ `main` | 群聊是否各自独立 |
- **群聊要默认门禁**：`requireMention: true`，否则一条消息就能把整个群的上下文灌进 Agent。
- **路由要有确定性优先级**（OpenClaw 九级：精确 peer > 父 peer（线程继承）> peer 通配 > guild+roles > guild > team > account > channel > fallback）。（✅）

### 3.3 入站鉴权（决定这个功能是产品还是后门）

- 三档策略：`disabled | allowlist | pairing`（+ `open` 仅当白名单含 `*`）。
- **配对流**（OpenClaw）：
  - 未知发送者的消息**不处理**，回一条：「access not configured. Your Feishu user id: `ou_…`　Pairing code: `RYXBPRNJ`　Ask the bot owner to approve with: `openclaw pairing approve feishu RYXBPRNJ`」。
  - 码 8 位大写、去 `0O1I`、**1 小时过期**、每账号最多 **3 条**待审；批准只授予「私聊访问」，**不等于群权限**，也不自动成为命令 owner。（✅）
- **owner 与访问权分离**：Kiro 用 `KIROCREW_OWNER_ID` 把 Slack 锁到单人；Discord 则「连 owner 也默认拒绝」，必须显式加白名单（理由：bot 邀请成本极低）。（◐）
- **访问组复用**：OpenClaw `accessGroups` 用 `type: "message.senders"` 跨通道共享同一份可信发送者集合，白名单里写 `accessGroup:operators`。（✅）
- **给 PiDesktop 的硬性要求**：这台机器上有 `bash / 文件写 / 浏览器 / SSH` 这些工具，IM 通道等于一扇**远程执行门**。默认策略建议：白名单 + 配对码 + IM 侧默认 `read-only` 访问模式 + 危险工具（`computer_*`、`ssh_*`、`browser_eval(write)`、`bash` 的写操作）在 IM 里**默认拒绝**，要开必须显式勾选。

### 3.4 出站渲染（分片 / 节流 / 降级）

- **长度与分片**：Telegram 4096、Discord 2000（实现里常见「≤2000 单条编辑、>2000 拆多条」）、Slack 常规消息 ~4000 但有流式 API 可到 12000。分片必须在 **Markdown 结构边界**切（围栏代码块、列表、表格不能一刀切开）。
- **节流**：编辑型通道按平台限速取间隔（参考 GAIA 表）；**被丢弃的中间帧要在下一次发送时补齐最终文本**，不能丢内容。
- **"打字中"与状态**：`sendChatAction`（Telegram）/ `assistant.threads.setStatus`（Slack）/ reaction（Discord 常用 ⏳ / 🔧 / ✅ 表阶段，Kiro 有 queued/thinking/coding/browsing/tool/done/error 七态）。
- **原生流式**：Slack `chat.startStream → appendStream → stopStream`（文本增量累积，一条消息一个 bubble，工具步骤用 `task_update` chunk 呈现，而不是刷一串状态消息）；飞书用**卡片实体**开 `streaming_mode`，`sequence` 严格递增，**同一卡片 10 次/秒**上限，流式模式下不触发 QPS 限制（✅ 飞书官方）。
- **反例**：飞书**普通消息编辑 API 有隐性次数上限**（实践文观测约 20–30 次后静默失效——返回成功但不更新），所以长回答千万别靠反复 edit 普通消息，要用卡片实体（◐ 实践文 + ✅ 官方卡片流式文档）。

### 3.5 HITL 审批（手机上点一下 vs 抄一串命令）

- 形态：Telegram `inline_keyboard` 的 `callback_query`、Slack Block Kit `actions`、Discord message components、飞书卡片按钮、企微（能力弱，多数实现降级为文本命令）。
- Kiro 的按钮语义值得整抄：**Approve / Reject（与桌面端竞速，先到先得） / Trust this command（会话级、精确匹配） / Trust this tool（会话级、任意参数） / YOLO（全局 30 分钟自动放行）**，交互式审批提示 **2 小时超时自动 reject**；审批期间的后续消息进队列；`!stop` 取消当前回合**并取消待审批**。（◐）
- 反面教材：某 Rust 桥最初只发纯文本「Reply `/approve abc12345` or `/reject abc12345`」——手机上要抄 8 位 id、没有视觉提示，运维经常整个漏掉审批；后来才改成「可交互通道一律用 inline keyboard」。（◐ GitHub issue）
- **必须做的三件事**：① 超时自动拒绝（否则无人值守时会话挂死——本仓库自动化任务已有同类教训：`accessMode !== "full"` 时权限确认会挂起并打 warn，见 `pi-runtime.ts:1652`）；② 审批结果幂等（桌面点了 IM 再点不重复执行）；③ 审批消息在**私聊**里回，不要发到群里。

### 3.6 并发、幂等与"忙的时候怎么办"

- **平台侧重投**：Slack 3s/3 次、企微 5s/3 次、飞书与钉钉长连接有 `event_id` 重投。统一做法：**入站先落"已处理"游标再干活**（Telegram 用 `update_id`，Slack 用 `event_id` 最近 N 条 LRU，企微用 `MsgId`，飞书用 `event_id`，Discord 用 `message.id`）。
- **Agent 忙时**两条路，Kiro 都给了且可显式选：`/steer <text>`（折进当前回合）、`/queue <text>`（等本回合结束），默认自动判断并回复「Steering… / Queued…」。Pi 的 SDK 原生支持 `streamingBehavior: "steer" | "followUp"`（本地包 `rpc-types.d.ts`），但 PiDesktop 现在的 `session.prompt` 是**忙就报错**（`pi-runtime.ts:6080`），IM 侧必须自己排队。
- **一条会话同时只能有一个回合**：这是 Pi 的模型（`record.busy`），IM 侧要做 per-session 串行队列，队列长度与"排队中"提示都要有限。

### 3.7 运维与可观测

- **状态徽标**：Kiro 面板「绿点 = 已连接」、`kirocrew doctor` 输出诊断（429 多 = 被限流）。
- **凭据**：`.env` 存 token、`config.json` 存非密钥配置，并明确建议「优先用环境变量，别把 token 写进配置文件」；Telegram 还给了 `TELEGRAM_API_BASE_URL`（必须含 `{token}` 与 `{method}`，非 loopback 强制 https）来穿代理。（◐）
- **审计**：白名单增加、配对批准、每次工具调用（OpenClaw 有 `openclaw security audit`；Kiro 说 allowlist add 有 SEL 审计）。
- **断线重连**：长轮询/长连接都要指数退避 + 上限 + 状态上报；Telegram 429 要读 `retry_after`。

---

## 4. 平台事实表（实现前逐项复核）

| 平台 | 入站 | 出站编辑/流式 | 单条上限 | 审批按钮 | 认证/资质 | 关键坑 |
| --- | --- | --- | --- | --- | --- | --- |
| **Telegram** | 长轮询 `getUpdates(timeout=30)` 或 webhook（HTTPS，443/80/88/8443）✅ | `editMessageText` 可编辑；建议 ≤1 次/秒 ✅ | **4096 字符** ✅ | InlineKeyboard `callback_query` ✅ | BotFather 取 token，2 分钟 | 私聊 ≤1 条/秒、群 ≤20 条/分钟、广播 ~30 条/秒，超了 429；群消息要 `requireMention` 或关 privacy mode；国内需代理 ⚠️ |
| **Slack** | Socket Mode（`apps.connections.open`）或 Events API（**3s ack / 3 次重试**）✅ | **原生流式** `chat.startStream/append/stop`：12,000 字符、50 task、10 分钟；或 `chat.update` ✅ | 常规 ~4000；流式 12000 ✅ | Block Kit buttons（interaction 3s ack） | 建 app + 两个 token（`xoxb` / `xapp`） | event_id 去重；失败率 >95%/60min 会停订阅；Socket Mode 不能上 Marketplace ✅ |
| **Discord** | Gateway WebSocket（intents） | 编辑同一条消息，~3 秒节流 + 指数退避（1→2→4s）◐ | **2000 字符** ◐ | Components buttons（参考实现上限 3 个）◐ | 建 bot + token | interaction 3 秒内响应，否则 "Application did not respond"；群=频道，需按频道启用 |
| **飞书** | 长连接 WSS（免公网）或回调 URL（HTTPS + 签名）◐ | **CardKit 卡片流式**（`streaming_mode`、`sequence` 递增、10 次/秒）；普通消息编辑有隐性次数上限 ⚠️ | 卡片按 JSON 2.0 组件限制 | 卡片按钮 + 交互回调 ◐ | 企业自建应用 + `im:message*`、`cardkit:card:write` 权限 + 发布审核 ◐ | `event_id` 幂等；JSON 2.0 需客户端 ≥7.20 ✅；长连接免公网但机器仍需出站 ✅ |
| **企业微信** | 回调 URL（**必须公网**，AES 加密 XML）✅ | 无编辑；被动回复或主动发消息接口 | 文本约 2KB ⚠️ | 无原生按钮（能力弱） | 企业资质 + 后台配置 Token/AESKey ✅ | **5 秒超时 + 重试 3 次**，按 `MsgId` 排重；可回空串再异步发 ✅ |
| **钉钉** | Stream 模式 WSS（免公网）或回调 ◐ | 互动卡片可更新 ◐ | 文本限制 ⚠️ | 卡片按钮 ◐ | 企业自建应用 ◐ | 多实例重复消费需去重 ◐ |
| **WhatsApp** | Cloud API webhook（公网 HTTPS）或 Baileys 扫码 ◐ | Cloud API **不能编辑**；24h 会话窗口 + 模板消息 ⚠️ | 4096 ⚠️ | Cloud API 支持 reply buttons ⚠️ | Meta Business 账号 + 独立号码 ◐ | 号码档位（250/2k/10k/100k 收件人/24h）；Baileys 非官方、有封号风险 ◐ |
| **微信个人号** | 协议模拟 / Hook / UI 自动化 | 无 | — | — | 无官方途径 | **封号风险高**（Hook 最高、UI 自动化最低），不进产品方案 ◐ |

---

## 5. PiDesktop 现状盘点：能接哪儿，缺什么

### 5.1 可复用入口（带位置）

| 能力 | 位置 | 复用方式 |
| --- | --- | --- |
| 运行时进程隔离 | `src/main/index.ts:602` `utilityProcess.fork(runtimeEntry())`，服务名「Pi 运行时」 | IM 网关放**主进程**，通过 IPC 指挥运行时 |
| 向已有会话发消息 | `RuntimeCommand` `session.prompt`（`src/shared/protocol.ts:2477`，带 `sessionId`） | 入站消息 → 解析到 sessionId → 发 `session.prompt` |
| 后台建会话并跑提示词 | `pi-runtime.ts:1599` `runBackgroundAutomationTask`：`SessionManager.create` → `createSession({ skipActivate, unattended, accessModeOverride, sessionOrigin })` → `record.session.prompt()` | IM 首条消息建会话的**现成模板** |
| 会话来源标记 | `SessionOrigin`（`protocol.ts:1615`，目前只有 `kind: "automation"`） + `shared/session-origin.ts` 归一化 + 摘要持久化 | 扩一个 `kind: "im"`，即可让 IM 会话在话题列表里可识别/可折叠 |
| 流式事件 | `pi-runtime.ts:5101` `record.session.subscribe(handleSessionEvent)`；`message_update` 在 3728 | 在 `handleSessionEvent` 里对「被 IM 绑定的 sessionId」额外发增量事件 |
| 权限审批 | `src/main/permission-broker.ts`（`request()` → emit → `resolve(id, decision)`，`allow-session` 记会话级授权） + `runtime-permissions.ts` 的摘要文案 | IM 侧接 `PermissionRequest` / 回 `PermissionDecision`，**broker 已天然幂等** |
| 命令/事件传输 | `RuntimeCommand` / `RuntimeMessage` 联合类型（protocol.ts 2457+ / 2662+） | 新增 IM 专用命令与事件即可，原有渲染端不受影响 |
| 凭据加密 | `credentials.json` + `safeStorage.encryptString`（`index.ts:200/324`） | Bot token 走同一条通道，`settings.json` 只留 `tokenConfigured: boolean` |
| 设置项持久化 | `DesktopSettings`（protocol.ts:348）+ `migrateSettings`（唯一读入口）+ 主进程 `settings.save` 的显式字段合并（`index.ts:411`） | 新增 `im` 节要三处同时改（类型 / migrateSettings 读回 / 主进程合并） |
| 设置界面 | `renderer/src/*Settings.tsx`（每个领域一个组件，如 `AutomationSettings.tsx`、`ResourceSettings.tsx`） | 新增 `ImChannelSettings.tsx`（列表 + 状态徽标 + 测试连接 + 配对队列） |
| 托盘 / 单实例 | `src/main/tray.ts`、`src/main/single-instance.ts` | IM 通道要求常驻；**目前没有开机自启**（未找到 `setLoginItemSettings`），需新增 |

### 5.2 缺口（要新写的部分）

1. **入站入口**：现在只有「渲染端 → 运行时」一条路，没有任何外部进程可以注入口播消息的入口。
2. **会话可寻址性**：`resolveTargetRecord()`（`pi-runtime.ts:2347`）只认 `liveSessions` 里的会话——「该会话不在运行中（可能已被回收）」。IM 绑定必须能**按 sessionPath 按需打开**，并有空闲释放策略（`MAX_PARKED_SESSIONS = 6`，`pi-runtime.ts:434`）。
3. **增量事件**：`session.watch` 的 `hidden: true` **不推帧**（`pi-runtime.ts:6047`）。想拿流式文本不能用 pane 帧，得走 `subscribe` 侧的专用 sink。
4. **忙时排队**：`session.prompt` 在 `record.busy` 时直接抛错（6080）。IM 侧需要 per-session 队列。
5. **审批超时**：`PermissionBroker.request()` 返回的 Promise **没有超时**。无人值守 + IM 不等于有人在看 ⇒ 必须补超时拒绝。
6. **通道生命周期**：没有「后台服务」框架（现有都是按需控制器）。需要 `start/stop/reconnect/status` 的状态机 + 状态上报。
7. **出站渲染库**：没有 Markdown → 平台方言、分片、节流的实现。
8. **幂等存储**：没有「已处理事件游标」的设施（`automation-runs.jsonl` 是最接近的先例，但它按事件流而非游标设计）。

---

## 6. 推荐架构

### 6.1 三个候选

| 方案 | 形态 | 优点 | 缺点 | 结论 |
| --- | --- | --- | --- | --- |
| **A. 主进程网关 + 运行时 sink** | `src/main/im/*` 管连接与绑定；运行时加 2 个命令 + 1 组事件 | 复用凭据/设置/托盘/IPC；会话状态与权限都在运行时内，无跨进程状态复制 | 主进程多一份常驻职责；主进程崩溃会断所有通道（与现在同风险等级） | ✅ **推荐** |
| B. 独立网关进程 | 第二个 `utilityProcess`，用 JSONL 与运行时通信 | 通道崩溃不影响 UI | 多一层进程 + 协议；凭据要跨进程；调试成本高 | P2 若通道数量爆炸再拆 |
| C. 纯 CLI 网关（复用 Pi SDK RPC 模式） | 独立可执行，与桌面端共享会话目录 | 能 headless 部署到服务器 | **两个进程同时写同一会话 JSONL**（会话目录无跨进程锁）⇒ 数据损坏风险；工具/记忆/权限全要重搭 | ❌ 不做（除非改成「只读」或「分工不同目录」） |

### 6.2 方案 A 组件图

```
┌────────────────────────── main 进程（Electron） ──────────────────────────┐
│ ImGateway（生命周期/状态机/退避重连）                                     │
│   ├─ channels/telegram.ts  长轮询 + inline keyboard                       │
│   ├─ channels/feishu.ts    WSS 长连接 + 卡片流式         （P1）           │
│   └─ channels/slack.ts     Socket Mode + chat.startStream（P1）           │
│   ├─ ImRouter    归一化 → allowlist/pairing → 会话键 → 绑定              │
│   ├─ ImBindings  <agentDir>/pidesktop-im/bindings.json（会话键↔sessionPath）│
│   ├─ ImIdempotency  cursors.json（update_id / event_id LRU / MsgId）       │
│   ├─ ImRenderer  Markdown→方言 / 分片 / 节流 / 打字状态                    │
│   ├─ ImApproval  PermissionRequest ↔ 按钮回调（超时自动 deny）            │
│   └─ ImOutbox    发送失败重试 + 死信                                      │
└───────────────▲───────────────────────────────────┬──────────────────────┘
        RuntimeMessage（新增 im.* 事件）        RuntimeCommand（新增 im.* 命令）
                │                                   ▼
┌────────────────────────── Pi 运行时（utility 进程） ───────────────────────┐
│ handleSessionEvent → ImSink（仅对已绑定会话推增量：文本/工具步/结束）      │
│ createSession({ sessionOrigin: {kind:"im", channel, peerId, threadId} })   │
│ ImPromptQueue（per-session 串行；忙则排队，可 abort）                      │
│ PermissionBroker（补 timeoutMs → 自动 deny）                              │
└───────────────────────────────────────────────────────────────────────────┘
```

### 6.3 协议草案（给实现者的直接输入）

```ts
// ---- 共享类型（src/shared/protocol.ts 附近新增） ----
export interface ImChannelConfig {
  id: string;                       // 通道实例 id（多账号时一个平台多条）
  kind: "telegram" | "feishu" | "slack";   // P0 只实现 telegram
  enabled: boolean;
  label?: string;
  tokenConfigured?: boolean;        // 明文 token 只在 credentials.json
  dmPolicy: "pairing" | "allowlist" | "disabled";
  allowFrom: string[];              // 平台稳定 ID
  groupPolicy: "disabled" | "mention";
  requireMention?: boolean;
  accessMode: AccessMode;           // IM 会话默认 read-only，可显式放宽
  workspace?: string;               // 不填则用 defaultWorkspace
  agentId?: string;                 // 不填则用 currentAgent
  approvalTimeoutMs?: number;       // 默认 10 分钟，超时 deny
  streaming: "auto" | "off";        // auto=按能力矩阵
}

export interface ImSessionBinding {
  sessionKey: string;               // "telegram:dm:12345" / "telegram:group:-100:topic:42"
  channelId: string;                // ImChannelConfig.id
  peerId: string;
  threadId?: string;
  senderId: string;
  sessionPath: string;              // 持久化文件路径（不持久化 sessionId）
  createdAt: number;
  lastSeenAt: number;
}

// ---- 新增 RuntimeCommand ----
| { type: "im.session.ensure"; requestId: string; binding: ImSessionBinding; create: { title: string; workspace?: string; agentId?: string; accessMode: AccessMode } }
| { type: "im.prompt"; sessionId: string; text: string; mode: "queue" | "steer"; attachments?: PromptAttachment[] }
| { type: "im.abort"; sessionId: string }
| { type: "im.sink"; sessionId: string; subscribe: boolean }

// ---- 新增 RuntimeMessage ----
| { type: "im.session.ready"; requestId: string; sessionId: string; sessionPath: string; created: boolean }
| { type: "im.turn.start"; sessionId: string }
| { type: "im.turn.delta"; sessionId: string; text: string; tool?: { name: string; phase: "start" | "end" } }  // 由运行时按 200~500ms 合并
| { type: "im.turn.end"; sessionId: string; status: "ok" | "error" | "aborted"; errorText?: string }
| { type: "im.approval"; sessionId: string; request: PermissionRequest }   // 复用现有 permission 消息即可，此条仅用于 IM 侧路由标注
```

### 6.4 关键决策（按 6.1~6.3 已定）

| 问题 | 决定 | 理由 |
| --- | --- | --- |
| 网关跑哪 | 主进程 | 凭据、设置、托盘、IPC 都在这里；通道 QPS 很低 |
| 会话从哪来 | 首条消息建会话，`sessionOrigin.kind = "im"`；之后按 `sessionPath` 重开 | 复用自动化的成熟路径；`sessionId` 是内存态，重启会变 |
| 一平台一实例还是多实例 | 支持多条 `ImChannelConfig`（多 bot / 多账号），路由按键包含 `channelId` | 与 OpenClaw `accountId` 同构，早期实现只需 1 条 |
| 群聊 | P2，默认 `mention` 门禁 + 独立会话键 | 群里多人可写 = 提示注入与刷屏风险 |
| 审批 | 按钮 + 超时 deny + 会话级信任（`allow-session`） | broker 已支持会话级授权，只差超时与渲染 |
| 附件 | P2（图片/文件 → 下载到工作区 → `PromptAttachment`） | 涉及大小限制、恶意文件、路径穿越 |
| 失败重试 | 出站 outbox（指数退避 + 死信）；入站靠平台重投 + 游标去重 | 平台重投是常态，不能靠"只跑一次" |

---

## 7. 分阶段路线

### P0 · Telegram 打通链路（建议 1 个批次）

范围：长轮询 + 私聊 + allowlist/pairing + 单会话绑定 + 文本流式（编辑节流 1000ms）+ 审批按钮 + `/new` `/stop` `/status` + 设置页「消息通道」卡片 + 凭据加密。

验收：
- `npm test` + `npm run build` 全绿；新增单测覆盖路由/分片/节流/幂等/allowlist/配对过期/审批超时 ≥ 25 例。
- 无网络依赖：通道适配器用注入的假 HTTP 传输（沿用仓库 SSH/浏览器自动化的 seam 风格）。
- 端到端假事件测试：假 `getUpdates` JSON → gateway → 断言 `RuntimeCommand` 序列与出站调用序列（含节流合并）。
- 真机冒烟由用户执行（需要重启应用 + 真 token）。

不做：群聊、附件、Slack/飞书、多用户并发。

### P1 · 飞书长连接（国内主力）

- 卡片实体流式（`streaming_mode` + `sequence`）+ 卡片按钮审批；
- `event_id` 幂等；权限申请清单写进设置页指引（含「事件订阅切长连接」这一步）；
- 群聊 `mention` 门禁 + 独立会话键。

### P1.5 · Slack（可选，团队场景）

- Socket Mode + `chat.startStream/appendStream/stopStream`（原生流式，工具步骤用 `task_update`）；
- Block Kit 审批四档（Approve/Reject/Trust command/Trust session）。

### P2 · 能力扩展

- 附件双向、语音转文字（复用现有视觉/识别能力）、群聊观察模式、多账号、通道健康面板（doctor）、开机自启、消息投递到「定时任务结果」。

---

## 8. 测试与验证策略（对齐本仓库纪律）

| 层 | 做法 |
| --- | --- |
| 纯逻辑（路由/会话键/分片/节流/幂等/白名单/配对） | 纯函数 + vitest，无 I/O |
| 通道适配器 | 注入 `fetch` 替身；断言请求体、退避序列、429 处理 |
| 运行时 sink | 构造假 `AgentSessionEvent` 序列，断言 `im.turn.delta` 的合并与结束语义 |
| 审批 | 假回调 → `PermissionBroker.resolve` 调用；超时路径用假计时器 |
| 协议镜像 | 新增 `RuntimeCommand`/`RuntimeMessage` 分支要同步 `protocol.ts` 三处镜像（`Pick` 列表 / 主进程转发 / 运行时 switch），照现有 `automation-*` 的写法 |
| 反向验证 | 每处关键断言至少做一次「删掉实现看它转红」 |

---

## 9. 风险与开放问题

1. **安全面（最高优先）**：IM 通道 = 远程执行入口。默认 `read-only` + 白名单 + 危险工具默认拒绝 + 全量审计；**明确声明「单操作者」信任边界**（OpenClaw 原文：不是对抗性多租户的隔离边界）。
2. **桌面应用不常开**：消息会丢。需要一个「离线补偿」策略：要么托盘常驻 + 开机自启（目前没有，需新增），要么接受「应用没开就收不到」，并在设置页写清楚。
3. **会话内存**：`MAX_PARKED_SESSIONS = 6` + 96MB 上限；IM 会话应按需打开、空闲释放，不要常驻。
4. **成本**：通道让 Agent 随时可被调用，token 消耗会上升。建议 per-channel 日限额 + 群聊禁用高成本工具。
5. **提示注入**：群聊/转发内容是外部输入。OpenClaw 专门有「untrusted-input wrapping」；我们至少要：群聊默认只接受白名单发送者 + 不把整段群历史塞进上下文。
6. **网络**：Telegram 在部分网络不可达，需支持 `apiBaseUrl` 覆盖（含代理）；飞书/钉钉长连接只需出站。
7. **平台条款**：个人微信/个人 WhatsApp 不做；WhatsApp Cloud 需要 Meta 资质，暂不排期。
8. **协议膨胀**：每加一个平台就往 `RuntimeCommand` 塞命令会让协议变脏。P1 起应把 IM 相关的命令/事件收在一个子命名空间（`im.*`），并考虑把「通道能力」与「会话执行」彻底切分（前者主进程自洽，后者只暴露 `ensure/prompt/abort` 三个）。

### 待与用户对齐的决策（实施前问一次）

- 首个平台选哪个：**Telegram（最快）** / 飞书（国内主力） / Slack（团队）；
- IM 默认访问模式：只读 / 受限（读+写工作区）/ 完全放行；
- 群聊是否进 P0（建议不进）；
- 桌面端是否要加「托盘常驻 + 开机自启」作为配套。

---

## 10. 参考来源

官方文档（一手）：
1. OpenClaw — 通道与路由、多 Agent 路由、配对、安全：`https://docs.molt.bot/channels/channel-routing`、`https://openclawcn.com/en/docs/concepts/multi-agent/`、`https://docs.openclaw.ai/channels/pairing`、`https://docs.openclaw.ai/gateway/security`
2. Slack — Socket Mode：`https://docs.slack.dev/apis/events-api/using-socket-mode`；流式消息：`https://docs.slack.dev/reference/methods/chat.startStream`；Events API 失败限制：`https://api.slack.com/apis/connections/events-api`
3. Telegram — Bots FAQ（限速/长轮询 offset/webhook 要求）：`https://core.telegram.org/bots/faq`
4. 飞书 — 流式更新卡片：`https://open.feishu.cn/document/cardkit-v1/streaming-updates-openapi-overview`
5. 企业微信 — 接收消息服务器配置（5s/3 次重试、AES、msgid 排重）：清华企业微信文档

产品文档与源码级摘要（二手/半手）：
6. Kiro Crew — Slack / Telegram / Discord 通道：`https://kiro.dev/docs/crew/interfaces/{slack,telegram,discord}`
7. GAIA — Bot Architecture（`BaseBotAdapter` / `GaiaClient` / `STREAMING_DEFAULTS`）：`https://deepwiki.com/theexperiencecompany/gaia/7.1-bot-architecture`
8. CopilotKit — `@copilotkit/bot` 平台无关核心 + Slack 适配器（能力门控、`chat.startStream`、HITL）：`https://socket.dev/npm/package/@copilotkit/bot-slack`、`https://github.com/CopilotKit/CopilotKit/pull/5274`
9. LangBot — 平台适配层 + 流水线；DuMate/Hermes — Gateway/Nodes/Channels 三层
10. Claude Code Telegram 桥两类做法：`https://jerr.ai/blog/posts/a-personal-claude-code-agent-on-telegram`（`claude -p --resume`）、`https://github.com/2510aaae4/claude-telegram-bot`（SDK + grammY + inline 按钮 + 队列）
11. 飞书流式坑与卡片方案：CSDN《飞书AI机器人流式输出实践》；企微回调实践文；WhatsApp Baileys vs Cloud API 对比文（Hermes/Quick.bot）
12. 微信个人号四种方案与风险对比（协议模拟 / Hook / UI 自动化 / 网页 API）

本仓库代码（本地一手）：
13. `src/main/index.ts:602`（utility 进程 fork）、`src/main/pi-runtime.ts:1599/2347/3373/434/5101/6047/6080`、`src/main/permission-broker.ts`、`src/shared/protocol.ts:1615/2457/2662`、`src/main/index.ts:200/324/411`、`node_modules/@earendil-works/pi-coding-agent/dist/modes/rpc/rpc-types.d.ts`
