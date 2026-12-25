# 方块世界 · Minecraft Craft

一套以 **我的世界（Minecraft）体素光影 × 物品栏立体斜角（Bevel）× 昼夜双生态** 为灵感的 PiDesktop 双模式主题，同时完整展示第一、二阶段新增的主题扩展契约能力：

- **暗色模式 · 深板岩星夜（Midnight Deepslate）**：黑曜石与深板岩底色 × 附魔钻石青 × 火把琥珀金 × 紫水晶，右侧 2K BSL 风格星夜石砖小屋与方形明月壁纸；
- **亮色模式 · 阳光平原（Daylight Overworld）**：晴空云白石板底色 × 草方块翡翠绿 × 橡木暖棕 × 溪水蓝，右侧 2K Complementary 风格阳光草地小屋壁纸。

## 本主题用到的一、二阶段新特性

1. **右侧预览面板精雕**：
   - 使用 `data-preview-zone`（`tabs` / `actions` / `body` / `empty` / `browser-bar` / `review-tray`）与 `data-part="preview-tab"` + `data-tab-active` 打造物品栏卡耳标签；
   - 按 `data-preview-kind` 为 Markdown（绿宝石）、Diff（火把金）、终端/SSH（紫水晶命令块）、浏览器（溪水蓝）自动点亮不同矿物宝石顶条；
   - 使用 `data-part="preview-divider"` / `split-divider` 定制石砖分割导轨。
2. **Personal 模式右侧任务流抽屉**：
   - 使用 `--panel-bg-drawer` 独立分面底色与 `--layout-drawer-width: 344px`；
   - 使用 `data-card-kind` / `data-card-state` 打造村民任务板风格，按需处理（火把黄）、运行中（钻石青）、已完成（绿宝石）、失败（红石红）区分左竖轨。
3. **嵌入式终端专属配色与 MC 矿物 ANSI 16 色板**：
   - 暗色是黑曜石命令方块终端，亮色是成书与羽毛笔暖砂岩终端（`--terminal-bg` 独立于代码块 `--code-surface`），搭配完整 16 色 `--terminal-ansi-*` 与独立 `--terminal-cursor`。
4. **局部资产槽位（零定位魔术）**：
   - `--brand-mark-image`：亮色替换为 3D 体素草方块，暗色替换为发光深板岩钻石矿；
   - `--preview-empty-art`：右侧空态直接渲染等距立体合成台插画；
   - `--landing-art`：着陆页渲染体素浮岛场景。
5. **高频弹层与 Diff 质感**：
   - 命令面板 `[data-pane="command-palette"]`（`/` 指令栏质感）、图片灯箱 `[data-pane="image-lightbox"]`、分屏头 `[data-part="split-pane-header"]`、划词浮层 `[data-surface="popover"]` 全统一像素斜角立体框；
   - 独立定制 `--diff-add-bg` / `--diff-remove-bg` / `--diff-hunk-bg` / `--diff-gutter-bg` 与 `--motion-*` / `--hover-lift`。

## 使用方式

打开 **设置 → 外观 → 主题商店 → 导入主题目录**，选择 `themes/minecraft-craft` 即可一键导入并切换明暗双模式体验。
