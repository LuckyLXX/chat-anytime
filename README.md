# ChatAnyTime

[![Release](https://img.shields.io/github/v/release/LuckyLXX/chat-anytime?label=release&color=f59042)](https://github.com/LuckyLXX/chat-anytime/releases/latest)
[![Platform](https://img.shields.io/badge/platform-Windows%20x64-5f6b7a)](#安装)
[![License](https://img.shields.io/github/license/LuckyLXX/chat-anytime?color=3f9a6b)](LICENSE)

ChatAnyTime（简称 **CA**）是一个基于 Pi Agent 运行时的全功能**桌面 AI 工作台**。它把多模型本地工程开发、个人总控与类邮箱任务工作台、交互可视化微件与富媒体预览、作品墙与三大扩展市场、本地 SQLite 长期记忆以及 SSH / IM / 手机远程运维收进同一张桌面工作台，围绕「读代码 → 改文件 → 跑命令 → 验收交付 → 沉淀资产」的真实回路设计交互。

![主界面](images/main-interface.png)

> 侧栏按工作区组织话题，顶部汇总「运行中」与「已完成」会话；中央是带工具时间线、交互微件与 Div 气泡的流式对话；右侧可停靠预览面板（内置浏览器 / 终端 / SSH 批量工作台 / Office / Draw.io / 代码与 Markdown 编辑器）。截图使用自定义主题「霜焰」，应用内可在 10 套内置预设、主题商店与自定义 CSS / 视频壁纸之间自由切换。

## 核心能力全景

| 支柱 | 关键能力 |
| --- | --- |
| **01 · 多模型与精细调优** | OpenAI / Anthropic 兼容中转站与内置官方服务商；单模型可覆写上下文窗口、思考等级、识图能力与压缩策略；图片入模体积治理与多模态识图兜底 |
| **02 · 智能体与个人总控** | 专属 Agent 角色、单层并发子智能体、多 Agent 团队协作（含 **Codex CLI** 与 **Antigravity ACP** 外部成员）；**个人总控（Personal）** 单入口路由、工作区画像、常用助手学习与 Git Worktree 隔离派发 |
| **03 · 工具、浏览器与运维** | Pi 原生工具 + 可选 PowerShell、沙箱代码模式（codemode）、四档权限与 Checkpoint 回滚；内置浏览器 15 项自动化工具 + 后台无感宿主与人工接管；常驻 Worker 桌面控制；**SSH 批量多机三栏工作台**与无大小上限 SFTP |
| **04 · 富内容、微件与预览** | 流式 Markdown / GFM / KaTeX / Mermaid、**交互可视化微件（Generative UI）** 与 **Div 气泡**；**Office（Word / PPT / Excel / PDF）与 Draw.io 离线预览**、Vditor 所见即所得编辑、划词引用与行内芯片输入栏 |
| **05 · 作品生态与三大市场** | `file` / `server` / `panel` 三态作品、`panel-ai-bridge` 零 Key AI/会话/记忆桥接、`.catapp` 依赖自动安装打包分享；内置图卡桌宠 `tuka-pet` 与 `git-manager` / `ai-db-studio` 示例；**作品市场 / 主题商店 / 公开 SkillHub & 企业内网 LanSkills 商店** |
| **06 · 自动化、记忆与外部连接** | 类邮箱全页**任务工作台**（收件箱 / 定时规则 / 已归档 / 交付物清单 / 值守静默与超时续跑）；**SQLite + FTS5 原子级长期记忆 v5** 与**上下文成分透视中心**；飞书长连接 / 自定义 IM、入站 Webhook 自动代码审查、**E2EE 手机远程桥接**与 PkgStore 内网自动更新 |

## 界面预览

| 作品墙 | 能力管理 |
| --- | --- |
| ![作品墙](images/gallery-wall.png) | ![MCP 与技能](images/settings-capabilities.png) |
| AI 做出的成果沉淀成 `file` / `server` / `panel` 作品，每个作品都有封面，支持 `.catapp` 分享、一键运行、继续开发或上架内网作品市场 | MCP 服务器（stdio / HTTP、OAuth、直连/脚本双暴露热生效）、Skill（本地与双商店）、子智能体、命令、钩子与长期记忆集中管理 |

| 主题与外观 | SSH 远程 |
| --- | --- |
| ![主题与外观](images/appearance-themes.png) | ![SSH](images/ssh-connections.png) |
| 明暗双模式语义变量、10 套预设、原生视频壁纸层（`--pi-video-*`）、状态氛围钩子与在线主题商店 | 主机分组、TOFU 指纹信任、远端 PTY 终端、批量多机排查三栏工作台，以及同一区域内的 SFTP 文件面板 |

## 快速开始

### 安装

从 [Releases](https://github.com/LuckyLXX/chat-anytime/releases/latest) 下载 `ChatAnyTime Setup <版本>.exe`（Windows x64），安装包为**一键快装**，首次启动提供欢迎引导页。

- 建议先确认系统装有 **VC++ 2015-2022 x64 Redistributable**：缺它时终端、剪贴板相关功能会提示缺少 `VCRUNTIME140.dll`
- 安装包由 GitHub Actions 在打 tag 时构建：干净 `npm ci` → `npm test` → `electron-builder` → 静态校验（`verify-package`），全绿才上传 Release
- 支持通过 **PkgStore 内网自动更新** 后台定时巡检、侧栏进度角标与自定义安装界面升级，也支持导入 **Git / Python / Node 离线运行环境扩展包**；公网 Release 版本请手动下载覆盖安装（用户数据位于 `%APPDATA%\chat-anytime`，覆盖安装不受影响）

### 从源码运行

需要 Node.js `>= 22.19.0`（Electron 43 自带的运行时满足 Pi 的要求）。

```bash
npm install
npm run dev
```

测试与构建：

```bash
npm test              # vitest unit 层
npm run test:integration  # git / pty / MCP stdio / 子进程 / SSH 等真实集成测试
npm run build         # 两套 tsc --noEmit + electron-vite build
```

打包（正式发版走 GitHub Actions）：

```bash
npm run package:win         # dist/win-unpacked/ChatAnyTime.exe（需整目录一起分发）
npm run package:installer   # dist/ChatAnyTime Setup <版本>.exe
```

## 能力详览

### 工作区、输入体验与会话导航

- **工作区优先**：侧栏以工作区为主轴组织话题；每个助手记住自己最后使用的工作区，另有「默认工作区」兜底，目录被删/移走的会话只读并在列表标注
- **跨工作区动态**：顶部「运行中」与「已完成」分区汇总后台并发会话，四色状态点提示「运行中 / 已完成 / 失败 / 已中止」，回到会话即清零
- **行内芯片输入栏**：支持 `@文件` 与 `/` 技能命令混排芯片、模型/思考等级两段式切换、内联待办与记忆坞触发；**超长文本粘贴自动折叠为具名文本附件**（行内胶囊 / 弹窗查看编辑 / 阈值可配置）
- **话题管理与分屏**：置顶、重命名、软归档（「全部 / 已归档」双屏）与多选批量归档/恢复/删除；最多 **4 格分屏**，每格独立输入框、草稿、模型、思考级别与权限
- **命令面板（`Ctrl+K`）与全文检索**：默认只列真入口，输入任意文字进入两段式全文检索并回车定位到目标消息；支持窗口内快捷键（`Ctrl+N` / `Ctrl+Shift+B` / `Ctrl+,`）与可选全局呼出（`Ctrl+Shift+Space`）
- **长会话性能**：轮次缩略导航 + 视口窗口化渲染 + 增量快照恢复协议，流式输出保持「冻结 chunk + 活动尾」

### 模型、智能体与个人总控

- **多服务商与精细调优**：配置多个 OpenAI / Anthropic 兼容中转站或按需启用内置官方服务商；单模型可覆写上下文窗口、思考等级、识图能力与自动压缩策略；实时显示上下文占用与流式 `~N tok/s`
- **Agent 角色与识图兜底**：按助手隔离人设、系统提示词、默认模型、技能、内建工具开关与长期记忆；对话模型不支持图片输入时自动转交多模态兜底模型识别
- **子智能体与团队协作**：`delegate_agent` 单层委派（内置代码审查 / 项目探索 / 通用实施者与自定义角色）；**团队模式**支持常驻成员互发消息、共享任务板、进度步骤轨迹与轻量 Todo 清单，并可接入本机 **Codex CLI** 与 **Antigravity ACP** 成员，支持按成员或任务精确停止与改派
- **个人总控（Personal）**：单一入口总控助手，基于项目路由表与**工作区画像 + 常用助手统计**智能派发后台任务；支持 **Git Worktree 隔离**（含 Webhook 审查的只读分离头快照）、审批回传与右侧任务流抽屉

### 工具执行、内置浏览器与 SSH 运维

- **执行与验收闭环**：Pi 原生工具（`read` / `bash` / `edit` / `write` / `grep` / `find` / `ls`，另有 opt-in 的 Windows `powershell`）全程流式展示参数、输出与 Diff；支持单条 shell 命令中止、`todo_write` 验收命令硬门、`codemode` 沙箱脚本批调用、计划模式留档 `docs/plans/` 与写前 **Checkpoint 一键回滚**
- **权限四档**：只读 / 每次询问 / 工作区访问 / 完全访问；按 `read` / `command` / `write` / `browse` / `desktop` / `ssh` 风险轴独立收口，「本会话允许」精准绑定 `tool:risk` 组合
- **内置浏览器**：标签页、地址栏、书签、多视口仿真、下载管理与空闲休眠；15 个 `browser_*` 自动化工具支持后台无感宿主、人工接管三态与手动元素选取引用；可选开启 **Jev（TypeSafe）** 快速决策通路
- **电脑控制**：`computer_*` 常驻 Worker 枚举本机窗口、后台截图、校验命中点击与键盘输入
- **终端与 SSH**：本地 `node-pty` + `xterm.js` 终端；SSH 支持主机分组搜索、TOFU 指纹信任、远端 PTY 终端、**后台多机批量排查三栏工作台**与无大小上限 SFTP 传输面板

### 富内容、交互微件与全能预览

- **流式排版与代码块**：GFM / 代码高亮 / KaTeX / Mermaid，思考与工具分轮折叠，大文件 Markdown 分块渲染与文档大纲导航
- **交互可视化微件（Generative UI）**：支持右侧独立预览、严格 CSP 沙箱、Flush 融入风格与 IM 出站优雅降级
- **Div 气泡**：助手可整条输出可交互 HTML 卡片（按钮、Canvas、音视频进度拖动），脚本在受控作用域内运行；回复可一键分享为高清长图（智能裁剪并防超长图崩溃）
- **多格式离线预览与编辑**：HTML / SVG sandbox iframe、**Word（`docx-preview`）/ PPT（`pptx-preview`）/ Excel（`xlsx`）/ PDF** 与 **Draw.io 离线预览**、**Vditor** 所见即所得 Markdown 编辑、预览划词引用

### 作品墙、三大扩展市场与企业分发

- **三态作品墙**：`file`（单文件网页）、`server`（目录 + 启动命令后台托管）、`panel`（独立常驻窗口，支持固定 origin 隔离 `localStorage` / `IndexedDB` 与数据用量清理）
- **平台能力桥（`panel-ai-bridge`）**：经显式授权后，面板作品可通过零 Key 桥接调用模型推理、向主会话派发任务、读写长期记忆并订阅实时运行事件
- **内置精选示例**：使用手册 `chatanytime-docs`、**图卡桌宠 `tuka-pet`**（联动主窗执行状态与待办）、`works/git-manager`（本地 Git 只读泳道与补丁浏览器）、`works/ai-db-studio`（SQLite 查询与防护工作台）
- **打包与市场**：支持 `.catapp` 导出/导入与依赖自动安装（setup runner）、作品一键「继续开发」；内置**作品市场**、**主题商店**、**公开 SkillHub 商店**与**企业内网 LanSkills 商店**（逐文件校验、版本差异对比、回滚与安全覆盖保护）

### 自动化工作台、长期记忆与外部连接

- **全页「任务工作台」**：类邮箱三视图（**收件箱 / 定时规则 / 已归档**），右侧直接阅读完整交付报告与工作区改动附件条，支持内联验收/打回、值守无变更静默归档、超时断点续跑与 IANA 时区 cron 调度
- **长期记忆 v5 与上下文透视**：基于 `node:sqlite` + FTS5 的原子级双库长期记忆（项目库 + 助手库），支持跨项目检索、批量归档、健康检查与独立「记忆中心」；**上下文中心**可视化透视系统提示词、工具声明、MCP 与消息的 token 构成
- **外部通道与远程**：接入**飞书长连接**与**自定义内网 IM 通道**；内置**入站 Webhook 审查网关**（Gitee / GitHub / GitLab 事件自动交由总控分析并派发审查）；支持**手机端局域网 / 中继 E2EE 加密配对与远程控制**
- **钩子与统计**：9 类事件 Hooks（通知 / HTTP / 命令 / 阻断与单条试跑）+ 按天 / 按助手 / 按模型 / 按技能的用量与活跃热力图统计

### 主题引擎与外观

- 明暗双模式语义变量换肤、密度 / 圆角 / 透明度 / 毛玻璃降级（软件渲染自动识别）运行时实时预览
- 10 套内置预设，另支持导入 CSS 或完整主题目录（图片、字体随目录走），以及**原生硬件解码视频壁纸层（`--pi-video-*`）**
- 稳定结构契约（`data-pane` / `data-control` / `data-part` / `data-surface` / `data-ui-*`），新增 **状态氛围钩子**：
  - `data-ui-ai-phase="idle|thinking|tooling|streaming|settled-ok|settled-error"`（细粒度阶段 + 2.4s 完工脉冲）
  - `data-ui-bg-activity="idle|running|attention"`（后台并行任务/团队/待审批氛围提示）
- 随包内置 `pidesktop-theme-creator` 技能与确定性校验器 `check_theme.py`，详见 [`docs/theme-guide.md`](docs/theme-guide.md)

## 架构

```text
Electron main
├── 窗口、安全密钥（safeStorage）、权限闸口、工具审计、Webhook / IM / 远程桥接
├── 预览面板原生视图（内置浏览器 / 终端 / SSH / Office / Draw.io）与自定义协议（pidesktop-file://）
└── Pi Runtime utilityProcess 生命周期

Pi Runtime utility process
├── @earendil-works/pi-coding-agent 1.9.1（AgentSession / SessionManager / ModelRuntime）
├── Pi 原生工具 + 内联扩展（权限 / 审计 / 钩子 / 计划 / Checkpoint / MCP 桥接 / codemode）
├── SQLite 长期记忆 v5、自动化调度器、作品与三商店客户端
└── 稳定的 RuntimeMessage / RuntimeSnapshot / 增量恢复帧输出

React renderer（React 19 + Zustand + electron-vite）
├── 工作区、话题、个人总控、多格分屏与类邮箱任务工作台
├── 流式消息时间线、Div 气泡、交互微件、记忆中心与上下文中心
└── 预览面板（浏览器 / 终端 / SSH 批量工作台 / Vditor / Office / Draw.io）
```

主进程与 React 界面之间的稳定协议位于 [`src/shared/protocol.ts`](src/shared/protocol.ts)，公开主题契约的唯一权威源位于 [`src/shared/theme-contract.ts`](src/shared/theme-contract.ts)。

## 权限与安全模型

- 只读工具（`read` / `grep` / `find` / `ls` / 窗口枚举 / 截图等）直接放行；`bash`、`edit`、`write` 与危险操作按权限档位与风险轴（`read` / `command` / `write` / `browse` / `desktop` / `ssh`）收口
- `Allow for session` 仅授权相同的 `tool:risk` 组合，避免普通写入顺带放开工作区外写入
- API Key 经 Electron `safeStorage` 加密存于 `userData/credentials.json`，仅注入 Pi 运行进程，界面绝不回显明文
- HTML/SVG Artifact、交互微件与 Div 气泡在受限 CSP / 沙箱作用域内运行，无法访问桌面 API；面板作品仅在显式授权后可访问 `panel-ai-bridge` 端点（含并发与滑窗限频保护）
- 钩子的 `command` 动作属用户自写终端级信任配置，会绕过 AI 权限闸口执行（含超时与进程树清理）

## 数据与配置

| 位置 | 内容 |
| --- | --- |
| `%APPDATA%\chat-anytime\` | `settings.json`（设置、主题与工作区记忆）、`credentials.json`（`safeStorage` 加密密钥） |
| `~/.pi/agent/` | 会话 JSONL、任务清单、Checkpoint 快照、工具审计日志、SQLite 记忆库、作品墙与 `.catapp` 数据、主题资产、MCP / 技能 / 命令 / 钩子 / 子智能体配置 |
| `<工作区>\` | `docs/plans/`（批准的计划留档）、`.pidesktop/`（截图、下载、求值产物与附件镜像） |

配置类资源放好后，在「设置 → 工具与扩展」右上角「重载资源」即可生效（MCP 在设置页修改为即时热生效）：

| 资源 | 全局 | 项目 |
| --- | --- | --- |
| MCP Server | `mcp.json` | `.mcp.json` |
| 技能 Skill | `pidesktop-skills/<slug>/SKILL.md` | `.pidesktop-skills/` |
| 自定义命令 | `pidesktop-commands/*.md` | `.pidesktop-commands/` |
| 钩子 Hooks | `pidesktop-hooks.json` | `.pidesktop-hooks.json` |
| 子智能体 | `pidesktop-subagents.json` | `.pidesktop-subagents.json` |

> 技能四档优先级（低 → 高）：共享目录 `~/.agents/skills` < 随包内置（11 项：`automation` / `chatanytime-config` / `chatanytime-skill-creator` / `computer-use` / `drawio` / `gallery-publish` / `generative-ui` / `humanize-report` / `memory-organize` / `pidesktop-theme-creator` / `web-tasks`）< 用户全局 < 项目级。

## 主题示例

仓库 [`themes/`](themes/) 提供三套按最新契约编写、可直接导入的主题目录：

| 主题 | 风格 |
| --- | --- |
| [`forest-holiday`](themes/forest-holiday) | 森野假日：等距插画明暗双壁纸（盛夏西瓜池 / 夜森营地）+ 壁纸里呼吸的营火与池面反光 |
| [`pidesktop-anime-pink-dog-theme`](themes/pidesktop-anime-pink-dog-theme) | 粉樱白犬：春日樱坡 / 星夜屋顶双壁纸，65/35 构图 + 樱色琉璃面板与飘落花瓣 |
| [`霜焰-frost-ember`](themes/霜焰-frost-ember) | 霜焰：雪雾冷蓝 / 余烬火光双人像，磨砂去饱和 + 取景框角标 + 胶片颗粒电影感 |

## 当前限制

- Git Worktree 隔离目前用于**个人总控后台派发与 Webhook 代码审查**，普通手动对话尚未内置一键 Worktree 切换；仓库示例 `works/git-manager` 为只读浏览
- 自动更新目前对接 **PkgStore 内网更新源**，公网 GitHub Release 尚未接入自动更新与代码签名，升级需手动下载覆盖安装
- 团队成员在本机运行；Codex 成员默认只读，启用「当前工作区可写」后仍受主会话权限与 Windows 沙箱约束
- MCP 服务器子进程在应用突然退出（utility 进程被终止）时极少数情况下可能残留；会话关闭/切换时会主动注销并关闭连接
- HTML/SVG Artifact 与交互微件只提供隔离预览，不提供桌面能力桥接（需常驻与本地状态请使用「面板」作品形态）
- 面板作品的浏览器存储由 Chromium profile 承载，删除作品即清空，暂不支持单独导出
- 尚无应用内可视化主题 / 壁纸编辑器，结构主题建议交由内置 `pidesktop-theme-creator` 技能创建
- 图片请求体积治理按「上游网关 8MB 请求体」校准；更换更小上限网关时需同步调整预算常量

<p align="center">
    <a href="https://linux.do" alt="LINUX DO"><img src="https://shorturl.at/ggSqS" /></a>
</p>

## 开源协议

本项目以 [MIT License](LICENSE) 开源。欢迎提交 Issue 与 Pull Request；架构约束与开发约定见 [`AGENTS.md`](AGENTS.md)，主题 API 见 [`docs/theme-guide.md`](docs/theme-guide.md)。
