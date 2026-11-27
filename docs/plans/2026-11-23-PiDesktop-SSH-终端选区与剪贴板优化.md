# PiDesktop SSH 终端选区与剪贴板优化

## 背景与目标

目标仓库是 `D:/Utools插件/PiDesktop`。本次任务修复 SSH 终端拖选、复制、粘贴，并实际跑通 PiDesktop 工作流编排。只读调查由吉吉中转站 Codex 分组的 `gpt-6.2-sol` 完成。现有 SSH 与本地 PTY 共享 `XtermView`。xterm 将裸 Ctrl+C/V 送给 shell，Electron 未配置终端编辑菜单。远端程序启用鼠标报告时，xterm 需要按 Shift 强制选区。SSH 断开提示的全屏遮罩拦截输出区鼠标。

用户已选定 Ctrl+C 有选区时复制、无选区时中断，Ctrl+V 粘贴，同时支持 Ctrl+Shift+C/V。单行直接粘贴，多行先确认。

## 工作流

在目标源码工作区保存可复用的「SSH 终端交互修复」原生工作流。按顺序配置 `方案规划 → 开发与测试 → 审查与验收 → 交付摘要`。验收节点使用 `pass` 或 `retry` 裁决，开发作为返工入口，最多两轮。当前会话绑在运维工作区且未暴露 `workflow_*`，通过 PiDesktop 工作流中心，在源码工作区创建或读取定义并启动。工作流权限按节点收紧，读写限于当前源码工作区，发布和真实 SSH 主机均不参与。

| 节点 | 配置 | 交付 |
| --- | --- | --- |
| 方案规划 | 吉吉中转站 Codex 分组 `provider-1791970020111/gpt-6.2-sol` | 核对源码根因、交互和回归范围 |
| 开发与测试 | workbuddy 反代 `provider-1789030394834/deepseek-v4.1-flash` | 修改代码，补回归用例并运行全量测试、构建，收到审查反馈时返工 |
| 审查与验收 | Z.AI Coding CN `zai-coding-cn/glm-5.3` | 独立审查真实差异、测试和输入边界，返回裁决 |
| 交付摘要 | 上下文汇总节点 | 输出通过情况、验收证据、实际限制 |

主会话检查运行记录、核对最终差异和验证结果，再更新 `docs/迭代记录.md` 并做本地 commit。当前运行的宿主和开发进程由用户管理，验证以测试及构建为准。

## 实现步骤

1. **统一终端内复制与粘贴。** 在 `src/renderer/src/components/XtermView.tsx` 接入 xterm 的自定义按键处理和 `getSelection`、`selectAll`、`paste`，必要时把按键匹配抽到 `src/renderer/src/lib/terminal-clipboard.ts`。Windows/Linux 的 Ctrl+C 有选区时复制，成功后清选区，下一次 Ctrl+C 可中断。无选区时保留 shell 控制键。支持 Ctrl+V、Ctrl+Shift+C/V 及常用 Insert 组合。macOS 使用 Cmd+C/V 并保留裸 Ctrl+C 的终端控制语义。限定在终端焦点和实际的按键阶段，兼顾 IME 和按键重复。共享本地 PTY 获得同样的剪贴板能力。Ctrl+A 保持 shell 行首，提供菜单全选。
2. **处理剪贴板和多行确认。** 沿用仓库现有剪贴板方式，Electron 需要时用窄范围纯文本桥接 `src/main/index.ts`、`src/preload/index.ts`、`src/shared/protocol.ts`、`src/renderer/src/demo-api.ts`。快捷键、右键和 xterm 的原生 paste 事件统一经过同一个粘贴入口，避免重复或绕过确认。识别 CRLF、LF、CR 及末尾换行。确认后才调用 `terminal.paste()`，保持 xterm 的 bracketed paste。取消、标签切换、会话断开、重连、组件卸载时清理待粘贴内容。异步剪贴板读取须防止旧内容写入另一连接。剪贴板内容只交给当前终端，界面错误提示不显示剪贴板正文。
3. **让终端操作更易发现。** `XtermView.tsx` 与 `src/renderer/src/styles.css` 提供复制、粘贴、全选菜单和快捷键提示，有条件复用 `ContextMenu`。远端鼠标报告开启时保留应用鼠标动作，提示 Shift+拖选与 Shift+右键。调整 `src/renderer/src/components/SshTerminalPanel.tsx` 及样式，把断线提示改到非遮挡位置，断线后仍能选择并复制最后输出，禁用粘贴，保留重连按钮。测试确认指纹卡、密码卡、文件分屏、Esc 路由及标签生命周期仍按原行为工作。
4. **回归测试与交付。** 在相关组件和纯函数旁补测试。覆盖无/有选区 Ctrl+C、各粘贴入口只执行一次、直接单行、带结尾换行和多行确认、取消、断线/切标签时禁止写入、菜单与鼠标报告路由。优先用模拟剪贴板、真实 xterm 或 loopback 夹具，条件允许时用独立测试夹具做真实 Chromium 交互，不连接存量 SSH 主机。执行 `npm test`、`npm run build`、`git diff --check`。验收通过后记录迭代，按 `type(scope): 中文描述` 本地提交，只暂存本次文件。

## 风险与假设

- Ctrl+V 在 Windows/Linux 终端内成为粘贴，原来的 shell `^V` 行为随之改变。Ctrl+C 的中断仍由无选区时触发。
- xterm 选区来自缓冲区，不能用 DOM 选区替代。远端程序的鼠标协议继续由 xterm 管理，Shift 可强制本地选择。
- Electron 的剪贴板/事件路由需有直接验证或明确记录验证局限。模型一旦出现不可用或工作流运行受阻，记录具体原因与已完成环节，保持指定的模型配置。
- 所有改动落源码，本地提交不触发发布。
