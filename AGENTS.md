# Project Conventions

> 机器可校验规则（进程导入边界、设置四处镜像与全字段迁移、主题契约同步、单 Composer、`webSecurity`、`noExtensions`、`cacheWarming`、MCP 销毁顺序、SSH `setNoDelay`、Pi 依赖锁步、内置 Skill 三处同步）已由 `npm test` 中的契约与架构测试强制执行。本文件只保留自动化检查无法捕捉的判断性约束。

## 面向模型的接口与缓存纪律

- **前缀缓存硬约束**：动态运行期状态绝不进系统提示词、绝不每轮重写前缀；每回合尾部注入只允许逐字节稳定的短文本。工具教学一律落工具回执或对话尾部，不塞进工具 `description`。
- **新能力默认关闭**：新增内置或自定义工具能力必须默认 OFF（未启用时零工具注册、零前缀开销），不得在升级后静默改变既有 agent 的工具集。
- **工具注入四档择一**：常驻（browser / gallery / automation）· 按模型能力（vision）· 会话开关 + 总闸（computer / team / jev）· 只注册未激活。
- **上下文防洪与代码围栏**：工具大结果超限时截断或落盘（回执只给路径与摘要），禁止把大段输出塞进上下文；所有模型输出/转换出的 Markdown 代码围栏必须带语言标注（未知时用 `text`，不做自动语言猜测）。

## Div 气泡与渲染端判断

- **Div 气泡契约**：开启 Div 模式时，气泡即整条最终回复（正文/清单/表格/代码全在 `<assistant_html>` 内，气泡外不写 Markdown；内部代码用 `<pre><code class="language-x">`，禁止 ``` 围栏）。IM 会话必须强制关 Div，且出站转 Markdown 时普通非气泡文本须逐字节不变。
- **主题契约权威源**：新增公开 `data-pane` / `data-control` 等钩子必须登记在 `src/shared/theme-contract.ts` 并同步 `check_theme.py` 与随包技能（`theme-contract-sync.test.ts` 门禁）；覆盖设置页（`agent/general/model/im-channel-settings`）表单控件样式需带页面前缀 `(0,2,x)` 特异性以防被 `.settings-dialog` 压回。
- **原生视图与流式性能**：内置浏览器是原生 `WebContentsView`，任何全屏 DOM 弹层须注册 `useOverlayLayer`；流式渲染保持「冻结 chunk + 活动尾」与稳定 `useCallback`；时间线/Markdown 窗口化观察者创建后必须重放已注册元素，块挂载后不卸载。

## 工程与提交纪律

- 交付前 `npm test`（unit 层）与 `npm run build` 必须全绿；涉及 git / pty / MCP stdio / 子进程 / SSH 时加跑 `npm run test:integration`（CI 跑 `test:all`）。迭代中用 `npm run test:changed` 或 `npx vitest related <文件> --run`。打包发布仅走 GitHub Actions，不发本地包。
- 聚焦改动：不顺手重构无关代码，不混入工作区无关未提交改动，不引入外部 ChatAnyTime 插件运行时或第三方 Pi 扩展 shim。代码修复并验证通过后默认提交本次改动。
- 跨平台：Windows CI 检出 CRLF，跨行源码断言须归一化 `\r\n`。

## 测试纪律

- **分层**：拉起真实外部进程（git、pty、stdio MCP、真实命令、网络）的测试命名 `*.e2e.test.ts`，自动归入 integration；不扩充 `vitest.config.ts` 遗留清单。
- **耗时**：unit 用例 > 1s 标黄即超标，优化或改 e2e；禁止固定 sleep，用 `waitFor`/fake timers；独立重型用例用 `describe.concurrent`。
- **不为每个修复新建文件**：回归用例加进已有测试文件；读源码文本的接线断言合并进 `architecture-invariants.test.ts` 表驱动用例，行为测试已覆盖的删除。
