# 主题编写指南

自定义主题是一份 CSS（可选：同目录图片 / 字体资产）。导入方式：设置 → 外观 →「导入 CSS」或「导入主题目录」（目录内放 `theme.css` 与用到的资产文件）。主题 CSS 原样注入页面，不做选择器过滤——颜色、字体、布局、动画都可以改。

**资产怎么用**：CSS 里用**相对路径**引用同目录的图片 / 字体（`url(assets/bg.webp)`、`url(brand.woff2)`）。导入时应用把被引用的文件复制到 `~/.pi/agent/pidesktop-themes/<主题>/`（保留相对结构）并把 CSS 里的相对 `url()` 改写成内部协议地址，浏览器直接读盘——所以资产不受体积与 base64 膨胀影响（详见下节「资产文件」）。外链（`https://…`）、`data:` URL 与 `var()`／`#id` 引用原样保留，不会被改写。

## 明暗模式

用 `data-theme-effective` 区分模式，应用会跟随系统/用户选择自动切换：

```css
:root[data-theme-effective="light"] { --surface: #ffffff; }
:root[data-theme-effective="dark"]  { --surface: #0f172a; }
```

旧版模板（`html.theme-light` / `--bg-primary` 等历史写法）导入时会自动转换，无需手工迁移。

## 颜色 Token

主题通过覆盖语义变量换肤（完整清单见随安装包分发的内置 skill `pidesktop-theme-creator` 的 `references/variables.md`）。核心几组：


| 用途 | 变量                                                                                          |
| ---- | --------------------------------------------------------------------------------------------- |
| 表面 | `--surface` `--surface-muted` `--surface-raised` `--surface-sidebar` `--surface-conversation` |
| 文本 | `--text` `--text-muted` `--text-on-accent` `--text-on-user-bubble`                            |
| 强调 | `--accent` `--accent-hover` `--accent-soft` `--accent-text` `--focus-ring`                    |
| 气泡 | `--user-bubble` `--user-bubble-border` `--ai-bubble` `--tool-bubble-bg`                       |
| 代码 | `--code-surface` `--code-text` `--inline-code-surface` `--syntax-*`                           |
| 状态 | `--success` `--danger` `--warning` 及其 `-soft` / `-text`                                     |

## 结构钩子（公开 API）

类名属于实现细节，可能随版本变化；以下属性是稳定契约，结构化主题请只依赖它们：

**区域钩子 `data-pane`**：`sidebar` `topbar` `workspace` `work-area` `conversation` `timeline` `composer` `composer-status-stack` `task-panel` `memory-panel` `preview` `terminal` `ssh` `ssh-files` `question-panel` `settings-dialog` `permission-dialog` `landing` `turn-minimap` `markdown-outline` `gallery-menu` `gallery-wall` `gallery-services` `automation-settings` `automation-dialog` `automation-center` `memory-center` `context-center` `agent-settings` `general-settings` `model-settings` `resource-settings` `skill-store` `intranet-skill-store` `im-channel-settings` `appearance-settings` `theme-store` `subagent-settings` `hooks-settings` `usage-settings` `personal-drawer` `personal-worker-banner` `personal-settings` `command-palette` `image-lightbox`

> `landing` 是空态构图（未打开工作区 / 未开始对话时的居中提示块，含图标与主按钮），主题可据其做"着陆页"式重设计。

> `workspace` 是侧栏右侧的整个主工作区容器（含顶栏、会话区与预览面板），适合整体背景、圆角等容器级装饰；其内部的顶栏、会话区等各自另有更细粒度的区域钩子。

> `sidebar` 在**折叠态改变的只是几何**：折叠后 `data-pane="sidebar"` 落在 48px 宽（`--layout-sidebar-collapsed-width`）的图标窄条上，并同时带 `data-ui-sidebar-collapsed`；展开飞出层（点窄条图标弹出的话题/助手面板）仍是带 `data-pane="sidebar"` 的整栏。所以整栏级装饰（立绘、边饰、内边距）请用 `html:not([data-ui-sidebar-collapsed]) [data-pane="sidebar"]` 限定，否则会被塞进窄条。窄条里的按钮（展开、话题、搜索、助手入口）**没有 `data-control` 契约**，不要依赖。

> 话题列表自 2026-09-28 起分**全部 / 已归档**两屏：侧栏「最近话题」行右侧是视图切换，「已归档」屏复用同一套工作区分组结构（组头与 `data-row-kind="session"` 行钩子不变，组头的新建按钮只在「全部」屏出现）。整屏由带值状态 `data-ui-sidebar-view="archived"` 标识（`topics` = 全部话题、`files` = 工作区文件树）。「多选」（批量归档 / 恢复 / 删除）打开时 `<html>` 带布尔状态 `data-ui-session-multiselect`：行首图标位换成圆形勾选、选中行带 `.selected`。相关类名：视图切换 `.session-view-switch` / `.session-view-action`，操作条 `.session-selection-bar` / `.session-selection-count` / `.session-selection-action`（**类名不在契约内**，契约只看上面两个属性）。**归档是软归档**：会话文件原处不动，只是默认不进列表；从归档屏打开它会自动恢复。

> `terminal` 是预览面板内的嵌入式终端区域（xterm.js 宿主）。终端底色与正文色默认由 `--code-surface` / `--code-text` 驱动、选区与光标由 `--accent` 派生、滚动条滑块由 `--code-text` 派生；主题也可按需声明可选公开 token：`--terminal-bg` / `--terminal-fg` / `--terminal-cursor` / `--terminal-selection-bg` 及 16 色 `--terminal-ansi-black/red/green/yellow/blue/magenta/cyan/white`、`--terminal-ansi-bright-black/red/green/yellow/blue/magenta/cyan/white`（未声明的槽位自动回落按背景亮度切换的内置亮/暗校准板）；远端彩色输出（含 SSH 终端由渲染端着色的 `用户@主机:路径` 提示符）在任何底色下都由 xterm 的 `minimumContrastRatio 4.5` 保证可读。`[data-pane="terminal"]` 钩子可用于边框、内边距等容器装饰。
> `question-panel` 是 AI 提问（ask_question 工具）时从输入栏上方向上展开的应答面板，位于 `conversation` 区域内、`composer` 正上方。面板分页式逐题作答（右上角页码/箭头切换，草稿跨页保留），底部「忽略」取消提问、「继续」手动推进或提交；选择题第一个选项自动标注「（推荐）」——与工具描述约定一致（模型把最推荐的选项放第一位），单选点选/回车/空格即选中并自动进入下一题（末题自动提交，重选直接换项），多选保持勾选多个、由「继续」或输入框回车推进；面板内快捷键：Tab/上下键移动选择（单选上下键移动时同步改选但不跳页）、回车或空格确认（单选确认即跳页）。
> `memory-panel` 是会话区右上方面板坞的记忆页（待办页 `task-panel` 居前，两者合并为一个浮动面板坞，头部 tab 切换，关闭态为单个 FAB）。记忆页现在是**卡片列表**：每张卡带层徽标（核心 / 标准 / 归档）、两行要点/描述、字数/日期/作用域，悬停出现归档/删除按钮；筛选行上方有 全部/核心/标准/归档 分档按钮（`data-control="memory-layer-filter"`）。
> `memory-center` 是记忆中心（work-area 覆盖页，侧栏「记忆」入口 `data-control="memory-center-open-nav"` 或面板底部「记忆中心」`data-control="memory-center-open"` 打开）：**按助手分区块的分层图谱**（v5，2026-11-06）。每个有记忆的助手一个 `.mg-agent`（`data-memory-agent`，当前会话助手带「当前」徽标），区块顶部是 `.mg-index`（`data-memory-index`：索引预算条 + 口径 + 分层计数），下面三层泳道 `.mg-lane`（`data-memory-lane="core|standard|archive"`）；进了模型索引的主题从左侧主干接线到节点 `.mg-node`（`data-memory-node` / `data-topic-id` / `data-agent-id` / `data-layer` / `data-index-status="indexed|compacted|omitted|absent|archive"`），线宽 = 该行在索引里占的字数（`--mg-link`，颜色 `--mg-link-color`），归档层排在主干之外。折叠：`.mg-collapse`（单个助手）、`.mg-toggle-all`（全部）；默认展开当前助手、其余收起，有搜索 / 层 / 归属筛选时自动全展开。点节点后在右侧详情改分层、索引描述、要点、触发词（`data-control="memory-center-save"`；归档 `memory-center-archive`；两步删除 `memory-center-delete`；打开正文 `memory-center-open`）；右栏另外两个 tab 是「模型索引」（当前焦点助手新会话会注入的快照与 2,000 字预算）与「健康」。标题栏 `memory-center-close` / `memory-center-refresh`，筛选控件 `.memory-center-search` / `.memory-center-select` / `.memory-center-tabs`。归属徽标只在与区块主工作区不同时显示（全局、或其它工作区专属）。层徽标仍是 `.memory-layer-chip`。
`context-center` 是上下文中心（work-area 覆盖页，2026-11-13）：只读的会话成分说明书，跟随焦点会话。入口三处：输入框「上下文」弹层底部的「查看全部成分」（`data-control="context-center-open"`）、侧栏「上下文」（`context-center-open-nav`，折叠窄条同钩子）、命令面板「查看会话上下文」。结构：固定头（会话/模型/更新时间 + 刷新/关闭）+ 左侧成分导航（`.context-center-nav`，滚动高亮）+ 右侧滚动内容（`.context-center-content`）。六个分区（`#cc-section-overview|prompt|tools|resources|messages|runtime`）：占用总览（三段明细堆叠条 `.seg-system` / `.seg-tools` / `.seg-messages`，只在明细内部算占比）、系统提示词（真实 system sections + preamble 注入块 + 每回合尾部注入）、工具声明（按来源分组、展开看 schema）、资源注入（技能/子智能体/钩子/MCP/命令/记忆）、对话消息（角色占比 + 单条排行）、运行参数。提示词与 schema 一律 `<pre>` 纯文本（`.context-center-pre`，底色 `--code-surface`），不当 Markdown 渲染。控件钩子：`context-center-refresh` / `context-center-close` / `context-center-prompt-view`（分段/全文）/ `context-center-tool-filter`（来源筛选）。内容若比可视区窄，主题改 `.context-center-inner` 的 `max-width` 即可。

> `turn-minimap` 是会话时间线左缘（聊天气泡左侧空位）的「轮次缩略导航」——每个缩略块对应一轮对话（一次用户提问 + 对应 AI 回复），hover 放大成浮出卡片展示该轮摘要、点击滚动到该轮。`.turn-minimap` 窄条用 `var(--panel-bg)` 派生背景，`.turn-thumb` 缩略块、`.turn-thumb.active` 当前轮、`.turn-thumb-pop` 悬停放大的浮出卡片均可用 `[data-pane="turn-minimap"]` 后代选择器重设计。默认背景色走 `--surface`/`--accent-soft`，主题可覆盖。

> `markdown-outline` 是右侧预览面板的**文档大纲栏**（markdown 预览工具条的「大纲」按钮展开）——按标题层级缩进列出 h1–h6，点击平滑滚动到对应标题，滚动时高亮当前章节。`.markdown-outline` 是栏体（宽度 200px、`border-right`）、`.markdown-outline-title` 是「大纲」小标题、`.markdown-outline-list` 是可滚动列表、`.markdown-outline-item` 是条目（按层级设 `padding-left`）、`.markdown-outline-item.active` 是当前章节（默认走 `--accent-soft`/`--accent-text`）、`.markdown-outline.is-empty` 是无标题空态。窄面板（≤760px）下大纲栏改为在内容上方横排。相关控件钩子：`data-control="preview-outline-toggle"`（预览工具条的大纲开关，`aria-pressed` 标记展开态）。

> `markdown-outline` 与预览正文同属 `preview` 区域；正文内容块带 `content-visibility: auto`（长文档只渲染可视区），主题请勿给 `.preview-scroll` / `.markdown-surface` 及其祖先加`contain`/`transform`/`filter`——那会改变包含块、影响全屏弹层的定位基准。

> `settings-dialog` 是设置弹窗外壳：`header.settings-dialog-header`（标题「ChatAnyTime 设置」+ 当前分组/页面面包屑 `.settings-dialog-crumb` + 动态简介 + 关闭钮）+ `.settings-body` 两栏（212px 左导航栏 `.settings-tabs` / 右内容区 `.settings-content`，弹窗宽统一 `.settings-center.settings-wide` 1120px、高 760px）。左栏自上而下分三段：顶部固定搜索框（`.settings-nav-search`）、中间独立滚动的 5 组分类导航（`.settings-tabs-scroll` → `.settings-nav-group` / `.settings-nav-group-label` / `.settings-nav-item[.active]`：基础 / 模型与智能体 / 工具与扩展 / 连接与远程 / 自动化与统计，共 16 个入口，数据源在 `lib/settings-nav.ts`）、**底部常驻「当前版本」**（`.settings-version`，`data-control="settings-version"`）：取值来自主进程 `app.getVersion()`（打包版 = 安装包版本，dev 版 = package.json 版本），仅确认用、不可编辑；bootstrap 未回来时内容为空并 `:empty` 隐藏，不会留一条空分隔线。配色走 `--text-muted` 与 `--border`（顶部分隔线），主题可用 `[data-pane="settings-dialog"] .settings-version` 覆盖。

> `agent-settings` 是设置页「Agent 角色」tab（2026-09-22 重设计）——两栏：左栏角色列表（`.agent-rail`，含搜索框与「使用中」徽标 `.agent-rail-live`）与右栏编辑器（`.agent-editor`，顶部固定操作条 `.agent-editor-bar` + 可滚动分区卡片 `.agent-card`：身份 / 人格与系统提示词 / 对话行为 / 技能 / 扩展能力 / 内建工具权限）。结构钩子由 `renderer/src/AgentSettings.tsx` 提供，契约测试在 `AgentSettings.test.tsx`；**主题注意**：该页整体用了 `.agent-settings` 前缀的 (0,2,x) 特异性类名——因为 `.settings-dialog label/input/select`（(0,1,1)）会命中本页所有 label 与输入框，覆盖时必须同样带 `.agent-settings` 或更高特异性，否则会被打回「38px 输入框 + 15px 18px 外边距」并弄坏开关/勾选行尺寸。设置弹窗宽度自 2026-09-23 起十一个 tab 统一 `.settings-center.settings-wide`（1080px），切 tab 不再变宽（窄视口回落 `calc(100vw - 48px)`）。相关控件钩子：`data-control="agent-new"`（新建角色）、`agent-save`（保存角色）。

> `general-settings` 是设置页「通用」tab（2026-09-23 重排，2026-11-30 分组与折叠梳理）——顶部固定页头（`.general-page-head`，含标题与四个分区快捷跳转胶囊 `.general-section-nav`）+ 可滚动正文（`.general-settings-body`，按「基础配置 / 界面与快捷键 / 能力总闸与安全 / 视觉兜底与实验功能」四段分组标题 `.general-section-heading` 组织七张 `.general-card`：对话与权限 / 默认工作区 / 界面 / 快捷键 / 能力总闸 / 视觉识别（图片兜底）/ Jev 快速决策）+ 固定底栏（`.general-settings-footer`，左侧说明底栏统一保存范围，右侧「取消 / 保存通用设置」）。能力总闸是整行开关（`.general-switch-row`，`data-control="capability-switch"` + `data-capability="browser|ssh|computer"` 区分）；视觉识别（图片兜底）与 Jev 快速决策均采用可折叠扩展卡（`.general-card-collapsible`），未启用视觉识别时默认收起为单行头部（点头部或勾选启用即展开），Jev 默认收起，头部一行 = 展开钮（`data-control="jev-expand"`，带 `aria-expanded`）+ 标题 + 「实验性」与状态徽标（`.general-jev-badge`，取值 `experimental`/`ok`/`warn`/`busy`/`off`）+ 右侧启用开关；展开后的字段、测试连接（`data-control="jev-test"`）与结果行（类名 `.jev-test-result`，卡片上的徽标/开关是 `.general-jev-*`；该结果行还带 `data-role="jev-test-result"`，但 `data-role` 的契约值只有 `user`/`assistant`/`extension` 三种消息角色，主题不要选它）都在 `.general-card-body` 里。结构钩子由 `renderer/src/GeneralSettings.tsx` 提供，契约测试在 `GeneralSettings.test.tsx`。**主题注意**：与 `agent-settings` 同一条特异性纪律——覆盖本页 label/input/开关样式必须带 `.general-settings` 前缀，否则会被 `.settings-dialog` 的 (0,1,1) 全局规则压回；设置弹窗在本页也走 `.settings-center.settings-wide`。

> `model-settings` 是设置页「模型服务」tab（2026-09-23 重设计）——两栏：左服务商栏（`.model-rail`，按**自定义服务商 / 内置服务**分组、顶部带搜索框，行内「已配置」徽标，草稿服务带「未保存」，底部「+ 新增服务」）+ 右配置区（`.model-editor`：头部一行服务商信息 + 可滚动正文的两张分区卡片 `.model-card`：服务商信息 / 可用模型 + 固定底栏 `.model-settings-footer`）。**视觉识别（图片兜底）已移到「通用」页**（它是全局项，不属于任何单个服务商）。侧栏宽度 `var()`-free（216px 固定），预览区不参与。**主题注意**：与角色页同一条特异性纪律——覆盖本页 label / input / 行内开关样式必须带 `.model-settings` 前缀（(0,2,x)），否则会被 `.settings-dialog label/input/select/footer` 的 (0,1,1) 全局规则压回（38px 输入框、15px 18px 外边距）。设置弹窗在本页也走 `.settings-center.settings-wide`（1080px）。

> `skill-store` 是设置页「Skill 商店」tab（2026-11-04）——同一套 `.resource-page` 骨架：顶部固定条（标题 + 说明 + 作用域选择 + 刷新）+ 可滚动正文（常驻安全提示 `.skill-store-notice`、浏览条 `.skill-store-browse`、卡片网格 `.skill-store-grid` / `.skill-store-card`、分页 `.skill-store-pager`、内联结果条 `.skill-store-result`），点卡片在右侧打开绝对定位的详情抽屉 `.skill-store-detail`（文件清单 / SKILL.md 预览 / 安装确认 `.skill-store-confirm`）。卡片是整块可点的 `<button>`（`data-control="skill-store-open"`，带 `data-skill-slug`），主题若改按钮外观需同时还原 `.skill-store-card` 的 `text-align:left` 与 `color: inherit`，否则文字会居中并变色。相关控件钩子：`skill-store-refresh`（刷新）、`skill-store-scope`（安装作用域：用户全局 / 仅当前项目）、`skill-store-search` / `skill-store-category` / `skill-store-sort` / `skill-store-top`（浏览条）、`skill-store-page`（分页区）、`skill-store-install` / `skill-store-confirm-install` / `skill-store-uninstall`（详情抽屉动作）、`skill-store-close-detail`（关闭抽屉）。
> `intranet-skill-store` 是设置页「内网 Skill 商店」tab（2026-11-10，LanSkills 接入）——与 `skill-store` **共用同一个浏览组件**（搜索/分类/详情抽屉/安装确认/卸载与 `skill-store-*` 钩子完全一致，靠 `data-pane` 区分作用域），差异只有：头部多一层地址配置卡（`.intranet-store-form`，`intranet-store-url` / `intranet-store-save` / `intranet-store-test` / `intranet-store-change`）与状态条（`.intranet-store-status`），没有「热门 Top 50」，排序只有最近更新/名称。未配置地址时页面只渲染配置卡（`.intranet-store-help` 是可折叠的部署指引）。
>
> `resource-settings` 是设置页 **MCP Server / Skill / 自定义命令** 三个 tab 共用的 `data-pane`（2026-11-23 从原「技能与工具」一个 tab 拆开）——三页都是两段式：根 `.resource-page.resource-split-page`（顶部固定条 `.resource-page-head` + 中段 `.resource-split-layout`），左栏 `.resource-split-rail`（搜索框 + 逐条列表 `.resource-split-rail-item[.active]` + 新建钮）+ 右栏 `.resource-split-detail`（固定标题条 `.resource-split-detail-bar` + 可滚动 `.resource-split-detail-body`）。列表条目是 MCP 服务器 / Skill / 自定义命令本身，点选后右栏显示该条目的启用开关、认证、工具暴露、编辑/删除或模板预览；新建·编辑表单（`.mcp-config-form`）也收进右栏。**即改即发**：没有整页保存语义，因此没有底栏。三页共用 `data-control`：MCP `mcp-add` / `mcp-save`，命令 `command-add` / `command-save`，三页页头都有 `resource-reload`；Skill 页只有 `skill.toggle` 行内开关，无新增钩子。
>
> `subagent-settings` 是设置页「子智能体」tab（2026-11-23 改**两段式**）——同一套 `.resource-split-page` 骨架：左栏逐条列出 `ResourceCatalog.subagents`（三档合并结果；内置条目带「内置」徽标），另有一个页面级「Codex CLI」入口；右栏按选中项显示只读定义详情（`.resource-item` + 系统提示词 `.resource-split-template`）、内置条目的执行模型/思考等级覆盖（`.subagent-model-edit`）、可编辑定义表单（`.subagent-form`）或 Codex 配置卡（`data-codex-card`）。整页仍是 `<form>`，底部动作条 `.subagent-form-actions` 固定在滚动主体之外（表单较长时保存钮仍可见），只在表单展开时渲染。

> `im-channel-settings` 是设置页「消息通道」tab（2026-11-12 引入，2026-11-13 改**两段式**）——`.resource-page` 骨架：页头右侧是总闸开关（`data-control="im-channel-enable"`），正文是 `.im-channel-layout` 网格：左栏 `.im-channel-rail`（通道列表，条目 `.im-channel-rail-item`，选中态 `.active`，状态点 `.im-channel-rail-dot` 四态；底部「添加自定义通道」`data-control="im-custom-add"`）+ 右栏 `.im-channel-detail`（选中通道的详情面板：顶部固定操作条 `.im-channel-detail-bar` + 可滚动正文 `.im-channel-detail-body`，未选中时 `.im-channel-detail-empty`）。
>
> 飞书详情里是启用开关（`im-feishu-enabled`）、App ID / App Secret（`im-feishu-appid` / `im-feishu-secret`，后者是 password 输入、保存后即清空）、权限下拉（`im-feishu-access`）、回复助手（`im-feishu-agent`）、工作区（`im-feishu-workspace`）、审批超时分钟数、白名单多行文本（`im-feishu-allowfrom`，逗号/换行分隔）、回执开关；操作条上固定保存（`im-feishu-save`）与测试连接（`im-feishu-test`）。状态徽标 `.im-channel-badge`（`-ok` / `-busy` / `-error` / `-off` 四态，已连接时带机器人名），测试结果行 `.im-channel-test`（`-ok` / `-error`），连接错误原文 `.im-channel-status-error`；`.im-channel-help` 是可折叠的后台配置步骤（含「事件订阅与回调都选长连接」这一步），`.im-channel-safety` 是安全边界卡。**主题注意**：本页的 label / input / textarea 规则都带 `.im-channel-*` 前缀（(0,2,x)），因为 `.settings-dialog label/input` 的 (0,1,1) 会把它们打回 38px 高输入框与 15px 18px 外边距。
>
> 自定义通道的详情（`.im-custom-*`，给内网工作软件用）复用同一套 `.im-channel-grid` / `.im-channel-actions` 表单骨架，另有 Token 行 `.im-custom-token-row`、通道 id `.im-custom-id`、对接说明 `.im-custom-protocol`；控件 `im-custom-enabled` / `im-custom-save` / `im-custom-delete`，回复助手 `im-custom-agent`（2026-11-16）；Token 行有三个按钮：生成 `im-custom-token-generate`、显示/隐藏 `im-custom-token-reveal`、复制 `im-custom-token-copy`；白名单上方的「放行所有 peerId」勾选是 `im-custom-allow-any`（勾选后白名单 textarea 变为 disabled）（`im-custom-token` / `im-custom-host` / `im-custom-port` / `im-custom-allowfrom` / `im-custom-label` / `im-custom-access` 也已标注，见 check_theme.py）。左栏列表与右栏切换只改选中项，不整页滚动。

> `hooks-settings` 是设置页「钩子」tab（2026-09-23 重设计）——`.resource-page` 骨架，页头右侧是「启用钩子」总闸（`data-control="hooks-enable"`，`data-control="hooks-add"` 是新建）；正文两张卡片（规则 / 新建·编辑），规则卡里 `.hook-event-legend` 是事件说明表；项目级规则显示指纹审批状态，`data-control="hooks-trust"` 用于批准或撤销信任；每条规则行内显示最近一次运行（来源/耗时/摘要，`.hook-run-status`）与 `data-control="hooks-run-log"` 展开的最近 3 次记录；新建卡顶部是模板区 `.hook-templates`（`data-control="hooks-template"`）；底部动作条同 `subagent-settings`。

> `appearance-settings` 是设置页「外观」tab（2026-09-23 重设计，2026-11-30 补齐统一页头 `.appearance-page-head`，2026-12-06 将主题切换与导入收拢进独立「主题商店」弹窗）——两列：左列四张 `.appearance-card`（默认主题 / 主题商店入口 / 界面微调 / 透明度）+ 右列 sticky 实时预览（`.appearance-preview`，列宽 `minmax(340px, 46%)`，`.theme-preview-body` 高 460px）+ 固定底栏 `.appearance-page-footer`。`theme-store` 是「主题商店」弹窗（`data-pane="theme-store"`，位于设置弹窗上层 `z-index: 60`），每卡上方展示浅色 / 深色壁纸，下方展示对应气泡配色，支持一键导入 CSS / 主题目录、点选即时预览与点「应用」（`data-control="theme-store-apply"`）落盘。

> `usage-settings` 是设置页「用量统计」tab（2026-09-23 重设计）——纯只读页：顶部固定条（标题 + 范围筛选 `data-control="usage-agent-filter"` + 刷新）+ 可滚动正文（三张总览卡 `.usage-summary-card` + 四张 `.usage-card`：活跃热力 / 按天 / 按模型 / 最近会话）；**没有操作条**。

> `automation-settings` 是设置页「自动化任务」tab（位于 `settings-dialog` 内，2026-11-26 收口为全局并发与超时策略卡 + 直达任务工作台入口）；`automation-dialog` 是「创建/编辑自动化任务」弹窗；`automation-center` 是统一的全页「任务工作台」（work-area 覆盖页，含运转总览、快速派发栏、任务与排期、运行记录及就地转写预览），打开时隐藏会话区的待办/记忆浮层。相关控件钩子：`data-control="automation-open"`（侧栏「工作台」入口 + 折叠态窄条图标，直接打开全页 `automation-center` 并带运行中/需关注角标）、`automation-dispatch`（工作台快速派发提交按钮）、`automation-run`（运行一次/重跑）、`automation-toggle`（启停开关，`role="switch"` + `aria-checked` 标记两态）、`automation-runs-tab`（工作台「运行记录」视图 tab）、`automation-stop`（运行中任务的「停止本次」）、`automation-center-back`（返回对话）、`automation-sessions-toggle`（侧栏底部「自动化会话 N」收纳开关，默认隐藏历史流水，但侧栏顶部「运行中」默认露出正在执行的后台任务）。未在控件列枚举的地方用类名 `.automation-*` / `.workbench-*` 命中。

> `ssh` 是预览面板的 SSH 主机管理 tab（`data-pane="ssh"`，与 `terminal` 同层；远程终端 tab 本体也是 `terminal` 区域）。主机列表/表单/指纹确认卡用类名 `.ssh-host-*` / `.ssh-fingerprint-*` 命中，安全存储警告条 `.ssh-insecure-warning`；主机清单按分组折叠展示（`.ssh-group-*` 类名，未分组为固定尾节）。相关控件钩子：`data-control="ssh-open"`（侧栏「新建话题」下方的「SSH」入口 + 折叠态窄条图标）、`ssh-host-create` / `ssh-host-save` / `ssh-host-delete` / `ssh-host-connect`（主机面板动作；`ssh-host-save` 只在编辑表单里出现）、`ssh-host-test`（主机行「测试」：连一次并显示往返延迟，成功/失败都写在行内）、`ssh-trust-fingerprint`（首次连接指纹确认卡）、`ssh-password-submit` / `ssh-password-cancel`（主机没有可用密码时弹出的密码输入卡，含「密码被拒后重弹」）、`ssh-group-create` / `ssh-group-save`（分组新建/保存）；删除分组等未枚举的图标按钮用 `.ssh-host-*` / `.ssh-group-*` 区域内的按钮通用选择器命中。

> `ssh-files` 是 SSH 远程终端内的**远端文件面板**（`data-pane="ssh-files"`，位于 `data-pane="terminal"` 区域**内部**的下方分屏，不是独立区域也不是覆盖层）。终端区域此时是竖向 flex：`[终端][操作条][文件面板]` —— 终端只变矮不变窄。面板由操作条里的按钮开关（`.ssh-files-toggle`，未开时显示「远端文件」、已开时显示「收起文件」且带 `.active`）；**开关在操作条里而不在面板内**，故永远不会被面板遮住。面包屑/列表行/传输进度分别用 `.ssh-files-*` / `.ssh-transfer-*` 类名命中。相关控件钩子：`data-control="ssh-files-toggle"`（开关）、`ssh-upload` / `ssh-download`（上传/下载按钮）、`ssh-transfer-cancel`（进行中传输的取消按钮）。**主题注意**：面板高度是 flex 的 `0 0 45%`（含 `min-height: 140px`），主题若要改高矮请改这个 flex 基准值，不要改成 `position: absolute`（会重新变成覆盖层并遮住开关）。传输进度条的宽度由内联 `style.width` 驱动，主题改高度/颜色即可，不要改 `width`。

```css
[data-pane="composer"] { border-image: url(frame.webp) 0 220 fill; border-radius: 0; }
[data-pane="sidebar"]  { border-right: 2px solid var(--accent); }
```

**消息角色 `data-role`**：`user` / `assistant` / `extension`（加在每条消息的 article 上）。

**控件钩子 `data-control`**（关键按钮与输入控件，同样有契约保障）：


| 控件                                        | 值                                               |
| ------------------------------------------- | ------------------------------------------------ |
| 新建话题（侧栏）                            | `new-session`                                    |
| 今日驾驶舱（侧栏顶部 + 折叠窄条）           | `today-open`                                     |
| 日历与个人待办（侧栏快捷坞 + 总控侧栏）     | `calendar-open`                                  |
| 侧栏视图页签（助手 / 工作区）               | `sidebar-tab-agents` / `sidebar-tab-topics`      |
| 顶栏工作模式切换（工程 / 总控）             | `mode-engineering` / `mode-personal`             |
| 任务工作台（侧栏新建话题下方 + 折叠窄条）   | `automation-open`                               |
| 任务工作台：快速派发 / 停止本次 / 返回对话 / 自动化会话开关 | `automation-dispatch` / `automation-stop` / `automation-center-back` / `automation-sessions-toggle` |
| 自动化任务：运行一次 / 启停开关（`role="switch"` + `aria-checked`） | `automation-run` / `automation-toggle` |
| 任务工作台「运行记录」视图 tab              | `automation-runs-tab`                           |
| SSH 远程终端（侧栏新建话题下方 + 折叠窄条） | `ssh-open`                                      |
| SSH 主机面板：新建/保存/删除/连接/测试       | `ssh-host-create` `ssh-host-save` `ssh-host-delete` `ssh-host-connect` `ssh-host-test`（`ssh-host-save` 只在编辑表单里） |
| SSH 首次连接指纹确认卡的「信任并连接」      | `ssh-trust-fingerprint`                          |
| SSH 密码输入卡的「连接」/「取消」（无密码或密码被拒时） | `ssh-password-submit` / `ssh-password-cancel` |
| SSH 远端文件面板：开关 / 上传 / 下载 / 取消传输 | `ssh-files-toggle` `ssh-upload` `ssh-download` `ssh-transfer-cancel` |
| 内网 Skill 商店：地址 / 保存并连接 / 测试连接 / 更改地址 / 刷新 | `intranet-store-url` `intranet-store-save` `intranet-store-test` `intranet-store-change` `intranet-store-refresh` |
| 设置（侧栏底部）                            | `settings`                                       |
| 打开工作区（顶栏 + 空态主按钮）             | `workspace-open`                                 |
| 预览面板开关（顶栏）                        | `preview-toggle`                                 |
| 预览空态新建入口（浏览器 / 文件 / 终端 / SSH） | `preview-add-browser` / `preview-add-file` / `preview-add-terminal` / `preview-add-ssh` |
| 预览大纲开关（预览工具条）                  | `preview-outline-toggle`                         |
| 电脑控制开关（顶栏，aria-pressed 标记开启态） | `computer-toggle`                              |
| 作品下拉开关（顶栏，aria-expanded + 数量角标） | `gallery-toggle`                                 |
| 作品：运行 / 继续开发 / 打开作品墙 / 登记新作品 / 打开所在文件夹 / 移除 / 面板数据（数据… 与清空） | `gallery-run` / `gallery-develop` / `gallery-open-wall` / `gallery-publish` / `gallery-reveal` / `gallery-remove` / `gallery-data` / `gallery-data-clear` |
| 作品墙「运行中的服务」看板：打开页面 / 日志 / 重启 / 停止（已结束的记录为「重起 / 移出」） | `gallery-service-open` / `gallery-service-log` / `gallery-service-restart` / `gallery-service-stop` |
| 角色页：新建角色 / 保存角色 | `agent-new` / `agent-save` |
| 设置弹窗左栏底部：当前版本 | `settings-version` |
| 通用页：能力总闸 / Jev 测试连接 / Jev 展开 | `capability-switch`（+ `data-capability`） / `jev-test` / `jev-expand` |
| 模型服务页：新增服务 / 删除服务 / 保存 / 拉取模型 | `model-provider-add` / `model-provider-delete` / `model-save` / `model-refresh` |
| 模型行：手动添加 / 思考等级 / 思考等级面板开关 | `model-add` / `model-thinking-levels` / `model-thinking-panel` |
| 技能与工具页：重载资源 / 添加 MCP / 保存 MCP / 添加命令 / 保存命令 | `resource-reload` / `mcp-add` / `mcp-save` / `command-add` / `command-save` |
| 外观页与主题商店：打开主题商店 / 应用主题 / 导入 CSS / 导入主题目录 / 清空 / 保存当前主题 / 对话阅读形态 / 模糊特效 / 保存外观设置 | `appearance-open-theme-store` / `theme-store-apply` / `appearance-import-css` / `appearance-import-theme` / `appearance-clear-css` / `appearance-save-theme` / `appearance-chat-style` / `appearance-blur` / `appearance-save` |
| 顶栏：打开命令面板 | `command-palette-open` |
| 子智能体页：新建 / 保存 / 内置定义允许浏览器自动化 | `subagent-add` / `subagent-save` / `subagent-browser-tools` |
| 钩子页：总闸 / 新建 / 保存 / 项目规则信任 / 最近运行记录 / 模板 | `hooks-enable` / `hooks-add` / `hooks-save` / `hooks-trust` / `hooks-run-log` / `hooks-template` |
| 用量统计页：助手范围筛选 | `usage-agent-filter` |
| 面板坞开关 + 待办页 tab（会话区右上方 FAB） | `task-panel-toggle`                              |
| 记忆页 tab（面板坞内）                      | `memory-toggle`                                  |
| 记忆页/中心：分档筛选 / 打开中心 / 侧栏入口 | `memory-layer-filter` / `memory-center-open` / `memory-center-open-nav` |
| 记忆中心：关闭 / 刷新索引 / 保存元信息 / 归档 / 删除 | `memory-center-close` / `memory-center-refresh` / `memory-center-save` / `memory-center-archive` / `memory-center-delete` |
| 上下文中心：输入框弹层入口 / 侧栏入口 / 关闭 / 刷新 / 分段全文切换 / 工具来源筛选 | `context-center-open` / `context-center-open-nav` / `context-center-close` / `context-center-refresh` / `context-center-prompt-view` / `context-center-tool-filter` |
| 发送                                        | `send`                                           |
| 停止（生成中与发送互换显示）                | `stop`                                           |
| 添加附件                                    | `attach`                                         |
| 待发送队列条目操作                          | `queue-edit` / `queue-send-now` / `queue-remove` |
| 访问模式                                    | `access-mode`                                    |
| 计划模式开关（访问模式下拉内）              | `plan-toggle`                                    |
| 模型快捷切换                                | `model-select`                                   |
| 思考级别                                    | `thinking-select`                                |
| 思考块展开/收起（消息内）                   | `thinking-expand`                                |
| 上下文占用指示（顶栏）                      | `context-usage`                                  |
| 预览工具栏元素选择                          | `browser-pick`                                   |
| 预览工具栏下载设置                          | `browser-download-toggle`                        |
| 消息操作                                    | `copy` / `edit` / `regenerate` / `share`         |

```css
/* 圆形发送按钮，生成中换成呼吸的停止按钮 */
[data-pane="composer"] [data-control="send"],
[data-pane="composer"] [data-control="stop"] { border-radius: 50%; }
[data-ui-generating] [data-control="stop"] { animation: pulse 1.6s infinite; }
/* 重设计输入框本体 */
[data-pane="composer"] textarea { font-family: "Brand", monospace; caret-color: var(--accent); }
```

`send` / `stop` 占据同一位置、按生成状态互换；重设计时建议两个一起写，避免状态切换时跳变。模型/思考菜单、斜杠指令面板都是 `composer` 区域的子元素，用 `[data-pane="composer"]` 后代选择器即可命中。**模型快捷切换是两段式级联菜单**（2026-11-04）：一级 `.model-select-menu` / `.model-menu-providers` 只列供应商（`.model-menu-provider`，当前供应商带 `.active`），二级 `.model-menu-panel` 列该供应商的模型（`.model-menu-search` 搜索框 / `.model-menu-models` / `.model-menu-model`，当前模型带 `.active`）；面板默认在右侧，放不下时带 `.flip` 翻到左侧，分屏窄格两侧都放不下时带 `.inline` 就地替换供应商列（外层同时带 `.model-menu-compact`、供应商列隐藏）。**改这两个容器时必须保留 `.model-select-menu` 的 `overflow: visible`**，否则绝对定位的二级面板会被整块裁掉。生成中回车排队的消息显示在 `composer` 区域顶部的待发送列表（条目带 `data-queue-kind="steering|followUp"`，`steering` 为“立即发送”升级后的优先形态）。

**行级钩子（侧栏列表内部）**：`data-row-kind`（`workspace` 工作区分组头 / `session` 会话行 / `agent` 助手行）+ 布尔 `data-row-active`（选中行）+ 布尔 `data-row-expanded`（工作区分组展开）。主题可精确重设计行、牌匾、折叠与展开态。

**节点级钩子（时间线内部）**：`data-node-kind`（时间线段类型：`thinking` / `tool-call` / `text`）+ `data-node-state`（`running` / `completed` / `error` / `aborted`，缺失为普通态）。用于“思考中扫光”“工具运行微光”等状态动画；`aborted` 是用户中止（不是失败），主题应给它中性而非告警色。

**输入框分区钩子 `data-composer-zone`**：`queue`（排队列表）`status-stack`（计划 / 团队两条状态条**共用**的自适应容器，同一元素上带 `data-pane="composer-status-stack"`；它只占 composer 的一个网格行，主题不要再假设「每条状态条各占一行」）`plan`（计划模式状态条）`team`（团队状态条）`attachments`（附件预览条）`error`（附件错误条）`input`（输入行）`footer`（工具栏行）`stats`（dsh 风格会话性能统计行；渲染在输入框卡片**上方**、时间线底部呼吸区内，绝对定位 `bottom: calc(var(--composer-space) - 34px)`，流式时行首带主色实时速度组；空数据整行隐藏，分屏窄格同样隐藏）`popup`（斜杠/引用/访问模式/模型/思考/上下文明细菜单）。

> `popup` 是绝对定位浮层：主题**不得修改其 `position`**（改成 `relative` 会落入网格隐式行并把排布打乱）；给浮层加层级请只改 `z-index`。

**设计模式退役（2026-11-28 迁移说明）**：独立的「设计模式（Design Studio）」已下线，下列钩子不再命中任何元素——`scripts/check_theme.py` 会把它们提示为「已退役的钩子」（警告，不阻断通过）。退役区域 `data-pane`：`design` `design-toolbar` `design-tools` `design-canvas` `design-layers` `design-inspector`；退役控件 `data-control`：`design-toggle` `design-send-ai` `design-export` `design-undo` `design-redo` `design-tool-select` `design-tool-frame` `design-tool-rect` `design-tool-text` `design-layer-lock`；退役状态 `data-ui-design-open`。

**自动化右侧抽屉退役（2026-11-26 迁移说明）**：独立的右侧 `automation-panel` 抽屉已收敛进全页任务工作台 `automation-center`，退役区域 `data-pane="automation-panel"` 与退役控件 `data-control="automation-panel-close"`、`data-control="automation-panel-manage"` 由 `scripts/check_theme.py` 提示为已退役警告（不阻断通过）。

**工作流编排退役（2026-11-23 迁移说明）**：独立的「工作流中心」已下线，下列钩子不再命中任何元素，旧主题里的对应选择器请直接删除——`scripts/check_theme.py` 会把它们提示为「已退役的钩子」（警告，不阻断通过），而真正未知的钩子仍严格报错。退役区域 `data-pane`：`workflow-center` `workflow-list` `workflow-main` `workflow-canvas` `workflow-inspector` `workflow-runs` `workflow-run-details` `workflow-run-strip`；退役输入框分区 `data-composer-zone="workflow"`；退役控件 `data-control`：`workflow-center-open` `workflow-center-close` `workflow-view-edit` `workflow-view-runs` `workflow-refresh` `workflow-open` `workflow-create` `workflow-create-blank` `workflow-copy` `workflow-name` `workflow-save` `workflow-delete` `workflow-delete-confirm` `workflow-delete-cancel` `workflow-dirty-save` `workflow-dirty-discard` `workflow-dirty-cancel` `workflow-run` `workflow-run-start` `workflow-run-cancel` `workflow-run-input` `workflow-run-open` `workflow-run-details` `workflow-run-dismiss` `workflow-run-close` `workflow-run-stop` `workflow-run-execution` `workflow-run-content-artifact` `workflow-run-content-transcript` `workflow-runs-refresh` `workflow-runs-more` `workflow-stop` `workflow-pending-locate` `workflow-node-add` `workflow-layout-auto` `workflow-view-fit` `workflow-zoom-out` `workflow-zoom-in` `workflow-zoom-reset` `workflow-inspector-toggle` `workflow-connect` `workflow-edge-delete` `workflow-node-delete` `workflow-node-kind` `workflow-node-source` `workflow-node-subagent` `workflow-node-thinking` `workflow-node-tools-inherit` `workflow-node-tool` `workflow-node-access` `workflow-node-execution` `workflow-node-artifact-load` `workflow-node-run-details` `workflow-rework-toggle` `workflow-rework-entry` `workflow-rework-gate` `workflow-rework-attempts` `workflow-inspector-workflow-tab`；命令面板动作 `view.workflow`。`composer-status-stack` 与 `data-composer-zone="team"` 仍在契约内（计划 / 团队状态条继续共用该容器）。

**部件钩子 `data-part`（主屏、消息、右侧边栏与分屏内部，共 18 个）**：`bubble`（消息正文框，已内置 `position: relative`，可直接挂 `::before` / `::after` 角花、印章、九宫格画框）、`avatar`（消息头像框）、`actions`（复制/编辑/重试操作胶囊条）、`timeline`（思考与工具折叠盒）、`code-block`（围栏代码块外壳）、`reply-files`（助手回复底部交付产物折叠面板）、`session-banner`（会话顶部自动化/分支来源横幅）、`preview-tab`（右侧预览单个标签项，激活态带布尔 `data-tab-active` 并携带 `data-preview-kind`）、`preview-divider`（右侧预览可拖分割条）、`preview-empty-card`（右侧预览空态的标题与 4 个快捷入口独立卡片壳，独立于全高 `data-preview-zone="empty"` 舞台背景）、`split-divider`（分屏格子间可拖分割条）、`split-pane-header`（分屏格子头部）、`brand-mark`（品牌字标宿主，支持 `--brand-mark-image` 替换）、`sidebar-tabs`（侧栏助手/工作区切换容器）、`sidebar-search`（侧栏搜索框外壳）、`sidebar-dock`（侧栏底部 5 格快捷坞容器）、`mode-switch`（顶栏工程/总控模式切换胶囊）、`git-branch`（顶栏 Git 分支徽标）。搭配 `[data-role="user|assistant|extension"] [data-part="..."]`、`[data-part="preview-empty-card"]` 或 `[data-pane="preview"] [data-part="preview-tab"][data-tab-active]` 即可零裸类名重设计整窗关键面板与替换成套图标。

**右侧预览分区与类型钩子**：`data-preview-zone` 提供 6 个内部结构区：`tabs`（顶部标签条）、`actions`（标签右侧操作区）、`body`（主内容视口）、`empty`（无标签时的空态启动面板）、`browser-bar`（内置浏览器地址栏与导航条）、`review-tray`（底部审阅批注托盘）。`data-preview-kind`（挂在 `preview` 根节点与每个 `preview-tab` 上，同时投影到 `<html data-ui-preview-kind="...">`）提供 12 种语义类型：`empty` / `markdown` / `code` / `artifact` / `diff` / `media` / `terminal` / `ssh` / `browser` / `panel-app` / `delegation` / `status`。

**Personal 右侧抽屉卡片钩子**：`[data-pane="personal-drawer"]` 内的各类卡片带 `data-card-kind`（`approval` / `question` / `proposal` / `task` / `run`）与 `data-card-state`（`running` / `queued` / `attention` / `review` / `completed` / `error` / `aborted`），便于主题按状态差异化定制任务板。

**浮层表面钩子 `data-surface`**：`context-menu`（右键菜单）、`toast`（状态/错误提示条）、`popover`（输入框斜杠/模型/思考/访问模式/上下文明细/预览新建与预览划词批注浮层）。另外高频弹窗 `command-palette`（Ctrl/Cmd+K 命令面板）与 `image-lightbox`（全屏图片放大预览）也已纳入 `data-pane` 契约，壁纸模式下自动跟随 `--panel-bg-dialog` 与 `--panel-blur-strong`，消除高个性化主题下的跳戏感。

**面板材质、局部资产槽与质感/Diff 公开量**：`--panel-blur`（默认 `16px`，侧栏/顶栏/输入卡毛玻璃模糊半径）、`--panel-blur-strong`（默认 `20px`，对话框、命令面板与预览面板模糊半径）、`--panel-saturate`（默认 `120%`），设 `0px` 即可切为纸质/像素哑光质感；`--radius-composer`、`--radius-bubble-user`、`--radius-bubble-ai`、`--radius-code-block` 默认回落到 `--ui-container-radius`，主题覆写后即使开启【界面微调】圆角档位也能保留非对称气泡小角与独立容器轮廓。局部资产槽默认为 `none`（不生成伪元素、对旧主题零影响）：`--brand-mark-image` / `--brand-mark-svg-opacity`（替换品牌图标）、`--preview-empty-art`（右侧预览空态插画，`--preview-empty-art-max-width` / `--preview-empty-art-max-height`，位于 `[data-part="preview-empty-card"]` 卡片正上方）、`--landing-art`（着陆页主视觉插画，`--landing-art-max-width` / `--landing-art-max-height`）。气泡外扩溢出控制：`--message-overflow`（默认 `hidden`，重切图画框/外挂藤蔓灯笼主题可设为 `visible`）。交互节奏与 Diff 可选量：`--motion-ease` / `--motion-fast` / `--motion-normal` / `--hover-lift`，以及 `--diff-add-bg` / `--diff-remove-bg` / `--diff-hunk-bg` / `--diff-gutter-bg`（默认回落 `--success-soft` / `--danger-soft` / `--accent-soft` / `transparent`）。

**覆盖层级**：① 契约控件与部件/浮层钩子（上表，跨版本安全）；② 钩子区域内用元素选择器统改（`[data-pane="sidebar"] button`、`[data-pane="settings-dialog"] select`，同样安全）；③ 区域内类名命中（事实稳定、无契约）。重命名小对话框与内嵌编辑器（Markdown 工具栏、Mermaid）在契约之外，只受颜色 token 影响。立体按钮、异形容器、6 套风格原型库与轻量内联 SVG 纹饰见内置 skill `pidesktop-theme-creator` 的 `references/recipes.md` 与 `references/style-archetypes.md`。

> ⚠️ 不要对钩子区域写 `[data-pane="x"] > * { position: relative; z-index: n }` 这类"全体抬升"规则：会把区域内绝对定位的浮层（附件预览条、错误条、菜单）改为流内元素。只抬 `data-composer-zone` 排布分区与明确的流内子项。

**特异性（覆盖规则能否生效）**：应用壁纸模式的基础规则写成 `[data-theme-wallpaper="true"] .sidebar` 等（(0,2,0) 特异性，两个属性/类选择器）。主题用等特异性选择器（`[data-theme-wallpaper="true"] [data-pane="sidebar"]`）即可凭"后注入"胜出，不需要 `html` 前缀。区域自身的非壁纸规则（如 `[data-pane="sidebar"]`）与应用的 `.sidebar`（(0,1,0)）同特异性、靠后注入胜出。自定义 CSS 注入顺序在应用样式之后。

**UI 状态（`<html>` 属性，存在即真；带值状态例外）**：`data-ui-settings-open` `data-ui-workspace-open` `data-ui-chat-empty` `data-ui-generating` `data-ui-preview-open` `data-ui-preview-fullscreen`（预览面板全屏覆盖整个窗口，侧栏/顶栏被盖住）` `data-ui-permission-pending` `data-ui-question-pending` `data-ui-attachments`（输入框有附件）`data-ui-split-open`（分屏模式，会话区同时展示 ≥2 个格子）`data-ui-session-multiselect`（话题列表多选模式：批量归档 / 恢复 / 删除）`data-ui-personal-mode`（Personal 单入口总控模式：右侧任务流抽屉 `personal-drawer`、后台任务横幅 `personal-worker-banner`、总控设置页 `personal-settings`）`data-ui-personal-drawer-open`（Personal 模式右侧任务流抽屉当前可见，未被预览面板替换时为真）`data-ui-sidebar-collapsed`（侧栏折叠为图标窄条，存在即真）。带值状态：`data-ui-sidebar-view="topics|files|archived"`（侧栏视图；`archived` = 已归档话题屏，`agents` 是侧栏分页 `sidebarTab`，不是本属性）、`data-ui-preview-kind="empty|markdown|code|artifact|diff|media|terminal|ssh|browser|panel-app|delegation|status"`（右侧预览打开时指示当前活动标签类型，关闭时移除）、`data-ui-density="compact|comfortable|relaxed"`、`data-ui-radius="square|small|medium|round"` 与 `data-ui-chat-style="editorial|bubble"`（运行时界面微调层，由设置【外观 → 界面微调】写入；对应 `--ui-density-scale` / `--ui-control-radius` / `--ui-container-radius` 及无框文档流/卡片气泡切换，默认值=当前视觉，主题可覆盖 token 或忽略属性）、`data-ui-motion="off"`（用户在外观设置关闭「界面动效」时存在；基础样式会停用全部过渡与弹出动画，主题无需响应，但不应依赖动效传达信息）、`data-ui-ai-phase="idle|thinking|tooling|streaming|settled-ok|settled-error"`（焦点会话的细粒度 AI 阶段：`thinking` 思考中、`tooling` 工具执行中、`streaming` 正文输出中、`settled-ok` / `settled-error` 为回合结束后的 2.4s 瞬时脉冲随后回到 `idle`，用户主动中止不触发）、`data-ui-bg-activity="idle|running|attention"`（后台活动氛围提示：任一待审批/待提问或后台会话出错时为 `attention`，有后台会话/自动化/团队正在运行时为 `running`，其余为 `idle`）。

**分屏（多实例区域，v2.1 迁移说明）**：会话区支持分屏后，`conversation` / `timeline` / `composer` / `question-panel` 区域钩子**同一页面可出现多次**（每个格子一套完整实例）。属性选择器（`[data-pane="composer"]` 等）本就按元素生效，多实例无需改动；但 `[data-ui-generating] [data-pane="composer"]` 这类“根状态 × 区域”的组合在分屏下作用于**所有格子**，而 `data-ui-generating` / `data-ui-chat-empty` / `data-ui-attachments` 的语义是**焦点格**（激活会话）的状态——只想命中焦点格时请叠加 `[data-pane-active]`（焦点格的 conversation 区域携带该属性，存在即真）：

```css
/* 只给焦点格的输入框加呼吸光晕（分屏下其他格子不闪） */
[data-ui-generating] [data-pane="conversation"][data-pane-active] [data-pane="composer"] { animation: glow 2s ease-in-out infinite; }
```

新增契约控件（分屏格头部）：`data-control="pane-maximize"`（最大化/还原该格）、`data-control="pane-close"`（关闭该格）。`--composer-space` / `--composer-height` 变量改为**每格独立**（写在各自的 conversation 区域上），用法不变。分屏容器与分隔条的类名（`.split-view` / `.split-node` / `.split-child` / `.split-pane` / `.split-divider`）在契约之外，主题用颜色 token 影响其配色即可。

```css
/* 生成中给输入框加呼吸光晕 */
[data-ui-generating] [data-pane="composer"] { animation: glow 2s ease-in-out infinite; }
/* 状态氛围联动：搭配 :not([data-ui-motion="off"]) 尊重用户关闭动效偏好 */
:root:not([data-ui-motion="off"])[data-ui-ai-phase="thinking"] [data-pane="conversation"][data-pane-active] [data-pane="composer"] {
  box-shadow: 0 0 0 1px var(--accent-soft), 0 0 24px -8px var(--accent);
}
:root:not([data-ui-motion="off"])[data-ui-ai-phase="tooling"] [data-pane="conversation"][data-pane-active] [data-pane="composer"] {
  border-color: var(--accent);
}
:root:not([data-ui-motion="off"])[data-ui-ai-phase="settled-ok"] [data-pane="topbar"] {
  box-shadow: inset 0 -2px 0 var(--success);
}
:root:not([data-ui-motion="off"])[data-ui-bg-activity="attention"] [data-pane="sidebar"] {
  box-shadow: inset 2px 0 0 var(--warning);
}
/* 空会话时隐藏侧栏装饰 */
[data-ui-chat-empty] [data-pane="sidebar"]::after { display: none; }
```

## 声明式装饰层

主题无需 JavaScript 即可声明全屏装饰图层（立绘、贴边花纹、画框等）。每个变量是一份完整的 `background` 简写：

```css
:root {
  --pi-layer-backdrop: url(palace.webp) center / cover no-repeat;
  --pi-layer-mascot:   url(mascot.webp) bottom right / 240px no-repeat;
  --pi-overlay-trim:   url(trim.webp) top / 640px repeat-x;
}
:root[data-theme-effective="dark"] { --pi-layer-backdrop: url(palace-dark.webp) center / cover no-repeat; }
```

- `--pi-layer-<name>`：画在壁纸之上、界面之下；
- `--pi-overlay-<name>`：画在界面之上、对话框 / 菜单之下（`pointer-events: none`，不挡交互）；
- 同名数字按自然顺序叠放（`mascot-2` 在 `mascot-10` 之下）；
- 值经 CSS 级联解析，按明暗模式分别声明即可自动切换。

**视频装饰层 `--pi-video-<name>`**：给「持续动的装饰」（人物微动作、飘带、粒子循环）准备的原生 `<video>` 图层，画在壁纸之上、其余 `--pi-layer-*` 装饰层之下（界面仍在最上）。值是普通背景简写，应用取其中第一个 `url()` 作为 src，渲染 `<video autoplay muted loop playsinline>`（硬件解码，几乎零主线程开销）：

```css
:root { --pi-video-portrait: url("idle-loop.webm"); }
:root[data-theme-effective="light"] { --pi-video-portrait: none; } /* 亮色不用视频，降级到静态 */
```

- 可用格式 `webm` `mp4` `m4v` `ogv`，单个视频 ≤ 32 MB；服务端支持 HTTP Range（206/HEAD），可 seek；
- 用户关闭界面动效（`data-ui-motion="off"`）或系统 `prefers-reduced-motion` 时自动停播隐藏；因此**每个视频层都要配静态降级**：同层 `--pi-layer-*` 静图或 `--chat-bg-image` 壁纸；
- 素材建议 2–8 秒 ping-pong（正放 + 倒放）循环，避免首尾跳帧；
- 不要用动画 WebP/GIF 做长循环（Chromium 对解码内存超限的动图一轮后冻帧），也不用 sprite sheet + `steps()`（逐帧全视口重绘，叠 `backdrop-filter` 严重卡顿）。

**装饰层元素（公开契约）**：每个已声明变量有一个渲染节点（layer/overlay 为 `<div class="theme-layer">`，video 为 `<video class="theme-layer theme-video">`），带 `data-theme-layer="<name>"` 与 `data-layer-kind="layer|overlay|video"` 属性。主题可定向访问为层施加 `filter` / `opacity` / `transform` / `transition`（例如暗色模式压暗立绘、`scaleX(-1)` 镜像角饰、状态切换位移）：

```css
:root[data-theme-effective="dark"] [data-theme-layer="maid-left"] { filter: brightness(0.84) saturate(0.92) drop-shadow(0 6px 12px rgb(0 0 0 / 0.3)); }
[data-ui-chat-empty] [data-theme-layer="side-art"] { opacity: 1; }
:root:not([data-ui-chat-empty]) [data-theme-layer="side-art"] { opacity: 0.9; transform: translateY(12px); }
```

**布局量（公开 API）**：`--layout-sidebar-width`（侧栏列宽，明暗一致，随应用布局变化联动；立绘/装饰偏移用 `calc(... + var(--layout-sidebar-width))`，不要硬编码像素）。`--layout-sidebar-collapsed-width`（折叠态窄条宽度，48px；侧栏折叠时首列改为它，立绘/装饰可一并偏移）。`--layout-drawer-width`（Personal 右侧任务流抽屉宽，默认 `332px`，主题可覆写或用于避让右侧装饰）。`--layout-preview-width`（右侧预览面板当前占用宽度：关闭时 `0px`、全屏时 `100vw`、打开时随侧栏折叠与分屏比例实时更新，供全屏装饰层按右侧边缘对齐）。

## 字体

字体文件（`.woff` `.woff2` `.ttf` `.otf`）随主题目录导入，相对 `url()` 引用：

```css
@font-face { font-family: "Brand"; src: url(brand.woff2) format("woff2"); }
:root { font-family: "Brand", system-ui, sans-serif; }
```

### 字号规范

应用内置字号层级：正文 14 / 输入框与次级正文 13 / 列表主文本 12 / 辅助 meta 11 / 数字徽章·kbd·纯拉丁元信息 10（最小值）。主题自定义 CSS 请遵守：CJK 连续阅读文本最小 11px；10px 仅限短徽章、计数、kbd、路径等非连续阅读文本。主题预览缩略图（`.theme-preview-*`）是微缩模型，不受此限。

### 圆角规范

应用内置圆角四档：**4px** 非交互微元素（行内代码、kbd、缩略图、色板）/ **6px** 全部交互控件（按钮、输入框、菜单项、列表行、chip）与气泡内嵌套块 / **10px** 容器（卡片、气泡、面板、浮层菜单、对话框、代码块、预览区）/ **999px** 胶囊徽章与计数。圆形（50%）、显式 0、预览标签页单侧圆角为保留例外。主题自定义 CSS 建议对齐此分档，避免同层级控件圆角不一。

## 资产文件（图片 / 字体）

相对 `url()` 引用的文件在导入时被复制到 `<agentDir>/pidesktop-themes/<作用域>/`：

- 已保存的主题 → 以主题 id 命名的目录（删主题即删目录）；
- 刚导入、还没点「保存当前主题」的草稿 → `current/` 目录（下一次导入会整体替换）。

应用在注入 CSS 时把相对 `url()` 改写成 `pidesktop-file://theme/<作用域>/<相对路径>`，浏览器自己读盘、解码、缓存（`no-cache`，重新导入同名文件立即生效）。

**规则与上限**（超限**中止导入**且不写入任何文件，会给出明确报错）：

| 项 | 限制 |
| --- | --- |
| 单个资产文件 | ≤ 8 MB（视频 ≤ 32 MB） |
| 单套主题资产合计 | ≤ 64 MB |
| 主题 CSS | ≤ 512 KB |
| 允许的扩展名 | `png` `jpg` `jpeg` `webp` `gif` `avif` `svg` `woff2` `woff` `ttf` `otf` `webm` `mp4` `m4v` `ogv` |

其它约定：

- 只接受**安全相对路径**：不得是绝对路径、不得含 `..`、不得带协议前缀；越界的引用原样保留（不会去猜一个磁盘路径）。
- 只复制 CSS 真正引用到的文件；找不到的引用与白名单外的格式会在导入结果里如实列出。
- 引用按「CSS 所在目录 → 主题根目录 → 唯一同名文件」的顺序解析，子目录层级会被保留。
- 主题目录里放 `theme.css` 最省心（其次与目录同名的 `.css`）；单个 CSS 文件导入时以它所在目录为根。

## 壁纸

```css
:root {
  --chat-bg-image: url(wallpaper.png);
  --chat-bg-opacity: 0.28;   /* 设置面板的透明度滑块可在运行时覆盖此值 */
  --chat-bg-size: cover;
}
```

声明壁纸后应用会自动为面板加透明 + 毛玻璃效果——面板底色保留比例由设置面板「外观 → 面板透明度」滑块控制；面板底色按面分解为公开 token，主题分别覆盖：

| 面 | token |
| --- | --- |
| 侧栏 / 侧栏分页条 | `--panel-bg-sidebar` |
| 顶栏 | `--panel-bg-topbar` |
| 输入框 | `--panel-bg-composer` |
| 设置/权限对话框与面板坞标签条 | `--panel-bg-dialog` |
| 预览面板 | `--panel-bg-preview` |
| Personal 右侧任务流抽屉 | `--panel-bg-drawer`（默认 `var(--panel-bg-preview)`） |

各 token 默认 `var(--panel-bg)`（使用点解析，明暗两板只需覆写后者即联动）；主题亦可各自覆写（如输入框瓷面、对话框瓷面而侧栏深蓝）。消息气泡及其内嵌块（代码块/引用/表格折叠项等）也会自动降为半透明底色（纯 alpha、不模糊）让壁纸透出，统一的透明程度由设置面板「外观 → 气泡透明度」滑块控制（默认 80%，可用 `appearance.bubbleOpacity` 覆盖）。若需完全自定义：在主题 CSS 里用 `[data-theme-wallpaper="true"] .message-assistant .message-body { background: ...; }` 等同特异性选择器覆盖即可（浅色/深色模式按 `:root[data-theme-effective=...]` 分别声明）。图片保持相对路径引用（应用把被引用的文件复制到主题目录并改写 `url()`，见「资产文件」）。

## 分发

在 CSS 顶部写名称注释可被目录导入识别：`/* Theme Name: 我的主题 */`。导出功能只下载 CSS 文本（不含资产文件），完整分发请直接分享整个主题目录，或从 `~/.pi/agent/pidesktop-themes/<主题 id>/` 打包。
