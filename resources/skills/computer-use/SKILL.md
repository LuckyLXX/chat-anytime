---
name: 电脑控制
description: 当用户想让你操作桌面上的其他应用窗口（发现/启动程序、后台读取界面控件、点击按钮、填写表单、发送快捷键、滚动/拖拽、等待弹窗出现）时使用。基于零 Python 依赖的 Windows 原生 .NET 4.8 桌面引擎（UIA CacheRequest 极速控件树 + showDiff 增量订阅 + WGC GPU 后台截图 + 系统离线中英文 OCR + 四级打扰分级 + Raw Input 人类优先让路）。当前任务只涉及内置浏览器标签页时优先用 browser_* 工具，不要用本 skill。
---

# 电脑控制（Native Windows CUA v2）

> 本引擎由原生单体程序 `desktop-helper.exe` 驱动，**无需安装 Python 或任何第三方依赖**，常驻低延迟运行。
> 能用 API / CLI / 文件编辑 / `browser_*` 完成的任务，**优先走无界面路由**；仅在目标应用无 CLI/API 时使用桌面控制。

---

## 1. 五个内置 `computer_*` 工具

| 工具 | 职责 | 是否需权限确认 |
|---|---|---|
| `computer_apps` | 枚举运行中应用与窗口（`list`）、搜索本机已安装应用（`find`）、按需启动应用（`launch`） | `list`/`find` 只读免门；`launch` 过门 |
| `computer_observe` | 后台读取窗口 UIA 树（支持 `showDiff: true` 增量变更）、系统离线 OCR（`ocr: "auto"\|"always"`）、WGC 后台截图（`screenshot: true`）与 Set-of-Mark `@cN` 编号标注（`annotate: true`） | 只读免门 |
| `computer_act` | 在窗口内执行单步或 **`steps[]` 批量动作**；默认 **Level 4 后台执行**（UIA Pattern / 窗口消息，不抢焦点不动鼠标），仅在必须时显式传 `systemInput: true`；支持 `observeAfter: "diff"\|"tree"\|"screenshot"` 一步拿回执 | 过 `desktop` 权限门 |
| `computer_window` | 窗口控制：后台还原（`show`, L3）、切前台（`activate`, L2）、最小化/最大化/移动/缩放/关闭，以及释放按住的键鼠（`release_inputs`） | `release_inputs` 免门；其余过门 |
| `computer_wait` | 在原生引擎内轮询等待窗口或 UIA/OCR 控件出现/消失（`timeoutMs` 上限 30s），免多轮空等 | 只读免门 |

---

## 2. 核心原则：四级打扰分级（最小打扰优先）

假设用户正坐在电脑前处理其他工作，始终从最低打扰级别开始：

1. **Level 4（零打扰，默认首选）**：
   - `computer_observe` 后台读 UIA 树 / WGC 截屏，完全不切焦点；
   - `computer_act` 优先使用 UIA Pattern 动作：`invoke`（触发按钮/链接）、`set_value`（直接写输入框）、`toggle`（切换复选框）、`select`（选中列表/选项卡）、`expand`/`collapse`、`scroll_item`、`select_text`、`pattern`；
   - 未传 `systemInput: true` 的 `click` / `hover` / `drag` / 单键 `press` 走后台 `PostMessage`（Win32/Chromium/Electron 可用；不抢焦点、不移物理鼠标）。
2. **Level 3（低打扰）**：目标窗口被最小化时，用 `computer_window(action="show")` 后台恢复而不抢焦点。
3. **Level 2（中打扰）**：仅当后台方式明确不生效且必须前台焦点时，才用 `computer_window(action="activate")` 切前台（引擎内置 **Input Gap**：若用户正在打字会自动礼让，超时返回 `USER_ACTIVE`）。
4. **Level 1（最高打扰，兜底）**：仅当目标属于 UWP/WPF/WinUI 后台消息无效、或需物理键鼠/滚轮/全局快捷键时，才在 `computer_act` 传 `systemInput: true`。输入默认走 `SendInput(KEYEVENTF_UNICODE)`（0 剪贴板污染、终端可用）；多行/长文自动走剪贴板粘贴并恢复原文本。

---

## 3. 低延迟高准确率工作流

1. **先文字树，后截图**：先调用 `computer_observe { window }` 拿紧凑 UIA 树（不带 `screenshot`，极快且极省 Token）。
2. **用 `steps[]` 批处理 + `observeAfter: "diff"` 压轮次**：
   - 填表/勾选项/点按钮合并成**一次** `computer_act`：
     ```json
     {
       "window": 123456,
       "steps": [
         { "action": "set_value", "ref": "@c2", "text": "搜索关键词" },
         { "action": "toggle", "ref": "@c4" },
         { "action": "invoke", "ref": "@c5" }
       ],
       "observeAfter": "diff"
     }
     ```
   - 连续操作同一窗口时，用 `showDiff: true` / `observeAfter: "diff"` 只看变更控件，省 70%+ Token。
3. **无 UIA 树 / 自绘界面自动降级链**：
   - UIA 节点 `< 3` 时，`computer_observe` 自动触发 **Windows 原生离线中英文 OCR** 分配 `@cN`；
   - 需要视觉确认布局或无文字图标时，调 `computer_observe { window, screenshot: true, annotate: true }` 看图选 `@cN` 或用 **`0..999` 窗口千分比归一化坐标**（默认 `normalized: true`）；
   - 密集小按钮可用 `region: [x, y, w, h]` 局部高清放大（坐标仍按当前图 `0..999`）。
4. **等待弹窗/加载用 `computer_wait`**：启动应用或点击加载后，直接 `computer_wait { window, query: "完成", timeoutMs: 8000 }`，不要反复空轮询。

---

## 4. 错误码处理与安全护栏

- **`USER_ACTIVE`**：用户正在敲键盘或动鼠标，引擎已礼让并取消本次干扰动作。先做后台任务，或等用户停手后再试，**绝不强抢焦点**。
- **`WINDOW_CHANGED` / `STALE_SNAPSHOT`**：窗口缩放/DPI 变化或旧 `@cN` 失效——先重新 `computer_observe` 再操作，禁止盲目重放。
- **`WINDOW_OBSCURED` / `FOREGROUND_REQUIRED`**：目标点被遮挡或需要前台——先看能否改用 L4 UIA Pattern；确实需要前台再走 L2/L1。
- **用户外部活动提醒**：若回执提示「检测到用户在你上次观察后手动操作了窗口」，必须尊重用户的修改并重新 `computer_observe`，不要把用户的改动覆盖回去。
- **隐私与高危动作**：密码框内容已由引擎自动脱敏为 `(password redacted)`，禁止尝试读取或绕过；涉及发消息给他人、删除文件、下单付款、修改安全设置等不可逆操作，动手前先向用户确认，且完成后必须核验实际结果。
