---
name: CA 发版
description: 执行 ChatAnyTime（PiDesktop）标准发版流水线：同步远端 main、清点并按语义拆分工作区改动、六处版本号同步、验证门禁、创建中文 Release Notes 并推送 tag 触发 GitHub Actions 出包、先写 .new 校验 SHA-512 再落盘安装包与 latest-<ver>.yml，以及按参数执行仅下载或静默覆盖安装。当用户说「发版」「发个新版」「打新版本」「发布 X.Y.Z」「出安装包」时使用。
---

# CA 发版（ChatAnyTime 标准发版流水线）

> 本文件位于 `<工作区>/.pidesktop-skills/ca-release/SKILL.md`，是本仓发版流程的**唯一事实源**（仅当前项目可见，不会打入终端用户安装包）。
> 个人总控派发后台 worker 发版时，提示词只需写明「按 `ca-release` 技能执行 + 本次参数（目标版本、是否包含脏区改动、安装模式）」，不要把规则全文复制进记忆或派单词里，避免多处漂移。
> 本机环境偏好（安装目录如 `D:\ChatAnyTime`、代理端口等）仍保留在长期记忆中，本技能只定义流程与硬门禁。

## 0. 调用参数（派单或口述明确）

执行前确认三项参数；缺省按安全默认执行：

| 参数 | 取值 | 默认 / 说明 |
| --- | --- | --- |
| `version` | `X.Y.Z`（不含 `v` 前缀） | 必填（如 `3.5.2`）；需严格大于当前 `package.json` 的 `version` |
| `installMode` | `download-only` / `silent-install` | 只要用户提到「只下载安装包」「不静默安装」「别动安装目录」，强制 `download-only`；未明确说明时按长期记忆偏好（若无明确偏好则默认 `download-only`） |
| `dirtyScope` | `split-all` / `include:<清单>` / `exclude-wip` | 处理当前工作区已有未提交改动的策略，默认 `split-all`（仅纳入本仓源码/文档改动，绝不夹带临时文件或 `.pidesktop/` 产物） |

## 1. 硬性边界

- **仅走 GitHub Actions 正式打包**：禁止用本地 `electron-builder` 产出的安装包替代正式发布，一切正式包必须由 [release.yml](../../.github/workflows/release.yml) 构建并校验通过。
- **不破坏本地工作区**：禁止 `git reset --hard`、`git clean -fd`、`git checkout -- .`、`git push --force`；遇到合并/rebase 冲突立即中止并回报冲突文件。
- **零夹带提交**：禁止盲目 `git add -A` 或 `git add .`，必须逐组按精确路径 `git add`，提交前核对 `git diff --cached --stat`。
- **校验不过绝不替换好包**：下载的 `.exe` 与 `latest.yml` 必须先落为 `.new`，按 `latest.yml` 里的 `size` 和 `sha512` 校验通过后再原子替换目标文件。
- **安装模式红线**：`download-only` 模式下严禁终止运行中的 ChatAnyTime 进程或触碰本机安装目录。
- **发版与代码审查解耦**：严禁在发版流水线内调用 `delegate_agent` 或团队模式执行重型代码审计（极易挤爆 30 分钟超时）。如需发布前审计，请先独立运行 `pre-release-audit` 技能，修复后再走本发版流水线。
- **临时文件落点**：release notes 等临时文件统一写入 `.pidesktop/tmp/`（用完删除），严禁写入 Git Bash `/tmp/`（与 Windows 原生 node/python 不互通）。

## 2. 标准流程

### 2.1 环境体检与远端同步（处理本地落后远端）

1. 确认当前处于 `main` 分支：
   ```powershell
   git rev-parse --abbrev-ref HEAD
   ```
   若不在 `main`，立即中止并汇报当前分支名。
2. 拉取远端最新信息并检查领先/落后：
   ```powershell
   git fetch origin main --tags
   git rev-list --left-right --count origin/main...HEAD
   ```
3. **若本地落后 `origin/main`**（例如刚在 GitHub 合并了 PR 或外部推送了提交）：
   - 对比远端新增提交涉及的文件（`git diff --name-only HEAD..origin/main`）与本地未提交改动（`git status --porcelain`）。
   - **无文件重叠**：执行 `git pull --rebase --autostash` 安全同步远端提交（自动暂存并在对齐后还原本地改动）。
   - **存在文件重叠或 rebase 报冲突**：立即 `git rebase --abort`（若进入 rebase 状态），列出冲突文件中止汇报，绝不硬解或强推。
4. 确认目标 tag `v<version>` 在本地与远端均不存在（`git tag -l "v<version>"` 与 `gh release view "v<version>"`）；若已存在立即中止，不覆盖已发版本。

### 2.2 清点工作区并按语义拆分提交

1. 查看 `git status --porcelain` 与 `git diff --stat`。
2. 过滤不应入库的本地临时物（如 `tmp-*`、`outputs/`、`.pidesktop/`、调试日志等）。
3. 根据 `dirtyScope` 决定处理方式：
   - `split-all` / `include:...`：将属于本次发版的未提交改动按功能/模块拆分为独立的中文 conventional commits（如 `feat(scope): ...`、`fix(scope): ...`、`docs(scope): ...`），每笔精确 `git add <文件>` 并检查 `git diff --cached --stat` 后再提交。
   - `exclude-wip`：若明确要求不带本地未提交改动发版，先记录 `git status --porcelain` 列表，用 `git stash push -m "release-wip-v<version>"` 暂存（发版全部结束后必须 `git stash pop` 还原，且在回执中确认已还原）。
4. 若修改涉及 `AGENTS.md`，须使用 `git -c core.autocrlf=false add AGENTS.md` 防止整文件行尾改写。

### 2.3 六处版本号同步与发布提交

直接运行确定性脚手架一键同步并校验 **6 处文件**的精确锚点（`package.json`、`package-lock.json`、`cover.svg`、`docs-data.js`、`index.html`、`manifest.json`）：

```powershell
node scripts/ca-release.mjs bump <version>
```

（若本版有新功能，可按需同时更新内置手册正文。）确认无遗漏后，**先跑验证门禁（§2.4）**，全部通过后再单独提交版本号 commit：

```powershell
git add package.json package-lock.json resources/gallery/chatanytime-docs/cover.svg resources/gallery/chatanytime-docs/docs-data.js resources/gallery/chatanytime-docs/index.html resources/gallery/manifest.json
git commit -m "chore(release): 版本号 <old> → <version>"
```

### 2.4 发版前硬门禁（全绿才允许打 tag）

直接运行确定性门禁命令（依次执行依赖锁步校验 → unit 全量单测 → 可选 integration → 构建）：

```powershell
node scripts/ca-release.mjs gate
# 若本版本自上个 tag 以来触及 git / pty / MCP stdio / 子进程 / SSH：
node scripts/ca-release.mjs gate --integration
```

任一环节失败立即停止，**绝不带病打 tag 或推送**。

### 2.5 编写 Release Notes、打 tag 并触发 GitHub Actions

1. 梳理上个 tag 到当前 `HEAD` 的全部提交（`git log <prev-tag>..HEAD --oneline`），撰写简洁清晰的中文 Release Notes，沿用仓库统一结构：
   ```markdown
   ## <version>

   ### 新增与改进
   - ...

   ### 修复
   - ...

   ### 其他
   - 本版本仅打包主程序
   ```
2. 打本地 tag 并推送 `main` 与 tag：
   ```powershell
   git tag "v<version>"
   git push origin main "v<version>"
   ```
3. 创建带手写说明的 GitHub Release（`release.yml` 检测到 Release 已存在后会自动补传安装包资产，不会覆盖手写 notes）：
   ```powershell
   gh release create "v<version>" --title "<version>版本" --notes-file "<临时 notes 文件>"
   ```
   （创建后删除临时 notes 文件，不留在仓库。）
4. 监控 `release` workflow 直到完成：
   ```powershell
   gh run list --workflow=release.yml --limit 5 --json databaseId,headBranch,status,conclusion,url
   gh run watch <runId> --exit-status
   ```
   若 Actions 失败，拉取失败日志（`gh run view <runId> --log-failed`）并汇报根因，停止后续下载。

### 2.6 下载产物与 `.new` 原子校验落盘

Actions 触发后直接运行确定性下载校验命令（只使用合法 `gh release view --json assets` 字段，`curl` 续传先落 `.new`，严格校验 `version` / `size` / `SHA-512` 后原子替换）：

```powershell
node scripts/ca-release.mjs download <version> --watch-run <runId>
# 如需显式指定代理：
node scripts/ca-release.mjs download <version> --proxy http://127.0.0.1:10808
```

校验失败会自动清理 `.new` 并报错中止，**绝不覆盖既有好包**。

### 2.7 安装落地（严格按 `installMode` 执行）

- **`download-only`**：到此结束，明确回报「未执行静默安装，本机安装目录未受影响」。
- **`silent-install`**：
  - 从长期记忆读取本机安装目录（默认 `D:\ChatAnyTime`）。
  - 运行静默覆盖安装命令（若当前正在由被覆盖的实例自身执行任务，须提前留出退出缓冲并在任务回执中注明覆盖状态）：
    ```powershell
    node scripts/ca-release.mjs install <version> --dir D:\ChatAnyTime
    ```

## 3. 交付回执格式

发版完成后向主人（或派单总控）返回精简结构化回执：

- **版本与状态**：`CA <version>` 已发布（标注 `仅下载安装包` 或 `已静默覆盖安装至 <路径>`）
- **GitHub Release**：Release URL 与 Actions Run 结果
- **提交清单**：本次拆分的业务 commit（短哈希 + 标题）与版本号 commit
- **本机产物校验**：
  - `.pidesktop/downloads/ChatAnyTime.Setup.<version>.exe`（字节数与 SHA-512 校验通过）
  - `.pidesktop/downloads/latest-<version>.yml`
- **工作区状态**：确认无残留 `.new` / 临时文件；若采用 `exclude-wip` 则确认已恢复 stash
- **版本变更亮点**：3–5 条面向用户的简明摘要
