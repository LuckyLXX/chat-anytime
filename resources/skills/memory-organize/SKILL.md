---
name: 记忆整理
description: 整理、瘦身、去重、归档 CA v5 SQLite 原子长期记忆（memory_* 工具）：先备份 memory.db → 盘点活跃条目、重复候选、失效代码锚点与 0 命中陈旧项 → 按「删掉后未来会话会不会做错事」判据执行归档/删除/合并取代 → 出整理报告。当用户说「整理记忆」「清理长期记忆」「归档旧记忆」「检查过期记忆」时使用；定时整理任务也按本文件执行。
---

# 记忆整理（v5 SQLite 原子记忆）

> 本文件随应用分发（`resources/skills/memory-organize/SKILL.md`），是记忆整理口径的唯一事实源。

## 0. 一句话判据

**代码与 git 是最终事实源。** 一条记忆删掉后，未来会话会不会因此做错事？**会 → 留（压成原子条目 ≤800 字）；不会 → 归档或删除。**

只保留五类高价值原子事实：
1. `preference` — 用户明确表达的风格、交互或协作偏好；
2. `decision` — 关键架构/产品决策（**必须写清被否决方案 `rejected` 及原因**）；
3. `pitfall` — 跨会话仍生效的硬坑与后果（附代码锚点 `anchors`）；
4. `fact` — 读代码推不出的实测数值、阈值、耗时或外部平台硬约束；
5. `workflow` — 发布、打包、冒烟、探针等不可试错的操作步骤。

**一律清理**：代码结构复述、文件清单、改动流水、已修/已下线的旧状态、与 `AGENTS.md` 重复的硬约束、无来源依据的猜测。

## 1. 调用即授权

用户调用本 skill（或配置的定时整理任务读本 skill 执行）= 授权本轮直接归档、合并取代与永久删除（除非用户明说「只出报告不要改」）。不触碰其他助手的记忆、源码、`AGENTS.md` 或 git。

## 2. 物理库位置

- **项目库**：`<工作区>/.pidesktop/memory.db`（当前工作区共享）
- **助手库**：`<agentDir>/pidesktop-memory/memory.db`（按 `agent_id` 分区，只整理当前助手）

只通过 `memory_search` / `memory_get` / `memory_save` / `memory_forget` 四个工具操作，不绕过工具直接改数据库。

## 3. 整理流程

### 3.1 备份（第一步，失败则只出报告不写库）

备份 `<工作区>/.pidesktop/memory.db*` 与 `~/.pi/agent/pidesktop-memory/memory.db*` 到 `~/.pidesktop-memory-backup/<时间戳>/` 并核对非空（保留最近 5 份）。

### 3.2 盘点

调用 `memory_search({ limit: 20 })`（可按 `scope: "project"` 与 `scope: "agent"` 分别拉取）盘点：
- 活跃条数、常驻置顶数（单库上限 10 条）
- 关联 `anchors` 文件是否已删除或重构
- 语义重叠的重复条目
- 长期 `useCount = 0` 的可疑噪音

### 3.3 精准处置

| 情况 | 动作 |
|---|---|
| 过时/已修/重复/代码复述 | `memory_forget({ id, reason })`（默认软归档；确认为纯垃圾可传 `permanent: true`；批量清理可用 `memory_forget({ ids: [...], reason })`，单次最多 30 条） |
| 两条事实重叠 | 保留/新建更精炼的一条，用 `memory_save({ ..., supersedes: oldId })` 建立取代链 |
| 锚点文件改名或结论微调 | `memory_save({ id, anchors: [...], body: "..." })` 局部更新，**不得丢弃实测数字与用户原话** |
| 置顶过多（≥8 条） | 取消低频条目的 `pinned: false`，只把每会话必用红线留作常驻 |

### 3.4 报告

用简洁清单汇报：整理前后活跃条数/置顶数、删改/取代条目明细与依据、备份路径。
