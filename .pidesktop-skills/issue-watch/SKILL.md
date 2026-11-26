---
name: GitHub Issue 值守
description: 巡检项目 GitHub Issue，结合 AGENTS.md 与长期记忆按清晰度/风险/工作区冲突三档分诊；对明确 bug 与低风险小中优化直接在当前工作区实施、验证并本地提交，对大改或冲突项只出方案不改代码。适用于夜间定时值守或手动触发的 issue 巡检。
---

# GitHub Issue 值守

> 本文件位于 `<工作区>/.pidesktop-skills/issue-watch/SKILL.md`，是本仓 Issue 巡检与小步迭代的**唯一事实源**。
> 定时任务提示词只写「读本 skill 执行 + 本任务专属参数」，不要把规则复制进定时任务配置，避免两处漂移。

## 0. 目标与工作方式

定期拉取仓库 GitHub Issue，结合项目最新架构约定与长期记忆判断是否值得直接落地优化：

- **能安全闭环的 bug 与小中优化**：直接在当前工作区实施最小改动 → 补回归测试 → 过验证门禁 → 本地精确 `git commit`。
- **架构大改、产品多义或与本地未提交改动撞车**：只出精准方案与待拍板问题，**不动代码**。
- **无新动态**：秒退，不写空日报，不炒旧 issue 冷饭。

## 1. 硬性边界

- **不开 `git worktree`、不切分支、不 `force-push`**；禁止 `git stash` / `git reset --hard` / `git clean` / `git checkout -- .`，绝不碰或混入用户已有未提交改动。
- **默认只做本地 `git commit`**，不自动 `git push`，不擅自在 GitHub Issue 下公开评论或关闭 issue（除非调用方在任务参数中明确覆盖）。
- 不升级依赖、不改 `package.json` 版本号、不改 `.github/workflows`、不改 `.gitignore`、不顺手重构无关代码。
- 单轮最多落地 **2 个** issue（按编号从小到大），超出部分记为顺延。
- 后台无人值守时不向用户提问；临时脚本或中间文件结束前清理干净，不留在仓库。

## 2. 流程

### 2.1 读状态与拉取（无动态立即退出）

1. 读取 `.pidesktop/issue-watch-state.json`（兼容既有结构：`lastRunAt`、`issues`、`seenIssueNumbers`）。文件不存在视为首次运行：只将最近 48 小时内新建或更新的 issue 视为新条目。
2. 执行拉取（以任务参数中的仓库为准，默认当前 `origin`）：

   ```bash
   gh issue list --repo <owner/repo> --state all --limit 50 --json number,title,body,state,createdAt,updatedAt,author,labels,comments,url
   ```

   网络或 `gh` 失败最多重试 **2 次**；仍失败直接报错退出，**不要更新状态文件**（防止未处理条目被误标）。
3. 筛出本轮待处理条目：
   - **新 issue**：编号不在 `issues` 中，状态为 `OPEN`，且不含 `wontfix` / `invalid` / `duplicate` 标签。
   - **新进展**：已有记录但存在新的非仓库主人评论（评论 `id` 不在 `processedCommentIds` 且 `createdAt` 晚于 `lastCommentAt`），或此前为 `deferred` / `needs-info` 且已有新补充或阻塞已解除。
   - **直接跳过**：已 `CLOSED` 且无新评论的、已处理过且无新动态的旧 issue——**不要重新分析，不要在报告或汇报里重复抄写**。
4. **零动态快速退出**：若本轮无任何新 issue 与新进展，仅刷新状态文件的 `lastRunAt`，**不写 `reports/issue-review/` 文件**，直接输出一行：
   `今日无新 issue 动态（检查时间 YYYY-MM-DD HH:mm）` 后结束。

### 2.2 接入项目上下文与三档分诊

有待处理条目时，先补齐项目上下文再读业务代码：

1. 完整通读工作区 `AGENTS.md`（约 27KB，含跨模块硬约束与 `§11` 记忆索引）。
2. 按 `§11` 索引调用 `memory_read` 查阅本次 issue 涉及模块的长期记忆，以及以下三份核心约定：
   - `PiDesktop 协作约定`（避免重提已否决设计，遵守 UI 与组件统一规范）
   - `PiDesktop 混合工作区提交纪律`（拆分提交、CRLF 与五处镜像纪律）
   - `PiDesktop 踩坑记录`
3. 核对当前工作区状态：`git rev-parse --abbrev-ref HEAD` 与 `git status --porcelain`。
4. 定位真实源码位置（给出确切文件与行号，定位不到不硬猜），按「能否安全闭环」分为三档：

| 档位 | 适用条件 | 动作 |
| --- | --- | --- |
| **A. 直接实施并本地提交** | 同时满足：① 明确 bug，或范围清晰、无明显多义取舍、低风险的小中规模代码/体验优化；② 不涉及架构大改、新协议/存储迁移、权限模型变更、跨进程大重构；③ 当前分支为 `main`，且**计划修改的所有文件在 `git status --porcelain` 中均无未提交改动**；④ 不违背 `AGENTS.md` 与项目长期记忆决策 | 走 §2.3 实施、验证并本地 commit |
| **B. 只出方案，暂不改代码** | 架构级大功能 / 新能力族、存在明显产品/交互多义取舍需主人拍板、影响面过大，或**目标文件已有未提交改动 / 当前不在 `main` 分支** | 写明代码定位 + 1 个主力推荐方案与关键取舍 + 1–3 个具体待拍板问题（若因脏工作区/非 `main` 暂缓，注明冲突文件或分支名，记 `deferred`） |
| **C. 无需代码改动** | 纯使用疑问、信息不足无法定位、纯 bot 垃圾帖 | 疑问给简短答复要点（`answered`）；信息不足列清需补充的复现信息（`needs-info`）；bot 帖仅记录不实施 |

拿不准是否越界时，归 **B 档**，不盲改代码。

### 2.3 实施、验证与精确提交（仅 A 档）

1. **最小聚焦改动**：只改解决该 issue 必需的代码，不顺手格式化或重构无关区域。触及联动契约必须同步：
   - `settings.save` 字段变更 → 四处镜像 + `settings-save-contract.test.ts`；
   - 新增主题钩子（`data-pane` / `data-control` 等）→ 五处镜像（`AGENTS.md`、`docs/theme-guide.md`、`resources/skills/pidesktop-theme-creator/` 下 `SKILL.md`、`references/variables.md`、`scripts/check_theme.py`）并跑 `check_theme.py`；
   - 跨行源码断言读入时做 `.replace(/\r\n/gu, "\n")` 归一化（防 Windows CI CRLF 误红）。
2. **补充回归测试**：为本次修复或优化补写/更新对应 `*.test.ts(x)`。
3. **验证门禁**（全部通过才允许提交）：
   - `npx tsc --noEmit -p tsconfig.node.json && npx tsc --noEmit -p tsconfig.web.json`
   - `npx vitest run <相关测试文件>`
   - `npm run build`
   - 若动手前工作区干净，再跑全量 `npm test`。
4. **失败回滚（fail closed）**：若验证未通过，或因主工作区无关脏改动阻塞导致无法确认 `tsc` / `build` 通过，**绝不带病提交**——按精确文件路径逐个恢复自己修改过的文件、删除自己新建的文件（**绝不执行 `git checkout -- .`**），状态记为 `deferred` 并写明具体失败原因。
5. **精确本地提交**：
   - 仅按精确路径 `git add <本次改动的文件>`；若修改了 `AGENTS.md`，必须用 `git -c core.autocrlf=false add AGENTS.md`。
   - 提交前核对 `git diff --cached --stat` 与 `git diff --cached --numstat`，确认零夹带用户未提交改动、零临时文件、零整文件行尾改写。
   - 提交信息用中文 conventional commit（`fix(scope): ...` / `feat(scope): ...` / `refactor(scope): ...`），正文用 `- ` 简列根因、改动与验证结果，末尾附 `Refs #<编号>`。
   - 默认**不执行 `git push`**；巡检报告与状态文件不 `git commit`。

### 2.4 落盘与精简交付

1. **巡检记录**：仅在本轮有新 issue 或新进展时，写入 `reports/issue-review/YYYY-MM-DD.md`（若当日文件已存在则在其末尾追加新一节，不覆盖当天早先记录）。只记录本轮涉及的条目：概览、逐条结论/动作/commit 短哈希、待人工拍板项。
2. **更新状态文件**：写回 `.pidesktop/issue-watch-state.json`，保留既有历史条目，更新本轮处理条目的 `status`（`committed` / `analyzed` / `deferred` / `needs-info` / `answered`）、`commit`、`lastCommentAt`、`processedCommentIds`、`note`、`lastRunAt` 与 `seenIssueNumbers`。
3. **最终汇报**：简明扼要给主人看——每条 issue 一句话结论；已提交项写明 **commit 短哈希 + 改动文件 + 验证结果**；待拍板项给具体选项；不抄写无变化的旧 issue。
