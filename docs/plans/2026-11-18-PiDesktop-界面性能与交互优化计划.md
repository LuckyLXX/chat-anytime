# PiDesktop 界面性能与交互优化计划

本计划针对 PiDesktop 目前在会话切换、布局响应与视觉呈现方面的核心瓶颈进行优化，致力于提升长会话的交互流畅度与稳定性。

## 1. 核心瓶颈分析
基于对核心代码的只读分析（实测与结构分析），性能与体验问题主要源于：
- **切换会话动作的重量级同步行为**：基于单槽基线 (`lastActiveEmit`) 的全量状态重传、同步解析 JSONL 会话文件、以及单线程 `commandQueue` 排队，导致「切格 → 停止/切换响应 → UI 刷新」存在显著延迟。
- **窗口化与滚动锚定的开销**：切换会话后清零高度与可见性集合，导致「占位→渲染→回流」引发页面抖动；每帧 `querySelectorAll` 加 `offsetTop` 读取导致布局瓶颈。
- **布局口径不一致与遮挡边界模糊**：预览面板、分屏、面板坞的尺寸约束（百分比/像素/视口单位）与剪裁边界 (`overflow:hidden`) 存在竞态。
- **原生视图遮挡与状态耦合**：预览浏览器工具栏下拉菜单依赖「彻底隐藏 `WebContentsView`」的粗糙策略，导致 AI 截图卡死及错误横幅遮挡 viewport。

## 2. 实施步骤（按优先级）

### 第一阶段：会话切换流畅度提升（立即生效）
- **T1: 停止命令插队**：将 `session.abort` / `session.killExecution` 移出 `commandQueue`，确保用户点击「停止」能立即中断流式。
- **T2: 会话快照多槽基线**：改 `lastActiveEmit` 为 LRU Map（容量 6），命中缓存时改用 patch 增量推送，大幅减少 IPC 载荷。
- **T3: 高度锚点会话隔离**：将 `windowHeightsRef` 与 `windowVisibleKeys` 键名从 `uuid` 改为 `sessionId::uuid`，避免切换会话时丢失已测量高度导致的滚动回流。
- **T4: 条目钉底合并**：将 `handleEntryRendered` 的钉底 (`scrollTo`) 合并到一个 rAF 循环中，消除单条条目触发一次强制回流的连锁抖动。

### 第二阶段：布局响应与遮挡治理（视觉稳定性）
- **T5: 工具栏下拉视图边界调整**：工具栏菜单弹出时不再将 `WebContentsView` `visible: false`，而是通过 `setBounds` 收窄原生视图，确保 `isTabRendered` 持续为 true，让截图不再卡死。
- **T6: 错误横幅 viewport 覆盖修复**：修正 `.browser-preview` 的 `grid-template-rows` 逻辑，确保 `viewport` 不会被横幅挤压到 0 高。
- **T7: 浮层防遮挡体系**：完善 `App.tsx:807` 的挂起清单，并对「不通过 `useOverlayLayer` 登记的全幅中心」增加明确的布局约束，确保预览面板不再被错误裁切。

### 第三阶段：细节完善（体验精修）
- **T8: 浏览器预览降级策略**：为宽度 <320px 的窄面板提供工具栏按钮折叠逻辑，避免地址栏被挤到 0 宽。
- **T9: 设置页回推通道**：实现 `settings.save` 执行后向 renderer 回推 authoritative settings，解决「设置修改后界面与行为不一致」的隐患。

## 3. 验证方式
- **性能回归测试**：在 400 条消息的「大会话」中对比 A→B→A 切帧耗时（DevTools 录制）。
- **交互边界验证**：
    - 切会话 → 立刻点「停止」，确认 abort 响应在 1 帧内发生。
    - 开启浏览器工具栏所有下拉菜单，同时运行 `browser_screenshot`，确认无超时。
    - 在 300px 宽窄分屏下拖拽预览面板，确保布局不溢出。
- **自动化冒烟**：运行 `ConversationPane`、`preview-layout` 与 `browser-preview` 相关 vitest 套件，确保所有布局钩子测试全绿。

## 4. 风险与规避
- **IPC 载荷增大**：多槽基线会短暂增加 utility 进程内存占用（96MB 缓存池），需严控 `MAX_PARKED_SESSIONS=6` 的硬约束。
- **原生视图可见性竞态**：所有手动 `visible` 操作必须收拢至 `layoutTab` 确保幂等，防止「重叠可见/隐藏」造成的死锁。
- **CSS 变动影响**：本次优化涉及核心栅格 `styles.css`，修改后需在明暗、壁纸、软件渲染三种模式下检查 `.conversation-pane` 与预览面板的高度对齐情况。
