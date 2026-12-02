# 森野假日 Forest Holiday

两张等距视角插画壁纸组成、按 PiDesktop 最新主题契约重构的明暗双模式主题。

| 模式 | 壁纸 | 画面 | 取色方向 |
| --- | --- | --- | --- |
| 亮色 | `wallpaper-light.webp` | 夏日西瓜池：池水蓝、叶绿、西瓜红，白熊泡在水里 | 薄荷瓷白玻璃面 + 西瓜红强调色 + 深松绿代码面 |
| 暗色 | `wallpaper-dark.webp` | 夜森营地：松林夜色、溪流、帐篷与篝火 | 深松绿面板 + 篝火暖橙强调色 + 壁纸里呼吸的营火 |

## 导入

设置 → 外观 →「导入主题目录」，选择本目录（`theme.css` 与两张壁纸在同一层）。
导入后「气泡透明度 / 面板透明度 / 壁纸透明度」三个滑块照常可用。

## 设计说明

### 调色板（84 token × 2 模式）

- 明暗两套各自设计，不是反相：暗色只有一处高饱和暖色（营火橙 `#ffa757`），
  其余是深松绿；亮色用西瓜红 `#c93a50` 承载白字，绿色退到成功态与代码语法。
- 全部输出最终 `hex` / `rgb()` 值，无 `color-mix()`、无内嵌 base64，图片保持相对路径。
- 强调色都配了显式前景：`--text-on-accent`、`--text-on-user-bubble`、`--avatar-*-text` 双模式单列。

### 材质与按面玻璃

- 五个公开面单独给底：侧栏 82–86%、顶栏 76–80%、输入卡 90%、对话框 94–96%、预览 92–93%，
  插画透出但压得住文字；`--panel-blur` / `--panel-blur-strong` / `--panel-saturate` 统一控制毛玻璃。
- 圆角走公开量：`--radius-composer: 18px`、`--radius-bubble-user: 16px 16px 4px 16px`、
  `--radius-bubble-ai: 4px 16px 16px 16px`、`--radius-code-block: 10px`——
  用户切换【外观 → 界面微调】的圆角档位时，气泡小角不会被抹平。
- 气泡透明度不写死：token 层默认 90%，用户拖动滑块后由应用 `!important` 注入值接管。

### 结构装饰（全部走契约钩子，零裸类名）

- 输入卡：圆润瓷面 + `--accent-border` 发丝边 + 内嵌上缘高光，`:focus-within` 亮起焦点环；
- `send` / `stop` 成对改成胶囊键（渐变填充、hover 上浮、`:active` 下沉、`:disabled` 变暗、
  `:focus-visible` 保留 3px 焦点环），两者占位相同，状态切换不跳变；
- 壁纸态补发丝分隔线：侧栏右缘 `--border`、顶栏下缘 `--accent-border`；
- 侧栏行圆角对齐 `--ui-control-radius`，选中行 `inset 3px 0 0 var(--accent)` + 一圈描边；
- 消息：用户气泡收右下角 + 一条「西瓜皮 / 余烬」下缘（`--fh-rind`），助手气泡收左上角，
  头像改圆徽 + 叶脉细环；代码块给内嵌发丝，浮层（右键菜单 / 下拉 / Toast）统一磨砂材质；
- 分屏：失焦格输入卡收敛成素卡（`[data-ui-split-open] [data-pane="conversation"]:not([data-pane-active])`），
  状态装饰只打焦点格；
- 侧栏装饰全部限定在展开态（`html:not([data-ui-sidebar-collapsed])`），折叠窄条只留几何。

### 场景感（纯 CSS、零新素材）

| # | 效果 | 实现 |
| --- | --- | --- |
| A1 | 暗色营火会呼吸 | `--pi-layer-firelight`（火堆坐标 50% / 58% 的大范围暖光）+ `--pi-layer-emberlight`（余烬核，不规则闪烁）；画在壁纸之上、界面之下，只暖壁纸不压正文 |
| A2 | 亮色池面会反光 | `--pi-layer-poolshine`（两道光带）+ `--pi-layer-poolshine-far`，层比视口宽 16%，15s / 23s 反向交叉漂流 |
| A3 | 气泡长出小角 | 用户气泡收右下角 + 分模式「西瓜皮绿 / 余烬橙」下缘；助手气泡收左上角 |
| A4 | 状态有戏 | 生成中一道溪水光斑沿焦点格输入卡底缘滑过 + 停止钮呼吸环；权限待批顶栏橙脉搏；提问面板外圈光环；时间线节点按 running / error / aborted 三态着色 |

### 无框阅读流（editorial）兜底

`data-ui-chat-style="editorial"` 下助手正文没有气泡底色、直接浮在插画上，而插画亮度不由主题控制。
主题按模式给左中阅读带补一层轻纱（`html[data-ui-chat-style="editorial"][data-theme-effective="dark|light"]`
覆写 `--pi-layer-reading-veil`，暗 80%→12% / 亮 74%→6%，右侧插画主体保持原样），
并保留暗色正文的文字光晕——否则白字压在帐篷、营火这类亮块上会读不动。

### 动效纪律

全部动画包在 `@media (prefers-reduced-motion: no-preference)` 内，并额外认应用自己的开关
`:not([data-ui-motion="off"])`——应用的「界面动效」开关只对一份**类名白名单**停动画，
主题新增的层与控件动画不在名单里，必须自己认。用户关掉动效时，纯动效装饰（溪水光斑）直接
`display: none`，静态信号由输入卡的暖光与边框承担。

### 两条踩坑记录

1. **气泡选择器要带 `[data-theme-wallpaper="true"]`**：应用壁纸态的气泡规则是
   `[data-theme-wallpaper="true"] .message-user .message-body`（(0,3,0)）且用了 `background` 简写，
   只写 `[data-role="user"] [data-part="bubble"]`（(0,2,0)）时 `background-image` 会被清掉。
2. **`data-ui-generating` / `data-ui-permission-pending` 挂在 `<html>` 自己身上**，
   不能写成后代（`html[...] [data-ui-generating] …` 永不匹配）。

环境动效的经验值：整屏层层上的 alpha 摆动低于 5 个百分点（ΔRGB 均值 < 3）肉眼等于不存在；
「看得见但仍是氛围」的目标是 ΔRGB 均值 6–10 / 峰值 40–70。

## 壁纸

2498×1418 / 2494×1419，无损 WebP（2.97 / 3.47 MB，主题合计 6.4 MB）。
应用用 `background-size: cover` 铺满窗口，在 1920×1040 视口下做的是**缩图**而不是拉图；
视口宽 ≤ 2498 px 都不会再放大，边缘不会因浏览器双线性拉伸发糊。

> 诚实说明：面板下的毛玻璃虚化是应用的壁纸态设计，不属于「壁纸变糊」——它只影响面板覆盖的区域。

## 核验

```
python resources/skills/pidesktop-theme-creator/scripts/check_theme.py theme.css
[通过] theme.css: 每种模式 84 个变量，对比度与可移植性检查全部通过
```

另用 `scripts/preview_theme.py theme.css --modes dark,light` 渲染真实应用样式的截图，逐项核对
边界、浮层、文字可读性与光源对齐（营火暖光是否压在壁纸那堆火上、池面光带是否在池水区）。
