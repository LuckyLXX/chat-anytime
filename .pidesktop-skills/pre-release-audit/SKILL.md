---
name: 发版前安全与契约审查
description: 对 ChatAnyTime（PiDesktop）待提交改动或特性分支执行只读深度代码审查：聚焦安全漏洞（XSS/路径穿越/空字节崩溃）、主渲染状态一致性、原生视图残留、设置四处镜像、主题契约、前缀缓存与依赖锁步。当用户说「发版前审查」「做个安全审计」「pre-release audit」「review 待提交改动」时使用。
---

# 发版前安全与契约审查（只读）

> 本技能位于 `<工作区>/.pidesktop-skills/pre-release-audit/SKILL.md`，仅当前项目可见。
> **与发版解耦**：审计在 `ca-release` 之前独立执行；修复并确认无 P0 后，再启动 `ca-release` 流水线。

## 1. 只读纪律

- **严禁修改仓库文件**（禁止 `edit` / `write` / `git add` / `git commit` / `git stash` / `git checkout`）。
- 如需编写复现脚本，仅放系统临时目录或 `.pidesktop/tmp/`，验证完毕立即清理。
- 每一条问题必须附带**精确文件路径、行号或符号名、以及最小复现路径**，不凭空猜测。

## 2. 审查范围采集

1. 查看 `git status --short` 与 `git diff --stat`。
2. 对已跟踪改动读取 `git diff`；对新增未跟踪源码文件按需通读关键入口。
3. 核对是否混入了 `.pidesktop/`、`tmp-*`、`outputs/` 或其他会话的无关改动。

## 3. 核心审查清单（按风险优先级）

### A. 安全与边界（P0 高发区）
- **存储型 / 反射型 XSS**：检查 Web 门户（`services/gallery-market-server/`）、Div 气泡 HTML 拼接、模板字符串插值是否对用户输入/文件名/色值/标题做了严格转义或消毒；禁止未经校验把外部字符串拼进 `innerHTML` 或 `<script>` / `style` 属性。
- **路径穿越与协议边界**：检查 `file://`、zip 解压、静态文件服务、附件读取/拷贝是否经过 `realpath` / `pathIsWithin` 校验，拦截 `..`、盘符越界与符号链接逃逸。
- **空字节 / 0 字节资产与未捕获异常**：检查图片/主题包/压缩包/JSON 解析路径在 0 字节文件、空内容、非法 UTF-8 或缺失字段时是否安全返回错误，而不是抛未捕获异常打崩主进程或服务端。
- **Electron / IPC 安全**：保持 `contextIsolation: true`、`sandbox: true`，绝不硬编码 `webSecurity: false`；检查新增 IPC handler 的参数类型与权限边界。

### B. 状态一致性与原生视图（P1 高发区）
- **主进程 ↔ 渲染端状态分叉**：检查主题安装/卸载、技能启停、商店回执、设置保存等链路，确保乐观更新与主进程权威状态一致，失败时回滚，不出现静默抹除已装资产。
- **原生 `WebContentsView` 残留**：凡涉及内置浏览器/预览/弹层改动，检查整页刷新、渲染崩溃、标签切换时是否正确隐藏原生视图，全屏弹层是否注册 `useOverlayLayer`。
- **异步竞态与泄漏**：检查定时器、IPC 监听器、`AbortController`、子进程/CDP 连接在销毁或超时时是否正确清理；检查重试/重启路径是否可能双写记录。

### C. 仓库工程契约
- **前缀缓存硬约束**：动态运行期状态绝不进系统提示词前缀；新增能力默认关闭（零工具注册、零前缀开销）。
- **设置四处镜像与迁移**：新增设置字段需核对类型定义、默认值、归一化/迁移与渲染/主进程同步。
- **主题契约同步**：新增公开 `data-pane` / `data-control` 钩子须登记 `src/shared/theme-contract.ts` 并同步 `check_theme.py` 与随包技能。
- **依赖锁步与 Skill 三处同步**：`@earendil-works/*` 版本锁步；新增 `resources/skills/<slug>/` 须同步 `runtime-skills.test.ts` 与 `.github/scripts/verify-package.cjs`。

## 4. 输出格式

```markdown
总体结论：满足交付条件 / 不满足交付条件（一句话总结 P0/P1/P2 数量与核心风险）

### P0（阻断发版）
- [模块] 问题标题 — `path/to/file.ts:123`
  - 根因：...
  - 最小复现：...
  - 修复建议：...

### P1（建议修复）
- ...

### P2（后续改进）
- ...

### 已核对通过项
- 简要列出已确认安全的主线（避免重复返工）。
```
