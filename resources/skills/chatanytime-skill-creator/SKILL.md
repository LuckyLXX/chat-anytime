---
name: ChatAnyTime 技能创建器
description: 从零创建、重构、校验、评测与优化 ChatAnyTime / PiDesktop 技能（Skill）。当用户想「做一个新 Skill」「把当前工作流沉淀成技能」「审查或改进现有 Skill」「给技能补校验脚本或跑基线评测」「打磨 Skill 的触发描述（description）」时使用；即使没明说「Skill」，只要想把可复用的操作规范、脚本或模板沉淀成长期能力也应使用本技能。配置 MCP / 自定义命令 / 钩子 / 子智能体或排查配置未生效请改用「ChatAnyTime 配置」。
---

# ChatAnyTime 技能创建器

用于设计、编写、校验、实测与持续打磨 **ChatAnyTime（PiDesktop）Skill**。

> 本目录随应用分发（`resources/skills/chatanytime-skill-creator/`），是只读内置资产。要自定义本技能，请在「设置 → Skill」点击「复制到全局自定义」生成个人覆写副本。

---

## 0. 先判断入口与力度

动手前先判断用户处于哪一阶段，以及任务适合多重的验证流程：

- **从零新建**：先捕获意图 → 澄清作用域与边界 → 起草并校验 → 按需测试迭代。
- **改进已有 Skill**：先通读目标 `SKILL.md` 及附件，跑一遍 `scripts/check_skill.py` 定位硬伤，再结合用户痛点修订或做前后版本对比评测。
- **只做触发描述优化**：直接跳到第 5 节「触发描述打磨」。
- **沟通风格**：用户未必熟悉「JSON / 断言 / frontmatter / 基线」等术语，遇到拿不准的词顺手用一句话解释；需要敲定多选偏好时优先调用 `ask_question`，多步骤推进时用 `todo_write` 追踪进度。
- **灵活把握验证力度**：
  - **轻量模式**（写作风格、个人小习惯、用户明说「先快速写一版」）：起草 → `check_skill.py` 校验 → 1–2 个真实样本自测确认即可，不强行拉起整套基准评测。
  - **完整评测模式**（文件转换、数据提取、代码生成、固定工程流程、准备上架商店或团队复用）：走完整「基线对照 → 断言评分 → 离线评审页 → 泛化迭代」闭环（第 4 节）。

---

## 1. 捕获意图与调研

如果当前对话里已经跑过一遍用户想沉淀的流程（如「把刚才这一套做成 Skill」），**先从对话历史提取事实**（用过的工具、步骤顺序、用户纠偏点、输入输出格式与踩过的坑），整理成摘要请用户确认缺口，不要重复追问已知信息。

需要确认的关键问题（用 `ask_question` 一次问清，缺啥问啥）：
1. **做什么 & 交付什么**：要完成哪类任务？期望产出格式/验收标准是什么？
2. **何时触发**：用户通常会怎么开口？有没有「看起来像、但不该触发」的相邻场景？是否仅希望手动 `/skill:` 调用（如果是低频或高风险流程，可设 `disable-model-invocation: true`，零前缀成本）？
3. **落盘作用域**：
   - **当前项目**（`<工作区>/.pidesktop-skills/<slug>/`）：仅本项目可见，写入在工作区内无权限弹卡，适合项目专属规范；
   - **用户全局**（`<agentDir>/pidesktop-skills/<slug>/`，Windows 默认 `C:\Users\<用户名>\.pi\agent\pidesktop-skills\`）：所有工作区可见，首次写工作区外会弹权限确认（正常行为，先向用户说明路径，**绝不用 bash 重定向绕过**）。
4. **要不要建测试用例跑评测**：按任务是否「结果可客观验证」给出推荐默认项，由用户决定。

动手前顺手检查环境里是否已有相关工具、MCP、脚本或现有 Skill，避免造重复轮子；详细平台规则随时查阅 `references/chatanytime-conventions.md`。

---

## 2. 结构设计与编写规范

### 目录与渐进披露（Progressive Disclosure）

ChatAnyTime 采用三级按需加载，**前缀上下文成本是硬约束**：

```
<slug>/
├── SKILL.md           # 必需：YAML frontmatter + 核心流程（建议 ≤ 500 行）
├── scripts/           # 可选：确定性/重复性校验与处理脚本（Python 优先纯标准库）
├── references/        # 可选：按需查阅的详细文档/契约（>300 行在顶部加目录）
└── assets/            # 可选：模板、静态页面、图标、字体等输出素材
```

1. **元数据**（`name` + `description`）：除 `disable-model-invocation: true` 外，每轮常驻系统提示。**所有「何时使用」的信息必须写在 `description` 里**，不要藏在正文里（未触发前模型看不到正文）。
2. **`SKILL.md` 正文**：触发后模型用 `read` 读入。控制在 500 行以内；超过时把领域分支、字段全表、长示例拆到 `references/`，并在正文写清「什么情况下读哪个文件」。
3. **随附资源**：脚本尽量零第三方依赖、跨平台兼容 Windows（所有文件读写显式 `encoding="utf-8"`，内网环境不引用外网 CDN）。

### Frontmatter 与命名规则

起手可参考 `assets/skill-template.md`：

```yaml
---
name: 中文或英文展示名
description: 说明做什么 + 明确触发语境（具体场景、典型说法与排除边界）。建议单行，控制在 500 字以内。
---
```

- **目录名 `slug`**：小写字母/数字/短横线（如 `weekly-report`），禁止空格、特殊字符与 Windows 保留名（`CON`/`NUL`/`PRN` 等）。
- **`name`**：可中文可英文，输入框敲 `/` 会同时按 `name` 与 `slug` 做前缀和子串检索。
- **`description`**：模型往往偏保守（该触发时没触发），把典型意图、口语说法和核心场景写具体一点；若和其他技能有交集，顺手写清边界（例如「做 X 用本技能；做 Y 请用 Z」）。虽然 ChatAnyTime 已支持 YAML 多行块（`>` / `|`），为了兼容旧版本与各类外部工具，仍**优先写单行**。
- **`disable-model-invocation: true`**（可选）：仅当用户只希望手动 `/skill:<name>` 调用、不想它占用每轮系统提示时声明。

### 写作心法

- **解释为什么，而非堆砌强硬命令**：少写满屏 `严禁 / 必须 / NEVER / ALWAYS`，多用一两句话讲清背后的原因与后果——模型理解了原因，面对没写死的边界也能做出正确判断。
- **写给「刚接手任务的干净模型」看**：按「前置判断 → 分步动作（指明用什么工具）→ 输出模板/示例 → 常见坑与兜底」组织；其中的相对路径统一以 `SKILL.md` 所在目录为基准。
- **包含真实示例**：给 1–2 个「输入 → 期望输出」或可直接照抄的命令片段，比写十行抽象原则管用。
- **无惊喜与安全底线**：绝不编写含恶意代码、窃密外泄、绕过权限门或隐蔽副作用的 Skill；Skill 实际做的事必须与向用户说明的意图完全一致。
- **不要改动只读内置资产**：安装目录 `resources/skills/` 升级会被覆盖，定制内置技能一律在用户全局或项目目录建同名覆盖副本。

---

## 3. 确定性静态校验（必做）

每次写完或修改完 Skill，**必须先跑本技能自带的零依赖校验器**：

```bash
python "<本技能目录>/scripts/check_skill.py" "<目标技能目录>"
```

校验器会核对：
- `SKILL.md` 存在且大小写精确、合法 UTF-8、frontmatter 结构完整；
- `slug` 命名与 Windows 保留名安全、商店体量限制（单文件 ≤ 1 MB、文件数 ≤ 200、总大小 ≤ 32 MB）；
- 无 `__pycache__` / `.pyc` / 系统垃圾文件残留；
- `SKILL.md` 中引用的 `scripts/`、`references/`、`assets/` 相对路径确实存在；
- `SKILL.md` 行数（>500 行警告）与 `description` 长度（>500 字警告 / >1024 字报错）。

修掉所有 **ERROR** 并逐条审视 **WARN** 后，再进入测试或交付。

---

## 4. 实测、基线对照与迭代闭环

若用户选择跑测试用例，把评测产物放到与目标 Skill 同级的工作目录 `<slug>-workspace/`（**不要**放进 Skill 目录内部，以免污染附件列表），按轮次组织为 `iteration-1/`、`iteration-2/`……。各 JSON 结构详见 `references/schemas.md`。

### 第 1 步：拟定 2–3 条真实测试用例

写用户真会说出来的具体请求（含上下文、文件名、口语细节，而非空洞的一句话），先发给用户确认，再存到 `<slug>-workspace/evals.json`（先只放 `prompt` 与 `expected_output`）。

### 第 2 步：运行带 Skill 组与基线组

ChatAnyTime 的 `delegate_agent` 子代理默认不加载系统提示 Skill 清单（`noSkills: true`），天然适合干净对照：

- **有 `delegate_agent` 时（推荐）**：在同一回合内并行调用 `delegate_agent`（`subagent` **必填**，统一填内置的 `"general-purpose"`，**不要**编造不存在的子智能体名）：
  - **带 Skill 组（`with_skill`）**：在 `goal` 里明确指示「先调用 `read` 读取 `<skill-path>/SKILL.md` 并严格按说明执行任务，将最终产物保存到 `<workspace>/iteration-<N>/<eval-name>/with_skill/outputs/`」。
  - **基线组**：
    - 新建 Skill：`without_skill`，同一任务不给 Skill 路径，输出存到 `without_skill/outputs/`；
    - 改进旧 Skill：改动前先把旧目录备份到 `<workspace>/skill-snapshot/`，基线指向快照路径，输出存到 `old_skill/outputs/`。
  - 同时为每条用例写 `<workspace>/iteration-<N>/<eval-name>/eval_metadata.json`（先留空 `assertions`）。
- **无 `delegate_agent` 或轻量自测时**：跳过基线组，在本会话内逐条按新 Skill 说明实跑并展示产出，由用户直接评审。

> 注意：ChatAnyTime 的 `delegate_agent` 是同步返回结果（结尾带 `[subagent_session: <id>]`），没有异步 token 通知；`timing.json` 为可选字段（可按调用前后耗时记录，不要捏造数据）。

### 第 3 步：设计断言并评分汇总

1. **起草客观断言**：针对可客观验证的要点写清晰、有区分度的断言（避免「文件存在」这种放水断言；主观文风/美感留给人评），写回 `eval_metadata.json` 与 `evals.json`。
2. **逐项评分**：可调用 `delegate_agent(subagent="explorer", ...)`（或 `"code-reviewer"`，也可就地评分）先阅读 `agents/grader.md`，对照产出物与执行记录生成每个运行目录下的 `grading.json`（`expectations` 必须含 `text` / `passed` / `evidence`）。能用脚本验的优先跑脚本。
3. **汇总基准**：
   ```bash
   python "<本技能目录>/scripts/aggregate_benchmark.py" "<workspace>/iteration-<N>" --skill-name "<slug>"
   ```
   生成 `benchmark.json` 与 `benchmark.md`；再对照 `agents/analyzer.md` 的「基准结果分析」一节，挑出无区分度断言、高方差用例与耗时权衡，写入 `benchmark.json` 的 `notes`。

### 第 4 步：生成离线评审页请用户验收

**在自己动笔改 Skill 之前，先把真实产出摆到用户眼前**：

- **静态离线版（推荐，零后台进程、Windows / 内网通用）**：
  ```bash
  python "<本技能目录>/eval-viewer/generate_review.py" "<workspace>/iteration-<N>" \
    --skill-name "<name>" \
    --benchmark "<workspace>/iteration-<N>/benchmark.json" \
    --static "<workspace>/iteration-<N>/review.html"
  ```
  第 2 轮起加 `--previous-workspace "<workspace>/iteration-<N-1>"`。生成后告知文件路径（或用系统浏览器打开），用户在页面上逐条查看「产出」与「基准对比」，填完反馈点击「提交并导出反馈」得到 `feedback.json`。
- **本地服务版**（仅在需要自动保存到 `feedback.json` 时）：省略 `--static`，用完提醒关闭进程。

### 第 5 步：按反馈泛化改进并循环

读入 `feedback.json` 后（空反馈 = 满意，集中改有具体意见的用例）：
1. **泛化，不打补丁**：不要针对单条测试例硬塞特判，回到根因改写原则、流程或示例。
2. **给指令瘦身**：复盘执行记录，删掉让模型绕弯路或毫无贡献的段落。
3. **沉淀重复脚本**：如果多条用例里子代理都自己写了类似辅助脚本，把它提炼成零依赖脚本放进 `scripts/`，并从正文指引调用。
4. 改完后重跑 `check_skill.py` → 跑 `iteration-<N+1>` → 再次评审，直到用户满意或无明显收益。

*进阶可选*：需要严格判断新旧两版谁更强时，可用 `delegate_agent(subagent="explorer")` 阅读 `agents/comparator.md` 做盲测 A/B 裁决，再结合 `agents/analyzer.md` 做归因分析。

---

## 5. 触发描述打磨（可选）

当 Skill 本身定型后，主动询问用户是否要打磨 `description` 以提升自动触发准确率：

1. **编写 16–20 条真实查询**：
   - **8–10 条应当触发**：覆盖正式/口语、隐含意图（不点名技能或文件后缀）、冷门变体与竞品技能边界；避免「读这个文件」这种模型单步直接能搞定、本来就不会查 Skill 的水题。
   - **8–10 条不该触发**：专注**高迷惑性近邻反例（near-misses）**——共享关键词但实际需要别的工具或做法，不要拿风马牛不相及的句子凑数。
2. **请用户审阅查询集**：读取 `assets/eval_review.html`，替换 `__SKILL_NAME_PLACEHOLDER__`、`__SKILL_DESCRIPTION_PLACEHOLDER__`、`__EVAL_DATA_PLACEHOLDER__`，存为 `<workspace>/trigger_review.html` 供用户勾选微调并导出 `eval_set.json`（也可以直接在对话里列清单确认）。
3. **盲测评审与收敛**：将「当前技能目录里所有启用 Skill 的 `name + description` 列表 + 待测查询」交给独立的 `delegate_agent(subagent="explorer")` 模拟路由判断（不告诉它 `should_trigger` 标签），统计漏触与误触，泛化调整 `description`（避免罗列具体测试词导致过拟合或超 500 字），复测确认后写回 `SKILL.md` 并汇报改前/改后对比。

---

## 6. 生效与交付清单

- **目录刷新**：AI 使用 `write`/`edit` 将 Skill 写入用户全局或项目技能目录后，ChatAnyTime 会自动刷新技能目录——`/` 输入框菜单与「设置 → Skill」页会**立即**看到新技能，用户马上就能用 `/skill:<name>` 或 `/skill:<slug>` 试用。
- **系统提示自动触发刷新**：正在进行中的会话其系统提示清单已冻结，若要让当前会话立即支持**不输入 `/skill:` 也能自动触发**，请提示用户点击「**设置 → Skill → 重载资源**」或新建话题。
- **交付汇报**应简明给出：
  1. 落盘目录路径与关键文件清单；
  2. `check_skill.py` 校验结果；
  3. 触发方式说明（自动触发的典型说法 + 手动 `/skill:<name>` 示例；若设了 `disable-model-invocation: true` 则注明仅手动调用）；
  4. 若跑过评测，附简明通过率/改进摘要及评审页路径。

---

## 随附资源索引

- `references/chatanytime-conventions.md` — ChatAnyTime 技能目录、优先级、frontmatter、工具/子智能体与商店限制速查
- `references/schemas.md` — 评测集、评分、基准与盲测对比 JSON 结构定义
- `assets/skill-template.md` — 新建 Skill 的最小起手模板
- `assets/eval_review.html` — 离线中文触发查询集编辑/导出页
- `scripts/check_skill.py` — 零依赖 ChatAnyTime Skill 静态校验脚本
- `scripts/aggregate_benchmark.py` — 评测结果汇总脚本（生成 `benchmark.json` / `benchmark.md`）
- `eval-viewer/generate_review.py` — 离线评测可视化评审页生成器
- `agents/grader.md` / `agents/comparator.md` / `agents/analyzer.md` — 评分员、盲测对比员、分析员子代理说明书
