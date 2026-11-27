# MCP 工具暴露可配置：direct / codemode

## 背景

PiDesktop 目前把**所有启用的 MCP server 一律以 `direct` 注册**：

```ts
// src/main/mcp-bridge.ts:94
const exposure = deps.disabledServers().has(server.name) ? "hidden" : "direct";
```

后果：MCP 工具的全部 JSON Schema 进入每请求前缀。实测（`estimateToolTokens` 同口径：`JSON.stringify({name,description,parameters}).length/4 + 4`）：

| 服务器 | 工具数 | schema tokens |
|---|---|---|
| exa（启用） | 3 | **≈1270**（`web_search_exa` 352 / `web_fetch_exa` 177 / `agent_run` 741） |
| dbx（启用） | 未测出 | 本地 stdio，headless 探测被拒（`Connection closed`），需在应用内看 |
| deveco / blender | — | 配置里 `disabled: true`，当前零成本 |

对照：computer_* 5 个 ≈580、design_* 8 个 ≈1.5K、team_* 9 个 ≈1.1K、gallery 1 个 ≈200。**单台常用 MCP 就是最贵的前缀项之一。**

Pi 1.4.0 上游支持按服务器设置 exposure（`docs/mcp.md`）：

| Exposure | 是否声明给模型 | 是否列进 codemode 描述 | 需要激活吗 |
|---|---|---|---|
| `direct` | 是，全量 schema | — | 否 |
| `codemode` | **否** | **否**（1.3.0 起 MCP 不再列） | **不需要**，脚本里 `searchTools()` / `ALL_TOOLS` 直接可达 |
| `deferred` | 否，直到 `tool_search` 加载 | 否 | 需要（会改 `tools` 数组） |
| `hidden` | 否 | 否 | 否 |

关键点：**`codemode` 路线不需要任何「激活」动作**，因此永远不会改动 `tools` 数组、不会破坏前缀缓存。这正是 2026-10-03 撤回 `tool_search` 时担心的代价（`f317ddd`）所规避的东西——我们不用 tool_search 也能拿到 MCP 的渐进披露。

## 目标

给 MCP server 增加一个可配置项：**直连（direct）/ 脚本（codemode）**，默认直连，保持存量行为一个字节不变。

## 非目标

- **不做 `deferred` + `tool_search`**。本机 12 个 provider 的 `compat` 全为 null（纯 OpenAI 兼容 `/v1`），拿不到 Anthropic `tool_addition` / OpenAI Responses `additional_tools` 的保缓存路径，加载即 bust。
- **不做完整的 codemode 嵌套调用时间线渲染**（v1 只做一行摘要，理由见风险 1）。

## 设计决策

1. **字段名 `exposure`，取值 `"direct" | "codemode"`，缺省 undefined = direct。**
   与上游 `McpServerConfig.exposure` 同名，将来透传零翻译；缺省时不写盘，存量 `.mcp.json` 不受影响。
2. **非标准字段策略与现有一致**：像 `disabled` / `timeout` / `oauth` 一样是 app-owned extension，标准 MCP 客户端忽略未知字段，保持 `.mcp.json` 互操作。
3. **`disabled` 优先级最高**：禁用永远压过 codemode，结果仍是 `hidden`（不连接）。
4. **UI 只暴露两个选项**，不给 deferred；代码里为将来留注释。

## 实施步骤

### 1. `src/main/mcp-config.ts`
- `McpServerConfigEntry` 增加 `exposure?: "direct" | "codemode"`，注释说明是 app-owned extension、默认 direct、写入位置。
- `isEntry()` 是宽松校验（只判对象），无需改。

### 2. `src/shared/protocol.ts`
- `McpServerConfigDraft`（约 1693 行）增加 `exposure?: "direct" | "codemode"`。
- `McpServerSummary`（约 1639 行）增加 `exposure?: "direct" | "codemode"`，供表单单据回填与列表徽标。

### 3. `src/main/runtime-mcp.ts`
- `mcpConfigEntry()`：仅当 `server.exposure === "codemode"` 时写入 `exposure`，`direct` 不落盘（保持文件干净）。
- `piMcpConfigFor(server, exposure)`：参数类型由 `"direct" | "hidden"` 扩为 `"direct" | "codemode" | "hidden"`；`PiMcpRegistration` 联合类型同步。
- `McpServerSummary` 投影（约 332-360 行）：透出 `exposure`。

### 4. `src/main/mcp-bridge.ts`
```ts
const exposure = deps.disabledServers().has(server.name)
  ? "hidden"
  : server.entry.exposure === "codemode" ? "codemode" : "direct";
```
（`registerOne` 内，94 行）

### 5. `src/renderer/src/ResourceSettings.tsx`
- 新增 `const [mcpExposure, setMcpExposure] = useState<"direct" | "codemode">("direct")`。
- `resetMcpForm()` 重置为 `"direct"`。
- `editMcpServer()` 回填 `server.exposure ?? "direct"`。
- `addMcpServer()` 组装 draft 时带上 `exposure`（codemode 才写，direct 省略）。
- 表单在「连接方式」下方加一个 `<select>`：
  - `直连（原生工具调用，工具定义计入每次请求）`
  - `脚本（codemode，不占前缀，模型写脚本调用）`
- 帮助文案（`resource-form-help`）补一句代价说明：codemode 后模型不再直接看到工具，需在脚本内 `searchTools()` 发现；调用会合并进一张 codemode 卡片。

### 6. 列表徽标
- MCP server 列表项在现有状态徽标旁增加 `脚本` 徽标（`exposure === "codemode"` 时），`title` 提示「工具经 codemode 脚本调用，不占请求前缀」。

### 7. 测试
- `src/main/mcp-config.test.ts`：round-trip 保留 `exposure: "codemode"`；`direct` 不写入文件。
- `src/main/runtime-mcp.test.ts`：`piMcpConfigFor(server, "codemode").exposure === "codemode"`；缺省仍为 `direct`。
- 新增/扩展 bridge 断言：`disabled` 胜过 `codemode`（结果为 `hidden`）。
- `src/main/mcp-pi-integration.test.ts`：codemode 暴露的 server 其 `mcp__*` 工具**不出现在**活动集（`getActiveToolNames()` 无该前缀），且 `toolNamesFor` 不会把它加回来。

### 8. 观测性最小补偿（先确认结构再动手）
- 先读 `node_modules/@earendil-works/pi-coding-agent/dist/core/nested-tool-calls.d.ts` 确认 `nestedCalls` 在结果消息里的形状。
- 若结构稳定：在工具卡片结果区底部渲染一行「脚本内调用：`mcp__dbx__query` ×1、`mcp__dbx__list` ×1」。
- 若结构不稳：v1 跳过，只做 5/6，渲染留 v2 —— 但必须在 PR 说明里写清楚「codemode 后 MCP 调用不可见」。

## 验证

1. `npm run build`（`tsc --noEmit` ×2 + `electron-vite build`）全绿。
2. `npm test` 全绿（当前基线 2359 项 / 198 文件）。
3. 手动（dbx，低频服务器最合适）：
   - 设 `exposure: codemode` → 新建会话 → 上下文面板「工具」段 tokens 应下降该 server 的占比；请求里不再出现 `mcp__dbx__*`。
   - 让模型执行一次查询 → 确认脚本内调用成功、权限门行为符合预期。
   - 改回 `direct`（`mcp.server.save` 立即生效，无需重建会话）→ 工具重新声明。
4. 反向验证：exa 保持 `direct`，确认行为零变化。

## 风险与假设

1. **可见性塌陷**（最大风险）。`grep nestedCalls src/` 全仓只有 `pi-runtime.ts:3864` 一行注释，renderer **完全没有 codemode 分支**。codemode 化后 MCP 调用会变成一张卡片里的黑盒。第 8 步是缓解，不是根治——所以 **v1 只建议对低频服务器开启**。
2. **权限门**。嵌套 `tool_call` 是否仍触发 app 的审批钩子需实测。若不触发，**写操作类 MCP（dbx 这类可改数据的）不能设 codemode**，只给只读服务器用。
3. **模型发现成本**。codemode 服务器只在系统提示词的 `mcp_servers` 段出现一行摘要，模型必须会用 `searchTools()`。弱模型（如当前 `deepseek-v4.1-flash`）可能反复搜索，收益被吃掉。
4. **收益不对称**。省的是每请求前缀；若该 server 每轮都要用，脚本化后每轮多一次脚本往返，可能净亏。**exa 必须保持 direct。**
5. **工作区有未提交改动**（`App.tsx` / `ConversationPane.tsx` / `styles.css` / `ContextMenu.tsx` 等）。本改动只在第 8 步可能触碰 `ConversationPane.tsx`，实施时先确认这些改动的归属，避免混入。
6. **假设上游行为稳定**：`codemode` 暴露的 MCP 工具确实不进 `mcp_servers` 之外的任何声明。依据是 1.3.0 changelog（#10212）与 `docs/mcp.md` 表格；实施第 7 步的集成测试会把它钉死。

## 附：顺手记录的一个问题（不在本计划范围）

`~/.pi/agent/mcp-cache.json` 内容陈旧：只缓存了 exa 的 2 个工具（≈470 tokens），实际服务器有 3 个（≈1270）。缓存按 `configHash` 应当失效但没失效，会干扰任何基于缓存的成本估算。建议单开一条排查。
