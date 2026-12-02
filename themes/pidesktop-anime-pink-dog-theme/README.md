# 粉樱白犬 Sakura Dog

从旧版「动漫粉狗」模板主题重构而来的二次元沉浸主题：两次元插画壁纸上叠一层樱色琉璃。
（目录名沿用 `pidesktop-anime-pink-dog-theme`，CSS 已统一为 `theme.css`。）

| 模式 | 壁纸 | 画面 | 取色方向 |
| --- | --- | --- | --- |
| 亮色 | `wallpaper-light.webp` | 春日樱坡：奶白与薄荷的晴空、云絮、飘落花瓣，粉发少女与大白犬在右侧 | 奶白樱瓷面板 + 樱红强调 `#c33f5c` + 深梅代码面 |
| 暗色 | `wallpaper-dark.webp` | 星夜屋顶：深靛星海、新月与地平线落日，少女与白犬坐在屋脊 | 午夜靛紫面板 + 落日樱粉 `#f78fb3` + 深空墨紫代码面 |

## 导入

设置 → 外观 →「导入主题目录」，选择本目录（`theme.css` 与两张壁纸同一层）。
「气泡透明度 / 面板透明度 / 壁纸透明度」三个滑块照常可用。

## 设计说明

### 构图与可读性

两张壁纸都是 65/35 构图：左中 65% 是低噪点的天空 / 星海阅读带，主体（少女、白犬、樱花、
屋脊）锚定右侧 35%。

- 左中铺一层**护眼轻纱**（`--pi-layer-reading-veil`，96° 渐变 22–40%），只柔化阅读带，
  右侧主体 100% 澄澈；
- 分面玻璃：侧栏 78–80%、顶栏 72–76%、输入岛 82–88%、对话框 94–95%、预览 90–92%；
- 暗色下正文、思考节点与性能行补一层极轻墨色光晕（`text-shadow`），星点不啃字；
- 亮色肌理也是奶白的，正文改用白晕而不是墨晕。

### 造型量

```
--ui-container-radius: 12px   --ui-control-radius: 9px
--radius-composer: 22px       --radius-code-block: 12px
--radius-bubble-user: 18px 18px 6px 18px
--radius-bubble-ai:  6px 18px 18px 18px
```

### 结构装饰（契约钩子，零裸类名）

- 消息：**默认不夺舍气泡底色**——气泡半透明由应用按 `--bubble-alpha` 合成，主题只叠内嵌高光、
  发丝边与文字光晕，所以用户拖动「气泡透明度」滑块依然有效；用户气泡与助手气泡靠
  「右下小角 / 左上小角 + 头像双环」区分形态；
- 输入岛：琉璃胶囊 + `:focus-within` 焦点环；`send` / `stop` 成对做成 999px 宝石键
  （渐变、hover 上浮、`:active` 下沉、`:disabled` 变暗、`:focus-visible` 焦点环）；
- 侧栏：行圆角对齐 `--ui-control-radius`，选中行 `inset 3px 0 0 var(--accent)`；
- 浮层：右键菜单 / 下拉 / Toast 与主界面同一套磨砂材质（按模式分别声明，避免跳戏）；
- 状态：生成中焦点格输入岛亮边框 + 一道樱色流光沿底缘滑过、停止钮微搏；
  权限待批顶栏底缘琥珀脉搏；提问面板外圈光环；时间线节点 running / error / aborted 三态；
- 空态标题：樱红 → 天青的渐变字。

### 氛围层（纯 CSS，零素材）

| 模式 | 层 | 动效 |
| --- | --- | --- |
| 亮色 | `petals-a/b/c` 三层花瓣（不同周期与尺寸，斜向平铺） + `sunhaze` 左上暖阳 + `reading-veil` | 34s / 52s / 73s 线性斜落 |
| 暗色 | `starlight` 碎星 + `moonhalo` 月光晕 + `reading-veil` | 碎星 7.5s 轻眨、月光 8.6s 呼吸 |
| 暗色覆盖层 | `duskglow` 地平线落日暖光（锚在 11% / 76%） + `vignette` 极轻暗角 | 静态 |

全部包在 `@media (prefers-reduced-motion: no-preference)` 内，并额外认 `:not([data-ui-motion="off"])`；
关闭动效时纯动效装饰（樱色流光）直接隐藏。

## 壁纸

原图是 1536×1024 PNG（单张约 2 MB）。应用 `background-size: cover` 在 1080p / 2K 窗口会放大
1.15–1.4×，双线性插值会明显发糊，因此发货资产换成：

**LANCZOS 升采样到 2000×1333 + 轻 USM（radius 1.1 / 45% / 阈值 2）→ WebP q86**
（266 KB / 175 KB，主题合计约 0.44 MB，比原来的 PNG 小了一个数量级）。

现在浏览器做的是缩图而不是拉图，边缘不再被拉伸。

## 核验

```
python resources/skills/pidesktop-theme-creator/scripts/check_theme.py theme.css
[通过] theme.css: 每种模式 84 个变量，对比度与可移植性检查全部通过
```

（旧版曾报 `--success` / `--warning` / `--danger` 在各自 soft 底色上只有 4.1–4.4:1、壁纸分辨率偏小，
两项都已在本版修掉。）
