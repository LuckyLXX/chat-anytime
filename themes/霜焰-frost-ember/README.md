# 霜焰 Frost & Ember

用两张电影感人像壁纸组成的 PiDesktop 明暗双模式主题：
**亮色是霜**（雪雾冷蓝的侧脸与远处尖塔），**暗色是焰**（青绿瞳色与右侧余烬火光）。

| 模式 | 壁纸 | 取色方向 |
| --- | --- | --- |
| 亮色 | `wallpaper-light.webp` | 结霜瓷白表面 `#f4f9fc` + 冰川青强调 `#0d6a8e`（发送键、选中行），暖橙只留给警告与代码关键字 |
| 暗色 | `wallpaper-dark.webp` | 炭黑青绿表面 `#0b1416` + 火堆橙强调 `#f59042`，翠绿瞳色 `#4fd8a4` 只做成功态与链接 |

## 导入

设置 → 外观 →「导入主题目录」，选择本目录（`theme.css` 与两张壁纸同一层）。
三个透明度滑块（壁纸 / 面板 / 气泡）照常可用；`preview.html` 是本地预览页，导入时会被忽略。

## 设计语言：电影感

| 手法 | 实现 |
| --- | --- |
| 冷暖双基调 | 亮色把毛玻璃**去饱和**（`--panel-saturate: 92%`）像真实霜玻璃；暗色提饱和（118%）让瞳色与火光更浓 |
| 极细发丝线 | 侧栏右缘 / 顶栏下缘 1px `--border` + `inset -1px 0 0 var(--fe-hair)` 的冷反射，不用粗边框 |
| 取景框角标 | 助手正文左上 / 右下各一枚 12px L 形细线（`[data-part="bubble"]::before/::after`，`position` 已由应用提供），像取景器里的画面 |
| 金属键 | `send` / `stop` 三段渐变 + 内壁阴影 + `0 3px 0` 实体厚度，`:active` 下沉 3px；`:focus-visible` 双层光环；生成中只对焦点格呼吸 |
| 胶片颗粒 | `--pi-overlay-grain` 用 7px / 11px 两套极轻重复径向点合成，零素材 |
| 电影暗角 | `--pi-overlay-cinema`：亮色 58% 起淡、暗色 54% 起压到 26%，上下再加一层极轻压边 |
| 渐变大字 | 空态标题走 `--accent → --link → --accent-text`，暗色是橙→青绿，亮色是冰蓝一脉 |
| 无框阅读流兜底 | `data-ui-chat-style="editorial"` 下正文没有气泡底色，按模式把 `--pi-layer-reading-veil` 加厚到 78%→10%（亮色 72%→6%）并补正文光晕；该形态下取景框角标自动隐藏（无内边距会被压字） |

## 契约收口（v2 相对 v1 的变化）

- 补齐 84 个语义 token 的双模式全量覆盖（v1 是 `structural`，只覆盖部分颜色对）；
- 补五面分面底色 `--panel-bg-sidebar/topbar/composer/dialog/preview` 与
  `--panel-blur` / `--panel-blur-strong` / `--panel-saturate`；
- 补造型量 `--radius-composer` / `--radius-bubble-user` / `--radius-bubble-ai` / `--radius-code-block`；
- 消息从类名改为契约钩子 `[data-role] [data-part="bubble"]`，浮层走 `[data-surface]`；
- **删掉已退役的钩子**（`data-ui-design-open`、`data-pane="design-canvas"`、`data-pane="design-tools"`
  ——设计模式已下线，这些选择器永远命中不了元素）；
- 动效全部补 `:not([data-ui-motion="off"])`（应用的「界面动效」开关只停内置类名动画）；
- 侧栏不再用 `border-image` 画渐变细线（会吃掉圆角），改成 1px 边 + 内嵌上缘高光。

## 氛围层

| 模式 | 层 | 动效 |
| --- | --- | --- |
| 亮色 | `frost-mist` 上冷下暖双雾 + `snow-a/b/c` 三层飘雪 | 34s / 52s / 73s 线性斜落 |
| 暗色 | `coldmist` 顶部冷雾 + `emberglow`（锚在壁纸火光 88% / 52%）+ `emberspark` 余烬上浮 | 冷雾 26s 慢移、余烬 21s 上升 |
| 两模式 | `cinema` 暗角 + `grain` 胶片颗粒 | 静态 |

全部包在 `@media (prefers-reduced-motion: no-preference)` 内；分屏状态只打焦点格；
侧栏装饰限定在展开态。

## 素材

壁纸由 3840×2160 原图**不做调色**、仅 LANCZOS 重采样到 3200×1800 后 WebP q92 编码（约 0.23 MB / 张）。
`--chat-bg-opacity: 1`，靠面板透明度与护眼轻纱承托文字（暗色轻纱 52% → 30% → 8%，
人脸区域压下来，右侧余烬保持通透）。

## 核验

```
python resources/skills/pidesktop-theme-creator/scripts/check_theme.py theme.css
[通过] theme.css: 每种模式 84 个变量，对比度与可移植性检查全部通过
```

并用 `scripts/preview_theme.py theme.css --modes dark,light` 出真实截图逐项核对：
气泡可读性、取景框角标位置、火光是否压在壁纸那堆火上、飘雪密度是否像噪点。
