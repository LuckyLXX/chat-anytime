---
name: 电脑控制
description: 当用户想让你操作桌面上的其他应用窗口（打开/切换程序、点击按钮、填写输入框、敲键盘快捷键、滚动页面、读取屏幕内容、对屏幕截图识别）时使用。通过 Windows 原生 Win32 + UIA + OCR 控制本机任意窗口：常驻低延迟 Worker、@cN 控件定位、后台截图/局部放大/编号标注、复合点击输入提交与安全守卫。当前任务只涉及内置浏览器标签页时优先用 browser_* 工具，不要用本 skill。
---

# 电脑控制（computer use）

> 本目录随应用分发（安装目录 `resources/skills/computer-use/`），是**内置资产**；所有工作区和角色可见。
> 如需自定义，把整个 `computer-use/` 复制到全局 `~/.pi/agent/pidesktop-skills/computer-use/` 或项目 `<工作区>/.pidesktop-skills/computer-use/`。
> 仅在怀疑环境缺失或修改脚本后跑回归自检：`python <skill目录>/test/selfcheck.py --all`（**日常任务无需先跑自检**，会弹自建窗口并耗时数秒）。

控制本机任意桌面窗口，追求**低延迟 + 高准确率**。能力分两层，**优先用内置 7 个 `computer_*` 工具（走常驻 Python Worker，<5ms 调度）**，长尾场景再写脚本调 `ljqCtrl.py`：

1. **内置 `computer_*` 工具（推荐，常驻 Worker + 权限门 + 截图直返图片）**：
   - `computer_windows`：枚举可见窗口（hwnd / 类名 / 标题 / 客户区尺寸 / 最小化 / 前台）。
   - `computer_inspect`：**原生/办公应用首选定位**——走 UIA 控件树（节点不足自动降级常驻 RapidOCR），返回带 `@c1/@c2...` 引用的客户区坐标清单。拿到 `@cN` 后可**免估坐标**直传给点击/输入工具。
   - `computer_screenshot`：后台渲染截图（不抢焦点、不受遮挡；默认 JPEG q85、长边 1600，快且远离 1.5MB 二次压缩红线）。支持：
     - `region: [x, y, w, h]`：局部 1:1 高清放大裁剪（密集小按钮/表格用，点击直接传局部图坐标，工具自动加偏移）；
     - `annotate: true`：在截图上叠画 `@cN` 编号框（Set-of-Mark），视觉看编号直接 `ref: "@c3"` 点击，无需肉眼猜像素！
   - `computer_click`：支持 `ref: "@cN"`（UIA 优先免坐标 `Invoke/Select/Toggle`，无模式自动回退精确中心坐标）或截图 `(x, y)`；支持 `left / double / right / middle` + `modifiers`（如 `['ctrl']`）+ `screenshotAfter: true`（一步返回点击后新画面）。
   - `computer_type`：**高频表单一步到位**——支持同时传 `ref` 或 `(x, y)` 先聚焦、`clear: true` 清空、`pressAfter: "enter" | "ctrl+enter" | "tab"` 提交、`screenshotAfter: true` 附回执截图！短单行文本默认走 Win32 `SendInput(KEYEVENTF_UNICODE)`（0 剪贴板污染、快 ~400ms、终端/xterm 也吃）；长文/含换行走剪贴板粘贴并自动恢复。
   - `computer_press`：组合键（`SendInput` + `KEYEVENTF_EXTENDEDKEY`，支持 `up/down/left/right`、`ctrl++`、`win+r` 等）+ 前台守卫 + 可选 `screenshotAfter`。
   - `computer_mouse`：滚轮滚动（`scroll`: `up/down/left/right`）、悬停（`hover`）、拖拽（`drag`），带命中守卫与可选 `screenshotAfter`。
2. **长尾 Python 脚本（`ljqCtrl.py` / `uia.py` / `ui_detect.py`）**：仅在需要自定义循环、批量读取大量控件值、模板找图等内置工具未覆盖的场景再用 `bash`/`powershell` 调用。

---

## 0. 低延迟高准确率黄金工作流（省轮次 + 少估坐标）

**定位优先级（从最准到兜底）**：
1. **`computer_inspect` 拿 `@cN`（最快最准）** → 原生 Win32/WPF/Qt/带无障碍树的桌面应用直接 `computer_click { window, ref: "@c3" }` 或 `computer_type { window, ref: "@c2", text, clear: true, pressAfter: "enter" }`，**零像素误差**；
2. **`computer_screenshot(annotate=true)` 看图选编号** → 不确定哪个按钮叫什么、或 UIA 节点少但有文字图标时，看图上 `c1/c2...` 红/蓝框直接用 `ref` 点；
3. **`computer_screenshot(region=[x,y,w,h])` 局部 1:1 放大再点** → 纯自绘/游戏/极小图标，先全窗看大概区域，再切局部高清图点（工具自动加回 `region` 偏移）；
4. 都不可靠时停下来问用户，绝不盲目重试。

**省轮次（降端到端延迟 40–60%）**：
- **填表/搜索/发消息用复合调用**：把「点输入框 + 清空 + 输入 + 回车 + 看结果」合并成**一次** `computer_type { window, ref/x/y, text, clear: true, pressAfter: "enter", screenshotAfter: true }`，省 3 轮 LLM 往返，也彻底消除 LLM 思考间隙焦点被抢；
- **连续翻页/导航用 `screenshotAfter: true`**：点击标签、点开菜单、滚轮翻屏后必然要看新画面，直接带 `screenshotAfter: true` 一步拿新图，省一整轮 `computer_screenshot`；
- **探索未知界面仍坚持「先看清再点」**，但**同一确定表单的已知步骤不必机械地每小步多截一次图**；
- **不可逆发送/提交动作**（发消息、下单、删文件）必须确认结果出现在目标位置（消息出现在列表、弹窗关闭、或读回比对），操作前如有风险先问用户。

---

## 1. 环境与自检（排查问题时用）

基础依赖：`pip install pywin32 pillow`（**严禁安装/导入 `pyautogui`**）。
推荐增强：
- `pip install uiautomation`（解锁 `computer_inspect` UIA 免坐标定位）
- `pip install rapidocr-onnxruntime`（解锁 `computer_inspect` 自动 OCR 降级与 `annotate` 文字标注）

修改脚本或排查异常时运行自检（自造独立进程 Tk 窗口，跑完自动收拾并恢复用户前台）：

```bash
python <本目录>/test/selfcheck.py --all
# 分档：--printwindow / --bg / --click / --guard / --find / --screenshot / --unicode / --mouse / --worker / --ocr / --uia
```

---

## 2. 长尾脚本 API 速查

把本 SKILL.md 所在目录加入 `sys.path` 即可直接 `import ljqCtrl` / `import uia` / `import ui_detect`（推荐脚本覆盖写进 `<工作区>/.pidesktop/cu-run.py`）：

**坐标语义**：所有坐标均为**屏幕物理像素**；模块启动已启用 Per-Monitor DPI Aware v2（多屏异缩放同样直接物理像素），`ljqCtrl.dpi_scale` 在本进程恒 1.0，**不要拿它除截图坐标**。

| 模块 / API | 说明 |
|---|---|
| `ljqCtrl.ListWindows()` / `FindWindowMatches(name)` | 枚举顶层窗口 / 返回全部候选（**精确同名优先**） |
| `ljqCtrl.Activate(hwnd)` / `ForegroundGuard(hwnd)` | 前台已命中时 **0ms 短路**；切前台 15ms 步进轮询；键盘前必过 `ForegroundGuard` |
| `ljqCtrl.GrabWindowBest(hwnd)` / `GrabWindowBg(hwnd)` | 后台优先截图（`PrintWindow` flags=3：`PW_CLIENTONLY\|PW_RENDERFULLCONTENT`，DWM/Chromium/Electron 可截，最小化自动恢复，全黑回退前台） |
| `ljqCtrl.ClientOrigin(hwnd)` / `ClientSize(hwnd)` | 客户区物理原点与尺寸（**坐标换算唯一基准，禁 `GetWindowRect`**） |
| `ljqCtrl.Click(x, y, hwnd=..., button='left'\|'right'\|'middle', double=False, modifiers=None, fast_check=False)` | 命中守卫（放行同进程弹窗 `SameApp`）+ 局部抓图 + 1/4 缩略图 diff + 焦点/光标早停 + PrintWindow 后台复核 |
| `ljqCtrl.Scroll(x, y, delta, horizontal=False, hwnd=...)` / `Hover` / `Drag` | 滚轮滚动 / 悬停 / 平滑拖拽（均带命中守卫） |
| `ljqCtrl.Press(cmd)` | `SendInput` + `KEYEVENTF_EXTENDEDKEY`；支持 `up/down/left/right`、`ctrl++`、`win+r` 等 |
| `ljqCtrl.SendUnicodeText(text)` / `type_text(text, method='auto')` | 短单行默认 `SendInput(KEYEVENTF_UNICODE)`（0 剪贴板污染、终端可用）；长文/含换行走粘贴 + `SendMessageTimeout` 等消化 |
| `uia.Snapshot(window, interactive_only=True)` | 过滤不可见/纯布局壳节点，返回客户区坐标清单与活控件列表 |
| `uia.ClickEl` / `SetTextEl` / `GetValue` | 免坐标触发（坐标回退自动带 `hwnd` 守卫）；支持 `--name`/`--type`/`--exact` CLI 参数 |
| `ui_detect.detect(img)` | 懒加载 RapidOCR（常驻 Worker 内只初始化一次），可选 OmniParser YOLO 权重 |

---

## 3. 核心避坑清单（真实踩坑沉淀）

1. **只用客户区坐标，不用 `GetWindowRect`**：窗口矩形含标题栏与阴影，换算必偏；内置工具已自动记住缩放比例与 `region` 偏移（按 `hwnd` 索引，切用 `hwnd` 也不丢比例）。
2. **后台截图看 flags（=3）与全黑判定，不看窗口类**：`PrintWindow` 返回 1 不代表成功，全黑帧才是真不支持。
3. **点击回执先看「命中」和「前台」，最后才看「变化」**：「无变化」≠ 点歪（静态控件正常无变化），命中别的进程或前台被抢才要修正重试，禁止盲目连点。
4. **终端/xterm/密码框输入**：优先用默认 `method="auto"` 或显式 `method="unicode"`（`SendInput` Unicode），不要强行 `Ctrl+V`；含换行的多行消息在聊天软件里走默认 `auto`（粘贴），防止 `\n` 被拆成 Enter 误发送。
5. **同进程弹窗/下拉菜单**：下拉选项和对话框常是独立顶层窗口，命中守卫与前台校验已按 `SameApp` 放行同进程窗口；原生下拉框仍优先用 `computer_inspect` / UIA Select。
6. **同名多窗口与会话恢复类应用**：回执提示「匹配到 N 个候选」时改传精确 `hwnd`；记事本/浏览器打开可能带未保存旧内容，写入前先看清标题与内容。
7. **不要操作 PiDesktop/ChatAnyTime 自身窗口**（除非用户明确要求），**高危不可逆动作先确认**。

---

## 4. 来源与许可

`ljqCtrl.py` 与 `ui_detect.py` 源自 [GenericAgent](https://github.com/)（MIT License, Copyright (c) 2025 lsdefine），经 PiDesktop 裁剪与持续重构（常驻 Worker、Per-Monitor DPI v2、SendInput Unicode/扩展键、UIA Snapshot/@cN 体系、局部裁剪与 Set-of-Mark 标注、自检套件）。
