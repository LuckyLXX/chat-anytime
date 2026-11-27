# PiDesktop「Skill 商店」设计与实施计划

> **本轮交付物 = 本设计/实施计划文档，不改任何代码、不写迭代记录、不提交。** 用户 2026-11 明确选择「先出完整设计方案与实施计划，本轮只评审」；实施须在审查通过后另行开始。本文自包含，可交由全新会话仅凭此文档落地。

## 1. 背景、目标与已确认决策

需求：依据 `https://skillhub.cn/install/skillhub.md` 的思路，在 PiDesktop 自带面板里**直接浏览 Skill 并安装**，不再让用户手工放目录、点重载。

调研发现官方其实有两条路，用户已拍板选第一条：

| 路线 | 事实 | 结论 |
| --- | --- | --- |
| 官方安装文档给的 CLI | `curl -fsSL https://skillhub-1388575217.cos.ap-guangzhou.myqcloud.com/install/install.sh \| bash`（Windows 不友好）、`skillhub search abc`、`skillhub install abc --dir <skills 目录>`；首次安装还要询问「是否设为优先源」；CLI 的 `--json` 输出未文档化 | **不采用** |
| 官方开源仓库 `Tencent/skillhub` 的 **Open API** | 文档原话：「开放 HTTP + JSON 接口，是为了覆盖 CLI 覆盖不到的产品接入场景：**在 Agent、IDE、浏览器插件或企业门户中内嵌搜索与安装**，搭建自己的技能广场」 | **采用** |

用户确认的四项决策：

1. **接官方 Open API**：面板直连 `https://api.skillhub.cn`，做列表/搜索/分类/排行/详情/版本/文件，**逐文件下载安装 + 逐文件 sha256 校验**，零 CLI、零 zip 解压依赖，装完不重启应用即可刷新技能清单。
2. **设置里新增独立「Skill 商店」分页**，与现有「技能与工具」分工清晰（商店管发现/安装，后者管启用/重载）。
3. **默认装用户全局 `<agentDir>/pidesktop-skills/`**，并提供「仅当前项目」`<workspace>/.pidesktop-skills/` 切换；不写 `~/.agents/skills` 共享目录。
4. **本轮只评审设计，不改代码。**

目标产出（实施轮）：一个可浏览 13 万+ 技能、搜索/分类/排行、看详情与 SKILL.md 预览、确认后一键安装到指定作用域、可卸载、装完清单即时更新且当前会话自动刷新的设置分页；`npm test` 与 `npm run build` 全绿。

## 2. 外部协议速查（已读官方文档 + 实测）

Base URL `https://api.skillhub.cn`；公开接口**无需鉴权**；时间戳为毫秒整数；`/file`、`/download` 返回 **302 重定向**到对象存储（Node `fetch` 默认跟随即可，**不要缓存/转发 Location**，其带时效签名）。

| 用途 | 方法 / 路径 | 关键参数 | 返回 |
| --- | --- | --- | --- |
| 列表/搜索 | `GET /api/skills` | `page` `pageSize`(1–100) `sortBy`(`updated_at`/`downloads`/`stars`/`installs`/`score`) `order` `keyword` `slug` `category` `source` `labels`(`k:v,k:!v`) | **信封**：`{code:0,message,data:{total,skills[]}}` |
| 详情 | `GET /api/v1/skills/{slug}` | — | **裸对象**：`{skill:{slug,category,source,iconUrl,displayName,summary,summary_zh,tags,stats,labels,…}, latestVersion:{version,createdAt,changelog}, owner:{handle,displayName,image}}` |
| 版本 | `GET /api/v1/skills/{slug}/versions` | — | `{slug,source,versions:[{versionId,version,changelog,createdAt}]}`，倒序 |
| 文件清单 | `GET /api/v1/skills/{slug}/files` | `version?` | `{files:[{path,size,sha256}],count,version}` ← **安装与校验的唯一真源** |
| 单文件 | `GET /api/v1/skills/{slug}/file` | `path` `version?` | 302 → 文件字节；响应头 `X-Content-SHA256` / `X-Content-Size`；**单文件上限 1MB，超出 413** |
| zip 整包 | `GET /api/v1/download` | `slug` `version?` `tag?` | 302 → zip（**本设计不用**） |
| 分类字典 | `GET /api/v1/categories` | `includeInactive?` | `{items:[{key,name,nameEn,level,sortOrder,active}],count}`，**必须运行时拉取，不硬编码** |
| Top 榜 | `GET /api/skills/top` | — | 信封，Top 50 |
| TRACE 评测 | `GET /api/v1/skills/{slug}/evaluation` | — | 可选展示 |

列表项字段：`slug`(唯一标识) `name` `description` `description_zh` `iconUrl` `ownerName` `category` `version` `homepage` `tags[]` `subCategories[{key,name}]` `downloads` `stars` `installs` `score` `labels{requires_api_key,pricing_type}` `created_at` `updated_at`。实测响应还带 `namespace.canonicalName`(如 `@ake/dev-god`)、`publisher` 等**未文档化字段**：只依赖文档字段，额外字段仅作容错展示。

约定与错误：统一错误体 `{"error":"…"}`，状态码 400/404/413/429/500/503；文档要求对 429/5xx/超时做**指数退避**；建议头 `X-API-Key`（团队标识，**敏感，只在服务端用，不要写前端代码或公开仓库**，文档称「后续会要求必填」）与 `X-Client-User-Id`（脱敏 `sha256(userId)` 前 16 位）。文档提示：较大调用量/正式商用应联系 `skillhub@tencent.com` 申请配额；不承诺 SLA、繁忙可能限流降级。已实测 `GET /api/skills?sortBy=downloads&order=desc&pageSize=3` 返回 `code:0` 与真实数据，接口可用。

## 3. PiDesktop 现状与落点（已核代码，实施必须遵守）

- **四档目录与优先级**：`src/main/runtime-skills.ts:26-34` 的 `skillPathsFor(workspace, agentDir, bundledDir)` 是**唯一路径真源**：`~/.agents/skills`(共享) → bundled `<install>/skills` → `<agentDir>/pidesktop-skills`(用户全局) → `<workspace>/.pidesktop-skills`(项目)，后者覆盖前者；**无 workspace 时项目档整段缺席**。`statePath=<agentDir>/pidesktop-skill-state.json`。`<agentDir>` 由 Pi SDK `getAgentDir()` 决定（`PI_CODING_AGENT_DIR` 或 `~/.pi/agent`）。本机全局目录**不存在**，首次安装须 `mkdirSync(recursive)`。
- **发现硬条件**：`src/main/skill-catalog.ts:88-114`，必须 `<slug>/SKILL.md`；frontmatter 是「假 YAML」，只认单行 `name`/`description`（`:49-67`），其余字段丢弃；`id = sha256(路径小写).slice(0,20)`（`:69`）。**不要改扫描、frontmatter、id 语义**。
- **清单链路**：`workspace-resources.ts`（5s TTL 缓存、**无 watcher**）→ `pi-runtime.ts:932 syncSkills()` 写模块级 `nativeSkills` → `emitResourceCatalog()`(`:1197`) 推 `{type:"resources"}` → `main/index.ts:610-625` 缓存转发 → `preload/index.ts:40-44` → `renderer/src/store.ts:753-755` → `state.resources` → `ResourceSettings.tsx`。⚠️ **`syncSkills` 只在 `activate()` 被调用一次**（`:2542`）；`emitResourceCatalog` 有 20+ 调用点但**不重扫**。装完必须显式 `workspaceResources.invalidate()` + `syncSkills()` + `emitResourceCatalog()`，否则面板永远显示旧清单。
- **系统提示在会话创建时冻结**：`pi-runtime.ts:4401` 的 `systemPromptOverride` 拼 `buildSkillsSystemPromptBlock(...)`，`:4403 await resourceLoader.reload()`。所以新增 skill 要让模型看见必须**重建会话**。`pi-runtime.ts:5061-5078 refreshActiveSessionForSubagents()` 是现成范式：空闲时 `createSession(同 SessionManager)` 重建（保留聊天历史），**忙碌时不打断、只发 warn 提示下次重建生效**。商店照抄此纪律（**不要**用 `reloadRuntimeResources` 的「忙碌直接拒绝」，也不要 `workspaceResources.clear()` 全清）。
- **既有命令范式**：`command.save`(`:6639-6651`)=写文件 + `invalidate` + `syncCommands` + `emitResourceCatalog`（不重建）；`skill.toggle`(`:6762-6768`)=`runResourceOperation` + `reloadRuntimeResources`。`resources.reload`(`:6556`) 同样要求「有激活会话 + 不 busy」。
- **架构纪律**：`AGENTS.md:21` —— 自建能力（MCP/Skill/Subagent/Todo）**只在 utility 进程**，不在 renderer/main。utility 已有全局 `fetch` 先例（`pi-runtime.ts:3827` 拉模型列表、`:3917`）。utility **无 Electron API**。
- **IPC 选型**：`runtime:send` **永不 reject**，命令失败只能靠 `{type:"error",message}` 推送 → 全局 toast（`src/main/command-error.ts`、`store.ts:956`）。因此不能靠 `await send()` 判断单条安装成败。现成同构先例是「拉取自定义模型列表」：`ModelSettings.tsx fetchModels()` → `send` → utility `fetchCustomProviderModels` → `RuntimeMessage.custom-models` / `custom-model-error` 推送 → `store.ts` 的 `customModelFetchStatus` 状态机。**商店采用同一形态**（详见 §4）。
- **设置页分页注册 4 处**：`App.tsx:258`(`SettingsTab` 联合)、`:449`(nav 按钮 + 巨型三元内容分支)、`:2495-2505`(`settingsTabs` 数组，命令面板入口)、`:361`(`SettingsDialog` props)。弹窗恒用 `settings-center settings-wide`，宽度不用改。
- **主题契约 5 处镜像**（新增 `data-pane` / `data-control` 必改，含字面量计数）：`AGENTS.md:64`、`docs/theme-guide.md`(data-pane 列表 / 「九个 tab」文案 / data-control 表)、`resources/skills/pidesktop-theme-creator/SKILL.md:53,55`(计数 39/104)、`…/references/variables.md:67,69`、`…/scripts/check_theme.py:69-90`(`KNOWN_PANES`/`KNOWN_CONTROLS`)。mirror 测试范式 `src/main/automation-panel-wiring.test.ts:82-95`。现有 `data-pane="resource-settings"`、`data-control="resource-reload"` 被 `ResourceSettings.test.tsx` 断言。
- **安全落盘范式**：`theme-assets.ts:91 themeScopeDir` 拒绝绝对路径/`..`/冒号/控制字符 + `serveThemeAsset` 的 realpath 纵深防御；`theme-assets.ts:41-43,269-320` 的「**不写半套**」纪律（单文件/合计/CSS 体积上限，超限全量校验后中止且不落任何文件）；`settings-store.ts:241 writeJsonAtomic`(tmp+rename)。`workspace-preview.ts` 的写接口**锁死在工作区内**，`<agentDir>` 在工作区外，必须自带根目录包含校验。
- **打包**：`electron.vite.config.ts` 用 `externalizeDepsPlugin()`，`build.files=["out/**/*","package.json"]`；`node_modules/tar` 是 **dev** 依赖、zip 库零实现、`DecompressionStream` 不含 zip → **逐文件 `/file` 路线恰好零新增依赖**，这是选它的核心理由。
- **demo 环境**：新增 `DesktopApi` 方法不同步 `src/renderer/src/demo-api.ts` 会**编译失败**；若只加 `RuntimeCommand` 分支，则须在 `demo-api.ts` 的 `send()` switch 加**明确降级**（「演示环境不支持…」），参照 `themeImport` 文案，不得伪造安装成功。
- 内置文档 `resources/skills/chatanytime-config/SKILL.md` 第 3 节/第 7 节现在教用户「手工放目录 + 重载」，新增商店后需补一句「也可从设置 → Skill 商店安装」。

## 4. 总体架构与数据流（实施采用方案）

**全部逻辑在 utility 进程**（与 `getAgentDir()`、skill 扫描、缓存、会话刷新同进程），渲染端只发命令、读推送状态。

```
SkillStoreSettings.tsx
  └ window.piDesktop.send({type:"skillStore.*", requestId, ...})   ← runtime:send（不 await 结果）
      └ main/index.ts:1255 → sendToRuntime → pi-runtime handleCommand（新增 case）
          ├ skill-store-client.ts   GET api.skillhub.cn（fetch + 超时 + 退避 + 归一化）
          ├ skill-store-install.ts  计划校验 → 下载到内存 → sha256 全量校验 → 临时目录 → 原子落盘
          ├ invalidate + syncSkills + emitResourceCatalog        ← 清单即时更新
          ├ refreshActiveSessionForSkills()                      ← 空闲重建 / 忙碌 warn
          └ post({type:"skill-store-result", requestId, kind, ok, data|error})
              └ store.ts handleRuntimeMessage 新 case → state.skillStore（loading/error/list/detail/install 状态机）
                  └ 组件重渲染
```

- **requestId**：渲染端 `crypto.randomUUID()` 生成，命令与 result 原样带回，避免列表/详情/安装并发时状态串台。
- **不新增 DesktopApi 方法**（走既有 `send`），因此 `preload/index.ts`、`main/index.ts` 的 `registerIpc` **无需改动**；也不改 `settings`，故 `updateSettings`(`:362-497`) 与 `settings-save-contract.test.ts` **不受影响**（实施者勿误改）。
- 新命令**不带 sessionId**，作用于当前 workspace（与 `resources.reload` 同口径）。
- utility 侧对 `query → 列表结果` 做**短 TTL 内存缓存**（如 30s）与在途请求合并，降低共享 API 压力；安装请求不缓存。

### 新增文件（预计）

| 文件 | 职责 |
| --- | --- |
| `src/shared/skill-store.ts` | 协议类型：`SkillStoreQuery` / `SkillStoreSkill` / `SkillStoreDetail` / `SkillStoreCategory` / `SkillStoreVersion` / `SkillStoreFile` / `SkillStoreScope`(`"global"\|"project"`) / `SkillStoreResult` / `SkillStoreCommand`(`skillStore.list`/`.detail`/`.categories`/`.top`/`.install`/`.uninstall`) / `SkillStoreMessage`。放 shared 供三方共用 |
| `src/main/skill-store-client.ts` | **纯逻辑、注入式 fetch**（参照 `jev-client.ts` 的 `defaultJevFetch`）：`list` / `top` / `categories` / `detail` / `versions` / `files` / `file`；base URL 常量、`AbortSignal.timeout`、429/5xx/超时有限次指数退避、信封 vs 裸对象归一化、`{error}`/HTTP 状态 → 中文可读消息、可选脱敏 `X-Client-User-Id` |
| `src/main/skill-store-install.ts` | **纯逻辑**：`planInstall(files, slug, targetRoot)`、`downloadAndVerify`、`commitInstall`、`uninstall`；路径安全、体积/数量上限、sha256 校验、临时目录 + 原子 rename、元数据读写、冲突判定 |
| `src/main/skill-store-client.test.ts` / `skill-store-install.test.ts` / `skill-store-wiring.test.ts` | 单测与接线断言 |
| `src/renderer/src/SkillStoreSettings.tsx` / `SkillStoreSettings.test.tsx` | 商店页组件与测试 |
| `src/renderer/src/styles.css` | 追加 `.skill-store-*`（复用 `.resource-page` / `.resource-card` / `.gallery-wall-grid` 骨架） |

**安装元数据**：`<agentDir>/pidesktop-skill-store.json`（tmp+rename 原子写），键为「scope + 目标绝对路径」，记录 `slug` / `canonicalName` / `version` / `installedAt` / `files[{path,sha256}]`。用途：标记「已安装 / 有更新」、卸载时只删自己装的那层、冲突判定。**不污染 skill 目录**（扫描只找 `SKILL.md`，无关文件不影响）。

### 修改文件（预计）

`src/shared/protocol.ts`（`RuntimeCommand` 加 `skillStore.*`；`RuntimeMessage` 加 `skill-store-result`）、`src/main/pi-runtime.ts`（handleCommand 新 case + 安装后刷新链 + `refreshActiveSessionForSkills`）、`src/renderer/src/store.ts`（`DesktopState.skillStore` 初值 + `handleRuntimeMessage` 新 case）、`src/renderer/src/App.tsx`（4 处注册）、`src/renderer/src/demo-api.ts`（`send()` switch 降级）、主题契约 5 处 + `docs/theme-guide.md` 计数文案 + mirror 测试、`resources/skills/chatanytime-config/SKILL.md`（补一句）、`AGENTS.md:26`（Skill 段补商店说明）。

## 5. UI 交互设计（`data-pane="skill-store"`）

- **页头**：标题「Skill 商店」+ 说明「来自 SkillHub（api.skillhub.cn）的公开技能；安装到本机后在『技能与工具』里管理启用」+ **作用域选择器**（用户全局 / 仅当前项目；未打开工作区时项目项禁用并提示）+ 刷新按钮 `data-control="skill-store-refresh"`。
- **浏览条**：搜索框（`keyword`，300ms 防抖，`data-control="skill-store-search"`）+ 分类下拉（运行时拉 `/api/v1/categories`）+ 排序下拉（综合/下载/收藏/最新）+ 「热门 Top 50」快捷入口；`data-control="skill-store-page"` 分页（pageSize 20，上/下页 + `total`）。
- **卡片网格**：图标（`iconUrl` 直连，失败回退占位）、名称、`description_zh` 优先（2 行截断）、`ownerName`、分类中文名、版本、下载/收藏/安装数；徽标「需要 API Key」(`labels.requires_api_key=true`)、「付费」(`pricing_type=paid`)、「已安装 / 有更新」（按元数据 + `state.resources.skills[].filePath` 父目录名兜底比对）。
- **详情展开/抽屉**：点卡片拉 `detail` + `versions` + `files`，展示版本选择器、changelog、**文件清单（路径/大小）**、`SKILL.md` 预览（`/file?path=SKILL.md`，≤1MB）、可选 TRACE 评测。**安装前汇总**「来源 / 版本 / 文件数 / 总大小 / 是否需要 API Key / 作用域」并显式确认（对应官方「安装前汇总来源、版本、风险再交用户确认」）。
- **安装反馈**：按钮 loading → 成功显示「已安装到 <作用域> · N 个文件 · 清单已更新」，并提示「当前对话空闲时自动刷新；若正在回复，新技能将在下次重建会话后可用」。失败**内联**展示中文错误（网络/429/404/413/校验失败/路径非法/磁盘/覆盖冲突），不靠 toast、不写半套。
- **卸载**：仅对本商店安装且带元数据的目录提供，二次 `window.confirm`（参照 `AutomationSettings.tsx:515`）；删前 realpath 判定，**绝不误删项目同名 skill 或共享目录**。
- **安全提示**（页面常驻）：技能包来自第三方，安装**只落盘不执行**；`SKILL.md` 正文与包内脚本由模型后续按需读取，请自行查看文件清单与预览后再安装。

## 6. 安全与边界（硬性）

1. **路径校验**（`planInstall` 全量前置）：拒绝绝对路径、`..`、盘符/冒号/NTFS ADS、控制字符、Windows 保留名（`CON`/`NUL`…）、超长路径、`\` 与 `/` 混用穿越；目标必须落在 `realpath(targetRoot)` 之内；必须含 `SKILL.md`。
2. **体积/数量上限**：单文件 ≤ **1MB**（`/file` 接口硬限，从 `files[].size` **下载前**即可判定）、合计 ≤ **32MB**、文件数 ≤ **200**、下载并发 ≤ **4**。⚠️ **含 >1MB 文件的技能首版明确拒绝**，提示「该技能包含大文件，暂不支持面板安装，请用官方 CLI/网页」——不静默 413、不半套落盘（后续可选增强见 §9）。
3. **完整性**：以 `/files` 清单的 `sha256` 为唯一校验源（**不依赖 302 后对象存储的 `X-Content-SHA256` 头**，重定向后可能丢失）；全部文件下载到内存、逐文件校验**全部通过**后才写临时目录并原子 rename；任一失败即丢弃，磁盘零残留。
4. **冲突**：`canonicalName`（未文档化字段，容错读取）与元数据不一致的同名目录 → 拒绝覆盖并提示；覆盖已存在安装需用户确认，旧目录先备份为 `<slug>.bak-<时间戳>` 再提交。
5. **不执行包内任何代码**；不写 `settings.json`、凭据、会话记录、长期记忆等既有数据文件。
6. **不破坏既有语义**：四档优先级、无 workspace 无项目档、slug 合并、`id=路径哈希`、`pidesktop-skill-state.json` 只存 disabled、正文不进系统提示。
7. `X-API-Key` **不写死、不落前端 bundle、不进仓库**；首版不带，若平台将来强制，提供本地设置项由用户填自己申请的 Key（存本地配置）。

## 7. 实施步骤（批准后的顺序）

1. **协议与纯逻辑层**：新建 `src/shared/skill-store.ts`；`src/main/skill-store-client.ts`（注入式 fetch、归一化、退避、超时）；`src/main/skill-store-install.ts`（计划/校验/落盘/卸载/元数据）。先写这 3 个**不碰宿主链路**的模块与单测。
2. **单测先行**：`skill-store-client.test.ts`（信封 vs 裸对象、query 拼装、错误映射、退避次数、超时、302 跟随、字段容错）、`skill-store-install.test.ts`（各类路径穿越/ADS/保留名/超长/超限/缺 SKILL.md/sha256 不匹配/**校验失败零落盘**/覆盖冲突/卸载只删自己/元数据原子写）、`skill-store-wiring.test.ts`（照 `theme-import-wiring.test.ts` 断言 protocol/pi-runtime/store/App/demo-api 接线）。
3. **utility 接线**：`protocol.ts` 加 `RuntimeCommand` 分支与 `RuntimeMessage.skill-store-result`；`pi-runtime.ts` `handleCommand` 加 case（list/top/categories/detail/install/uninstall）；安装成功后依次 `workspaceResources.invalidate(targetWorkspace)` → `syncSkills(targetWorkspace)` → `emitResourceCatalog()` → `refreshActiveSessionForSkills()`（照 `refreshActiveSessionForSubagents` 的空闲重建 / 忙碌 warn）；结果统一 `post({type:"skill-store-result", requestId, kind, ok, data|error})`。**不要**改 `reloadRuntimeResources` / `skill.toggle` / `resources.reload`。
4. **渲染端状态**：`store.ts` 加 `DesktopState.skillStore`（list/detail/categories/top/loading/error/installing/lastResult，按 requestId 归档）、`initialize` 初值、`handleRuntimeMessage` 新 case。
5. **商店页组件**：`SkillStoreSettings.tsx` + `.skill-store-*` 样式；`data-pane="skill-store"` 与 `data-control` 全套钩子；`SkillStoreSettings.test.tsx`（渲染、钩子、loading/error、已安装态、作用域禁用、确认流程）。
6. **注册与镜像**：`App.tsx` 4 处加 tab；`demo-api.ts` `send()` switch 加降级；主题契约 5 处 + `docs/theme-guide.md`（「九个 tab」→ 十个、计数 39/104 同步）+ mirror 测试；`chatanytime-config/SKILL.md` 与 `AGENTS.md:26` 补文档。
7. **全量验证**（§8）→ 通过后按 `docs/迭代记录.md` 格式追加当月归档条目（需求来源 → 落地文件与决策 → 关键数字 → 踩坑 → 验证结论 → 边界），并按仓库规范本地 `git add` + `git commit`（`feat(skill-store): 中文描述`）。**不 push、不打 tag、不改版本号**。

## 8. 验证方式

- **必须全绿**：`npm test` 与 `npm run build`。失败必须修复或如实上报，绝不跳过或降低标准。
- **单测覆盖**：上表 3 个新测试文件 + `SkillStoreSettings.test.tsx` + wiring/mirror 测试；回归 `skill-catalog.test.ts`、`runtime-skills.test.ts`、`workspace-resources.test.ts`、`resource-catalog.test.ts`、`ResourceSettings.test.tsx`、`demo-api.test.ts` 保持绿。
- **真机探针（需用户在应用内操作，实施轮可请用户配合）**：打开设置 → Skill 商店，验证列表加载、搜索、分类、Top 榜、详情与 SKILL.md 预览；安装 `find-skill-skillhub` 到全局 → 确认 `<agentDir>/pidesktop-skills/find-skill-skillhub/SKILL.md` 落盘且 sha256 与 `/files` 一致 → 「技能与工具」出现该 skill → 新会话系统提示含 `/skill:...` → 卸载后清单消失、不误删其它目录。
- **边界用例**：无网络 / 429 / 503 / 404 / 413（大文件拒绝）/ 校验不匹配零落盘 / 未打开工作区时项目作用域禁用 / 会话忙碌时安装仍成功且给出「下次重建生效」提示 / 项目同名 skill 覆盖全局时的解释 / Windows 中文路径 / 并发请求 requestId 不串台 / demo 环境不崩且不伪造成功。
- **打包验证**：`npm run verify:package`（若有）确认无新增运行时依赖被遗漏；逐文件路线应无需改 `package.json dependencies`。

## 9. 风险、假设与本轮/首版不做的事

- **Open API 为共享资源**：文档明确繁忙可能限流降级、不承诺 SLA，较大调用量/正式商用须联系 `skillhub@tencent.com`。首版做低频 + 客户端短缓存 + 退避，不承诺可用性；`X-API-Key` 未来若必填需另加本地配置项。
- **1MB 单文件硬限**：`/file` 对 >1MB 返回 413，故含大文件的技能首版**明确拒绝**。后续可选增强：对大文件走 `/api/v1/download` zip + 新增纯 JS 解压依赖（如 `fflate`，需进 `dependencies` 并同步打包校验）——**不在首版范围**。
- **Node 全局 fetch 不走系统代理**：企业代理环境可能拉不到。首版沿用 utility 全局 `fetch`（与拉模型列表一致）；若用户反馈再评估 main 的 `session.defaultSession.fetch`。
- **slug 冲突**：公开 API 以裸 slug 作唯一标识，但实测带 `namespace.canonicalName`，不同命名空间可能同 slug；元数据记 canonicalName 并拒绝异源覆盖。
- **同名覆盖**：装到全局后可能被项目目录同名 skill 覆盖，UI 需解释「为何没生效」。
- **会话忙碌**：不打断进行中的回合，明确提示下次重建生效；不复用 `reloadRuntimeResources` 的忙碌拒绝。
- **忙碌/无工作区**：`emitResourceCatalog` 不重扫这个坑必须靠显式 `invalidate + syncSkills` 规避（§3）。
- **id 是路径哈希**：删除后同名重装 id 相同，`pidesktop-skill-state.json` 里旧的 disabled 记录会「复活」到新技能上——既有语义，商店不 prune 但需在 UI 提示「该技能此前被停用」。
- **首版/本轮不做**：不实现 CLI 路线、不做「设为优先安装源」询问（该询问属 CLI 首次安装场景，API 路线不涉及）、不做发布/付费/组织私有技能、不做自动更新（只给「有更新」提示 + 手动重装）、不做 AI 工具化安装、不改 skill 扫描/frontmatter/id、不新增 settings 字段、不加 zip/CLI 依赖、不 push/打 tag/改版本号。
- **本轮不做**：任何源码修改、迭代记录写入、git 提交。

## 10. 交付与记录纪律

本轮：仅提交本计划供审查。实施轮结束且 `npm test` + `npm run build` 全绿后，按 `docs/迭代记录.md` 的结构把条目**追加到 `docs/迭代记录/YYYY-MM.md` 对应日期小节**（不在主文件堆正文），跨条目的稳定结论（Open API 契约、逐文件安装与 1MB 边界、装完刷新链的坑）按「沉淀索引」指向的文档/`memory_*` 长期记忆归档；最后本地 `feat(skill-store): …` 提交。**重启应用让改动生效是用户的步骤，绝不结束/重启宿主应用或其开发进程。**
