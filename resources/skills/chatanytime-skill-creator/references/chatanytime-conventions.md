# ChatAnyTime（PiDesktop）Skill 平台契约速查

本文件总结 ChatAnyTime 对 Skill 的真实运行时行为与限制，供创作和校验 Skill 时对照。

## 1. 四档来源与优先级（低 → 高）

同名目录（同 `slug`）时，高优先级来源整体覆盖低优先级来源：

| 优先级 | 来源名 | 路径 | 作用域 | 是否可编辑/删除 |
| --- | --- | --- | --- | --- |
| 1（最低） | 共享目录 | `~/.agents/skills/<slug>/SKILL.md` | `global` | 外部共享目录，应用内不直接删 |
| 2 | 随应用分发（内置） | `<安装目录>/resources/skills/<slug>/SKILL.md`（开发态为 `<仓库>/resources/skills/`） | `bundled` | **只读**，升级覆盖；在设置页点「复制到全局自定义」生成覆写副本 |
| 3 | 用户资源（全局） | `<agentDir>/pidesktop-skills/<slug>/SKILL.md`（Windows 默认 `C:\Users\<用户名>\.pi\agent\pidesktop-skills\`） | `global` | 可编辑、可删除；所有工作区可见 |
| 4（最高） | 当前项目 | `<工作区>/.pidesktop-skills/<slug>/SKILL.md` | `project` | 可编辑、可删除；仅当前工作区可见 |

> 定位 `<agentDir>` 的绝对路径：`node -e "console.log(require('os').homedir() + '/.pi/agent')"`。写文件一律使用绝对路径，`~` 不保证被展开。

## 2. 权限门注意

- `<工作区>/.pidesktop-skills/` 在工作区内，除只读模式外通常无需额外确认。
- `<agentDir>/pidesktop-skills/` 在工作区之外，除「完全访问（full）」模式外，首次读写会弹出越界权限确认卡。动手前先向用户说明目标路径与内容，**禁止用 bash 重定向绕过权限门**。

## 3. `SKILL.md` Frontmatter 契约

ChatAnyTime 解析以下字段（自动兼容 UTF-8 BOM、单行、引号及 YAML 多行块 `>` / `|`）：

| 字段 | 必填 | 说明 |
| --- | --- | --- |
| `name` | 建议必填（缺省退回目录 `slug`） | 展示名与 `/skill:<name>` 调用名，支持中英文 |
| `description` | 自动触发必填 | 注入系统提示的核心触发依据；**优先写单行**，建议 ≤ 500 字（超过会在设置页给前缀开销提醒；跨平台/商店硬上限 1024 字） |
| `disable-model-invocation` | 可选（默认 `false`） | 设为 `true` 时**不注入系统提示**（零每轮前缀消耗），但用户仍可通过 `/` 菜单或 `/skill:<name>` 手动调用；适合低频、一次性或高风险操作 |

## 4. 调用、检索与生效机制

- **输入框 `/` 检索**：同时对 `name` 和 `slug` 做「前缀 > 分词边界 > 子串」匹配；裸输 `/skill:<name或slug> 任务要求` 也支持带空格的中文技能名。
- **自动刷新**：AI 使用 `write` / `edit` 工具落盘全局或项目 Skill 目录下的文件后，ChatAnyTime 会自动刷新技能目录，`/` 菜单与「设置 → Skill」立即可见。
- **系统提示生效**：系统提示里的可用 Skill 清单在会话创建时冻结以保护提示词缓存；若要让**当前会话**立刻能自动触发新建的 Skill，需点「设置 → Skill → 重载资源」或新建话题。只改 `SKILL.md` 正文则下次 `read` 立即生效。
- **无 `read` 工具的助手**（如 Personal 总控）：调用 `/skill:` 时运行时会自动内联 `SKILL.md` 正文（上限 64,000 字符），并提示涉及本地脚本/文件时连同 `skillName` 派发给对应工作区助手。
- **角色级覆写**：在「设置 → Agent 角色」可按角色关闭指定 Skill；在「设置 → Skill」全局停用后，所有角色都不会启用它。

## 5. 可用工具与子智能体（写指令时用真实工具名）

不要照抄其他 IDE 的工具名，ChatAnyTime 的常用工具名如下：

- **文件与搜索**：`read`、`write`、`edit`、`ls`、`find`、`grep`
- **命令执行**：`bash`（Windows 下为 Git Bash）、`powershell`（需助手开启；默认内置子智能体 `general-purpose` 开 `bash`、关 `powershell`）
- **交互与规划**：`ask_question`（选择题/追问）、`todo_write`（步骤清单）、`exit_plan_mode`（计划模式出口）
- **子代理委派**：`delegate_agent`——`subagent` 参数**必填**，只能选系统提示清单里的已有名称。内置四条默认子智能体：
  - `general-purpose`（可写，含浏览器工具）：编码实现、脚本执行、产出生成
  - `explorer`（只读）：代码/文档探索、评分、对比分析
  - `code-reviewer`（只读）：审查、找问题
  - `tester`（可写）：测试与验证
- **可选能力簇**（并非每个会话都开启，写 Skill 时若依赖应注明前提）：`browser_*`、`ssh_*`、`computer_*`、`memory_*`、`automation_*`、`gallery_publish`、`team_*`、以及 `mcp__<server>__<tool>`。

## 6. Skill 商店与目录安全上限

若准备分享或上架公开 SkillHub / 内网 LanSkills 商店，请同时满足以下硬上限（`check_skill.py` 会自动检查）：

- 目录名 `slug`：正则 `^[A-Za-z0-9][A-Za-z0-9._-]*$`，长度 ≤ 96，不能以 `.` 结尾，不能是 Windows 保留名（`CON`、`PRN`、`AUX`、`NUL`、`COM1`–`COM9`、`LPT1`–`LPT9`）
- 单文件体积 ≤ 1 MB（`1,048,576` 字节）
- 整个 Skill 目录合计 ≤ 32 MB
- 附件文件总数 ≤ 200，递归深度 ≤ 5
- 目录内不含 `__pycache__`、`.pyc`、`node_modules`、`.git`、`.DS_Store`、`Thumbs.db`
- 相对路径不含 `:`、非法字符 `<>|"*` 或 Windows 保留名，长度 ≤ 400
