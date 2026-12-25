---
name: pidesktop-theme-creator
description: 创建、审查与修复 CA 主题——明暗双模式语义 CSS 变量、无障碍对比度、结构钩子（data-pane / data-part / data-control / data-role）、重切图拟物/游戏 HUD 皮肤（九宫格画框、角色立绘抠图、透明展示舞台、成套像素/插画图标替换）、状态反应式样式、视口装饰层、壁纸与字体资产包。用于设计 CA 主题、按参考图高还原做主题、重设计输入框/气泡/面板/图标、修复暗色模式不可读的配色、生成主题 CSS、导入主题目录或审查主题变量覆盖度。
---

# CA 主题创建器

为 CA 桌面客户端生成主题。一份主题 = 一份 CSS + 可选资产（壁纸图片、字体文件），以目录形式导入。颜色、字体、布局、动画、视口画面都是主题的领地；行为与 DOM 结构不是——主题按设计只含纯 CSS。

## 主题类型

- **调色板主题**（默认）：在明、暗两种模式下重定义全部语义 token（84 个变量）。起始模板产出的就是这一类。
- **结构主题**：通过稳定钩子契约重设计页面元素，和/或叠加装饰层与字体包，构建在内置 token 基底之上。在头注释声明 `/* Theme Type: structural */`，检查器随即放宽全量覆盖要求，只对主题实际重定义的颜色对做对比度校验。
- **重切图拟物 / 游戏 HUD 主题（Illustrated UI Kit）**：结合九宫格 `border-image` 异形画框（消息卡、输入卡、预览空态盒）、透明前景角色/宠物切图（`--preview-empty-art` / `::after` 趴边）、全界面成套图标替换（`[data-control="..."] > svg` 隐藏 + `::before` 贴图）与 `--pi-overlay-*` HUD 装饰层，实现接近参考概念图级别的整窗换肤。

三类能力可任意叠加：完整明暗双色板 + 结构重排 + 重切图资产包完全兼容。

## 工作流

1. 写 CSS 前先读 `references/variables.md`；需要高度个性化的按钮/框子/材质、九宫格切图、成套图标替换或透明展示舞台时，再读 `references/style-archetypes.md` 与 `references/recipes.md`。在仓库内工作时，还应查看 `src/renderer/src/styles.css` 与 `src/renderer/src/lib/theme-presets.ts`，并把仓库指南 `docs/theme-guide.md` 交给主题使用者。
2. 明、暗两套色板独立设计。不要把浅色板简单反相当作深色文本或状态色。若包含壁纸，优先按 **65/35 留白构图**（左中 65% 低噪点阅读带 + 右侧 35% 主体细节；若右侧预览空态做成透明展示舞台，把主体城堡/场景锚定在右上与右侧），并用 `scripts/prepare_theme_assets.py upscale` 确保宽 ≥ 2000px 防模糊（像素画用 `--pixel` 整数倍 NEAREST 放大）。
3. **重切图/图标资产闭环**（当用户提供概念参考图或要求游戏 HUD / 像素 / 拟物 / 巴洛克画框风时必走）：
   - **立绘与道具去背**：用 `scripts/prepare_theme_assets.py cutout` 做边缘连通去背（不误伤主体内部高光）；像素画加 `--pixel` 保持硬边。
   - **九宫格画框量片**：生成带纯色外底与纯色中空的完整画框，用 `prepare_theme_assets.py cutout --interior-hole` 挖空中窗，再用 `prepare_theme_assets.py slice9` 精确测算 `border-image-slice` 与 `border-image-width`（自动输出防挤压 `min-height` 与 `--message-overflow: visible`）。
   - **成套自定义图标**：一次生成统一画风的 N×M 图标表（纯平底色），用 `prepare_theme_assets.py slice-grid --cols C --rows R --controls ...` 切出归一化透明方图标并生成 `[data-control="..."]` 替换 CSS。
   - **角饰镜像与暗色变体**：单枚角饰/立绘用 `prepare_theme_assets.py mirror --dark` 一键派生 `-tl/-tr/-bl/-br` 与暗色压暗版。
4. 调色板主题：两种模式下写全所有必需变量。输出最终的 `hex` / `rgb()` / `rgba()` 值——内嵌 Chromium 必须能脱离新式 CSS 函数解析它们。
5. 运行 `scripts/check_theme.py <theme.css>`，交付前修掉所有覆盖度、对比度、钩子名、资产体积上限、切片越界与可移植性错误并审视警告（含气泡外扩裁剪提醒）。
6. 运行 `scripts/preview_theme.py <theme.css> --modes dark,light,preview-empty-dark,preview-empty-light,preview-dark,drawer-dark,palette-dark` 渲染真实截图，**亲眼检查**左右双栏、右侧预览空态舞台与卡片、终端、任务流抽屉、浮层与命令面板的可读性与层次，微调后再交付。
7. 资产引用保持相对路径（`url("wallpaper-dark.webp")`、`url("assets/icons/browser.png")`、`url(brand.woff2)`），文件与 CSS 同目录，在 CA 中导入整个目录。绝不在可编辑 CSS 里内嵌 base64（极简装饰可用非 base64 内联 SVG 配合 `mask-image`）。
8. 结构类改动优先瞄准契约钩子——`data-pane` 区域、`data-control` 控件、`data-role` 消息角色、`data-part` 结构部件、`data-surface` 浮层表面、`data-ui-*` 状态属性、`--pi-layer-*` / `--pi-overlay-*` 装饰层变量、`--panel-blur` / `--radius-*` / `--message-overflow` 造型公开量——避免裸类名。

## CSS 形态

在文档根上写显式的模式规则：

```css
:root[data-theme-effective="light"] {
  --surface: #ffffff;
  --text: #1e293b;
}

:root[data-theme-effective="dark"] {
  --surface: #0f172a;
  --text: #f8fafc;
}
```

用户或系统切换模式时，应用会在 `<html>` 上切换 `data-theme-effective`，两组规则始终生效、无需重载主题。裸 `:root` 规则会被导入器自动附加作用域与优先级；请用上面的显式模式选择器，不要依赖优先级技巧。用头注释命名主题——`/* Theme Name: 我的主题 */`——目录导入会自动读取。

> 旧格式导入：CA 之前模板时代的 CSS 仍可导入，运行时会自动转换其变量别名与模式选择器；请不要再用该格式创作新主题。

## 结构钩子

完整契约与取值见 `references/variables.md` → 结构主题；速览：

| 钩子 | 形态 |
| --- | --- |
| `data-pane` | 主要区域（45）：`sidebar` `topbar` `workspace` `work-area` `conversation` `timeline` `composer` `composer-status-stack` `task-panel` `memory-panel` `preview` `terminal` `ssh` `ssh-files` `question-panel` `settings-dialog` `permission-dialog` `landing` `turn-minimap` `markdown-outline` `gallery-menu` `gallery-wall` `gallery-services` `automation-settings` `automation-dialog` `automation-center` `memory-center` `context-center` `agent-settings` `general-settings` `model-settings` `resource-settings` `skill-store` `intranet-skill-store` `im-channel-settings` `appearance-settings` `theme-store` `subagent-settings` `hooks-settings` `usage-settings` `personal-drawer` `personal-worker-banner` `personal-settings` `command-palette` `image-lightbox` |
| `data-role` | 消息条目：`user` `assistant` `extension`——只有这三个在契约内。界面里另有同属性名的内部标记（Jev 测试结果行、自动化徽标等），不在契约内，检查器会拒绝 |
| `data-part` | 主屏、消息、右侧边栏与分屏结构部件（18）：`bubble`（正文框，自带 `position: relative` 可挂角花/九宫格画框）`avatar`（头像框）`actions`（操作胶囊条）`timeline`（思考/工具折叠盒）`code-block`（代码块外壳）`reply-files`（助手回复底部交付产物折叠卡）`session-banner`（会话顶部自动化/分支来源横幅）`preview-tab`（右侧预览单个标签项，配合 `data-tab-active` 与 `data-preview-kind`）`preview-divider`（右侧预览分割条）`preview-empty-card`（右侧预览空态标题+按钮独立卡片壳，与透明空态背景解耦）`split-divider`（分屏格子分割条）`split-pane-header`（分屏格子头）`brand-mark`（品牌字标宿主，支持 `--brand-mark-image` 替换）`sidebar-tabs`（侧栏助手/工作区切换容器）`sidebar-search`（侧栏搜索框外壳）`sidebar-dock`（侧栏底部 5 格快捷坞容器）`mode-switch`（顶栏工程/总控模式胶囊）`git-branch`（顶栏 Git 分支徽标） |
| `data-surface` | 浮层表面（3）：`context-menu`（右键菜单）`toast`（提示条）`popover`（输入框与预览下拉浮层） |
| `data-control` | 关键控件（162）：`new-session` `today-open` `calendar-open` `sidebar-tab-agents` `sidebar-tab-topics` `mode-engineering` `mode-personal` `settings` `workspace-open` `preview-toggle` `preview-outline-toggle` `preview-add-browser` `preview-add-file` `preview-add-terminal` `preview-add-ssh` `task-panel-toggle` `memory-toggle` `memory-layer-filter` `memory-center-open` `memory-center-open-nav` `memory-center-close` `memory-center-refresh` `memory-center-save` `memory-center-archive` `memory-center-delete` `context-center-open` `context-center-open-nav` `context-center-close` `context-center-refresh` `context-center-prompt-view` `context-center-tool-filter` `send` `stop` `attach` `queue-edit` `queue-send-now` `queue-remove` `access-mode` `plan-toggle` `model-select` `thinking-select` `thinking-expand` `context-usage` `browser-pick` `browser-download-toggle` `copy` `edit` `regenerate` `share` `pane-maximize` `pane-close` `automation-open` `automation-run` `automation-toggle` `automation-runs-tab` `automation-dispatch` `automation-center-back` `automation-sessions-toggle` `automation-stop` `ssh-open` `ssh-host-create` `ssh-host-save` `ssh-host-connect` `ssh-host-test` `ssh-trust-fingerprint` `ssh-password-submit` `ssh-password-cancel` `ssh-group-create` `ssh-group-save` `ssh-files-toggle` `ssh-upload` `ssh-download` `ssh-transfer-cancel` `ssh-host-delete` `gallery-toggle` `gallery-publish` `gallery-run` `gallery-develop` `gallery-open-wall` `gallery-reveal` `gallery-remove` `gallery-data` `gallery-data-clear` `gallery-service-open` `gallery-service-log` `gallery-service-restart` `gallery-service-stop` `computer-toggle` `agent-new` `agent-save` `settings-version` `jev-test` `jev-expand` `capability-switch` `model-provider-add` `model-provider-delete` `model-save` `model-refresh` `model-add` `model-thinking-levels` `model-thinking-panel` `resource-reload` `skill-store-refresh` `skill-store-scope` `skill-store-search` `skill-store-category` `skill-store-sort` `skill-store-top` `skill-store-page` `skill-store-open` `skill-store-install` `skill-store-confirm-install` `skill-store-uninstall` `skill-store-close-detail` `intranet-store-url` `intranet-store-save` `intranet-store-test` `intranet-store-change` `intranet-store-refresh` `im-channel-enable` `im-feishu-enabled` `im-feishu-appid` `im-feishu-secret` `im-feishu-allowfrom` `im-feishu-access` `im-feishu-workspace` `im-feishu-save` `im-feishu-test` `im-custom-add` `im-custom-enabled` `im-custom-save` `im-custom-delete` `im-feishu-agent` `im-custom-agent` `im-custom-token-generate` `im-custom-token-reveal` `im-custom-token-copy` `im-custom-allow-any` `mcp-add` `mcp-save` `command-add` `command-save` `appearance-open-theme-store` `theme-store-apply` `appearance-import-css` `appearance-import-theme` `appearance-clear-css` `appearance-save-theme` `appearance-chat-style` `appearance-blur` `appearance-save` `subagent-add` `subagent-save` `subagent-browser-tools` `hooks-enable` `hooks-add` `hooks-save` `hooks-trust` `hooks-run-log` `hooks-template` `usage-agent-filter` `command-palette-open` |
| `data-composer-zone` | 输入框分区：`queue` `status-stack`（计划 / 团队两条状态条**共用**的自适应容器，`data-pane="composer-status-stack"`）`plan` `team` `attachments` `error` `input` `footer` `stats`（会话性能行，浮在输入卡上方）`popup`（绝对定位浮层，**不得改 position**，只调 `z-index`） |
| `data-preview-zone` / `data-preview-kind` | 右侧预览分区（6）：`tabs`（标签条）`actions`（右侧动作区）`body`（主视口）`empty`（空态启动页）`browser-bar`（浏览器地址栏）`review-tray`（底部审阅批注托盘）；内容类型 `data-preview-kind`（12，挂在 `preview` 根节点与每个 `preview-tab`）：`empty` `markdown` `code` `artifact` `diff` `media` `terminal` `ssh` `browser` `panel-app` `delegation` `status`；激活标签带存在性 `data-tab-active` |
| `data-card-kind` / `data-card-state` | Personal 右侧任务流抽屉（`personal-drawer`）卡片语义：`data-card-kind`（5）：`approval` `question` `proposal` `task` `run`；`data-card-state`（7）：`running` `queued` `attention` `review` `completed` `error` `aborted` |
| `data-ui-*` | `<html>` 上的布尔状态：`settings-open` `workspace-open` `chat-empty` `generating` `preview-open` `preview-fullscreen` `permission-pending` `question-pending` `attachments` `split-open` `personal-mode` `personal-drawer-open` `sidebar-collapsed` `session-multiselect`（话题列表多选：批量归档 / 恢复 / 删除）；带值：`sidebar-view`（`topics` `files` `archived`）、`preview-kind`（右侧当前预览类型，同 `data-preview-kind` 12 值，关闭时移除）、`density`（`compact` `comfortable` `relaxed`）、`radius`（`square` `small` `medium` `round`）、`chat-style`（`editorial` `bubble`）、`motion="off"`（用户关闭界面动效，主题无需响应）、`ai-phase`（`idle` `thinking` `tooling` `streaming` `settled-ok` `settled-error`，焦点会话细粒度运行阶段与 2.4s 完工脉冲）、`bg-activity`（`idle` `running` `attention`，后台并行任务/团队/待审批氛围提示） |
| `--pi-layer-<name>` | 视口 `background` 简写，画在壁纸之上、界面之下 |
| `--pi-overlay-<name>` | 同上，画在界面之上、对话框/菜单之下 |
| `--pi-video-<name>` | 壁纸之上、其余装饰层之下的原生循环视频：第一个 `url()` 作为 `<video>` 的 src（autoplay/muted/loop/playsinline，硬件解码）；`none` = 停用。支持 `.webm` `.mp4` `.m4v` `.ogv`（单文件 ≤32MB）；动效关闭 / 解码失败时整层隐藏，**必须同时提供静态壁纸降级** |

装饰层名为小写 `[a-z0-9-]`，按自然数字顺序叠放（`a-2` 在 `a-10` 之下），渲染为 `pointer-events: none` 的图层，且经由 CSS 级联解析——按模式分别声明即可得到明暗两套画面。

### 多实例、折叠与模式（写规则前先看一眼）

- **分屏**：`conversation` / `timeline` / `composer` / `question-panel` 同页可出现多次（每格一套实例）；焦点格的 conversation 区域带 `data-pane-active`。`data-ui-generating` / `chat-empty` / `attachments` 的语义是**焦点格**，`[data-ui-generating] [data-pane="composer"]` 会同时命中所有格子——只想打焦点格就叠加 `[data-pane="conversation"][data-pane-active]`。`--composer-space` / `--composer-height` 每格独立（写在各自的 conversation 区域上），`data-ui-split-open` 存在即分屏；格头控件是 `pane-maximize` / `pane-close`。
- **侧栏折叠**：`data-ui-sidebar-collapsed` 存在即图标窄条，此时 `[data-pane="sidebar"]` 命中的是 48px 竖条而不是整栏——立绘偏移、内边距、伪元素装饰都要按 `--layout-sidebar-collapsed-width`（48px）兜底，否则装饰会被塞进窄条。窄条上的按钮（展开、话题、搜索、助手入口）不在契约内，别依赖。
- **右侧边栏与终端**：右侧预览面板提供 `data-preview-zone` / `data-preview-kind` / `[data-part="preview-tab"][data-tab-active]` 与 `--layout-preview-width`；Personal 任务流抽屉提供独立底色 `--panel-bg-drawer`、宽度 `--layout-drawer-width`、可见状态 `data-ui-personal-drawer-open` 与卡片 `data-card-kind` / `data-card-state`；嵌入式终端支持可选 `--terminal-bg` / `--terminal-fg` / `--terminal-cursor` / `--terminal-selection-bg` 与 `--terminal-ansi-*`（16 色，缺省回落内置校准板）。
- **局部资产槽位、外扩画框、动效与 Diff 质感**：`--brand-mark-image` / `--brand-mark-svg-opacity`（自定义品牌徽标）、`--preview-empty-art`（右侧预览空态插画，独立悬于 `[data-part="preview-empty-card"]` 卡片上方）、`--landing-art`（着陆页主视觉插画），默认均为 `none` 不占空间；`--message-overflow`（默认 `hidden`，设 `visible` 后允许气泡外挂藤蔓/灯笼/铭牌超出 `.message` 框不被裁切）；`--motion-ease` / `--motion-fast` / `--motion-normal` / `--hover-lift` 控制交互节奏与悬停抬升；`--diff-add-bg` / `--diff-remove-bg` / `--diff-hunk-bg` / `--diff-gutter-bg` 独立控制 Diff 行与行号栏底色（缺省回落 `--success-soft` / `--danger-soft` / `--accent-soft`）。
- **界面微调与材质/分面圆角**：`data-ui-density` / `data-ui-radius` 对应 `--ui-density-scale` / `--ui-control-radius` / `--ui-container-radius`。主题可通过 `--panel-blur` / `--panel-blur-strong` / `--panel-saturate` 控制毛玻璃材质（`0px` = 纸面/像素哑光），通过 `--radius-composer` / `--radius-bubble-user` / `--radius-bubble-ai` / `--radius-code-block` 保持独立框体轮廓不被统一圆角抹平。

## 控件与结构重设计

当主题要重设计页面元素（输入框、按钮、面板）而不只是调色时：

- 用钩子限定作用域：`[data-pane="composer"] [data-control="send"]`、`[data-pane="composer"] textarea`。裸类名是实现细节，应用升级时会悄悄失效；检查器会拒绝未知的钩子名，拼写错误立刻暴露。
- 覆盖层级：契约控件最优先；钩子区域内用元素选择器统改（`[data-pane="sidebar"] button`、`[data-pane="settings-dialog"] select`）同样跨版本安全；区域内的类名命中事实稳定但无契约；右键菜单、toast、重命名小对话框和内嵌编辑器（vditor、Mermaid）在契约之外，只受颜色 token 影响。完整表见 `references/recipes.md`。
- 表达力技法（立体按钮、clip-path 异形、霓虹描边、渐变文字、玻璃拟态、漂移网格、CRT 扫描线、状态反应等）在 `references/recipes.md` 里备有参考配方——**把它们当作起点和灵感库，混合、拆解、超越都欢迎**，创意不受其限制；每条配方附带的注意事项（而非其具体写法）仍然适用。
- `data-control="send"` 与 `data-control="stop"` 要一起重设计——它们占据同一位置、按生成状态互换。状态效果搭配 `[data-ui-generating]`，分屏下要打焦点格就再叠 `[data-pane-active]`。
- 每个交互状态必须保持可辨：hover、`:focus-visible`、`disabled`、`aria-expanded` 的样式差异不能抹掉。移除 outline 前必须给出替代焦点指示（例如用 `--focus-ring` 画 `box-shadow` 光环）。
- 控件命中目标不要缩到 28px 以下；重上色 accent 填充按钮时保证 `--text-on-accent` 可读。
- 布局随意改（尺寸、圆角、边框、定位、动画、经 `@font-face` 的字体），行为不行：无脚本、不新增元素。装饰画面放进 `--pi-layer-*` / `--pi-overlay-*` 或钩子区域的伪元素；**持续动的画面（人物呼吸/飘带循环）用 `--pi-video-*` 原生视频层**，不要用动画 WebP/GIF（Chromium 对超预算动图一轮后冻帧）也不要 sprite sheet + `steps()`（逐帧全视口重绘，叠 backdrop-filter 严重卡顿）。
- 动效包进 `@media (prefers-reduced-motion: no-preference)`，尊重系统的减少动态偏好。

## 无障碍规则

- 普通文本至少 4.5:1，大字号文本与 UI 符号至少 3:1。
- 前景 token 与其底面分开定义。尤其是 `--text-on-accent`、`--text-on-user-bubble`、`--avatar-user-text`、`--avatar-assistant-text` 必须显式设置。
- 行内代码要有自己的 `--inline-code-surface` 与 `--inline-code-text`。不要把深色 accent 当作行内代码文字压在另一个深色底上。
- `--text-sidebar-active` 要对着 `--surface-sidebar-active` 校验；状态前景色对着各自的 soft 底色校验。
- 代码文本与每个语法 token 都要在 `--code-surface` 上可读；弱化的注释色也要保持可用对比度。
- 焦点、选区、链接、hover 状态的可见性不能依赖壁纸亮度。
- 不要用 `color-mix()`。输出最终的 `hex` / `rgb()` / `rgba()` 值，保证主题跨内嵌 Chromium 版本可移植。
- 不要把 `--surface` 直接当作彩色气泡、头像、按钮、徽章上的文字色，除非对比度检查证明了这一对组合。
- 覆盖层（`--pi-overlay-*`）画在内容之上：扫描线/暗角保持克制（深色线约 ≤12% 透明度），开启覆盖层后复查正文可读性。

## 壁纸规则

明暗壁纸需要不同对比度时使用两个文件。`--chat-bg-opacity` 保守取值，面板保持足够不透明以承载文字。应用会把导入的资产文件复制到 agentDir 的主题目录并改写相对 URL（`pidesktop-file://theme/…`），CSS 里保留相对 URL，文件才可移植、可编辑。导入有体积上限：单图片/字体文件 8 MB / 单视频文件 32 MB / 单主题合计 64 MB / CSS 512 KB（超限中止导入，不写半个文件）；允许的扩展名 `png jpg jpeg webp gif avif svg woff2 woff ttf otf webm mp4 m4v ogv`。声明任何非 `none` 的 `--chat-bg-image` 会自动启用应用的面板半透明处理。

## 字体规则

字体文件（`.woff` / `.woff2` / `.ttf` / `.otf`）与 CSS 同目录，相对引用：

```css
@font-face { font-family: "Brand"; src: url(brand.woff2) format("woff2"); }
:root { font-family: "Brand", "Microsoft YaHei", system-ui, sans-serif; }
```

展示字体后面务必跟一个支持 CJK 的回退字体——界面文案是中英混排的。目录导入会把字体文件与图片一起收集。

## 资源

- `references/variables.md`：完整语义 token 契约、推荐对比度对、结构主题钩子契约（含 18 个 `data-part` / `data-surface`、材质与分面圆角/`--message-overflow` 公开量及陷阱清单）。
- `references/style-archetypes.md`：7 套完整个性化造型原型（二次元沉浸琉璃 / 纸质手账 / 像素复古 / 赛博机甲 HUD / 工业键帽 / 古典花窗 / **重切图拟物与游戏 HUD 全覆写**）、纯 CSS 轻量内联 SVG 纹饰技法与重切图资产闭环。
- `references/recipes.md`：创意参考配方——覆盖层级表、立体按钮、安全 `::before` 异形框、九宫格镂空画框与气泡外挂角饰、**纯 CSS 成套图标替换**、**右侧预览空态透明展示舞台 + 独立卡片壳**、霓虹描边、玻璃拟态、状态反应。
- `assets/theme-template.css`：复制并填充这份明暗双模式起始模板（内含注释掉的结构扩展块）。
- `scripts/prepare_theme_assets.py`：重切图/像素资产工程工具——边缘连通去背抠图（`cutout`，支持九宫格中空挖孔）、九宫格切片自动测算（`slice9`）、图标合集自动切表并生成替换 CSS（`slice-grid`）、壁纸锐化放大与阅读带亮度采样（`upscale`）、四角镜像与暗色压暗变体（`mirror`）。
- `scripts/check_theme.py`：确定性的 token 覆盖度、`color-mix()`、资产体积上限、九宫格切片越界、气泡外扩裁剪提醒、壁纸清晰度、装饰层名、钩子名与对比度检查器；识别 `Theme Type: structural`。
- `scripts/preview_theme.py`：零依赖主题可视化自检脚本——加载真实应用样式与相对资产，一键生成暗色 / 亮色 / 右侧空态展示舞台 / 终端 / 任务流抽屉 / 命令面板 / 浮层截图。
