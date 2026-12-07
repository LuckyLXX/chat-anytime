---
name: 交互可视化微件
description: 当需要向用户呈现图表、数据可视化、架构/流程图、交互式演示、参数调优器、对比矩阵、原型预览或任何超越普通 Markdown 的富视觉/交互内容时使用。指导在 PiDesktop 聊天窗口内生成高表现力、主题自适应、隔离沙箱运行的内联 HTML 微件（支持本地离线 Tailwind CSS 与实时明暗主题同步），并与 Markdown 正文自然混排。
---

# 交互可视化微件（Generative UI）

> 本目录随应用分发（安装目录 `resources/skills/generative-ui/`），内置离线 Tailwind 浏览器运行时，断网与内网环境均可直接渲染。

当静态文字或普通 Markdown 难以把结构、数据变化、交互机制讲清楚时，在对话中直接内嵌一个紧凑、隔离、可交互的 HTML 微件（Widget），与 Markdown 正文互补。

## 一、放置决策（Markdown vs 内联微件 vs 右侧独立页面）

- **纯 Markdown**：普通问答、代码实现、排错日志、简单清单与简短确认——不要画蛇添足做微件。
- **内联沙箱微件（高度目标 `<= 450px`）**：紧凑的交互图表、参数滑块演示、状态机/架构图、指标 KPI 看板、多方案可视化对比。**与 Markdown 正文自然混排**，微件只承载图形与交互，不要把大段聊天正文重复写进微件里。
- **右侧独立预览（高度 `> 450px` 或宽屏多页签）**：完整网页原型、大型仪表盘、宽数据表、全屏工具。用 `write` 写完整 `.html` 文件或输出 ```` ```html ```` 文档，用户可在右侧预览面板展开。

## 二、两种交付方式

> **禁止嵌套进 Div 气泡**：无论当前角色是否开启 Div 气泡模式（包括 `always` 档），`<pidesktop-embed>` 与 ```` ```widget ```` 都必须直接写在回复顶层（可与简洁 Markdown 混排），**绝不可包在 `<assistant_html>...</assistant_html>` 内部**——气泡渲染管线不是独立沙箱，嵌套会导致嵌入标签被剥除、微件脚本受限而渲染空白。

### 方式 1：写工作区文件 + `<pidesktop-embed>`（推荐，流式零闪烁）

适合带图表、多交互、需要留档或后续迭代的微件：

1. 用 `write` 工具在工作区写一个自包含 `.html` 文件（推荐目录：`.pidesktop/widgets/<name>.html` 或 `outputs/<name>.html`）。
2. 在回复正文合适的位置插入嵌入标签（路径必须为工作区相对路径）：

```html
<pidesktop-embed src=".pidesktop/widgets/concurrency-sim.html" title="并发吞吐模拟"></pidesktop-embed>
```

### 方式 2：内联 ```` ```widget ```` 围栏（轻量免落盘）

适合一次性、几十行以内的小型可视化或计算器，无需额外建文件：

````markdown
```widget title="缓存命中估算"
<div class="p-3 space-y-3">
  ...
</div>
```
````

## 三、宿主能力与样式基座（离线可用）

PiDesktop 会自动向每个内联微件沙箱（`sandbox="allow-scripts"`）注入以下能力，**无需引入任何外网 CDN**（若模板里写了外网 Tailwind CDN，宿主也会自动改写到本地离线缓存）：

1. **本地离线 Tailwind CSS v4**：可直接使用全部标准 Tailwind 工具类（如 `flex`, `grid`, `gap-3`, `rounded-xl`, `text-xs`, `tabular-nums`, `bg-[var(--surface-raised)]`, `text-[var(--text)]`, `border-[var(--border)]`）。
2. **宿主自动注入的语义与图表 CSS 变量**（随浅色/深色与自定义主题自动变化）：
   - **表面与边框**：`--surface`（同 `--background`）、`--surface-raised`（同 `--card`）、`--surface-muted`、`--border`（同 `--card-border`）、`--border-strong`
   - **文字**：`--text`（同 `--foreground`）、`--text-muted`（同 `--muted-foreground`）、`--code-surface`、`--code-text`
   - **强调与状态**：`--accent`（同 `--primary`）、`--accent-soft`、`--accent-text`、`--accent-border`、`--success` / `--success-soft` / `--success-border` / `--success-text`、`--warning` / `--warning-soft` / `--warning-border` / `--warning-text`、`--danger`（同 `--error`）/ `--danger-soft` / `--danger-border` / `--danger-text`
   - **图表 6 色板**：`--chart-1`、`--chart-2`、`--chart-3`、`--chart-4`、`--chart-5`、`--chart-6`
3. **无依赖后备类**：`.w-stack` / `.w-row` / `.w-grid` / `.w-card` / `.w-kpi` / `.w-badge` / `.w-btn` / `.w-divider` / `.w-muted` / `.w-mono`。
4. **快捷触发对话**：给按钮加 `data-send="要发送的话"` 或调用 `window.piWidgetAction("内容")`，点击即可受控回传到对话。
5. **实时主题切换同步**：宿主切换主题时不会重载 iframe，而是热更新 `:root` 变量、切换 `<html>` 的 `.dark`/`.light` 类并派发 `themechange` 事件。Canvas / 动态 SVG 监听 `window.addEventListener("themechange", draw)` 即可原地换色不丢交互状态。

## 四、设计纪律（必守）

- **严格使用语义变量**：用 `bg-[var(--surface-raised)]`、`text-[var(--text)]`、`text-[var(--text-muted)]`、`border-[var(--border)]` 替代硬编码的 `bg-white` / `bg-slate-900` / `text-black`，确保亮暗双主题高对比度可读。切勿在 `:root` 里重写宿主变量默认值。
- **Flush 融入对话**：`<body class="bg-transparent text-[var(--text)] p-0 m-0">`，微件与聊天区自然融合，用细分割线与留白组织层级，不要给整个微件再包一层厚重外框或阴影。
- **严禁视口相对高度**：**绝不在顶层容器写 `h-screen`、`min-h-screen`、`100vh` 或 `height: 100%`**。微件高度由内容驱动自动撑开，视口相对高度会引发自反馈塌缩。
- **保持紧凑克制**：目标高度 `<= 450px`（容器硬上限 `720px`），正文字号不小于 `12px`（`text-xs`），数字统一加 `tabular-nums` 防抖动。
- **事件用 `addEventListener`**：结构与交互逻辑清晰分离；动画记得在无变化时停止或复用，避免空转。

## 五、推荐样板（可直接复用）

```html
<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
</head>
<body class="bg-transparent text-[var(--text)] antialiased p-0 m-0">
  <div class="p-3 space-y-3">
    <div class="flex flex-wrap items-center justify-between gap-3 pb-2 border-b border-[var(--border)] text-xs">
      <label class="flex items-center gap-2 text-[var(--text-muted)]">
        并发度
        <input id="workers" type="range" min="1" max="16" value="6" class="accent-[var(--accent)]" />
      </label>
      <div class="flex items-center gap-3 font-mono tabular-nums">
        <span id="workers-val" class="font-semibold text-[var(--text)]">6 workers</span>
        <span id="qps-val" class="px-2 py-0.5 rounded-full bg-[var(--accent-soft)] text-[var(--accent-text)] border border-[var(--accent-border)]">420 req/s</span>
      </div>
    </div>

    <canvas id="chart" class="w-full block rounded-lg border border-[var(--border)] bg-[var(--surface-raised)]" style="height:180px"></canvas>

    <div class="flex items-center justify-between text-xs text-[var(--text-muted)]">
      <span>随并发提升，超过 10 核后锁竞争使吞吐趋于饱和</span>
      <button type="button" data-send="按 8 并发给出连接池配置建议" class="px-2.5 py-1 rounded-md border border-[var(--border-strong)] bg-[var(--surface)] text-[var(--text)] hover:border-[var(--accent)] cursor-pointer">
        生成配置建议
      </button>
    </div>
  </div>

  <script>
    const slider = document.getElementById("workers");
    const workersVal = document.getElementById("workers-val");
    const qpsVal = document.getElementById("qps-val");
    const canvas = document.getElementById("chart");
    const ctx = canvas.getContext("2d");

    function throughput(n) {
      return Math.round(n * 95 / (1 + 0.06 * (n - 1) + 0.008 * n * n));
    }

    function draw() {
      const n = Number(slider.value);
      workersVal.textContent = `${n} workers`;
      qpsVal.textContent = `${throughput(n)} req/s`;

      const style = getComputedStyle(document.documentElement);
      const border = style.getPropertyValue("--border").trim() || "#e4e4e7";
      const muted = style.getPropertyValue("--text-muted").trim() || "#63636e";
      const c1 = style.getPropertyValue("--chart-1").trim() || "#2563eb";
      const c2 = style.getPropertyValue("--chart-2").trim() || "#059669";

      const dpr = window.devicePixelRatio || 1;
      const w = canvas.clientWidth || 480;
      const h = 180;
      canvas.width = w * dpr;
      canvas.height = h * dpr;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);

      const pad = { top: 18, right: 16, bottom: 26, left: 40 };
      const pw = w - pad.left - pad.right;
      const ph = h - pad.top - pad.bottom;
      const maxY = 600;

      ctx.strokeStyle = border;
      ctx.lineWidth = 1;
      for (let i = 0; i <= 3; i++) {
        const y = pad.top + (ph * i) / 3;
        ctx.beginPath();
        ctx.moveTo(pad.left, y);
        ctx.lineTo(w - pad.right, y);
        ctx.stroke();
      }

      ctx.strokeStyle = c1;
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      for (let x = 1; x <= 16; x++) {
        const px = pad.left + ((x - 1) / 15) * pw;
        const py = pad.top + ph - (throughput(x) / maxY) * ph;
        x === 1 ? ctx.moveTo(px, py) : ctx.lineTo(px, py);
      }
      ctx.stroke();

      const curX = pad.left + ((n - 1) / 15) * pw;
      const curY = pad.top + ph - (throughput(n) / maxY) * ph;
      ctx.fillStyle = c2;
      ctx.beginPath();
      ctx.arc(curX, curY, 5, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = muted;
      ctx.font = "11px sans-serif";
      ctx.fillText("0", 12, pad.top + ph + 3);
      ctx.fillText("600", 8, pad.top + 4);
      ctx.fillText("1", pad.left - 3, h - 8);
      ctx.fillText("16", w - pad.right - 10, h - 8);
    }

    slider.addEventListener("input", draw);
    window.addEventListener("resize", draw);
    window.addEventListener("themechange", draw);
    draw();
  </script>
</body>
</html>
```
