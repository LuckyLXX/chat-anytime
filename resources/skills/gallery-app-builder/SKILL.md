---
name: 作品开发
description: 当用户要开发一个网页 / 小工具 / 项目专属微应用 / 可停靠面板（panel）/ 监控仪表盘 / 桌宠（pet）/ 贴边抽屉（drawer），或点击「继续开发」/「现场生成微应用」准备写代码时使用：三种形态选型与跨域边界、右侧停靠窄宽与浮窗宽屏双布局响应式适配、./__pidesktop_sdk.js（workspace.onChange / composer.insert 上下文胶囊 / ai / memory / onPush）、固定 origin 存储与便携本地桥接服务。写完验证后转交 skill gallery-publish 发布。
---

# 作品开发：形态选型、微应用架构与 SDK

> 本目录随应用分发（安装目录 `resources/skills/gallery-app-builder/`），是**内置资产**：所有工作区可见，随应用升级。本技能管**写代码前的架构设计与实现**；写完验证通过后，再读内置 skill **`gallery-publish`** 完成登记或回发布。

## 一、三种形态怎么选（file / server / panel）

| kind | 运行在哪 | 适合 | 生命周期 |
| --- | --- | --- | --- |
| `file` | 主界面内置浏览器 | 单文件网页（原型、导出物），可离线、可拷给别人 | 随主界面 |
| `server` | 进程在**后台**，页面在内置浏览器 | 完整项目（dev server / 本地服务），或纯后台服务进程（反代 / API） | 后台进程，随应用退出而停 |
| `panel` | **可停靠项目微应用**（`mode: "window"` 缺省停靠右侧预览栏，可一键弹出独立窗口）；`pet` / `drawer` 维持悬浮 | 常驻小工具、监控面板、项目工作台（Git 管理器、DB Studio、接口联调台）、桌宠、贴边抽屉 | 可按工作区钉选；停靠 ⇄ 独立窗口互转不重启本地服务；平台为它起的本地服务随关闭而停 |

**形态选择规则（按序判断）：**
1. 作品要直连无 CORS 的外部 API，或需要工作区联动 / 上下文胶囊回传 / 零 Key AI 底座 → **首选 panel**（零代理直连）。
2. 服务端自带 CORS 头（开放 API）→ 任意形态皆可。
3. 必须是 `file`（单文件离线分发）且要调无 CORS 接口 → 才写本地代理：只监听 `127.0.0.1`、统一补 `Access-Control-Allow-Origin: *`、图片链接一并透传。

## 二、跨域硬边界（写代码前先对齐）

平台只在**面板环境（panel：包括右侧停靠 `WebContentsView` 与独立浮窗）**里放宽跨域：主进程替响应补齐 `Access-Control-Allow-*`（反映来源），预检 `OPTIONS` 被服务端拒掉（405 等）也会改写成 200。

- **panel**：可以直接 `fetch` 任何 http(s) API，**包括一个 CORS 头都不发的服务**。**不要为面板作品写本地代理。**
- **内置浏览器**（`file` / `server` 的运行地，也是 `browser_*` 工具的验证地）：「正常浏览器」语义，服务端不发 CORS 头就 `Failed to fetch`。这是刻意的安全设计，不是 bug。
- panel 也救不了两种情况：服务端对预检直接重置连接（拿不到任何响应头）；面板页里由 service worker 发起的请求。
- **验证口径**：在内置浏览器里实测外部接口被 CORS 拦，**不等于**作品运行时被拦——先确认作品形态，再决定是「改发 panel」还是「确实需要代理」。要验 panel 的跨域与持久化，必须真正以 panel 模式跑起来看结果。
- **安全边界**：面板页的代码等同**受信任的本地代码**（放宽跨域 + 可读会话状态），入口只能是你自己或用户审查过的本地文件，不要把远程页面或来路不明的脚本作为面板入口。

## 三、可停靠项目微应用设计规范

`kind: "panel"` 且 `mode: "window"` 默认停靠在主窗口右侧预览栏，同时支持用户「弹出独立窗口」。写 UI 时必须同时照顾两种宽度：

1. **双宽响应式布局（重要）**：
   - **窄栏（停靠态 `380px–680px`）**：使用 `@media (max-width: 680px)` 自动收起次要侧栏或改为单列上下堆叠，顶栏工具条允许 `flex-wrap: wrap`，避免横向溢出与挤成一团。
   - **宽屏（独立窗口 `900px+` 或全屏预览）**：展开多栏布局（如左列表 + 中数据 + 右详情）。
   - 参考骨架：`references/panel-microapp-template.html`。
2. **主题与明暗适应**：优先尊重 `@media (prefers-color-scheme: light)` 或提供内置明暗切换（存 `localStorage`），避免刺眼死白或低对比度文字。
3. **固定 origin 持久化（直接用 `localStorage` / `IndexedDB`）**：
   - 面板在停靠态与独立窗口态均运行在同一个顶级固定 origin `pidesktop-file://w-<作品id>`（无端口），因此 `localStorage` / `IndexedDB` 跨启动保留、按作品隔离、停靠 ⇄ 浮窗 100% 共享。
   - **不要**自建隐藏 iframe 保险库或自己起本地存盘服务（那是旧随机端口时代的绕法）。
   - 注意：在内置浏览器里直接预览同一 HTML 看到的是另一份临时开发存储，不要误判为「面板数据丢了」。
4. **工作区联动与「跟随 / 锁定」开关**：
   - 面向项目代码的微应用（Git、数据库、接口调试、日志分析）应当订阅 `pidesktop.workspace.onChange`，切工作区时自动切换目标项目，同时建议提供一个**「跟随工作区 / 锁定当前库」**切换开关并写入 `localStorage`。
5. **上下文回传优先用胶囊**：
   - 当用户点「送进对话排查」时，优先调用 `pidesktop.composer.insert({ title, badge, summary, text })`——主界面会把它挂成输入框上方紧凑可展开的**上下文胶囊**，而不是把大段 JSON/diff 糊满输入框。

## 四、零依赖平台 SDK（`./__pidesktop_sdk.js`）

面板页无需配置 API Key，直接用 ES Module 引入平台虚拟脚本即可：

```html
<script type="module">
  import { pidesktop } from "./__pidesktop_sdk.js";

  // 1. 工作区联动（首帧及每次切换工作区时触发，按 path 去重）
  const currentWs = await pidesktop.workspace.current();
  const stopWs = pidesktop.workspace.onChange(({ path, name, activeSessionId }) => {
    if (followWorkspace && path) loadProject(path, name);
  });

  // 2. 向主会话输入框挂载结构化上下文胶囊（需声明 capabilities: ["session.send"]）
  await pidesktop.composer.insert({
    badge: "GIT",
    title: "bbecf61 重设计分屏顶栏",
    summary: "3 个文件变动，点击展开查看完整 diff 摘要",
    text: "请帮我排查该提交的边界问题：\n..."
  });
  // 旧式直接发送或指定新话题仍兼容：
  // await pidesktop.session.send({ text: "...", mode: "insert", newSession: false });

  // 3. 实时会话状态与反向推送事件流（无需声明额外能力）
  const stopState = pidesktop.onState((state) => {
    console.log("待审批：", state.pendingPermissions, "运行中：", state.live.length);
  });
  const latestPush = await pidesktop.getPushedState();
  const stopPush = pidesktop.onPush((record) => {
    console.log("收到 AI 推送：", record.channel, record.summary, record.data);
  });

  // 4. 零 Key 流式 AI 推理与原生 Tool Calling（需声明 capabilities: ["ai.complete"]）
  const catalog = await pidesktop.ai.models();
  const aiRes = await pidesktop.ai.stream({
    model: catalog.defaultModel,
    thinkingLevel: "medium",
    systemPrompt: "你是精炼的工程分析助手",
    prompt: "总结以下变更风险...",
    onDelta: (chunk) => { out.textContent += chunk; }
  });
  // 多轮原生工具调用闭环：pidesktop.ai.runTools({ prompt, tools, handlers, onToolCall, onDelta })

  // 5. 长期记忆读写（需声明 capabilities: ["memory.read"] / ["memory.write"]）
  const { data } = await pidesktop.memory.search({ query: "架构", limit: 8 });
  await pidesktop.memory.save({ kind: "decision", title: "示例结论", body: "细节...", evidence: "面板记录" });
</script>
```

能力护栏（默认全关，最小授权）：
- `ai.complete`：Key 始终留在平台进程内绝不暴露；内置并发上限（2 路）与频控（20 次/分钟）。
- `session.send`：同时解锁 `pidesktop.composer.insert` 与 `pidesktop.session.send`。
- `memory.read` / `memory.write`：复用双库 SQLite FTS5 与三道防污染门禁（`kind` + 必填 `evidence` + 正文 ≤800 字 + 自动查重）。

## 五、本地桥接服务规范（需要读 Git / DB / 文件系统时）

面板页没有 preload 也不能直接起外部命令；需要本地数据源时，搭配一个轻量本地桥接脚本：
- 只监听 `127.0.0.1`（如 `http://127.0.0.1:8795`），提供健康检查接口（如 `GET /api/health` → `200 OK`）作为探活 `url`；
- **前台、非交互、长期运行**：不要等待回车、不要加 `&`、禁止用 `start` / `pythonw` / `cmd /c start` 这类把子进程甩出去的启动器；
- **禁止硬编码本机绝对路径**：平台已在入口所在目录启动命令，直接使用相对路径或 `${APP_DIR}` / `${CWD}`（环境变量 `PIDESKTOP_APP_DIR` / `PIDESKTOP_SERVICE_CWD`），确保打包 `.catapp` 分发给他人也能直接运行；
- 依赖声明放在 `package.json`（`dependencies`）或 `requirements.txt` / `pyproject.toml`，导入时平台可按用户授权自动安装（Python 默认创建独立 `.venv`）。

## 六、桌宠（`pet`）与贴边抽屉（`drawer`）要点

这两种形态保持悬浮独立窗口（不停靠右侧栏）：
- **`pet`（桌宠）**：`transparent: true` 无边框，`body` 背景透明自绘；拖动区用 `-webkit-app-region: drag`（该区域收不到鼠标事件，点击/右键放 `no-drag` 元素）；自带关闭钮 POST `{"action":"close"}`；缩放推荐计算目标档位后 POST `{"action":"resize","width":N,"height":N}`（按底部中心锚点 `setBounds`）。
- **`drawer`（贴边抽屉）**：`panel.edge` 为 `left`/`right`/`top`/`bottom`（缺省 `right`）；监听 `resize` 按窗口尺寸渲染窄把手 / 完整面板两态；点把手 POST `{"action":"toggle"}`。
- 编写前先参考同仓库 `examples/panel-pet/` 与 `examples/panel-drawer/`。

## 七、收尾：转交发布

代码与本地服务写完并验证通过后，**不要直接收工**——读取内置 skill **`gallery-publish`**，按其中的入口校验、成对服务声明、最小权限、封面策略与 `appId` 更新协议调用 `gallery_publish` 完成发布或回发布。
