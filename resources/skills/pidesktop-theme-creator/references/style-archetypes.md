# 风格原型与元件造型库（Style Archetypes）

换配色只是换肤的起点；真正让人「一眼认出、爱不释手」的个性化主题，需要把**材质模糊度、框子轮廓、按钮手感、头像框、浮层菜单、壁纸构图**作为一整套视觉语言统一设计。

本手册提供 7 套可直接套用或混搭的**完整造型原型**，全部基于 CA 公开契约钩子（`data-pane` / `data-role` / `data-part` / `data-surface` / `data-control` / `--panel-blur` / `--radius-*` / `--message-overflow`），零裸类名、跨版本安全。

---

## 一、核心造型抓手速查

| 想改什么 | 推荐钩子 / Token | 效果 |
| --- | --- | --- |
| 整窗材质（清玻璃 / 重磨砂 / 哑光纸面） | `--panel-blur`、`--panel-blur-strong`、`--panel-saturate` | 一行决定玻璃虚化程度；设 `0px` 即哑光纸面/像素风 |
| 消息框子（助手 / 用户 / 扩展） | `[data-role="assistant"] [data-part="bubble"]`、`[data-role="user"] [data-part="bubble"]` | 支持 `::before`/`::after` 角花与独立 `--radius-bubble-*` |
| 头像框（圆形徽章 / 相框 / 光环） | `[data-role="assistant"] [data-part="avatar"]`、`[data-role="user"] [data-part="avatar"]` | 独立改圆角、双边线、阴影与装饰边框 |
| 交付产物卡与会话来源横幅 | `[data-part="reply-files"]`、`[data-part="session-banner"]` | 让回复内产物面板、自动化/分支横幅与气泡画框质感统一 |
| 右侧预览空态展示舞台 + 独立卡片壳 | `[data-pane="preview"][data-preview-kind="empty"]`、`--preview-empty-art`、`[data-part="preview-empty-card"]` | 右侧透出大壁纸 + 坐姿角色/主视觉 + 独立画框卡片承载 4 入口 |
| 主屏导航坞、Tab、分支与图标替换 | `[data-part="sidebar-dock"]`、`[data-part="sidebar-tabs"]`、`[data-part="mode-switch"]`、`[data-part="git-branch"]`、`[data-control="..."]` | 零裸类名整套替换为像素/插画/拟物图标包 |
| 气泡外扩画框防裁切 | `--message-overflow: visible` | 允许草皮藤蔓、四角灯笼、探出铭牌自然越出 `.message` 边界 |
| 代码块与思维链盒子 | `[data-part="code-block"]`、`[data-part="timeline"]` | 保持沉浸阅读时代码依然清晰成块 |
| 右键菜单 / 下拉浮层 / Toast | `[data-surface="context-menu"]`、`[data-surface="popover"]`、`[data-surface="toast"]` | 消除浮层「跳戏感」，让整窗风格闭环 |
| 输入卡异形外壳（不裁切下拉菜单） | `[data-pane="composer"]::before`（本体保持 `overflow: visible`） | 切角 / 邮票边 / 发光框同时保留斜杠与模型下拉 |
| 全应用按钮风格 | `[data-pane="composer"] [data-control="send"]` / `[data-control="stop"]`、`[data-pane="sidebar"] [data-control="new-session"]`、`[data-pane="settings-dialog"] button` | 成对设计 hover / `:active` / `:focus-visible` / `:disabled` |

---

## 二、7 套个性化造型原型

### 1. 二次元沉浸琉璃（Anime Immersive Glass）

适合：新海诚/京阿尼风格壁纸、**文字直接浮在天空/星海背景中**。

- **壁纸构图前置（关键）**：生成或选图时坚持 **65/35 留白法则**——左中 65% 为低噪点、低对比天空/海面/星空阅读带，人物与精致道具（提灯、风铃、花束）锚定右侧 35%，且分辨率 ≥ 2000px（可用 1.5–1.8× LANCZOS + 轻 USM 预放大转无损 WebP 防模糊）。
- **单侧护眼轻纱**：用 `--pi-layer-reading-veil` 只轻柔托住左中阅读带，右侧立绘 100% 原色通透。
- **造型要点**：

```css
:root[data-theme-effective="dark"] {
  --panel-blur: 14px;
  --panel-saturate: 125%;
  --radius-composer: 20px;
  --radius-bubble-user: 18px 18px 5px 18px;
  --pi-layer-reading-veil: linear-gradient(96deg, rgb(6 12 28 / 38%) 0%, rgb(7 14 32 / 22%) 46%, transparent 72%);
}
/* 助手正文卸去实体四边框，化作左端轻雾、右端融于星海的诗页 */
:root[data-theme-effective="dark"][data-theme-wallpaper="true"] [data-role="assistant"] [data-part="bubble"] {
  background: linear-gradient(92deg, rgb(7 14 32 / 24%) 0%, rgb(8 16 36 / 10%) 58%, transparent 100%);
  border: 0;
  border-left: 2px solid rgb(126 208 255 / 44%);
  box-shadow: none;
  text-shadow: 0 1px 12px rgb(4 9 22 / 86%), 0 1px 2px rgb(3 7 18 / 92%);
}
/* 用户气泡：通透琉璃宝石胶囊 */
:root[data-theme-effective="dark"][data-theme-wallpaper="true"] [data-role="user"] [data-part="bubble"] {
  background: linear-gradient(135deg, rgb(39 84 158 / 74%), rgb(25 56 112 / 68%));
  border: 1px solid rgb(138 206 255 / 34%);
  box-shadow: inset 0 1px 0 rgb(206 238 255 / 30%), 0 8px 22px rgb(3 10 26 / 32%);
}
```

### 2. 纸质手账 / 烫金信笺（Stationery & Gold Foil）

适合：温暖文艺、文学写作、复古书房主题。

- **材质**：关闭毛玻璃模糊（`--panel-blur: 0px; --panel-blur-strong: 0px;`），用哑光米白/暖棕宣纸质感。
- **框子与按钮**：双边烫金线（`outline` 内缩）+ 印章感圆角按钮 + 书签式侧栏选中条。

```css
:root {
  --panel-blur: 0px;
  --panel-blur-strong: 0px;
  --radius-composer: 4px;
  --radius-bubble-ai: 4px;
  --radius-bubble-user: 4px;
}
[data-role="assistant"] [data-part="bubble"] {
  border: 1px solid var(--border-strong);
  box-shadow: inset 0 0 0 3px var(--surface), inset 0 0 0 4px var(--border), 2px 3px 0 rgb(90 70 46 / 12%);
}
[data-pane="composer"] [data-control="send"],
[data-pane="composer"] [data-control="stop"] {
  border-radius: 3px;
  border: 1px solid var(--accent-hover);
  box-shadow: 2px 2px 0 var(--border-strong);
  transition: transform 0.08s ease, box-shadow 0.08s ease;
}
[data-pane="composer"] [data-control="send"]:active:not(:disabled),
[data-pane="composer"] [data-control="stop"]:active:not(:disabled) {
  transform: translate(2px, 2px);
  box-shadow: none;
}
```

### 3. 像素复古 / 8-bit 掌机（Retro Pixel Handheld）

适合：红白机、GameBoy、像素 RPG 主题。

- **材质与轮廓**：全零圆角 + 阶梯像素框（多层 `box-shadow` 零模糊偏移）+ 实体街机按压按钮。

```css
:root {
  --panel-blur: 0px;
  --panel-blur-strong: 0px;
  --ui-control-radius: 0px;
  --ui-container-radius: 0px;
  --radius-composer: 0px;
  --radius-bubble-ai: 0px;
  --radius-bubble-user: 0px;
  --radius-code-block: 0px;
}
[data-role="assistant"] [data-part="bubble"],
[data-pane="composer"],
[data-surface="context-menu"],
[data-surface="popover"] {
  border: 2px solid var(--border-strong);
  box-shadow: 4px 4px 0 var(--border-strong);
}
[data-pane="composer"] [data-control="send"],
[data-pane="composer"] [data-control="stop"] {
  border-radius: 0;
  border: 2px solid var(--text-on-accent);
  box-shadow: inset -2px -2px 0 rgb(0 0 0 / 28%), inset 2px 2px 0 rgb(255 255 255 / 35%), 3px 3px 0 var(--border-strong);
}
[data-pane="composer"] [data-control="send"]:active:not(:disabled),
[data-pane="composer"] [data-control="stop"]:active:not(:disabled) {
  transform: translate(2px, 2px);
  box-shadow: inset 2px 2px 0 rgb(0 0 0 / 28%);
}
```

### 4. 赛博机甲 / 战术 HUD（Cyber Mecha HUD）

适合：科幻终端、EVA/赛博朋克、高频开发工作台。

- **关键防坑**：**不要**直接给 `[data-pane="composer"]` 设 `clip-path`（会裁切内部 `data-composer-zone="popup"` 下拉菜单！）。正确做法是把异形切角画在 `[data-pane="composer"]::before` 上，本体保持 `background: transparent; border: 0; overflow: visible;`。

```css
[data-pane="composer"] {
  border: 0;
  border-radius: 0;
  background: transparent;
  overflow: visible;
}
[data-pane="composer"]::before {
  content: "";
  position: absolute;
  inset: 0;
  z-index: 0;
  pointer-events: none;
  background: var(--panel-bg-composer);
  clip-path: polygon(14px 0, 100% 0, 100% calc(100% - 14px), calc(100% - 14px) 100%, 0 100%, 0 14px);
  box-shadow: inset 0 0 0 1px var(--accent-border);
}
[data-pane="composer"] [data-composer-zone="input"],
[data-pane="composer"] [data-composer-zone="footer"] {
  position: relative;
  z-index: 1;
}
/* 气泡与代码块的斜角荧光框 */
[data-role="user"] [data-part="bubble"] {
  border-radius: 0;
  clip-path: polygon(10px 0, 100% 0, 100% calc(100% - 10px), calc(100% - 10px) 100%, 0 100%, 0 10px);
}
```

### 5. 极简工业 / 机械键帽（Industrial Keycap）

适合：Teenage Engineering、Braun、瑞士网格极客风。

- **造型要点**：清晰 1px 网格线、低饱和灰底 + 单一高饱和警示橙/红点缀、立体机械键帽按钮（顶面微凹渐变 + 底座厚度）。

```css
:root {
  --panel-blur: 8px;
  --radius-composer: 10px;
  --radius-bubble-ai: 8px;
  --radius-bubble-user: 8px;
}
[data-pane="composer"] [data-control="send"],
[data-pane="composer"] [data-control="stop"] {
  border-radius: 7px;
  border: 1px solid var(--accent-hover);
  box-shadow: inset 0 1px 0 rgb(255 255 255 / 42%), inset 0 -2px 3px rgb(0 0 0 / 20%), 0 3px 0 var(--accent-hover);
  transition: transform 0.06s ease, box-shadow 0.06s ease;
}
[data-pane="composer"] [data-control="send"]:active:not(:disabled),
[data-pane="composer"] [data-control="stop"]:active:not(:disabled) {
  transform: translateY(2px);
  box-shadow: inset 0 1px 2px rgb(0 0 0 / 28%), 0 1px 0 var(--accent-hover);
}
```

### 6. 古典花窗 / 徽章画框（Ornate Crest & Frame）

适合：西洋古堡、中式青花、魔法学院、巴洛克华丽风。

- 利用 `[data-part="bubble"]` 自带 `position: relative` 的特性，直接用 `::before` / `::after` 挂**纯 CSS 轻量内联 SVG（非 base64）**角花或星芒，零额外切图且自动跟随尺寸！

### 7. 重切图拟物 / 游戏 HUD 全覆写（Skeuomorphic Illustrated / Game HUD Skin）

适合：像素沙盒（如 Minecraft）、JRPG 羊皮纸酒馆、蒸汽朋克控制台、二次元全套插画皮肤——**整窗像游戏主界面而非普通办公软件**。

- **核心构图公式（五层一体）**：
  1. **全屏场景壁纸**：高分风景画（像素风用 `prepare_theme_assets.py upscale --pixel` 整数倍放大；插画风用 LANCZOS + 轻 USM），右侧留出城堡/角色/建筑作为展示窗口。
  2. **透明右预览展示舞台**：`[data-pane="preview"][data-preview-kind="empty"]` 清透去底，用 `--preview-empty-art` 放坐姿角色/主道具，用 `[data-part="preview-empty-card"]` 独立包住标题与 4 枚入口按钮做成木盒/草皮台/金属匣；打开真实预览标签后自动切回高可读内容板。
  3. **九宫格异形画框**：用 `prepare_theme_assets.py cutout --interior-hole` + `slice9` 给 `[data-role="assistant"] [data-part="bubble"]` 与 `[data-pane="composer"]::before` 打造立体实体画框（如草皮藤蔓+羊皮纸、圆石/黄铜边框），并开启 `--message-overflow: visible` 防止角灯/徽章被裁切。
  4. **贴边宠物与 HUD 覆层**：`[data-control="new-session"]::after` 在侧栏按钮顶边放趴边宠物；`--pi-overlay-hud-*` 在视口角落挂血条/热键栏/罗盘等非交互氛围 HUD（可联动 `[data-ui-ai-phase]` 切换状态贴图）。
  5. **成套自定义像素/插画图标**：用 `prepare_theme_assets.py slice-grid` 切出同画风小图标，统一替换 `today-open`、`sidebar-tab-*`、`sidebar-dock` 五格、`new-session`、`settings`、`workspace-open`、`git-branch`、`mode-engineering/personal` 与 `preview-add-*` 四格的原版 `<svg>`（详见 `references/recipes.md`）。

- **已知平台边界（创作前先避开，不白费工）**：
  - Windows 右上角 `- □ ×` 走系统原生 `titleBarOverlay`，仅同步底色与符号色，不能用 CSS 改成像素方块按钮；
  - `--pi-overlay-*` 为 `pointer-events: none` 纯装饰层，游戏热键栏/血条等元素仅作视觉氛围，不可点击。

---

## 三、纯 CSS 轻量内联 SVG 纹饰技法（零切图、免 base64）

`check_theme.py` 只禁止 `base64`（大图片请走相对路径文件），而**极简 URL 编码的 SVG（单条 ≤ 1 KB）**做纸纹、星芒、角标、网格非常轻量，且配合 CSS `mask-image` 还能直接继承 `var(--accent)` 随明暗模式变色：

```css
/* 给助手消息框左上角挂一枚自动变色的星芒角标（无需额外 PNG） */
[data-role="assistant"] [data-part="bubble"]::before {
  content: "";
  position: absolute;
  top: -6px;
  left: -6px;
  width: 12px;
  height: 12px;
  pointer-events: none;
  background-color: var(--accent);
  -webkit-mask: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'%3E%3Cpath d='M12 0L14.5 9.5L24 12L14.5 14.5L12 24L9.5 14.5L0 12L9.5 9.5Z'/%3E%3C/svg%3E") center / contain no-repeat;
  mask: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'%3E%3Cpath d='M12 0L14.5 9.5L24 12L14.5 14.5L12 24L9.5 14.5L0 12L9.5 9.5Z'/%3E%3C/svg%3E") center / contain no-repeat;
}
```

---

## 四、壁纸主题高质量闭环（生图 → 采样 → 渲染自检）

1. **构图前置**：自生成壁纸时明确指定「左中 65% 为均匀低噪点阅读带，主体与高饱和细节锚定右侧 35%」，避免把高频人物/建筑放在文字正下方。
2. **清晰度处理**：若原图宽 < 2000px，用 Pillow 做 1.5–1.8× `LANCZOS` 预放大 + 轻 USM（radius 1.1 / 45–55% / threshold 2）→ 无损 WebP（单文件 ≤ 8 MB），避免 1080p/2K 窗口被浏览器双线性拉伸变糊。
3. **像素取色与光源对齐**：抽样阅读带中位亮度定护眼层 alpha；用 `--pi-overlay-*` 把呼吸光/虹光精准锚定在画中光源（提灯、篝火、风铃、霓虹牌）的百分比坐标上。
4. **必须睁眼验收**：跑完 `scripts/check_theme.py` 后，运行 `scripts/preview_theme.py <theme.css> --modes dark,light,editorial-dark,floating`，亲眼检查截图中的边界割裂、浮层风格、文字可读性与光源偏移，微调一轮再交付。
