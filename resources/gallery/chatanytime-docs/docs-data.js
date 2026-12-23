/* ChatAnyTime（CA）产品说明文档内容库（v3.8.0，共 5 大板块 · 21 篇完整指南） */
window.CHATANYTIME_DOCS = {
  version: "3.8.0",
  groups: [
    {
      id: "start",
      title: "快速开始",
      pages: ["welcome", "quickstart"]
    },
    {
      id: "basics",
      title: "基础与日常工作流",
      pages: ["general", "workspace", "preview", "appearance", "updates-runtime"]
    },
    {
      id: "ai",
      title: "模型与智能体体系",
      pages: ["models", "agents", "subagents-team", "personal"]
    },
    {
      id: "extensions",
      title: "工具、知识与扩展生态",
      pages: ["gallery", "memory", "mcp", "skills", "commands"]
    },
    {
      id: "connect",
      title: "连接、远程与自动化",
      pages: ["im-remote", "webhooks", "ssh-computer", "automation-hooks-usage", "reference-faq"]
    }
  ],
  pages: {
    /* ==================== 1. 欢迎与产品概览 ==================== */
    welcome: {
      id: "welcome",
      group: "快速开始",
      title: "欢迎使用 ChatAnyTime",
      badge: "首页",
      keywords: ["概览", "介绍", "架构", "主界面", "导览", "产品说明", "CA", "新特性"],
      html: `
        <section class="hero-banner">
          <span class="hero-eyebrow">ChatAnyTime（CA）桌面 AI 工作台 · v3.8.0 官方使用手册</span>
          <h1 class="hero-title">把大模型、本地工程、扩展工具与作品交付放进同一张工作台</h1>
          <p class="hero-desc">
            ChatAnyTime（简称 <strong>CA</strong>）是基于 Pi Agent 运行时的全功能桌面 AI 工作台。你可以在本地安全地连接任意模型服务商、定制专属 Agent 角色、挂载 MCP 与 Skill 扩展、把 AI 产出的成果打包沉淀到作品墙与作品市场，还能通过 Webhook 审查网关、定时任务、飞书通道、SSH 工作台与手机端远程持续协作。
          </p>
          <div class="hero-actions">
            <a class="btn-primary" href="#/quickstart">5 分钟快速上手 →</a>
            <a class="btn-secondary" href="#/models">第一步：配置模型服务</a>
            <a class="btn-secondary" href="#/agents">第二步：配置 Agent 角色</a>
          </div>
        </section>

        <h2 id="core-pillars">核心能力全景</h2>
        <div class="card-grid">
          <a class="feature-card" href="#/models">
            <div class="feature-card-top"><span class="feature-card-tag">01 基础</span></div>
            <h4>多模型与精细调优</h4>
            <p>支持自定义 OpenAI / Anthropic 兼容中转站与按需启用的内置官方服务商；单模型可覆写上下文窗口、思考等级、识图能力与自动压缩策略。</p>
          </a>
          <a class="feature-card" href="#/agents">
            <div class="feature-card-top"><span class="feature-card-tag">02 智能体</span></div>
            <h4>角色 · 子智能体 · 团队 · 总控</h4>
            <p>为研发、写作、运维打造专属角色；子智能体任务卡并发编组、多 Agent Team 协作看板，以及带工作区画像与常用助手学习的个人总控。</p>
          </a>
          <a class="feature-card" href="#/mcp">
            <div class="feature-card-top"><span class="feature-card-tag">03 扩展</span></div>
            <h4>MCP · Skill · 自定义命令</h4>
            <p>支持 stdio / HTTP / OAuth 的 MCP 工具热应用；内置 10 项开箱技能，支持公开 SkillHub 与企业内网 LanSkills 商店，输入框行内芯片混排。</p>
          </a>
          <a class="feature-card" href="#/gallery">
            <div class="feature-card-top"><span class="feature-card-tag">04 交付</span></div>
            <h4>作品墙 · .catapp · 作品市场</h4>
            <p>把网页、后台服务与独立面板（窗口 / 图卡桌宠 / 抽屉）沉淀为一等公民，支持原生 Tool Calling、<code>.catapp</code> 依赖自动安装打包分享与内网作品市场。</p>
          </a>
          <a class="feature-card" href="#/memory">
            <div class="feature-card-top"><span class="feature-card-tag">05 知识</span></div>
            <h4>双库长期记忆与离线环境</h4>
            <p>SQLite + FTS5 原子级记忆系统（项目库 + 助手库），配套 PkgStore 内网自动更新与 Git / Python / Node 按组件离线运行环境扩展包。</p>
          </a>
          <a class="feature-card" href="#/webhooks">
            <div class="feature-card-top"><span class="feature-card-tag">06 自动</span></div>
            <h4>Webhook · 自动化 · 远程运维</h4>
            <p>入站 Webhook 自动代码审查、定时任务与交付物清单预览、飞书与 E2EE 手机远程、SSH 批量三栏工作台、无大小上限 SFTP 与常驻 Worker 桌面控制。</p>
          </a>
        </div>

        <h2 id="ui-anatomy">主界面四大区域导览</h2>
        <p>第一次打开 ChatAnyTime，可以先记住主窗口的四个区域，所有高频能力都在这四处就近触达：</p>
        <div class="ui-mockup">
          <div class="ui-mockup-bar">
            <span class="ui-mockup-dots"><i></i><i></i><i></i></span>
            <span>顶栏：工作区切换 · 作品下拉 · 个人总控 · 分屏 · 浏览器 · 设置（Ctrl+,）</span>
            <span>v3.8.0</span>
          </div>
          <div class="ui-mockup-grid">
            <div class="ui-zone">
              <div class="ui-zone-title">左侧栏 · 话题与导航</div>
              <ul>
                <li>新建话题（<code>Ctrl+N</code>）</li>
                <li>全文搜索历史会话</li>
                <li>「运行中」与「已完成」分区</li>
                <li>工作区分组、置顶与归档</li>
                <li>工作区文件树与新版本更新胶囊</li>
              </ul>
            </div>
            <div class="ui-zone">
              <div class="ui-zone-title">中央 · 对话与作品墙</div>
              <ul>
                <li>空会话首屏直达「作品墙 / 作品市场」</li>
                <li>流式回复 / Div 气泡 / 子代理任务卡</li>
                <li>单命令中止与文件 Checkpoint 回滚</li>
                <li>行内芯片输入栏：<code>@文件</code>、<code>/</code> 技能命令、模型/角色切换、待办与记忆坞</li>
              </ul>
            </div>
            <div class="ui-zone">
              <div class="ui-zone-title">右侧 · 预览、浏览器与运维</div>
              <ul>
                <li>内置浏览器（多视口 / 下载 / 选区引用）</li>
                <li>代码渐进高亮 / Office / Draw.io / 交付报告</li>
                <li>标签右键批量关闭、中键关闭与完整记录标签</li>
                <li>真 PTY 终端、SSH 批量控制台与 SFTP 联动</li>
              </ul>
            </div>
          </div>
        </div>

        <h2 id="recent-highlights">近期核心演进一览（v2.5 → v3.4）</h2>
        <div class="table-wrap">
          <table>
            <thead>
              <tr><th>方向</th><th>主要新能力</th><th>对应章节</th></tr>
            </thead>
            <tbody>
              <tr><td><strong>输入与预览体验</strong></td><td>输入框 <code>@文件</code> / Skill / 命令<strong>行内芯片</strong>与气泡原位渲染；大文件代码分块渐进高亮；预览标签右键批量关闭与中键关闭；上下文自动压缩占比阈值可配。</td><td><a href="#/workspace">对话工作区</a> · <a href="#/preview">右侧预览</a> · <a href="#/general">通用设置</a></td></tr>
              <tr><td><strong>外观与内置资产</strong></td><td>独立<strong>主题商店</strong>弹窗（即时预览、取消回滚）；内置官方主题<strong>「图卡工坊」</strong>与官方桌宠<strong>「图卡桌面宠物」</strong>；终端底色跟随面板透明度。</td><td><a href="#/appearance">外观与主题</a> · <a href="#/gallery">作品墙</a></td></tr>
              <tr><td><strong>作品墙生态</strong></td><td><code>.catapp</code> 打包分享、安全预检与依赖自动安装（含 Python <code>.venv</code>）；<strong>作品市场</strong>与自托管服务端；面板 AI 底座支持原生 <code>runTools</code> 函数调用；「继续开发」改轻量化上下文芯片。</td><td><a href="#/gallery">作品墙与作品市场</a></td></tr>
              <tr><td><strong>智能体与自动化</strong></td><td>内置模型服务商默认收口按需启用；子代理委派升级任务卡与并发编组；个人总控学习工作区画像与常用助手 Top 3；新增<strong>入站 Webhook 审查网关</strong>与后台任务<strong>交付物清单 / 报告原地预览</strong>。</td><td><a href="#/personal">个人总控</a> · <a href="#/webhooks">Webhook 触发器</a> · <a href="#/automation-hooks-usage">自动化任务</a></td></tr>
              <tr><td><strong>运维、桌面与内网</strong></td><td>SSH 独立<strong>批量控制台</strong>与全页三栏工作台；SFTP 解除 500MB 上限并支持终端目录双向联动；电脑控制升级常驻 Python Worker 与 <code>@cN</code> 控件引用；新增 <strong>PkgStore 内网更新</strong>与 <strong>Git / Python / Node 按组件离线运行环境</strong>。</td><td><a href="#/ssh-computer">SSH 与电脑控制</a> · <a href="#/updates-runtime">更新与运行环境</a></td></tr>
            </tbody>
          </table>
        </div>

        <div class="callout tip">
          <div class="callout-title">高效提示：记住这两个快捷键就能玩转全局</div>
          <p>按 <kbd>Ctrl</kbd> + <kbd>K</kbd> 打开应用内<strong>命令面板</strong>（直达任意设置页、切换工作区、运行作品墙项目）；按 <kbd>Ctrl</kbd> + <kbd>,</kbd> 随时开关<strong>设置</strong>面板。</p>
        </div>
      `
    },

    /* ==================== 2. 5 分钟快速上手 ==================== */
    quickstart: {
      id: "quickstart",
      group: "快速开始",
      title: "5 分钟快速上手",
      badge: "必读",
      keywords: ["快速开始", "新手", "第一步", "配置模型", "配置角色", "上手", "入门", "引导", "checklist"],
      html: `
        <h1>5 分钟快速上手</h1>
        <p class="doc-lead">
          首次安装 ChatAnyTime 后，只需要完成下面 <strong>4 个步骤</strong>（核心就是「先配模型 → 再配角色 → 选好工作区 → 开始对话」），即可完整释放所有桌面 AI 能力。你可以随时勾选下方进度清单，状态会自动保存。
        </p>

        <section class="checklist-card" data-checklist="quickstart">
          <div class="checklist-head">
            <strong>新手初始化进度清单</strong>
            <div class="checklist-meta">
              <span data-checklist-count>0 / 4 已完成</span>
              <button type="button" class="text-btn" data-checklist-reset>重置进度</button>
            </div>
          </div>
          <div class="checklist-bar"><div class="checklist-bar-fill" data-checklist-fill></div></div>
          <div class="checklist-items">
            <label class="checklist-item">
              <input type="checkbox" data-check-id="qs-model">
              <span>
                <span class="checklist-item-title">第一步：配置至少一个模型服务并启用模型</span>
                <span class="checklist-item-sub">设置 → 模型服务：自定义网关一键拉取，或勾选内置服务商「启用此服务」后填密钥保存</span>
              </span>
            </label>
            <label class="checklist-item">
              <input type="checkbox" data-check-id="qs-agent">
              <span>
                <span class="checklist-item-title">第二步：检查或新建你的常用 Agent 角色</span>
                <span class="checklist-item-sub">设置 → Agent 角色：绑定默认模型、写清系统提示词并配置技能与工具权限</span>
              </span>
            </label>
            <label class="checklist-item">
              <input type="checkbox" data-check-id="qs-workspace">
              <span>
                <span class="checklist-item-title">第三步：打开项目工作区并选定访问模式</span>
                <span class="checklist-item-sub">新建/打开本地目录；日常研发推荐「工作区访问」或「每次询问」</span>
              </span>
            </label>
            <label class="checklist-item">
              <input type="checkbox" data-check-id="qs-chat">
              <span>
                <span class="checklist-item-title">第四步：发出第一条任务并体验行内芯片、预览与作品墙</span>
                <span class="checklist-item-sub">试试输入 <code>@</code> 引用文件、<code>/</code> 呼出技能命令，或把 AI 成果发布到作品墙</span>
              </span>
            </label>
          </div>
        </section>

        <h2 id="step-1">第一步：配置模型服务</h2>
        <div class="stepper">
          <div class="step-card">
            <span class="step-num">1</span>
            <div class="step-body">
              <h3>进入「设置 → 模型服务」</h3>
              <div class="step-path">顶栏设置图标（或按 Ctrl+,） → 模型与智能体 → 模型服务</div>
              <p>左侧栏分为<strong>自定义服务商</strong>（默认恒启用，适合企业内网网关、中转站、Ollama / OneAPI / vLLM）和<strong>内置服务商</strong>（OpenAI、Anthropic、Google Gemini 等官方预设，<strong>默认关闭</strong>以避免下拉框杂乱）。</p>
              <ul>
                <li><strong>使用自定义中转站 / 企业内网网关（最常用）</strong>：点击左下角<strong>「+ 新增服务」</strong> → 填写服务名称、接口地址（如 <code>https://your-gateway/v1</code>）、选择默认 API 协议（<code>openai-completions</code> / <code>anthropic-messages</code> 等）并填入 API 密钥 → 点<strong>「拉取模型」</strong>自动同步，或手动添加模型 ID → 勾选要用的模型并点击底部<strong>「保存设置」</strong>。</li>
                <li><strong>使用内置官方服务商</strong>：在左侧点选对应服务商 → 先勾选顶部的<strong>「启用此服务」</strong>开关 → 填入 <strong>API 密钥</strong> → 在下方「可用模型」勾选想用的模型 → 点击底部<strong>「保存设置」</strong>（保存后原地提示「已保存」，弹窗不会自动关闭，方便继续调整其他项）。</li>
              </ul>
              <p>详细调优（上下文窗口、思考等级、识图能力标记）见 <a href="#/models">模型服务完整指南 →</a></p>
            </div>
          </div>
        </div>

        <div class="callout info">
          <div class="callout-title">离线 / 新电脑缺 Git、Python 或 Node？</div>
          <p>如果你的电脑尚未安装 Git Bash、Python 或 Node.js，可前往 <a href="#/updates-runtime"><strong>设置 → 更新与环境</strong></a> 进行一键环境体检，并按需单独下载安装对应组件扩展包（热生效，不覆盖本机已有环境）。</p>
        </div>

        <h2 id="step-2">第二步：配置 Agent 角色</h2>
        <div class="stepper">
          <div class="step-card">
            <span class="step-num">2</span>
            <div class="step-body">
              <h3>进入「设置 → Agent 角色」打造专属助手</h3>
              <div class="step-path">设置（Ctrl+,） → 模型与智能体 → Agent 角色</div>
              <p>在 ChatAnyTime 中，<strong>角色（Agent）= 人设提示词 + 默认模型与思考等级 + 启用的 Skill / MCP + 工具权限边界</strong>。建议至少配好 2~3 个常用角色（如「全栈研发」「文档写作」「只读代码审查」）：</p>
              <ol>
                <li>点击左侧<strong>「+ 新建角色」</strong>（或在默认角色上直接修改），设置名称、简介与头像。</li>
                <li>在<strong>「人格与系统提示词」</strong>卡片中写清工作风格（例如：先读代码再改、交付前运行测试、回答简洁等）。</li>
                <li>在<strong>「对话行为」</strong>卡片中绑定该角色的<strong>默认模型</strong>、<strong>思考等级</strong>与 <strong>Div 气泡模式</strong>（研发推荐关闭或智能判断，展示类问答可开启）。</li>
                <li>在<strong>「技能」「扩展能力」「内建工具权限」</strong>卡片中按需勾选该角色能用到的 Skill、MCP Server、浏览器/SSH 能力与读写工具。</li>
                <li>点击顶部固定操作栏的<strong>「保存」</strong>即可立即生效。</li>
              </ol>
              <p>更多角色管理技巧见 <a href="#/agents">Agent 角色管理指南 →</a></p>
            </div>
          </div>
        </div>

        <h2 id="step-3">第三步：选择工作区与访问权限模式</h2>
        <div class="stepper">
          <div class="step-card">
            <span class="step-num">3</span>
            <div class="step-body">
              <h3>打开你的项目目录，并明确 AI 的操作边界</h3>
              <div class="step-path">顶栏工作区按钮 / 左侧栏 → 打开工作区；设置 → 通用 → 访问模式</div>
              <p>ChatAnyTime 以<strong>工作区（Workspace）</strong>为边界管理代码读取、编辑、终端命令与项目级记忆。你也可以在 <strong>设置 → 通用 → 默认工作区</strong> 中预设一个日常目录，这样新建话题无需每次重新选文件夹。</p>
              <div class="table-wrap">
                <table>
                  <thead>
                    <tr><th>访问模式</th><th>行为说明</th><th>推荐场景</th></tr>
                  </thead>
                  <tbody>
                    <tr><td><strong>只读（read-only）</strong></td><td>仅允许读文件与搜索，禁止修改文件与执行写入类命令</td><td>代码审计、学习陌生仓库、架构分析</td></tr>
                    <tr><td><strong>每次询问（ask）</strong></td><td>每次写入文件、执行命令或越界读取都会弹出权限确认卡</td><td>初次使用、处理敏感或高风险目录</td></tr>
                    <tr><td><strong>工作区访问（workspace）</strong></td><td>当前工作区内的文件写入自动放行，终端命令与工作区外路径仍会询问</td><td><strong>日常开发最推荐</strong>，效率与安全兼顾</td></tr>
                    <tr><td><strong>完全访问（full）</strong></td><td>工作区内外读写与命令全自动放行（仍受钩子拦截保护）</td><td>需要频繁改全局配置或跨目录联调的可信项目</td></tr>
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        </div>

        <h2 id="step-4">第四步：发出第一条对话并串联高效工具</h2>
        <div class="stepper">
          <div class="step-card">
            <span class="step-num">4</span>
            <div class="step-body">
              <h3>在输入框试试这些高效动作</h3>
              <div class="step-path">主对话区底部输入框</div>
              <ul>
                <li><strong>随时切模型 / 切角色</strong>：直接在输入框工具条里切换当前会话使用的模型、思考等级或 Agent 角色。</li>
                <li><strong>行内芯片精准引用</strong>：输入 <code>@</code> 引用工作区文件/目录，输入 <code>/</code> 呼出 <code>/skill:</code> 技能或自定义斜杠命令，所有芯片按输入顺序与文字自然混排，发送后在消息气泡中原位展示。</li>
                <li><strong>粘贴图片或拖入文件</strong>：直接截图 <code>Ctrl+V</code> 粘贴到输入框，或从工作区拖入文件作为上下文。</li>
                <li><strong>打开底部「待办」与「记忆」坞</strong>：实时查看 AI 拆解的任务清单、正在跑的后台终端，以及本项目的长期记忆条目。</li>
                <li><strong>把成果沉淀进作品墙</strong>：让 AI 帮你做一个 HTML 工具、数据库看板或独立桌面面板，完成后说一句「发布到作品墙」，以后打开应用就能一键运行或打包分享给同事。</li>
              </ul>
            </div>
          </div>
        </div>

        <div class="callout tip">
          <div class="callout-title">接下来推荐阅读</div>
          <p>完成初始化后，建议按你的使用重点浏览：<a href="#/workspace">对话工作区与行内芯片</a> · <a href="#/gallery">作品墙与作品市场</a> · <a href="#/webhooks">Webhook 自动审查</a> · <a href="#/updates-runtime">更新与离线运行环境</a>。</p>
        </div>
      `
    },

    /* ==================== 3. 通用设置与权限体系 ==================== */
    general: {
      id: "general",
      group: "基础与日常工作流",
      title: "通用设置与权限体系",
      keywords: ["通用", "权限", "访问模式", "能力总闸", "默认工作区", "视觉识别", "jev", "快捷键", "思考过程", "作品墙开关", "自动压缩", "compaction", "安全超时"],
      html: `
        <h1>通用设置与权限体系</h1>
        <p class="doc-lead">
          <strong>设置 → 通用</strong> 集中管理应用级的默认参数、上下文自动压缩策略、安全权限闸口、全局能力开关与快捷操作，顶部支持按分区快速锚点跳转；所有设置页保存后均原地提示「已保存」，不再强制关闭弹窗。
        </p>

        <h2 id="dialog-permissions">对话、权限与 Shell 护栏</h2>
        <ul>
          <li><strong>默认模型与默认思考等级</strong>：当所选 Agent 角色未单独指定模型时，新建会话将自动采用这里的全局默认模型与思考等级（如 <code>off</code> / <code>low</code> / <code>medium</code> / <code>high</code>）。</li>
          <li><strong>默认访问模式</strong>：决定新会话启动时的权限级别（只读 / 每次询问 / 工作区访问 / 完全访问）；你也可以在单条会话内按需临时调整。权限被拒时系统会准确区分「模式限制 / 审批超时 / 用户取消 / 主动拒绝」，避免 AI 误判反复弹窗。</li>
          <li><strong>Shell 执行安全护栏</strong>：主会话、子智能体与团队成员共用统一的命令护栏——当模型未传超时参数时自动附加 <strong>300 秒</strong>安全兜底上限；Windows Git Bash（MSYS2）下自动拦截直接遍历 <code>/proc/registry</code> 或未排除 <code>/proc</code> 的 <code>find /</code>，防止虚拟注册表遍历导致句柄泄露或挂死。</li>
          <li><strong>钩子硬拦截</strong>：即便处于高权限模式，你依然可以通过 <a href="#/automation-hooks-usage#hooks">钩子 Hooks</a> 的 <code>block</code> 规则硬拦截危险命令（如 <code>git push --force</code>）。</li>
        </ul>

        <h2 id="auto-compaction">上下文自动压缩策略</h2>
        <p>在 <strong>设置 → 通用 → 上下文自动压缩</strong> 中，可以直接在应用层精细控制长对话的自动摘要策略，<strong>保存后立即对所有活跃会话生效</strong>（无需重建会话，也不改写底层 Pi <code>settings.json</code>）：</p>
        <ul>
          <li><strong>启用自动压缩</strong>：默认开启；关闭后不再按阈值自动压缩，但仍可随时在对话中输入 <code>/compact</code> 或通过上下文中心手动触发。</li>
          <li><strong>三种触发方式</strong>：
            <div class="table-wrap">
              <table>
                <thead>
                  <tr><th>触发方式</th><th>说明</th><th>适用场景</th></tr>
                </thead>
                <tbody>
                  <tr><td><strong>跟随 Pi 默认</strong></td><td>沿用 Pi SDK / <code>~/.pi/agent/settings.json</code> 原生配置（默认预留 16,384 tokens）</td><td>习惯默认行为或已有手写 Pi 配置文件</td></tr>
                  <tr><td><strong>按窗口占比触发</strong></td><td>在 <code>40%–95%</code> 间自选比例（默认 80%），自动按当前模型上下文窗口换算（如 200k 窗口约在 160k、1M 窗口约在 800k 触发）</td><td><strong>最推荐</strong>，同时混用 64k、200k 与 1M 大窗口模型时无需反复改数值</td></tr>
                  <tr><td><strong>按固定预留空间触发</strong></td><td>按 <code>contextWindow − 预留空间</code> 计算触发点；小窗口模型会自动保留至少 10% 可用空间防止反复压缩</td><td>希望给输出或工具回执固定留出大容量缓冲</td></tr>
                </tbody>
              </table>
            </div>
          </li>
          <li><strong>保留最近上下文（tokens，可选）</strong>：指定压缩时尽量原样保留的最近消息长度（留空沿用 Pi 默认 20,000 tokens），自动压缩与手动 <code>/compact</code> 均生效。</li>
        </ul>

        <h2 id="default-workspace">默认工作区与界面开关</h2>
        <ul>
          <li><strong>默认工作区</strong>：可指定一个固定目录作为未选工作区时新话题的默认落点；留空时使用内置 <code>workspace-default</code> 目录，开箱即聊。</li>
          <li><strong>展示思考过程</strong>：控制对话流中是否展示推理模型的思考链（Thinking）折叠区。</li>
          <li><strong>空会话首屏显示作品墙</strong>：开启后，打开空白新话题时主区域直接呈现你的作品墙与作品市场；关闭则显示简洁欢迎页。</li>
        </ul>

        <h2 id="capability-switches">能力总闸（全局下架开关）</h2>
        <p>ChatAnyTime 对高影响能力采用「<strong>总闸 + 细粒度开关</strong>」双保险，关闭状态下<strong>零工具注册、零前缀 Token 开销</strong>：</p>
        <div class="table-wrap">
          <table>
            <thead>
              <tr><th>总闸项</th><th>控制的工具族</th><th>生效规则与说明</th></tr>
            </thead>
            <tbody>
              <tr><td><strong>浏览器自动化</strong></td><td><code>browser_*</code></td><td>开启后 AI 可在内置浏览器（含后台宿主标签）中打开网页、点击表单、提取内容与截图。</td></tr>
              <tr><td><strong>SSH 远程操作</strong></td><td><code>ssh_*</code></td><td>仅控制 AI 工具；关闭后不影响你自己在右侧 SSH 面板中手动连接主机。子项可配「自动信任新主机指纹」与「允许 AI 传入密码」（默认关闭）。</td></tr>
              <tr><td><strong>电脑控制</strong></td><td><code>computer_*</code></td><td>桌面级窗口操作能力（7 个工具 + 常驻 Python Worker）。<strong>总闸开启后，还必须在具体会话顶栏显式开启</strong>才会向模型注入工具，防止普通对话误触桌面。</td></tr>
            </tbody>
          </table>
        </div>

        <h2 id="vision-fallback">视觉识别（图片兜底）</h2>
        <p>当你正在使用纯文本模型（如某些代码专用或轻量推理模型），但又想在对话里发截图时：</p>
        <ol>
          <li>在 <strong>设置 → 通用 → 视觉识别（图片兜底）</strong> 中启用开关。</li>
          <li>选择一个已配置且支持图片输入（<code>imageInput</code>）的多模态模型作为视觉助手。</li>
          <li>（可选）填写自定义识图提示词，例如要求优先提取报错堆栈或 UI 布局信息。</li>
        </ol>
        <p>启用后，图片仍会完整保留在你的对话记录中；遇到不支持图片的模型时，系统会在传输层自动处理并引导其调用 <code>recognize_images</code> 工具读图。</p>

        <h2 id="jev-quick-decision">Jev 快速决策（实验性）</h2>
        <p>集成 TypeSafe System One（Jev）快速结构化决策能力，默认关闭（关闭状态下<strong>零 Token 前缀开销</strong>）。如需试用，可在通用页展开「Jev 快速决策」卡片，配置端点、API 密钥（独立安全保存）、模型与最大步数，并点击「测试连接」验证连通性。</p>

        <h2 id="shortcuts-card">快捷键总览</h2>
        <p>通用页底部内置了窗口内快捷键与全局呼出热键开关（<code>Ctrl+Shift+Space</code> 随时从任意系统窗口唤回 CA 命令面板）。完整快捷键列表见 <a href="#/reference-faq#shortcuts">快捷键速查表 →</a></p>
      `
    },

    /* ==================== 4. 对话工作区与协作体验 ==================== */
    workspace: {
      id: "workspace",
      group: "基础与日常工作流",
      title: "对话工作区与协作体验",
      keywords: ["会话", "分屏", "上下文", "待办", "todo", "计划模式", "plan", "回滚", "checkpoint", "气泡", "div", "中止", "行内芯片", "引用"],
      html: `
        <h1>对话工作区与协作体验</h1>
        <p class="doc-lead">
          ChatAnyTime 的核心工作区围绕「多任务并行不卡顿、长对话不丢历史、精准上下文引用、改动可控可回滚」设计，让你像使用 IDE 一样高效地与 AI 协作。
        </p>

        <h2 id="multi-session">多会话并行与侧栏管理</h2>
        <ul>
          <li><strong>真正的后台并行</strong>：切换话题不会中止正在生成的会话——每个活跃会话在后台独立运行。你可以让 A 话题跑测试重构，同时切到 B 话题写方案。</li>
          <li><strong>「运行中」与「已完成」分区</strong>：后台正在跑的普通话题和自动化任务会醒目地出现在顶部「运行中」区；后台刚跑完的会话会归入「已完成」分区，点进去查看后自动消红点，不错过任何异步结果。</li>
          <li><strong>全文会话搜索</strong>：左侧栏支持按标题与历史消息内容分块索引搜索过往话题，并支持置顶与归档整理。</li>
          <li><strong>分屏协作（Split View）</strong>：点击顶栏分屏图标，可将主区拆成左右双对话窗格，两个窗格可绑定不同工作区与不同角色同步推进。</li>
        </ul>

        <h2 id="composer-tools">行内芯片输入栏与单步控制</h2>
        <ul>
          <li><strong>行内芯片编辑器与消息气泡原位渲染</strong>：输入框支持将 <code>@文件/目录</code>、<code>/skill:</code> 技能与自定义斜杠命令直接以<strong>行内芯片</strong>嵌入文字之间，严格保持输入顺序。发送后，消息气泡会在原位渲染对应引用芯片，阅读语义更清晰；草稿按段持久化，编辑已发消息或排队消息时会自动无损还原芯片。</li>
          <li><strong>停止单条命令 vs 中止整轮回复</strong>：当 AI 执行的某个终端命令卡住（如误跑了监听服务），可在该工具卡片上点击<strong>「停止此命令」</strong>——这只会中断这一条命令并把结果交回给 AI 继续思考，而不会打断整个回答流程；点输入框旁的红色停止键则中止当前整轮回复。</li>
          <li><strong>交互式提问卡（Question Panel）</strong>：当 AI 需要你做方案二选一或多选确认时，会自动渲染结构化单选/多选卡，直接点选即可回复，省去长段打字。</li>
          <li><strong>上下文中心（Context Center）</strong>：点击输入栏左下角的上下文占比指示器，可查看当前会话 Token 构成（系统提示 / 工具定义 / 模型与 codemode 段 / 历史消息 / 附件），并支持手动触发上下文压缩（Compaction）或前往 <a href="#/general#auto-compaction">通用设置调整自动压缩阈值</a>。压缩仅精简发给模型的上下文，<strong>完整聊天历史永远保留在时间线里</strong>。</li>
          <li><strong>待办与记忆坞（Panel Dock）</strong>：锚定在输入栏底部，一键弹出当前会话的 <strong>Todo 待办清单</strong>（含正在执行的后台终端）与<strong>长期记忆列表</strong>，不再遮挡正文。</li>
        </ul>

        <h2 id="plan-checkpoint">计划模式（Plan Mode）与单文件回滚（Checkpoint）</h2>
        <h3>计划模式：先对齐方案，再动手写代码</h3>
        <p>处理跨模块重构或架构设计时，可让 AI 进入计划模式起草实施文档。AI 完成方案并调用 <code>exit_plan_mode</code> 后，系统会弹出审核界面，提供 <strong>4 个清晰出口</strong>：</p>
        <ol>
          <li><strong>批准实施</strong>：将方案归档到 <code>&lt;工作区&gt;/docs/plans/</code>，并在当前会话立刻开始执行。</li>
          <li><strong>移交新会话</strong>：归档方案并自动新开一个干净上下文的话题按计划实施，避免前期调研占用窗口。</li>
          <li><strong>保留文档不实施</strong>：仅保存方案文档，暂不改代码。</li>
          <li><strong>不批准（附修改意见）</strong>：打回给 AI 按你的补充意见继续修订。</li>
        </ol>

        <h3>单文件回滚（Checkpoint）</h3>
        <p>每当 AI 修改工作区里已存在的文件前，系统会自动留存文件级快照。如果你对某次修改不满意，可以直接在改动记录上点击<strong>「回滚该文件」</strong>，精准恢复单文件到改前状态，不回卷对话记录、也不影响其它已完成的文件。</p>

        <h2 id="div-bubble">Div 气泡模式（富排版回复）</h2>
        <p>在 <strong>设置 → Agent 角色 → 对话行为</strong> 中可为每个角色独立配置 Div 气泡模式：</p>
        <ul>
          <li><strong>关闭（off）</strong>：标准 Markdown 流式排版，适合高频代码交互。</li>
          <li><strong>智能判断（auto）</strong>：普通问答走 Markdown，适合卡片/对比/总结展示时自动使用结构化排版气泡。</li>
          <li><strong>始终开启（always）</strong>：全部最终回复都以精美排版的 HTML 卡片气泡呈现，并自动适配当前浅色/深色主题变量（注意：交互式内联微件会自动提升至顶层渲染，不嵌套在气泡内；IM 通道会话则自动回退标准文本/Markdown 卡片）。</li>
        </ul>
      `
    },

    /* ==================== 5. 右侧预览、浏览器与绘图 ==================== */
    preview: {
      id: "preview",
      group: "基础与日常工作流",
      title: "右侧预览、浏览器与绘图",
      keywords: ["浏览器", "预览", "drawio", "流程图", "终端", "pty", "markdown", "office", "artifact", "选区引用", "书签", "代码高亮", "标签操作", "中键关闭"],
      html: `
        <h1>右侧预览、浏览器与绘图</h1>
        <p class="doc-lead">
          右侧多标签预览区把网页浏览、代码阅读、文档表格、架构绘图、交付报告、委派记录与本地终端无缝集成在对话旁边，让你不必在十几个桌面窗口之间来回切屏。
        </p>

        <h2 id="preview-tabs">多标签管理与快捷操作</h2>
        <p>随着同时打开的文件、网页、终端与任务报告增多，右侧标签栏支持完整的浏览器级标签操作：</p>
        <ul>
          <li><strong>标签右键菜单</strong>：任意标签右键均可执行<strong>关闭 / 关闭其他 / 关闭左侧 / 关闭右侧 / 全部关闭</strong>（带数量提示与首尾智能置灰）；文件类标签将标签操作置顶，下方紧接文件级动作。</li>
          <li><strong>中键直关 &amp; 末端菜单</strong>：鼠标中键点击标签直接关闭；当打开 ≥ 2 个标签时，标签条末端自动出现操作下拉按钮。</li>
          <li><strong>智能资源回收</strong>：批量关闭标签会自动清理对应浏览器原生视图、本地终端 PTY 与 SSH 连接；若某个浏览器标签归属正在运行的后台自动化任务，关闭标签仅摘除前台视图，自动迁回后台宿主继续执行不中断。</li>
        </ul>

        <h2 id="builtin-browser">内置浏览器（Ctrl+Shift+B）</h2>
        <ul>
          <li><strong>完整 Chromium 浏览体验</strong>：支持多标签、地址栏导航、前进/后退/刷新、书签收藏与下载管理，本地作品墙网页也默认在这里运行。</li>
          <li><strong>移动端 / 多设备视口模拟</strong>：地址栏右侧可一键切换桌面、平板与手机视口宽度，调试响应式前端页面非常顺手。</li>
          <li><strong>划词选区一键引用</strong>：在预览文档或网页里选中任意段落，会浮出快捷引用条，一键将所选内容带来源地引用到左侧对话输入框中让 AI 解释或改写。</li>
          <li><strong>与 AI 协同操作</strong>：在通用设置开启「浏览器自动化」后，AI 可直接接管页面或在后台宿主标签中静默执行巡检、填表与采集；下载文件自动归档到当前会话工作区并防止并发同名覆盖。</li>
        </ul>

        <h2 id="doc-artifact-preview">多格式文件、代码与 Artifact 预览</h2>
        <div class="table-wrap">
          <table>
            <thead>
              <tr><th>内容类型</th><th>支持能力</th></tr>
            </thead>
            <tbody>
              <tr><td><strong>源码与配置文件</strong></td><td>自动识别常见语言与无后缀/特殊配置文件（如 <code>.env.*</code> / <code>Dockerfile.*</code> / <code>nginx.conf</code> / <code>patch</code> / <code>mts</code> / <code>http</code>）；大文件采用<strong>首块 250 行同步高亮 + 其余按帧分块渐进高亮</strong>，超长单行压缩代码自动降级防卡顿。</td></tr>
              <tr><td><strong>Markdown 与任务报告</strong></td><td>支持实时渲染预览、右侧大纲导航、数学公式（KaTeX）、Mermaid 图表放大弹窗、所见即所得编辑，以及后台自动化 / 个人总控的<strong>交付报告原地预览</strong>与<strong>子代理完整委派记录</strong>。</td></tr>
              <tr><td><strong>Office 与大数据表格</strong></td><td>直接预览 <code>.docx</code>（Word）、<code>.xlsx</code>（Excel，支持虚拟滚动流畅浏览大表）与 <code>.pptx</code>（演示文稿），无需切外部软件。</td></tr>
              <tr><td><strong>HTML / SVG Artifact</strong></td><td>AI 生成的交互式原型、数据可视化或完整 HTML/SVG 文档在沙箱预览中安全渲染，并支持即时刷新。</td></tr>
              <tr><td><strong>图片与代码 Diff</strong></td><td>图片支持灯箱缩放浏览；代码变更与后台交付物支持结构化 Diff 对比视图。</td></tr>
            </tbody>
          </table>
        </div>

        <h2 id="offline-drawio">内置离线 Draw.io 绘图引擎</h2>
        <p>ChatAnyTime 随安装包内置了完整的离线 <strong>draw.io（diagrams.net）</strong> 前端引擎，无需联网即可：</p>
        <ul>
          <li>直接在右侧预览并编辑工作区里的 <code>.drawio</code> / <code>.drawio.svg</code> 架构图、流程图、泳道图与 ER 图；</li>
          <li>结合内置技能 <code>/skill:drawio</code>，让 AI 按规范生成带自动布局校验的流程图，并在右侧打开实时微调。</li>
        </ul>

        <h2 id="builtin-terminal">真 PTY 内置终端</h2>
        <p>右侧栏可随时新建本地交互式终端标签（基于真 PTY + xterm.js）：</p>
        <ul>
          <li>支持完整 ANSI 色彩、交互式 CLI（如 vim / git rebase / npm dev）以及 Nerd Font 图标字体显示；</li>
          <li>开启壁纸与面板透明度时，终端与 SSH 终端底色自动跟随面板透明度（带 60% 最低不透明度保障可读性）；</li>
          <li>你在内置终端中亲手输入的命令<strong>直接以本机用户身份执行，不经过 AI 权限确认门</strong>，与 AI 工具命令清晰隔离。</li>
        </ul>
      `
    },

    /* ==================== 6. 外观与主题定制 ==================== */
    appearance: {
      id: "appearance",
      group: "基础与日常工作流",
      title: "外观与主题定制",
      keywords: ["外观", "主题", "主题商店", "图卡工坊", "暗黑", "深色", "壁纸", "毛玻璃", "css", "密度", "圆角", "透明度", "主题创作"],
      html: `
        <h1>外观与主题定制</h1>
        <p class="doc-lead">
          前往 <strong>设置 → 外观</strong>，通过简洁的 4 张核心卡片与独立的<strong>主题商店弹窗</strong>，即可自由定制 ChatAnyTime 的明暗模式、随包官方皮肤、自定义 CSS 主题包、界面密度与壁纸毛玻璃透明度。
        </p>

        <h2 id="theme-basics">外观页四张核心卡片</h2>
        <ul>
          <li><strong>默认主题与明暗模式</strong>：支持浅色、深色与「跟随系统」，启动窗口背景色自动匹配，告别白屏闪烁。</li>
          <li><strong>主题商店入口</strong>：点击进入独立的<strong>主题商店</strong>弹窗浏览、即时预览、应用与导入自定义皮肤。</li>
          <li><strong>界面微调</strong>：按屏幕尺寸与阅读偏好调节界面紧凑/舒适密度、组件圆角与对话阅读气泡样式。</li>
          <li><strong>透明度与壁纸毛玻璃</strong>：独立调节气泡透明度、面板透明度与背景模糊度（均持久化保存；本地终端与 SSH 终端底色同样跟随面板透明度，并在 60% 下限处自动兜底保持文字清晰）。</li>
        </ul>

        <h2 id="theme-store">独立「主题商店」与内置官方主题「图卡工坊」</h2>
        <ul>
          <li><strong>所见即所得，安心试色</strong>：主题商店卡片并排展示浅色 / 深色壁纸与对应气泡配色。点选任意主题卡片会<strong>即时在主界面生效预览</strong>，点击<strong>「应用」</strong>才正式落盘；点击取消、遮罩层或按 <kbd>Esc</kbd> 会完整回滚到应用前的皮肤。</li>
          <li><strong>内置官方主题「图卡工坊」</strong>：随安装包内置的明暗双模式全套结构主题，采用只读随包资产作用域（无需向用户目录复制壁纸资源），开箱即可体验完整定制质感。</li>
          <li><strong>一键导入 CSS / 主题目录</strong>：在主题商店内直接导入单个 <code>.css</code> 主题文件或包含壁纸/字体的完整主题目录。自定义主题资产以真实静态文件存放在 <code>&lt;agentDir&gt;/pidesktop-themes/</code> 下并经本地专用协议加载（不膨胀 <code>settings.json</code>，单文件上限 8MB、单主题上限 32MB、CSS 上限 512KB）。</li>
          <li><strong>稳定主题契约</strong>：界面关键区域与控件均带有登记在权威契约中的 <code>data-pane</code> / <code>data-control</code> 语义钩子，确保跨版本高兼容性。</li>
        </ul>

        <div class="callout tip">
          <div class="callout-title">让 AI 帮你设计专属主题</div>
          <p>ChatAnyTime 内置了<strong>「主题创作器」技能</strong>（<code>/skill:pidesktop-theme-creator</code>）。只要在对话里说「帮我做一套赛博青绿 / 暖纸手账风格的 CA 主题」，AI 就会按照官方主题契约编写、校验对比度并帮你生成可直接导入主题商店的皮肤包。</p>
        </div>
      `
    },

    /* ==================== 7. 更新与运行环境（新增） ==================== */
    "updates-runtime": {
      id: "updates-runtime",
      group: "基础与日常工作流",
      title: "更新与运行环境",
      badge: "新增",
      keywords: ["更新", "自动更新", "pkgstore", "内网更新", "运行环境", "扩展包", "git", "bash", "python", "node", "npm", "离线环境", "电脑控制依赖"],
      html: `
        <h1>更新与运行环境</h1>
        <p class="doc-lead">
          前往 <strong>设置 → 更新与环境</strong>（或点击侧栏底部版本/更新胶囊直达），可以在内网/离线环境中一站式完成 <strong>CA 客户端自动更新</strong>与 <strong>Git / Python / Node 离线运行环境</strong>的体检和按需安装。
        </p>

        <h2 id="intranet-update">PkgStore 内网自动更新</h2>
        <p>面向企业无外网或受限网络团队，ChatAnyTime 支持对接团队自建的 <strong>PkgStore</strong> 内网安装包仓库：</p>
        <ol>
          <li>在 <strong>设置 → 更新与环境</strong> 填入管理员提供的 <strong>PkgStore 服务地址</strong>（如 <code>http://10.0.0.10:9000</code>），按需调整主程序包名（默认 <code>ChatAnyTime</code>）与运行环境包前缀（默认 <code>ChatAnyTime-Runtime</code>），点击<strong>「测试连接」</strong>确认 <code>/healthz</code> 正常。</li>
          <li>开启<strong>启动后静默检查更新</strong>（默认开启）。检测到新版本时，左侧栏与设置页底部会自动显示版本提示徽标。</li>
          <li>点击一键下载更新：支持断点续传流式下载与 <strong>SHA-256 完整性校验</strong>，校验通过后直接拉起安装程序完成升级。</li>
        </ol>

        <h2 id="runtime-pack">本机环境体检与按组件离线运行环境</h2>
        <p>每次打开「更新与环境」页，CA 会实时探测本机 6 项核心依赖的可用状态（标注「系统已安装 / 扩展包提供 / 未检测到」），并按 <strong>3 个独立组件</strong>拆分，支持<strong>按需单独安装、独立升级或移除</strong>：</p>
        <div class="table-wrap">
          <table>
            <thead>
              <tr><th>独立组件</th><th>包含工具</th><th>核心用途</th></tr>
            </thead>
            <tbody>
              <tr><td><strong>Git + Bash</strong></td><td><code>git</code>、裁剪版 Git for Windows <code>bash.exe</code></td><td>AI 默认 <code>bash</code> 命令工具、Worktree 隔离审查、代码对比与版本控制。</td></tr>
              <tr><td><strong>Python 3 + 电脑控制依赖</strong></td><td><code>python</code>、<code>pywin32</code> / <code>Pillow</code> / <code>uiautomation</code></td><td>桌面控制常驻 Worker、Skill/主题自检脚本、作品墙 Python <code>.venv</code>。</td></tr>
              <tr><td><strong>Node.js + npm</strong></td><td><code>node</code>、<code>npm</code> / <code>npx</code></td><td>JS/TS 脚本、离线 draw.io 布局校验、本地 stdio MCP 与 <code>.catapp</code> 依赖安装。</td></tr>
            </tbody>
          </table>
        </div>

        <h2 id="runtime-install-modes">两种安装方式与非侵入原则</h2>
        <ul>
          <li><strong>内网一键按需下载</strong>：配置 PkgStore 后，可点击「仅安装缺失/可更新组件」或针对单个组件分别安装、升级与卸载。</li>
          <li><strong>本地离线包导入</strong>：无 PkgStore 时，可直接导入本地 <code>.zip</code> 运行环境扩展包（若安装包放在 CA 主程序同目录，界面也会自动提示一键导入）。</li>
          <li><strong>热生效 &amp; 不覆盖系统环境</strong>：扩展包默认解压至 <code>%LOCALAPPDATA%\\ChatAnyTime\\runtime</code>，安装完成后<strong>立即热注入运行态</strong>无需重启软件；且组件路径始终<strong>追加到 PATH 尾部</strong>，绝不覆盖你在系统里原本配置好的 Git、Python 或 Node。</li>
        </ul>
      `
    },

    /* ==================== 8. 模型服务 ==================== */
    models: {
      id: "models",
      group: "模型与智能体体系",
      title: "模型服务（Providers & Models）",
      badge: "核心",
      keywords: ["模型", "provider", "api key", "中转站", "openai", "anthropic", "claude", "gemini", "上下文窗口", "思考等级", "imageInput", "启用此服务"],
      html: `
        <h1>模型服务（Providers &amp; Models）</h1>
        <p class="doc-lead">
          <strong>设置 → 模型服务</strong> 是使用 ChatAnyTime 的起点。你可以在这里同时接入多家官方模型服务商、企业私有网关或第三方聚合中转站，并对单个模型进行精细参数覆写。
        </p>

        <h2 id="provider-types">自定义服务商 vs 内置服务商（按需启用）</h2>
        <div class="card-grid cols-2">
          <div class="feature-card">
            <div class="feature-card-top"><span class="feature-card-tag">灵活扩展 · 默认启用</span></div>
            <h4>自定义服务商（+ 新增服务）</h4>
            <p>支持任意中转站、内网 LiteLLM / OneAPI / vLLM / Ollama。自定义名称、Base URL、默认 API 协议（OpenAI Completions / Responses / Anthropic Messages / Google GenAI）与密钥，一键「拉取模型」。</p>
          </div>
          <div class="feature-card">
            <div class="feature-card-top"><span class="feature-card-tag">官方预设 · 默认关闭</span></div>
            <h4>内置服务商</h4>
            <p>预置 OpenAI、Anthropic Claude、Google Gemini、DeepSeek 等官方端点与目录。<strong>内置服务商缺省处于停用状态</strong>，停用时在全部模型选择器中整组隐藏；需要使用时先勾选「启用此服务」、填密钥并勾选模型保存即可。</p>
          </div>
        </div>

        <div class="callout info">
          <div class="callout-title">内置服务「启用此服务」总开关</div>
          <p>未启用（左栏带「已停用」徽标）的内置服务商不会出现在顶栏选择器、角色配置、子智能体、个人总控、自动化任务、面板 AI 或手机端远程的下拉列表中，让模型列表始终清爽聚焦。取消勾选「启用此服务」后，已保存的密钥仍可安全留存，随时重新勾选恢复。</p>
        </div>

        <h2 id="custom-provider">添加自定义服务商的标准步骤</h2>
        <ol>
          <li>打开 <strong>设置 → 模型服务</strong>，点击左侧服务商栏底部的<strong>「+ 新增服务」</strong>。</li>
          <li>填写<strong>服务名称</strong>（例如「公司内部网关」或「我的中转站」）。</li>
          <li>填写<strong>接口地址（Base URL）</strong>，注意通常需包含协议与版本前缀（如 <code>https://api.example.com/v1</code>）。</li>
          <li>选择该网关使用的<strong>默认 API 协议</strong>（多数聚合站选 <code>openai-completions</code>；Claude 专属转发选 <code>anthropic-messages</code>）。</li>
          <li>填入 <strong>API 密钥</strong>（密钥仅安全保存在本机运行态，绝不随对话日志外泄）。</li>
          <li>点击<strong>「拉取模型」</strong>自动从服务端获取可用模型列表；如果服务端未开放 <code>/models</code> 接口，可在右侧直接<strong>手动添加模型 ID</strong>。</li>
          <li>勾选你日常要用的模型（避免下拉列表过长），点击底部<strong>「保存设置」</strong>（保存后原地显示「已保存」，弹窗保持打开便于继续配置其他服务）。</li>
        </ol>

        <h2 id="model-overrides">单模型精细配置（铅笔编辑按钮）</h2>
        <p>在「可用模型」列表中，点击任意模型行右侧的<strong>铅笔图标</strong>，可以对目录默认值进行精准覆写：</p>
        <ul>
          <li><strong>上下文窗口（Context Window）与最大输出（Max Tokens）</strong>：当新模型发布或中转站限额不同时手动修正，修改会自动同步到新建会话、切模型、恢复会话、自动压缩换算与子智能体调用全链路。</li>
          <li><strong>图片输入能力（Image Input）</strong>：显式声明该模型是否原生支持多模态看图。标记关闭的模型在遇到图片附件时会自动触发 <a href="#/general#vision-fallback">视觉识别兜底</a>。</li>
          <li><strong>单模型 API 协议</strong>：同一聚合站下，可为个别模型单独覆盖协议（例如 GPT 走 OpenAI 协议、Claude 走 Anthropic 协议）。</li>
          <li><strong>思考等级映射（Thinking Level Map）</strong>：为支持推理力度的模型自定义各档思考等级对应的底层参数。</li>
        </ul>

        <div class="callout warn">
          <div class="callout-title">常见排查：为什么下拉框里找不到刚加的模型？</div>
          <p>请确认三件事：① 若是<strong>内置官方服务商</strong>，顶部的<strong>「启用此服务」</strong>开关已勾选；② 在「可用模型」列表中，该模型左侧的<strong>复选框已勾选启用</strong>；③ 已点击底部<strong>「保存设置」</strong>按钮（直接点取消会回滚未保存的草稿）。</p>
        </div>
      `
    },

    /* ==================== 9. Agent 角色管理 ==================== */
    agents: {
      id: "agents",
      group: "模型与智能体体系",
      title: "Agent 角色管理",
      badge: "核心",
      keywords: ["agent", "角色", "助手", "人设", "系统提示词", "头像", "工具权限", "技能覆盖", "归档"],
      html: `
        <h1>Agent 角色管理</h1>
        <p class="doc-lead">
          角色（Agent Profile）决定了 AI 「是谁、用什么模型、懂哪些技能、能动哪些工具」。把不同工作场景拆分成清晰的角色，能显著降低系统提示词负担并提升回答准确率。
        </p>

        <h2 id="agent-cards">角色编辑器的 6 张配置卡片</h2>
        <p>进入 <strong>设置 → Agent 角色</strong>，左侧管理角色列表（带「使用中」徽标与搜索框，支持新建、复制与归档），右侧分为 6 个清晰分区，顶部固定保存条随时落盘：</p>
        <div class="table-wrap">
          <table>
            <thead>
              <tr><th>配置卡片</th><th>核心字段</th><th>配置建议</th></tr>
            </thead>
            <tbody>
              <tr><td><strong>1. 身份</strong></td><td>角色名称、简介、自定义头像（本地上传图片）</td><td>起直观好辨认的名字，如「前端架构师」「周报助手」「运维专家」。</td></tr>
              <tr><td><strong>2. 人格与系统提示词</strong></td><td>System Prompt 文本</td><td>写清角色定位、输出格式偏好、硬性约束（如「修改代码前必须先读相关测试」），保持精炼稳定以最大化提示词缓存命中率。</td></tr>
              <tr><td><strong>3. 对话行为</strong></td><td>默认模型、默认思考等级、Div 气泡模式</td><td>给轻量任务角色配快速便宜的模型，给攻坚研发角色配强推理模型与 <code>high</code> 思考等级。</td></tr>
              <tr><td><strong>4. 技能（Skill）</strong></td><td>搜索过滤 + 全选 / 全不选 / 恢复默认</td><td>仅勾选该角色相关的 Skill（注意：在全局「Skill」页停用的技能不会对任何角色生效）。</td></tr>
              <tr><td><strong>5. 扩展能力</strong></td><td>浏览器 / SSH / 各 MCP Server 角色级开关</td><td>按最小权限原则分配，例如写作角色可以关闭 SSH 与数据库 MCP。</td></tr>
              <tr><td><strong>6. 内建工具权限</strong></td><td><code>read</code> / <code>bash</code> / <code>powershell</code> / <code>edit</code> / <code>write</code> / <code>grep</code> / <code>find</code> / <code>ls</code></td><td>纯分析/评审角色只保留只读工具（<code>read</code>/<code>grep</code>/<code>find</code>/<code>ls</code>）；Windows 下 <code>powershell</code> 默认关闭，有需要再手动勾选。</td></tr>
            </tbody>
          </table>
        </div>

        <h2 id="agent-best-practices">角色规划实战建议</h2>
        <ul>
          <li><strong>一专多能，而非万能大杂烩</strong>：给一个角色挂载几十个无关 MCP 和 Skill 会拉长请求前缀并分散注意力；按「开发 / 审查 / 写作 / 运维」拆分 3~5 个角色体验最好。</li>
          <li><strong>善用「复制角色」</strong>：先打磨好一个基础研发角色，再通过「复制」快速派生出不同项目或不同模型的变体。</li>
          <li><strong>与个人总控、Webhook 和 IM 协同</strong>：在 <a href="#/personal">个人总控</a> 里长期使用同一批角色后，系统会自动学习各工作区的常用助手 Top 3；将角色绑定给飞书通道或 Webhook 审查规则时，新建会话也会严格使用该角色的默认模型与工具权限。</li>
        </ul>
      `
    },

    /* ==================== 10. 子智能体与团队协作 ==================== */
    "subagents-team": {
      id: "subagents-team",
      group: "模型与智能体体系",
      title: "子智能体与团队协作",
      keywords: ["子智能体", "子代理", "subagent", "委派", "任务卡", "并发编组", "codex", "team", "团队", "lead", "任务看板", "协作"],
      html: `
        <h1>子智能体（Subagents）与团队协作（Team）</h1>
        <p class="doc-lead">
          当任务需要大规模代码调研、独立测试验证或多模块并行攻坚时，ChatAnyTime 提供两种多智能体协作机制：轻量委派型的<strong>子智能体（Subagent）</strong>，以及多成员编排型的<strong>团队模式（Team）</strong>。
        </p>

        <h2 id="builtin-subagents">内置子智能体与职责分工</h2>
        <p>在 <strong>设置 → 子智能体</strong> 中，开箱内置 4 个职责清晰的子智能体（支持为每个内置子智能体独立覆写执行模型与思考等级）：</p>
        <div class="table-wrap">
          <table>
            <thead>
              <tr><th>内置子智能体</th><th>权限类型</th><th>典型用途</th></tr>
            </thead>
            <tbody>
              <tr><td><code>explorer</code></td><td>只读调研</td><td>快速穿梭大仓库定位文件、梳理调用链与架构事实，不污染主会话上下文。</td></tr>
              <tr><td><code>code-reviewer</code></td><td>只读审查</td><td>按代码规范与缺陷清单独立审查改动，输出带行号证据的评审结论。</td></tr>
              <tr><td><code>tester</code></td><td>可写 / 执行</td><td>编写或补齐单元测试、运行验证脚本并回报详细失败诊断。</td></tr>
              <tr><td><code>general-purpose</code></td><td>全能可写</td><td>承接独立子模块的端到端实现任务。</td></tr>
            </tbody>
          </table>
        </div>

        <h2 id="delegation-cards">委派任务卡、并发编组与右侧完整记录</h2>
        <ul>
          <li><strong>独立任务卡（DelegationCard）</strong>：每次子代理委派在对话流中呈现为紧凑的任务卡，一眼看到子代理身份、运行状态、耗时、目标摘要与可展开的实时执行脉搏和结论报告，不再用冗长的工具日志刷屏。</li>
          <li><strong>并发编组总览</strong>：当主会话连续并发委派 ≥ 2 个子智能体时，界面会自动将它们聚合为<strong>并发编组总览</strong>（含整体进度条与网格抽屉），方便同时追踪多个并行调研或验证分支。</li>
          <li><strong>右侧预览「完整记录」标签</strong>：点击任务卡上的<strong>「查看完整记录」</strong>，会在右侧预览区新开独立标签页（支持多标签并排、全屏与主题毛玻璃），完整还原该子代理的全部对话消息、每步工具调用耗时、输出结果与代码 Patch。</li>
        </ul>

        <h2 id="custom-subagents">自定义子智能体与 Codex CLI 集成</h2>
        <ul>
          <li><strong>自定义子智能体</strong>：可在设置页直接管理，或编辑全局 <code>&lt;agentDir&gt;/pidesktop-subagents.json</code> / 项目 <code>&lt;工作区&gt;/.pidesktop-subagents.json</code> 定义专属子代理（含提示词、模型、可用工具与浏览器权限）。</li>
          <li><strong>轻量安全隔离</strong>：子智能体默认不继承主会话的钩子与 MCP，保持轻快干净；同时与主会话共享相同的 Git Bash 根遍历护栏与 300 秒缺省安全超时。</li>
          <li><strong>Codex CLI 接入</strong>：在「子智能体」设置页底部可配置本机已安装的 OpenAI Codex CLI 作为外部协同执行引擎，统一纳入委派工作流。</li>
        </ul>

        <h2 id="team-mode">多智能体团队模式（Team）</h2>
        <p>面对超大型特性开发（例如同时改后端接口、前端界面与自动化测试），可在会话内开启 <strong>Team 模式</strong>：</p>
        <ul>
          <li><strong>Lead 统一编排</strong>：由主会话担任 <code>Lead</code>，负责拆解任务、生成（spawn）多名团队成员、分配任务、必要时打断（interrupt）或重派（reassign）。</li>
          <li><strong>团队看板（Team Board）与协作图谱（Team Graph）</strong>：直观查看全部成员状态、任务依赖关系与实时产出，无需在终端里盲等。</li>
          <li><strong>状态一致性</strong>：团队任务列表采用原子快照更新，避免多成员并发抢单或状态覆盖。</li>
        </ul>
      `
    },

    /* ==================== 11. 个人总控 ==================== */
    personal: {
      id: "personal",
      group: "模型与智能体体系",
      title: "个人总控（Personal Mode）",
      keywords: ["个人总控", "总控", "personal", "项目路由", "派单", "工作区画像", "常用助手", "审批回传", "交付报告", "并行批次", "主线会话"],
      html: `
        <h1>个人总控（Personal Mode）</h1>
        <p class="doc-lead">
          如果你每天同时推进好几个代码仓库和日常事务，不想反复切工作区找话题，可以开启<strong>个人总控</strong>：用一个「主线总控助手」作为唯一总入口，结合<strong>工作区画像与常用助手学习</strong>智能派单，再把交付物清单与审批集中回传给你。
        </p>

        <h2 id="personal-workflow">个人总控怎么运作</h2>
        <ol>
          <li><strong>配置项目路由</strong>：在 <strong>设置 → 个人总控</strong> 中登记你的常用项目名称、关键词与本地工作区路径，并为每个项目指定默认承接的 Agent 角色与权限上限。</li>
          <li><strong>单一入口下达任务</strong>：在主线总控会话里用自然语言说「去项目 A 修一下登录超时，同时让项目 B 生成本周发版说明」。</li>
          <li><strong>自动拆单与并行派发</strong>：总控助手结合路由表与工作区画像，在对应工作区后台并发拉起子任务，并在顶部与抽屉展示<strong>并行批次汇聚进度</strong>。</li>
          <li><strong>统一审批与交付验收</strong>：后台任务触发权限确认或待拍板问题时会集中回传到主线视图（同一运行内已推送的拍板问题自动去重）；完工后在总控抽屉中直接查看<strong>交付物文件清单、代码 Diff 与完整 Markdown 交付报告</strong>。</li>
        </ol>

        <h2 id="dispatch-intel">派单智能：工作区画像与常用助手学习</h2>
        <p>个人总控内置确定性的本地派单智能引擎，<strong>不额外消耗 LLM 蒸馏成本、不污染系统提示词前缀</strong>：</p>
        <ul>
          <li><strong>自动工作区画像</strong>：快速探测仓库技术栈（Node / Electron+React / Python / Rust / Go / Java / HarmonyOS / 文档素材等）与 <code>AGENTS.md</code> / <code>README</code> 核心约束，帮总控一眼看清每个目录适合派给谁。</li>
          <li><strong>常用助手 Top 3 衰减学习</strong>：按历史派单结局（验收 / 打回 / 退单 / 秒取消）与 30 天半衰期权重自动统计各工作区的<strong>常用助手 Top 3</strong> 与近期热区目录；若某助手 24 小时内连续两次退单，会自动熔断降权避坑。</li>
          <li><strong>只读偏好视图 &amp; 一键预填路由</strong>：在 <strong>设置 → 个人总控</strong> 可查看「已学习的派单偏好」，一键按常用助手预填项目路由。统计数据独立原子落盘在 <code>dispatch-stats.json</code>，绝不混写 <code>settings.json</code>。</li>
        </ul>

        <h2 id="round-continuity">续跑轮次连续与失败收口</h2>
        <ul>
          <li><strong>续跑权限自动对齐</strong>：对旧任务打回重做（rework）或续跑时，后台会话权限会自动对齐当前命中的路由上限或全局上限，不再锁死首次派单时的旧模式。</li>
          <li><strong>旧失败自动收口 &amp; 轮次展示</strong>：当失败记录被新派单或续跑接替时，系统自动收口旧待恢复失败项并继承执行轮次（抽屉卡片展示「第 N 轮」），不再让过期失败记录堆积在「需我处理」列表里。</li>
        </ul>

        <h2 id="personal-channel-switch">与消息通道和 Webhook 的联动</h2>
        <ul>
          <li><strong>对外消息通道总开关</strong>（默认开启）：开启后飞书或自定义 IM 发来的消息可直接路由给个人总控遥控多项目；临时想专注本地工作时，一键关闭即可将全部通道置为挂起（<code>suspended</code>），重新打开瞬间恢复。</li>
          <li><strong>Webhook 触发器直连</strong>：在设置页可直接跳转到 <a href="#/webhooks"><strong>Webhook 触发器</strong></a>，让 Gitee / GitHub / GitLab 的代码推送与 PR 事件自动送入总控主线或静默分诊，在独立只读 Worktree 中完成代码审查并回传结论。</li>
        </ul>
      `
    },

    /* ==================== 12. 作品墙 Gallery ==================== */
    gallery: {
      id: "gallery",
      group: "工具、知识与扩展生态",
      title: "作品墙与作品市场（Gallery）",
      badge: "亮点",
      keywords: ["作品墙", "gallery", "发布", "网页", "服务", "面板", "panel", "桌宠", "图卡", "抽屉", "catapp", "作品市场", "打包", "导入", "依赖安装", "fork", "继续开发", "runTools"],
      html: `
        <h1>作品墙与作品市场（Gallery）</h1>
        <p class="doc-lead">
          AI 写出来的工具、数据库工作台、报表和桌面挂件，不该沉在聊天记录里被遗忘。<strong>作品墙</strong>把这些成果登记为「可反复一键运行、可打包分享、可从市场安装、可随时继续迭代」的桌面一等公民——你此刻阅读的这份产品手册，以及官方吉祥物<strong>「图卡桌面宠物」</strong>，都是随包内置运行在作品墙中的！
        </p>

        <h2 id="gallery-kinds">三种作品形态与随包内置作品</h2>
        <div class="card-grid">
          <div class="feature-card">
            <div class="feature-card-top"><span class="feature-card-tag">file · 网页</span></div>
            <h4>单页 / 静态网站</h4>
            <p>指向 HTML / 静态站点目录。点击「运行」自动通过本机 loopback 静态服务在内置浏览器打开，相对资源、Fetch、localStorage 全可用。</p>
          </div>
          <div class="feature-card">
            <div class="feature-card-top"><span class="feature-card-tag">server · 服务</span></div>
            <h4>全栈 / 后台服务</h4>
            <p>登记项目目录 + 启动命令 + 探活地址。进程由主进程后台托管（关掉浏览器标签也不杀进程），支持「打开页面（page）」和「纯后台进程（background）」两种模式。</p>
          </div>
          <div class="feature-card">
            <div class="feature-card-top"><span class="feature-card-tag">panel · 面板</span></div>
            <h4>独立桌面面板</h4>
            <p>脱离主界面独立存活的小窗口（放宽跨域，可直接调用无 CORS 接口），支持 3 种形态：<strong>标准窗口（window）</strong>、<strong>透明无边框桌宠（pet）</strong>、<strong>屏幕贴边抽屉（drawer）</strong>。</p>
          </div>
        </div>
        <p><strong>随包内置作品</strong>（只读随软件升级，支持一键<strong>派生 Fork 到工作区</strong>二次改造）：</p>
        <ul>
          <li><strong>ChatAnyTime 使用手册</strong>：离线三栏文档面板，支持全文检索、暗黑模式与进度清单。</li>
          <li><strong>图卡桌面宠物</strong>：透明无边框置顶桌宠（240×270），经 SSE 实时联动全会话状态，自动切换待机 / 思考 / 执行工具 / 完工庆祝 / 报错或待审批提醒 / 久置小憩 6 种表情，支持三档缩放与双击唤回主界面。</li>
        </ul>

        <h2 id="gallery-publish">发布、派生（Fork）与「继续开发」</h2>
        <ul>
          <li><strong>让 AI 一键发布（推荐）</strong>：AI 写完作品后，直接说「帮我发布到作品墙」，AI 会调用 <code>gallery_publish</code> 工具自动校验入口、截取 16:10 封面并登记。</li>
          <li><strong>手动登记与跨工作区筛选</strong>：在作品墙或顶栏「作品」下拉菜单点击<strong>「登记新作品」</strong>即可手动录入；作品墙清单跨工作区全局共享，支持按类型、标签、关键词与「仅当前工作区」筛选。</li>
          <li><strong>轻量化「继续开发」芯片</strong>：在卡片上点<strong>「继续开发」</strong>，系统会自动切到对应工作区并在输入框上方挂载一枚简洁的<strong>作品上下文芯片</strong>（不再往输入框灌长段手册），发送后在消息气泡内折叠为结构化卡片；改完重新发布会自动按同一 <code>appId</code> 原地更新，保留面板本地数据。</li>
          <li><strong>内置 / 托管作品派生（Fork）</strong>：想改造从作品市场装来的作品或随包内置作品？点击卡片上的<strong>「派生到工作区」</strong>即可复制一份可编辑副本到你的工作区自由迭代。</li>
        </ul>

        <h2 id="catapp-market"><code>.catapp</code> 分享打包、依赖自动安装与作品市场</h2>
        <ul>
          <li><strong>一键导出 <code>.catapp</code> 分享包</strong>：支持 <code>file</code> / <code>panel</code> / <code>server</code> 全类型打包分享。导出时自动推断打包根目录、排除 <code>node_modules</code> 与敏感文件、剥离本机路径与私有模型；还会自动扫描启动命令和脚本中的硬编码绝对路径（支持 <code>\${APP_DIR}</code> / <code>\${CWD}</code> 便携占位符），发现不可移植写法时支持<strong>一键 AI 修复</strong>。</li>
          <li><strong>安全预检与依赖自动安装</strong>：导入 <code>.catapp</code> 前自动执行只读安全预检（防 Zip Slip / 符号链接逃逸 / Zip Bomb、逐文件 SHA-256 校验、能力逐项勾选与启动命令显式信任）。若作品包含 <code>package.json</code>、<code>requirements.txt</code> 或 <code>pyproject.toml</code>，获得用户信任授权后可在导入阶段<strong>自动安装依赖</strong>（Python 默认创建独立 <code>.venv</code> 并自动注入运行时 <code>PATH</code>），弹窗实时展示安装阶段与日志尾部；导入的作品统一落盘至托管目录 <code>&lt;agentDir&gt;/pidesktop-gallery/apps/&lt;id&gt;/</code>，同 slug 覆盖升级自动复用 <code>appId</code> 保留面板存储。</li>
          <li><strong>作品市场（Gallery Market）与一键上架</strong>：切换到作品墙的<strong>「作品市场」</strong>Tab，即可浏览并一键安装团队分享的作品。支持配置任意内网/外网市场地址（兼容动态 REST API 与静态 <code>.json</code> 索引，仓库内置轻量自托管市场服务端 <code>services/gallery-market-server/</code>）；分享弹窗支持直接一键打包上架到动态市场。</li>
        </ul>

        <h2 id="panel-capabilities">面板作品的「平台底座能力」与原生 Tool Calling</h2>
        <p>独立面板（<code>kind: "panel"</code>）拥有固定本地持久化 origin（<code>pidesktop-file://w-&lt;id&gt;</code>，重启不丢 localStorage / IndexedDB，可在卡片点「数据…」查看占用或清空），通过引入零依赖虚拟脚本 <code>./__pidesktop_sdk.js</code> 即可按需使用 4 项受控底座能力（默认全关，零越权）与实时事件流：</p>
        <div class="table-wrap">
          <table>
            <thead>
              <tr><th>底座能力 / 通道</th><th>说明</th></tr>
            </thead>
            <tbody>
              <tr><td><code>ai.complete</code></td><td><strong>零 Key 流式推理 + 原生 Function Calling</strong>：无需填任何 API Key（密钥留在主进程），通过 <code>pidesktop.ai.stream</code> 与 <code>pidesktop.ai.runTools</code> 即可在面板里实现多轮自动工具调用（标准 JSON Schema 工具声明、思考签名透传、内置并发与频控护栏，支持为作品单独绑定默认模型与思考等级）。</td></tr>
              <tr><td><code>session.send</code></td><td>允许面板把整理好的内容一键写入主界面输入框（<code>pidesktop.composer.insert</code> 可挂载可展开的结构化上下文胶囊）或直接派发到新话题继续处理。</td></tr>
              <tr><td><code>workspace.onChange</code></td><td>可停靠项目微应用默认可订阅宿主工作区切换，配合「跟随工作区 / 锁定仓库」开关实现切项目自动联动。</td></tr>
              <tr><td><code>memory.read</code> / <code>memory.write</code></td><td>复用双库 SQLite FTS5 检索与三道防污染写入门禁，让面板读写项目与个人长期记忆。</td></tr>
              <tr><td>SSE 实时流 &amp; <code>gallery_panel_push</code></td><td>所有面板默认可订阅 <code>./__pidesktop_events</code> 实时状态（运行中会话、待审批、待提问），并接收主对话 AI 反向推送的结构化数据。</td></tr>
            </tbody>
          </table>
        </div>

        <h2 id="dockable-microapps">可停靠项目微应用与开发 / 发布双技能</h2>
        <p>窗口型面板（<code>kind: "panel"</code>，<code>mode: "window"</code>）默认<strong>停靠在右侧预览栏</strong>，与独立窗口共享同一个固定 origin（<code>pidesktop-file://w-&lt;id&gt;</code>）与本地桥接服务：支持按工作区钉选（切项目自动带出）、停靠 ⇄ 独立窗口无损互转、以及点击「↗ 送进对话」挂载可展开的上下文胶囊。桌宠（<code>pet</code>）与贴边抽屉（<code>drawer</code>）保持悬浮独立窗口。</p>
        <p>内置技能已拆分为职责清晰的两份：写代码/设计窄宽响应式与 SDK 接入前读 <strong><code>gallery-app-builder</code>（作品开发）</strong>；开发验收完准备登记或回发布时读 <strong><code>gallery-publish</code>（作品发布）</strong>。</p>

        <h2 id="services-board">运行中的服务看板</h2>
        <p>服务型作品或面板配套本地服务启动后，会在作品墙顶部的<strong>「运行中的服务」看板</strong>集中展示，支持查看实时输出日志、打开页面、重启与一键停止；应用退出时自动清理所有由平台启动的进程树，不留僵尸后台进程。</p>
      `
    },

    /* ==================== 13. 长期记忆 ==================== */
    memory: {
      id: "memory",
      group: "工具、知识与扩展生态",
      title: "长期记忆（Memory）",
      keywords: ["记忆", "memory", "项目库", "助手库", "sqlite", "fts5", "记忆中心", "memory_save", "memory_search"],
      html: `
        <h1>长期记忆（Memory）</h1>
        <p class="doc-lead">
          ChatAnyTime 内置 v5 原子级长期记忆系统（基于原生 SQLite + FTS5 全文检索），让 AI 真正记住你的代码库踩坑结论、架构决策与个人协作偏好，而不会因为开新话题就「失忆」。
        </p>

        <h2 id="dual-stores">双库清晰归属</h2>
        <div class="table-wrap">
          <table>
            <thead>
              <tr><th>记忆库</th><th>磁盘落点</th><th>该存什么</th></tr>
            </thead>
            <tbody>
              <tr><td><strong>项目记忆库</strong></td><td><code>&lt;工作区&gt;/.pidesktop/memory.db</code></td><td>项目架构决策、模块约定、踩坑复盘、真实实测结论（换任何角色进入该仓库都能共享读取）。</td></tr>
              <tr><td><strong>助手记忆库</strong></td><td><code>&lt;agentDir&gt;/pidesktop-memory/memory.db</code></td><td>你的跨项目个人偏好、沟通风格、工作流纪律与常用工具习惯。</td></tr>
            </tbody>
          </table>
        </div>

        <h2 id="memory-governance">防污染门禁与记忆中心</h2>
        <ul>
          <li><strong>三道写入门禁</strong>：每条记忆必须声明类型（<code>kind</code>）、填写事实依据（<code>evidence</code>），正文硬限制在 800 字以内且写前自动查重；过时结论通过取代链（<code>supersedes</code>）演进，避免记忆库越用越乱。</li>
          <li><strong>会话内零摩擦召回</strong>：每次会话开始时会按预算自动注入高价值快照，对话中 AI 也可主动使用 <code>memory_search</code> / <code>memory_get</code> 按关键词或代码锚点按需检索。</li>
          <li><strong>记忆面板 &amp; 全页记忆中心</strong>：点击输入框底部的<strong>「记忆」</strong>按钮可快速浏览活跃条目，点进<strong>「记忆中心」</strong>可按库/类型/状态筛选、编辑、归档，并运行「记忆健康诊断」与一键整理（内置 <code>/skill:memory-organize</code>）。</li>
        </ul>
      `
    },

    /* ==================== 14. MCP Server 扩展 ==================== */
    mcp: {
      id: "mcp",
      group: "工具、知识与扩展生态",
      title: "MCP Server 扩展",
      keywords: ["mcp", "server", "stdio", "http", "oauth", "codemode", "bearerTokenEnv", "mcp.json", "热应用"],
      html: `
        <h1>MCP Server 扩展</h1>
        <p class="doc-lead">
          通过 <strong>Model Context Protocol（MCP）</strong>，你可以把数据库、内部 Wiki、代码文档检索、Figma、Jira、企业网关等任意外部工具接入 ChatAnyTime。设置页内的增删改全部<strong>热应用生效，无需重建会话</strong>。
        </p>

        <h2 id="mcp-setup">配置入口与作用域</h2>
        <ul>
          <li><strong>图形界面管理（推荐）</strong>：打开 <strong>设置 → MCP Server</strong>，可视化新增、启停、查看连接状态与工具清单、一键发起 OAuth 授权或清除凭据。</li>
          <li><strong>配置文件位置（支持带注释的 JSONC）</strong>：
            <ul>
              <li>全局（所有工作区可见）：<code>&lt;agentDir&gt;/mcp.json</code></li>
              <li>当前项目（同名覆盖全局）：<code>&lt;工作区&gt;/.mcp.json</code></li>
            </ul>
          </li>
        </ul>

        <h2 id="mcp-examples">常用接入配置示例（stdio / HTTP / OAuth）</h2>
        <pre data-lang="jsonc"><code>{
  "mcpServers": {
    // 1. 本地命令（stdio）：command 只写可执行文件，参数一律放进 args 数组
    "context7": {
      "command": "npx",
      "args": ["-y", "@upstash/context7-mcp"]
    },
    // 2. 远程 HTTP + OAuth 浏览器登录授权（凭据跨重启自动刷新）
    "company-wiki": {
      "url": "https://mcp.example.com/mcp",
      "auth": "oauth"
    },
    // 3. 远程 HTTP + 环境变量 Token（推荐：密钥不落明文）
    "internal-api": {
      "url": "https://mcp.example.com/internal",
      "bearerTokenEnv": "INTERNAL_MCP_TOKEN",
      "timeout": 180
    },
    // 4. 自定义网关头（支持 \${ENV_NAME} 引用系统环境变量）
    "gateway": {
      "url": "https://gw.example.com/mcp",
      "headers": { "X-API-Key": "\${MY_GATEWAY_KEY}" }
    }
  }
}</code></pre>

        <div class="callout warn">
          <div class="callout-title">stdio 启动命令规范：不要把参数拼进 command</div>
          <p><code>command</code> 字段只填写可执行文件名或完整路径（允许带空格的路径如 <code>C:\\Program Files\\...\\node.exe</code>），所有命令行参数必须拆进 <code>args</code> 数组，不能写成 <code>"command": "npx -y @foo/bar"</code>，否则会被安全启动护栏拦截报错。</p>
        </div>

        <h2 id="mcp-exposure">工具暴露三态（省 Token 利器）</h2>
        <p>当单个 MCP Server 暴露几十上百个工具时，全部塞进上下文会浪费大量 Token。ChatAnyTime 为每个服务器提供三档暴露策略：</p>
        <div class="table-wrap">
          <table>
            <thead>
              <tr><th>状态</th><th>效果</th><th>适用场景</th></tr>
            </thead>
            <tbody>
              <tr><td><strong>停用（disabled）</strong></td><td>不连接、不产生任何工具定义</td><td>暂时不用的服务</td></tr>
              <tr><td><strong>脚本模式（codemode）</strong></td><td>将整组工具按需折叠为统一脚本调用入口，极大节省上下文前缀</td><td>工具数量庞大（如 20+ 工具）的综合平台 MCP</td></tr>
              <tr><td><strong>直接暴露（direct）</strong></td><td>工具以 <code>mcp__&lt;服务器&gt;__&lt;工具&gt;</code> 直接暴露给模型</td><td>高频核心工具（3~10 个工具以内）</td></tr>
            </tbody>
          </table>
        </div>

        <div class="callout info">
          <div class="callout-title">提示：验证认证是否真正有效</div>
          <p>部分远程 MCP 服务端在握手列表阶段不校验 Key（此时面板也会显示「已连接」），实际错误会在首次调用工具时返回 401。配置完凭据后，建议让 AI 试调一次只读工具确认畅通。</p>
        </div>
      `
    },

    /* ==================== 15. Skill 技能与商店 ==================== */
    skills: {
      id: "skills",
      group: "工具、知识与扩展生态",
      title: "Skill 技能与商店",
      keywords: ["skill", "技能", "商店", "skillhub", "lanskills", "内网商店", "内置技能", "skill-creator"],
      html: `
        <h1>Skill 技能与商店</h1>
        <p class="doc-lead">
          <strong>Skill（技能）</strong>是按需加载的标准作业程序（SOP）与配套脚本包。系统提示词只放极短的名称与触发描述，真正命中任务时模型才会去读完整正文，因此可以放心挂载大量技能而几乎不增加基础 Token 消耗。
        </p>

        <h2 id="skill-sources">4 级来源与覆盖优先级</h2>
        <p>当存在同名技能时，高优先级来源自动覆盖低优先级（由低到高）：</p>
        <ol>
          <li><strong>共享目录</strong>：<code>~/.agents/skills/&lt;slug&gt;/SKILL.md</code></li>
          <li><strong>随包内置</strong>：安装目录 <code>resources/skills/&lt;slug&gt;/</code>（只读随软件升级，切勿直接修改安装目录）</li>
          <li><strong>用户全局</strong>：<code>&lt;agentDir&gt;/pidesktop-skills/&lt;slug&gt;/SKILL.md</code></li>
          <li><strong>当前项目（最高）</strong>：<code>&lt;工作区&gt;/.pidesktop-skills/&lt;slug&gt;/SKILL.md</code></li>
        </ol>

        <h2 id="bundled-skills">10 个随包内置开箱技能</h2>
        <div class="table-wrap">
          <table>
            <thead>
              <tr><th>调用名</th><th>核心用途</th></tr>
            </thead>
            <tbody>
              <tr><td><code>/skill:chatanytime-config</code></td><td>让 AI 帮你编写或排查 MCP、自定义命令、钩子、子智能体配置文件</td></tr>
              <tr><td><code>/skill:chatanytime-skill-creator</code></td><td>从零设计、编写、校验、评测与优化新的 Skill</td></tr>
              <tr><td><code>/skill:gallery-publish</code></td><td>规范构建、便携化打包与发布网页 / 服务 / 面板作品（含原生 <code>runTools</code>）到作品墙</td></tr>
              <tr><td><code>/skill:generative-ui</code></td><td>生成带离线 Tailwind 渲染的高质感交互式内联微件</td></tr>
              <tr><td><code>/skill:drawio</code></td><td>生成并自动校验合法布局的离线 <code>.drawio</code> 架构图与流程图</td></tr>
              <tr><td><code>/skill:pidesktop-theme-creator</code></td><td>按官方主题契约设计、检查对比度并生成可导入主题商店的软件皮肤</td></tr>
              <tr><td><code>/skill:automation</code></td><td>辅助编排定时任务 Cron 排期与自动化工作流</td></tr>
              <tr><td><code>/skill:memory-organize</code></td><td>对长期记忆库做去重合并、健康体检与清理归档</td></tr>
              <tr><td><code>/skill:web-tasks</code></td><td>驱动内置浏览器完成多步网页信息采集与交互任务</td></tr>
              <tr><td><code>/skill:computer-use</code></td><td>常驻 Python Worker + <code>@cN</code> 控件引用驱动的桌面窗口自动化</td></tr>
            </tbody>
          </table>
        </div>

        <h2 id="skill-stores">公开 Skill 商店 &amp; 企业内网 Skill 商店</h2>
        <ul>
          <li><strong>设置 → Skill 商店</strong>：浏览公开 SkillHub 社区技能，查看源码清单与 SHA-256 校验，一键安装到「用户全局」或「仅当前项目」（原子落盘，失败自动回滚不留半套文件）。</li>
          <li><strong>设置 → 内网 Skill 商店</strong>：针对无外网的企业团队，填入管理员提供的自建 <strong>LanSkills</strong> 服务地址，即可像公开商店一样浏览、安装与更新团队私有技能。两个商店账本独立隔离，不会互相误覆盖。</li>
          <li><strong>全局启停、统计与行内芯片调用</strong>：先在 <strong>设置 → Skill</strong> 控制全局启停或查看使用概览，再在 <a href="#/agents">Agent 角色</a> 页为不同角色勾选所需技能；日常对话中打 <code>/skill:&lt;名称&gt;</code> 会以行内芯片嵌入输入流并强制触发。</li>
        </ul>
      `
    },

    /* ==================== 16. 自定义斜杠命令 ==================== */
    commands: {
      id: "commands",
      group: "工具、知识与扩展生态",
      title: "自定义斜杠命令（Commands）",
      keywords: ["命令", "斜杠命令", "slash", "模板", "ARGUMENTS", "pidesktop-commands", "行内芯片"],
      html: `
        <h1>自定义斜杠命令（Commands）</h1>
        <p class="doc-lead">
          把你高频重复使用的提示词存成 Markdown 模板文件，在对话框输入 <code>/命令名</code> 会以行内芯片插入并瞬间展开，像代码片段一样高效。
        </p>

        <h2 id="command-format">目录与模板写法</h2>
        <ul>
          <li><strong>全局目录</strong>：<code>&lt;agentDir&gt;/pidesktop-commands/&lt;命令名&gt;.md</code></li>
          <li><strong>项目目录（优先覆盖全局）</strong>：<code>&lt;工作区&gt;/.pidesktop-commands/&lt;命令名&gt;.md</code></li>
          <li><strong>命名规则</strong>：支持中英文、数字、<code>_</code> 与 <code>-</code>；<strong>禁止包含冒号 <code>:</code></strong>（避免与 <code>/skill:</code> 冲突）。</li>
          <li><strong>参数占位符</strong>：在正文中写 <code>$ARGUMENTS</code> 或 <code>\${ARGUMENTS}</code>，发送时自动替换为你跟在命令后面的参数（支持与 <code>@文件</code> 行内芯片自然混排）；若未写占位符，参数会自动追加到模板末尾。</li>
        </ul>

        <h2 id="command-example">实用模板示例：<code>审查.md</code></h2>
        <pre data-lang="markdown"><code>---
description: 按缺陷清单审查指定文件或目录
---

请仔细审查以下范围的代码：\$ARGUMENTS

1. 先读取完整实现与关联测试，禁止凭文件名臆测。
2. 只汇报有确凿证据的问题，逐条列出「文件:行号 → 缺陷 → 影响 → 修复建议」。
3. 明确区分「必改缺陷」与「可选风格建议」。
4. 结尾给出明确结论：可直接提交 / 修复后再提交。</code></pre>

        <div class="callout tip">
          <div class="callout-title">热更新与管理</div>
          <p>你可以在 <strong>设置 → 自定义命令</strong> 图形化查看与管理已有模板。修改已有命令正文后<strong>下一次发送立即热生效</strong>；新增或删除命令文件后，在设置页点一次「重载资源」即可出现在 <code>/</code> 菜单中。</p>
        </div>
      `
    },

    /* ==================== 17. 消息通道与移动端远程 ==================== */
    "im-remote": {
      id: "im-remote",
      group: "连接、远程与自动化",
      title: "消息通道（IM）与移动端远程",
      keywords: ["飞书", "feishu", "im", "消息通道", "自定义通道", "移动端", "手机", "扫码", "配对", "e2ee", "中继", "远程", "relay"],
      html: `
        <h1>消息通道（IM）与移动端远程</h1>
        <p class="doc-lead">
          离开电脑工位后，你依然可以通过<strong>飞书机器人 / 企业内网 IM 桥接</strong>，或使用<strong>手机端扫码远程</strong>随时向本机 ChatAnyTime 派发任务、查看进度与批复权限。
        </p>

        <h2 id="im-feishu">飞书长连接通道</h2>
        <p>前往 <strong>设置 → 消息通道</strong>，无需公网域名或内网穿透（采用飞书 WebSocket 长连接模式）：</p>
        <ol>
          <li>在飞书开放平台创建企业自建应用，开启机器人能力与长连接接收消息事件，获取 <code>App ID</code> 与 <code>App Secret</code>。</li>
          <li>在 ChatAnyTime 新增飞书通道，填入凭据（密钥通过系统 <code>safeStorage</code> 加密保存在本地 <code>credentials.json</code>）。</li>
          <li>绑定负责回复的 <strong>Agent 角色</strong>与默认工作区，并配置<strong>允许访问的用户/群白名单</strong>（默认 deny-first 安全策略，空白名单不会响应陌生人）。</li>
          <li>启用通道后，消息会自动映射为 <code>&lt;通道名&gt; · &lt;对方&gt;</code> 会话，回复自动适配飞书纯文本/Markdown 卡片格式。</li>
        </ol>

        <h2 id="im-custom">自定义内网消息桥接通道</h2>
        <p>如果你的团队使用企业微信、钉钉、云之家或自研 IM，可在 <strong>设置 → 消息通道</strong> 中新增<strong>自定义通道</strong>，接入轻量桥接脚本（仓库内置协议文档 <code>docs/im-channel-protocol.md</code> 与示例脚本 <code>docs/im-channel-bridge-example.mjs</code>）。若鉴权已在上游网关完成，自定义通道支持勾选「放行所有 peerId」。</p>

        <h2 id="remote-mobile">移动端远程（扫码配对 · 端到端加密）</h2>
        <p>前往 <strong>设置 → 移动端远程</strong>，无需安装复杂客户端，用手机浏览器或配套端扫码即可安全连回本机桌面端：</p>
        <ul>
          <li><strong>两种连接模式</strong>：
            <ul>
              <li><strong>局域网直连（LAN）</strong>：手机与电脑在同一 Wi-Fi 下毫秒级直连，零外部服务器经过；</li>
              <li><strong>中继模式（Relay）</strong>：外出跨网访问时通过中继转发，全程启用<strong>端到端加密（E2EE）</strong>，中继服务器无法解密任何对话内容；内置连接超时与 20 秒心跳保活机制，电脑休眠或切网后自动断旧重连，鉴权异常会清晰回报原因并自动释放连接名额。</li>
            </ul>
          </li>
          <li><strong>模型与设备同步</strong>：手机端自动同步当前已启用的模型列表（自动剔除已停用的内置服务商）；在桌面端随时查看在线设备清单并支持一键吊销单台设备授权。</li>
        </ul>
      `
    },

    /* ==================== 18. Webhook 触发器（新增） ==================== */
    webhooks: {
      id: "webhooks",
      group: "连接、远程与自动化",
      title: "Webhook 触发器与自动审查",
      badge: "新增",
      keywords: ["webhook", "gitee", "github", "gitlab", "代码审查", "review", "worktree", "触发器", "推送", "pr", "内网仓库"],
      html: `
        <h1>Webhook 触发器与自动代码审查</h1>
        <p class="doc-lead">
          前往 <strong>设置 → Webhook 触发器</strong>，可在 CA 主进程内启动轻量级入站 HTTP 网关，实时接收内网或公网代码仓库的 Push / PR / MR 通知，自动在<strong>独立只读 Worktree 快照</strong>里拉起 AI 代码审查，零打扰你正在开发的主分支。
        </p>

        <h2 id="webhook-gateway">网关与平台签名鉴权</h2>
        <ul>
          <li><strong>独立入站 HTTP 网关</strong>：默认绑定本机 <code>127.0.0.1:18790</code>（按需可切换局域网监听供内网仓库直连），请求体硬限 2 MiB 防止大包攻击。</li>
          <li><strong>原生多平台支持</strong>：内置 <strong>Gitee</strong>（支持密码模式与 Timestamp + HMAC-SHA256 5 分钟防重放签名校验）、<strong>GitHub</strong>（HMAC-SHA256 签名）、<strong>GitLab</strong>（Token 校验）以及 <strong>Generic 通用 JSON</strong>；所有签名校验均采用常量时间比较，Webhook 密钥通过系统 <code>safeStorage</code> 加密保存，绝不落明文规则文件。</li>
          <li><strong>确定性过滤与防抖合并</strong>：每条规则可配置事件类型、分支过滤、仓库匹配与忽略关键词；内置幂等去重与同分支连续推送防抖合并，避免短时间多次 <code>git push</code> 触发审查风暴。原始载荷落盘后仅把文件路径与安全摘要传给模型，防提示词注入与上下文洪水。</li>
        </ul>

        <h2 id="webhook-worktree">零干扰只读 Worktree 快照审查</h2>
        <p>当规则绑定了本地代码仓库并收到远程提交或 PR 事件时，CA 不会直接切换你的主工作区分支，也不会动你的未提交改动：</p>
        <ol>
          <li>在源仓库静默 <code>fetch</code> 目标提交（白名单校验 SHA / ref / remote）；</li>
          <li>自动通过 <code>git worktree add --detach</code> 检出一份独立的只读副本交给审查助手；</li>
          <li>审查结算完成后自动清理临时 Worktree。</li>
        </ol>

        <h2 id="webhook-delivery">三种投递模式、权限封顶与调试回放</h2>
        <div class="table-wrap">
          <table>
            <thead>
              <tr><th>投递模式</th><th>路由行为</th><th>适用场景</th></tr>
            </thead>
            <tbody>
              <tr><td><strong>总控主线（personal-main）</strong></td><td>推送到个人总控主线会话，由总控决策并派单</td><td>希望在总控里集中看到每次提交提醒与审查结论</td></tr>
              <tr><td><strong>静默分诊（personal-silent）</strong></td><td>在独立静默分诊会话里自动分派审查，不打断主线聊天</td><td>高频提交仓库，需要后台自动巡检并在抽屉/工作台看报告</td></tr>
              <tr><td><strong>直连后台助手（direct）</strong></td><td>跳过总控，直接按规则指定的工作区与角色启动后台审查</td><td>单一固定仓库的专属自动审查流水线</td></tr>
            </tbody>
          </table>
        </div>
        <ul>
          <li><strong>默认只读安全封顶</strong>：Webhook 规则缺省权限为 <code>read-only</code>，且执行权限沿「规则 → 项目路由 → 全局设置」三级封顶，绝不越权改写代码。</li>
          <li><strong>投递历史、重放与本地模拟</strong>：设置页内置最近 100 条投递历史记录，支持查看命中状态、一键<strong>重放</strong>历史事件，以及在规则上点击<strong>「模拟 Push」</strong>不依赖外部仓库即可本地联调。</li>
        </ul>
      `
    },

    /* ==================== 19. SSH 远程与桌面控制 ==================== */
    "ssh-computer": {
      id: "ssh-computer",
      group: "连接、远程与自动化",
      title: "SSH 远程与桌面控制",
      keywords: ["ssh", "sftp", "批量执行", "批量控制台", "三栏工作台", "主机", "目录联动", "指纹", "密码", "computer use", "电脑控制", "桌面自动化", "cN", "worker"],
      html: `
        <h1>SSH 远程与桌面控制</h1>
        <p class="doc-lead">
          除了操作本机代码仓库，ChatAnyTime 还内置了企业级 <strong>SSH 终端 / SFTP 远端文件管理 / 多机批量三栏工作台</strong>，以及基于<strong>常驻 Python Worker 与 <code>@cN</code> 控件引用</strong>的低延迟桌面控制能力。
        </p>

        <h2 id="ssh-module">SSH 主机、无上限 SFTP 与终端目录双向联动</h2>
        <ul>
          <li><strong>右侧 SSH 面板与交互终端</strong>：集中管理服务器主机清单（支持私钥、密码、跳板与端口配置），一键打开全彩交互式 SSH 终端。</li>
          <li><strong>全面升级的 SFTP 远端文件抽屉</strong>：
            <ul>
              <li><strong>解除 500MB 单文件限制</strong>：改为流式大文件传输，实时展示传输速率与剩余时间估算；支持拖拽文件直接上传与多选批量下载。</li>
              <li><strong>终端目录双向联动（默认开启，可一键暂停）</strong>：在 SSH 终端输入 <code>cd</code> / <code>pwd</code> 或触发 OSC 7 目录变更时，SFTP 抽屉自动跟随切到对应目录；在 SFTP 右键文件/目录也可反向<strong>「在终端中进入」</strong>或将远端路径一键发到终端。</li>
              <li><strong>完整地址栏与右键管理</strong>：地址栏支持面包屑点击或直接输入路径（点击空白处 / <kbd>Ctrl</kbd>+<kbd>L</kbd> / 双击，支持 <code>~</code> 与前进/后退历史）；右键菜单支持上传、下载、新建文件夹、新建空白文件、重命名（<kbd>F2</kbd>）、删除（<kbd>Delete</kbd>）、复制路径/名称；支持 <kbd>Ctrl</kbd>+<kbd>F</kbd> 目录快速过滤与隐藏文件切换。</li>
            </ul>
          </li>
          <li><strong>AI 辅助运维安全机制</strong>：AI 侧 <code>ssh_*</code> 工具族受通用设置「SSH 远程操作」总闸控制；默认禁止 AI 明文传密码（弹出本机安全密码输入卡人手输入），首次连接未知主机严格校验 SSH 指纹。</li>
        </ul>

        <h2 id="ssh-batch">多机批量控制台与全页三栏工作台</h2>
        <ul>
          <li><strong>独立批量控制台 &amp; 全页三栏工作台</strong>：在右侧预览区打开「批量控制台」标签，或一键展开<strong>全页三栏工作台</strong>（左侧主机树 / 中间命令编排 / 右侧执行结果），支持<strong>按输出差异分组视图</strong>与<strong>瀑布流视图</strong>切换，点击单机查看完整输出。</li>
          <li><strong>一键「交给 AI 排查」</strong>：批量巡检发现某几台机器异常时，直接点击「交给 AI 排查」，自动退出全屏并将精简诊断上下文填入当前焦点输入框；聊天流中的 <code>ssh_batch</code> 调用以紧凑的 <code>SshBatchCallCard</code> 展示，危险命令仍严格经过 UI + 主进程双门确认。</li>
        </ul>

        <h2 id="computer-use">电脑控制（Computer Use）：常驻 Worker 与 <code>@cN</code> 控件体系</h2>
        <p>当你需要让 AI 帮你在没有 API 的传统 Windows 桌面软件里填表、点按钮或做跨应用采集时，可以启用电脑控制能力：</p>
        <ol>
          <li><strong>第一道闸（全局）</strong>：确保 <strong>设置 → 通用 → 能力总闸 → 电脑控制</strong> 已开启（如缺 Python 依赖，可在 <a href="#/updates-runtime">更新与环境</a> 一键安装 Python 组件扩展包）。</li>
          <li><strong>第二道闸（会话级，默认关闭）</strong>：在具体对话窗格顶部显式打开「电脑控制」开关，此时才会向模型注入 <strong>7 个 <code>computer_*</code> 工具</strong>。</li>
        </ol>
        <ul>
          <li><strong>常驻 Python Worker（<code>&lt;5ms</code> 调度）</strong>：告别每次点击冷启动 Python 与 OCR 的卡顿，UIA COM、RapidOCR 与 <code>@cN</code> 控件引用表跨调用保活。</li>
          <li><strong>7 个内置桌面工具</strong>：<code>computer_windows</code>（枚举窗口）、<code>computer_inspect</code>（UIA 控件树 + RapidOCR 自动降级，返回 <code>@c1/@c2...</code> 控件引用）、<code>computer_screenshot</code>（后台渲染截图，支持 <code>region</code> 局部 1:1 高清放大与 <code>annotate</code> Set-of-Mark 编号框标注）、<code>computer_click</code>（支持 <code>@cN</code> 免坐标点击与组合键修饰）、<code>computer_type</code>（一步完成聚焦、清空、输入、回车提交与回执截图）、<code>computer_press</code>（扩展组合键）以及 <code>computer_mouse</code>（滚轮、悬停与平滑拖拽）。</li>
        </ul>
        <div class="callout warn">
          <div class="callout-title">安全护栏说明</div>
          <p>电脑控制内置前台窗口守卫（<code>ForegroundGuard</code>）与目标窗口客户区坐标边界校验（Per-Monitor DPI Aware v2）；操作期间屏幕会显示透明状态提示条（已开启内容保护，<strong>肉眼可见但对截屏与像素比对隐形</strong>），随时可中止接管。</p>
        </div>
      `
    },

    /* ==================== 20. 自动化任务、钩子与用量统计 ==================== */
    "automation-hooks-usage": {
      id: "automation-hooks-usage",
      group: "连接、远程与自动化",
      title: "自动化任务、钩子与用量统计",
      keywords: ["自动化", "定时任务", "cron", "工作台", "交付报告", "交付物", "钩子", "hooks", "拦截", "通知", "用量", "token", "热力图", "成本"],
      html: `
        <h1>自动化任务、钩子（Hooks）与用量统计</h1>
        <p class="doc-lead">
          把重复工作交给后台定时跑，跑完直接审阅交付物清单与完整报告；用事件钩子守住工程质量底线，并用可视化仪表盘透明掌握每一分 Token 消耗。
        </p>

        <h2 id="automation-center">自动化任务工作台与交付物原地预览</h2>
        <p>从 <strong>设置 → 自动化任务</strong> 可设置全局最大并发数与默认超时，并一键进入全页<strong>「任务工作台」</strong>：</p>
        <ul>
          <li><strong>标准 5 字段 Cron 排期</strong>：如 <code>0 9 * * 1-5</code>（每个工作日早 9 点自动运行），也支持随时手动「立即运行」、由 AI 通过 <code>automation_*</code> 工具编排，或承接来自 <a href="#/webhooks">Webhook 触发器</a> 的自动审查任务。</li>
          <li><strong>完整能力接入</strong>：每条任务可绑定指定工作区、Agent 角色、触发 Skill、委派子智能体或 Team 模式，支持设置单次超时、失败自动重试、错峰补跑策略（<code>skip</code> / <code>catchup</code>）与按日复用会话（<code>daily</code>）。</li>
          <li><strong>同工作区互斥锁</strong>：调度器保证同一工作区或同一任务不会并发撞车，跳过状态记为中性的 <code>skipped</code>。</li>
          <li><strong>交付物清单 &amp; 交付报告原地预览</strong>：任务运行前后通过 git 快照与工具产物自动识别本次真正新建或修改的文件（最多 20 项，置顶显式声明的核心交付物）。在任务回调胶囊、总控抽屉与工作台收件箱中，均可直接点击芯片<strong>原地预览文件、查看代码 Diff</strong>，或一键打开右侧<strong>完整 Markdown 交付报告</strong>。</li>
        </ul>

        <h2 id="hooks">钩子（Hooks）：事件驱动的质量门禁与通知</h2>
        <p>前往 <strong>设置 → 钩子</strong> 可开启总开关、管理规则并审批项目级钩子（项目级规则按内容指纹信任，仓库里规则一旦改动会自动回到待批状态，防止恶意仓库静默执行脚本）。</p>
        <div class="table-wrap">
          <table>
            <thead>
              <tr><th>事件（event）</th><th>触发时机</th><th>典型动作（notify / http / block / command）</th></tr>
            </thead>
            <tbody>
              <tr><td><code>session_start</code></td><td>会话创建完成时</td><td>执行环境准备脚本</td></tr>
              <tr><td><code>tool_call</code></td><td>工具执行前（唯一支持拦截）</td><td><code>block</code> 正则拦截危险命令，或 <code>command</code> 阻塞式检查</td></tr>
              <tr><td><code>tool_execution_end</code></td><td>单次工具执行结束后</td><td>写完代码自动跑 Prettier / ESLint 格式化</td></tr>
              <tr><td><code>agent_end</code></td><td>整轮回复彻底结束时</td><td>发送系统桌面通知或 Webhook 推送到手机（含耗时与 Token）</td></tr>
              <tr><td><code>turn_end</code></td><td>单次模型调用小轮结束</td><td>细粒度监控与审计日志采集</td></tr>
            </tbody>
          </table>
        </div>
        <pre data-lang="jsonc"><code>// 全局 &lt;agentDir&gt;/pidesktop-hooks.json 或项目 &lt;工作区&gt;/.pidesktop-hooks.json
{
  "hooks": [
    {
      "name": "禁止强制推送",
      "event": "tool_call",
      "matcher": "^(bash|powershell)$",
      "action": { "kind": "block", "deny": ["git\\\\s+push[^\\\\n]*--force"] }
    },
    {
      "name": "回复完成桌面提醒",
      "event": "agent_end",
      "action": {
        "kind": "notify",
        "title": "CA",
        "body": "「{sessionTitle}」已{result}（耗时 {duration}）"
      }
    }
  ]
}</code></pre>

        <h2 id="usage-stats">用量统计（Usage）</h2>
        <p>前往 <strong>设置 → 用量统计</strong>，无需翻账单即可直观复盘本机 AI 使用情况：</p>
        <ul>
          <li><strong>年度活跃热力图</strong>：按日呈现高频使用节奏，支持跳转查看 Skill 使用统计概览；</li>
          <li><strong>多维 Token 明细</strong>：按天、按模型、按会话拆分输入 / 输出 / 缓存命中（Cache Read &amp; Write）Token 消耗与估算费用，帮你快速识别哪些工作流最省成本。</li>
        </ul>
      `
    },

    /* ==================== 21. 快捷键、配置目录与常见问题 ==================== */
    "reference-faq": {
      id: "reference-faq",
      group: "连接、远程与自动化",
      title: "快捷键、配置目录与常见问题",
      badge: "速查",
      keywords: ["快捷键", "配置目录", "路径", "faq", "排障", "不生效", "settings.json", "agentDir", "重载", "内置服务商", "运行环境"],
      html: `
        <h1>快捷键、配置目录与常见问题（FAQ）</h1>
        <p class="doc-lead">
          日常高频快捷键、磁盘配置路径地图与排障锦囊，遇到问题来这里 30 秒定位答案。
        </p>

        <h2 id="shortcuts">快捷键速查表</h2>
        <div class="table-wrap">
          <table>
            <thead>
              <tr><th>快捷键</th><th>作用域</th><th>功能说明</th></tr>
            </thead>
            <tbody>
              <tr><td><kbd>Ctrl</kbd> + <kbd>K</kbd></td><td>窗口内</td><td>打开 / 关闭全局命令面板（搜设置项、切话题、运行作品墙项目）</td></tr>
              <tr><td><kbd>Ctrl</kbd> + <kbd>N</kbd></td><td>窗口内</td><td>在当前工作区新建话题（分屏时替换焦点窗格）</td></tr>
              <tr><td><kbd>Ctrl</kbd> + <kbd>Shift</kbd> + <kbd>B</kbd></td><td>窗口内</td><td>打开或切换到内置浏览器并聚焦地址栏</td></tr>
              <tr><td><kbd>Ctrl</kbd> + <kbd>,</kbd></td><td>窗口内</td><td>打开 / 收起设置面板</td></tr>
              <tr><td><kbd>Ctrl</kbd> + <kbd>Shift</kbd> + <kbd>Space</kbd></td><td>系统全局（需在通用页开启）</td><td>在任意桌面应用中一键唤回 CA 命令面板</td></tr>
              <tr><td><kbd>Ctrl</kbd> + <kbd>L</kbd> / <kbd>Ctrl</kbd> + <kbd>F</kbd> / <kbd>F2</kbd></td><td>SFTP 远端文件抽屉内</td><td>聚焦路径地址栏 / 快速过滤当前目录 / 重命名选中文件</td></tr>
            </tbody>
          </table>
        </div>

        <h2 id="config-map">配置文件与运行目录地图</h2>
        <p>Windows 下 <code>&lt;agentDir&gt;</code> 默认为 <code>C:\\Users\\&lt;用户名&gt;\\.pi\\agent</code>（macOS / Linux 为 <code>~/.pi/agent</code>）：</p>
        <div class="table-wrap">
          <table>
            <thead>
              <tr><th>配置 / 数据项</th><th>全局路径</th><th>当前项目路径（优先）</th></tr>
            </thead>
            <tbody>
              <tr><td><strong>MCP 服务器</strong></td><td><code>&lt;agentDir&gt;/mcp.json</code></td><td><code>&lt;工作区&gt;/.mcp.json</code></td></tr>
              <tr><td><strong>Skill 技能</strong></td><td><code>&lt;agentDir&gt;/pidesktop-skills/&lt;slug&gt;/SKILL.md</code></td><td><code>&lt;工作区&gt;/.pidesktop-skills/&lt;slug&gt;/SKILL.md</code></td></tr>
              <tr><td><strong>自定义斜杠命令</strong></td><td><code>&lt;agentDir&gt;/pidesktop-commands/&lt;名&gt;.md</code></td><td><code>&lt;工作区&gt;/.pidesktop-commands/&lt;名&gt;.md</code></td></tr>
              <tr><td><strong>钩子 Hooks</strong></td><td><code>&lt;agentDir&gt;/pidesktop-hooks.json</code></td><td><code>&lt;工作区&gt;/.pidesktop-hooks.json</code></td></tr>
              <tr><td><strong>子智能体</strong></td><td><code>&lt;agentDir&gt;/pidesktop-subagents.json</code></td><td><code>&lt;工作区&gt;/.pidesktop-subagents.json</code></td></tr>
              <tr><td><strong>长期记忆库</strong></td><td><code>&lt;agentDir&gt;/pidesktop-memory/memory.db</code></td><td><code>&lt;工作区&gt;/.pidesktop/memory.db</code></td></tr>
              <tr><td><strong>作品墙清单与托管包</strong></td><td><code>&lt;agentDir&gt;/pidesktop-gallery/gallery.json</code> 与 <code>apps/&lt;id&gt;/</code></td><td>全局跨工作区共享</td></tr>
              <tr><td><strong>自定义主题资产</strong></td><td><code>&lt;agentDir&gt;/pidesktop-themes/</code></td><td>全局生效（随包内置主题位于安装目录只读加载）</td></tr>
              <tr><td><strong>离线运行环境扩展包</strong></td><td><code>%LOCALAPPDATA%\\ChatAnyTime\\runtime</code>（可自定义目录）</td><td>追加至 PATH 尾部，不覆盖本机环境</td></tr>
            </tbody>
          </table>
        </div>

        <div class="callout danger">
          <div class="callout-title">不要手工编辑应用内部数据文件</div>
          <p>请勿在运行期间手改 <code>%APPDATA%\\chat-anytime\\settings.json</code>、<code>credentials.json</code>、<code>dispatch-stats.json</code>、<code>memory.db</code> 或 <code>gallery.json</code>——它们由应用内存态托管，手动改动可能在下一次保存时被覆盖。模型、角色、压缩策略与外观请直接在软件「设置」面板里调整。</p>
        </div>

        <h2 id="faq">高频常见问题（FAQ）</h2>

        <details class="doc-details" open>
          <summary>升级后为什么内置模型服务商（OpenAI / Anthropic 等）在模型下拉框里不见了？</summary>
          <div class="details-body">
            <p>为了避免未使用的官方服务商模型刷屏，CA 为内置服务商增加了显式的<strong>「启用此服务」</strong>开关（缺省关闭）。前往 <strong>设置 → 模型服务</strong>，点选你要用的内置服务商，勾选顶部的「启用此服务」并点击底部「保存设置」，即可立即恢复显示（自定义中转站/网关始终默认启用）。</p>
          </div>
        </details>

        <details class="doc-details">
          <summary>新电脑没有安装 Git、Python 或 Node.js，能正常使用 bash 和电脑控制吗？</summary>
          <div class="details-body">
            <p>可以！前往 <a href="#/updates-runtime"><strong>设置 → 更新与环境</strong></a> 查看本机 6 项环境体检，按需单独下载安装 <strong>Git + Bash</strong>、<strong>Python 3（含电脑控制依赖）</strong> 或 <strong>Node.js + npm</strong> 组件扩展包（支持对接内网 PkgStore 或导入本地 <code>.zip</code> 包），安装完成热生效，且不会覆盖你本机已有环境。</p>
          </div>
        </details>

        <details class="doc-details">
          <summary>长对话触发自动压缩太早/太晚，或者想改成按上下文窗口比例压缩怎么办？</summary>
          <div class="details-body">
            <p>前往 <a href="#/general#auto-compaction"><strong>设置 → 通用 → 上下文自动压缩</strong></a>，可将触发方式切为<strong>「按窗口占比触发」</strong>（如 80%，自动适配 64k–1M 不同窗口模型）或「按固定预留空间触发」，并可选设置压缩时保留的最近上下文 token 数；保存后立即对当前活跃会话生效。</p>
          </div>
        </details>

        <details class="doc-details">
          <summary>我手工修改了 mcp.json / Skill / 自定义命令，为什么没有立刻生效？</summary>
          <div class="details-body">
            <p>磁盘上的资源配置文件默认不做后台文件轮询监听：在设置页里点击<strong>「重载资源」</strong>（或新开话题）即可刷新目录。注意：直接在设置页 UI 中增删 MCP 是热生效的；配置 stdio MCP 时请务必把可执行文件与参数分别写在 <code>command</code> 和 <code>args</code> 中。</p>
          </div>
        </details>

        <details class="doc-details">
          <summary>为什么给模型发截图，它却说看不到图片？</summary>
          <div class="details-body">
            <p>请检查两处：① 前往 <strong>设置 → 模型服务</strong>，点开该模型的铅笔编辑按钮，确认「支持图片输入（imageInput）」已正确勾选；② 如果该模型本身是纯文本模型，请前往 <strong>设置 → 通用 → 视觉识别（图片兜底）</strong> 启用并指定一个支持看图的辅助模型。</p>
          </div>
        </details>

        <details class="doc-details">
          <summary>为什么 AI 读写用户目录（如 ~/.pi/agent）时总弹权限确认？</summary>
          <div class="details-body">
            <p>这是正常的安全防护：<code>~/.pi/agent</code> 位于当前项目工作区之外，因此在「每次询问」和「工作区访问」模式下属于越界读写，会弹窗请你把关。如果只是想给当前项目配规则，建议优先放到工作区内的 <code>.mcp.json</code> / <code>.pidesktop-skills/</code> 路径下，零权限摩擦。</p>
          </div>
        </details>

        <details class="doc-details">
          <summary>作品墙里的服务型作品关闭浏览器标签页后还在跑吗？怎么停？</summary>
          <div class="details-body">
            <p>是的！服务型作品的进程由主进程在后台托管，关闭浏览标签页不会误杀服务，方便你随时重开页面。想要查看日志、重启或彻底停止，请打开<strong>作品墙顶部的「运行中的服务」看板</strong>一键操作；退出 ChatAnyTime 主程序时也会自动清理全部后台进程。</p>
          </div>
        </details>

        <details class="doc-details">
          <summary>企业无外网环境下可以使用哪些功能？</summary>
          <div class="details-body">
            <p>ChatAnyTime 对离线 / 内网环境做了全链路深度适配：随安装包内置 <code>fd</code> / <code>rg</code> 检索工具、完整离线 <strong>draw.io</strong> 绘图前端、离线 Tailwind 微件运行时、这份随包产品手册与「图卡」内置主题/桌宠；同时支持对接企业自建 <strong>PkgStore 内网自动更新</strong>、<strong>Git / Python / Node 按组件离线运行环境包</strong>、<strong>LanSkills 内网 Skill 商店</strong>、<strong>自托管内网作品市场</strong>、<strong>内网 Webhook 代码审查网关</strong>、私有 OpenAI/Anthropic 兼容网关与自定义内网 IM 桥接通道。</p>
          </div>
        </details>
      `
    }
  }
};
