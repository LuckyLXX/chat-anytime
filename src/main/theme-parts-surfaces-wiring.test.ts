import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * 主题个性化能力升级契约（data-part / data-surface / 面板材质与分面圆角 token /
 * check_theme.py 校验规则 / preview_theme.py 预览脚本）。
 */
const read = (relative: string): string => readFileSync(join(__dirname, relative), "utf8").replace(/\r\n/gu, "\n");

const MIRRORS = [
  "../shared/theme-contract.ts",
  "../../docs/theme-guide.md",
  "../../resources/skills/pidesktop-theme-creator/SKILL.md",
  "../../resources/skills/pidesktop-theme-creator/references/variables.md",
  "../../resources/skills/pidesktop-theme-creator/scripts/check_theme.py"
] as const;
const mirrorBodies = MIRRORS.map((mirror) => (existsSync(join(__dirname, mirror)) ? read(mirror) : undefined));

const EXPECTED_PARTS = [
  "bubble",
  "avatar",
  "actions",
  "timeline",
  "code-block",
  "reply-files",
  "session-banner",
  "preview-tab",
  "preview-divider",
  "preview-empty-card",
  "split-divider",
  "split-pane-header",
  "brand-mark",
  "sidebar-tabs",
  "sidebar-search",
  "sidebar-dock",
  "mode-switch",
  "git-branch"
] as const;
const EXPECTED_SURFACES = ["context-menu", "toast", "popover"] as const;
const EXPECTED_TOKENS = [
  "--panel-bg-drawer",
  "--layout-drawer-width",
  "--layout-preview-width",
  "--panel-blur",
  "--panel-blur-strong",
  "--panel-saturate",
  "--radius-composer",
  "--radius-bubble-user",
  "--radius-bubble-ai",
  "--radius-code-block",
  "--motion-ease",
  "--motion-fast",
  "--motion-normal",
  "--hover-lift",
  "--message-overflow",
  "--diff-add-bg",
  "--diff-remove-bg",
  "--diff-hunk-bg",
  "--diff-gutter-bg",
  "--brand-mark-image",
  "--brand-mark-svg-opacity",
  "--preview-empty-art",
  "--landing-art"
] as const;

function containsToken(body: string, token: string): boolean {
  return new RegExp(`(?<![a-z0-9-])${token.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")}(?![a-z0-9-])`, "u").test(body);
}

describe("主题部件与浮层钩子：组件源码与样式基底", () => {
  const conversationPane = read("../renderer/src/ConversationPane.tsx");
  const richContent = read("../renderer/src/components/RichContent.tsx");
  const agentAvatar = read("../renderer/src/components/AgentAvatar.tsx");
  const contextMenu = read("../renderer/src/components/ContextMenu.tsx");
  const artifactPreview = read("../renderer/src/components/ArtifactPreview.tsx");
  const browserPreview = read("../renderer/src/components/BrowserPreview.tsx");
  const reviewTray = read("../renderer/src/components/ReviewAnnotationTray.tsx");
  const personalDrawer = read("../renderer/src/components/PersonalModeDrawer.tsx");
  const splitLayout = read("../renderer/src/SplitLayout.tsx");
  const commandPalette = read("../renderer/src/components/CommandPalette.tsx");
  const imageLightbox = read("../renderer/src/components/ImageLightbox.tsx");
  const previewSelection = read("../renderer/src/components/PreviewSelectionPopover.tsx");
  const brandMark = read("../renderer/src/components/BrandMark.tsx");
  const modeSwitch = read("../renderer/src/components/WorkspaceModeSwitch.tsx");
  const modelMenu = read("../renderer/src/components/ModelMenu.tsx");
  const app = read("../renderer/src/App.tsx");
  const styles = read("../renderer/src/styles.css");

  it("渲染端实际输出全部 data-part、data-surface 与右侧边栏语义钩子", () => {
    expect(conversationPane).toContain('data-part="bubble"');
    expect(conversationPane).toContain('data-part="avatar"');
    expect(conversationPane).toContain('part="avatar"');
    expect(conversationPane).toContain('data-part="actions"');
    expect(conversationPane).toContain('data-part="timeline"');
    expect(conversationPane).toContain('data-part="reply-files"');
    expect(conversationPane).toContain('data-part="session-banner"');
    expect(conversationPane).toContain('data-part="split-pane-header"');
    expect(agentAvatar).toContain("data-part={part}");
    expect(brandMark).toContain('data-part="brand-mark"');
    expect(modeSwitch).toContain('data-part="mode-switch"');
    expect(modeSwitch).toContain('data-control="mode-engineering"');
    expect(modeSwitch).toContain('data-control="mode-personal"');
    expect(richContent).toContain('data-part="code-block"');
    expect(artifactPreview).toContain('data-part="preview-tab"');
    expect(artifactPreview).toContain('data-part="preview-empty-card"');
    expect(artifactPreview).toContain('data-preview-zone="tabs"');
    expect(artifactPreview).toContain('data-preview-zone="actions"');
    expect(artifactPreview).toContain('data-preview-zone="body"');
    expect(artifactPreview).toContain('data-preview-zone="empty"');
    expect(browserPreview).toContain('data-preview-zone="browser-bar"');
    expect(reviewTray).toContain('data-preview-zone="review-tray"');
    expect(app).toContain('data-part="preview-divider"');
    expect(app).toContain('data-part="sidebar-tabs"');
    expect(app).toContain('data-part="sidebar-search"');
    expect(app).toContain('data-part="sidebar-dock"');
    expect(app).toContain('data-part="git-branch"');
    expect(app).toContain('data-control="today-open"');
    expect(app).toContain('data-control="calendar-open"');
    expect(app).toContain('data-control="sidebar-tab-agents"');
    expect(app).toContain('data-control="sidebar-tab-topics"');
    expect(splitLayout).toContain('data-part="split-divider"');
    expect(personalDrawer).toContain('data-card-kind="approval"');
    expect(personalDrawer).toContain('data-card-kind="run"');
    expect(commandPalette).toContain('data-pane="command-palette"');
    expect(imageLightbox).toContain('data-pane="image-lightbox"');

    expect(contextMenu).toContain('data-surface="context-menu"');
    expect(app).toContain('data-surface="toast"');
    expect(artifactPreview).toContain('data-surface="popover"');
    expect(previewSelection).toContain('data-surface="popover"');
    expect(modelMenu).toContain('data-surface="popover"');
    expect(conversationPane).toContain('data-surface="popover"');
  });

  it("styles.css 暴露面板材质与分面圆角 token，并为 .message-body 提供定位上下文", () => {
    for (const token of EXPECTED_TOKENS) {
      expect(styles, `styles.css 缺少 ${token}`).toContain(token);
    }
    expect(styles).toMatch(/\.message-body\s*\{[^}]*position:\s*relative;/u);
    expect(styles).toContain("blur(var(--panel-blur, 16px)) saturate(var(--panel-saturate, 120%))");
    expect(styles).toContain("blur(var(--panel-blur-strong, 20px)) saturate(var(--panel-saturate, 120%))");
  });
});

describe("主题部件与浮层钩子：五处镜像同步", () => {
  it("五处镜像同步包含 data-part 与 data-surface 取值，文档镜像同步包含材质与分面圆角 token", () => {
    for (const [index, mirror] of MIRRORS.entries()) {
      const body = mirrorBodies[index];
      if (body === undefined) continue;
      for (const part of EXPECTED_PARTS) {
        expect(containsToken(body, part), `${mirror} 缺少 data-part 取值 ${part}`).toBe(true);
      }
      for (const surface of EXPECTED_SURFACES) {
        expect(containsToken(body, surface), `${mirror} 缺少 data-surface 取值 ${surface}`).toBe(true);
      }
      if (index === 0) {
        for (const token of EXPECTED_TOKENS) {
          expect(containsToken(body, token), `${mirror} 缺少公开量 ${token}`).toBe(true);
        }
      } else if (index < 4) {
        expect(body, `${mirror} 缺少 data-part`).toContain("data-part");
        expect(body, `${mirror} 缺少 data-surface`).toContain("data-surface");
        for (const token of EXPECTED_TOKENS) {
          expect(containsToken(body, token), `${mirror} 缺少公开量 ${token}`).toBe(true);
        }
      } else {
        expect(body, `${mirror} 缺少 KNOWN_PARTS`).toContain("KNOWN_PARTS");
        expect(body, `${mirror} 缺少 KNOWN_SURFACES`).toContain("KNOWN_SURFACES");
      }
    }
  });
});

describe("check_theme.py 与 preview_theme.py 行为校验", () => {
  const probe = spawnSync("python", ["-c", "pass"], { encoding: "utf8" });
  const hasPython = !probe.error && probe.status === 0;
  const checkScript = join(__dirname, "../../resources/skills/pidesktop-theme-creator/scripts/check_theme.py");
  const previewScript = join(__dirname, "../../resources/skills/pidesktop-theme-creator/scripts/preview_theme.py");
  const assetScript = join(__dirname, "../../resources/skills/pidesktop-theme-creator/scripts/prepare_theme_assets.py");

  const baseHead = [
    "/* Theme Name: parts-and-surfaces probe */",
    "/* theme type: structural */",
    "/* 注释里提到 color-mix() 不应误报 */",
    ':root[data-theme-effective="light"] { --surface: #ffffff; --text: #1e293b; }',
    ':root[data-theme-effective="dark"] { --surface: #0f172a; --text: #f8fafc; }'
  ];

  function runPython(script: string, args: string[]): ReturnType<typeof spawnSync> {
    return spawnSync("python", [script, ...args], {
      encoding: "utf8",
      env: { ...process.env, PYTHONIOENCODING: "utf-8", PYTHONUTF8: "1" }
    });
  }

  it("check_theme.py 放行合法 data-part/data-surface 与注释中的 color-mix()，拒绝未知值并提醒 composer 裁切陷阱", () => {
    if (!hasPython) return;
    const dir = mkdtempSync(join(tmpdir(), "pidesktop-theme-parts-"));
    try {
      const okCss = join(dir, "ok.css");
      writeFileSync(okCss, [
        ...baseHead,
        '[data-role="assistant"] [data-part="bubble"] { border-radius: var(--radius-bubble-ai, 12px); }',
        '[data-role="user"] [data-part="avatar"] { border-radius: 999px; }',
        '[data-part="code-block"] { border-radius: var(--radius-code-block, 12px); }',
        '[data-pane="preview"] [data-preview-zone="tabs"] { border-bottom: 1px solid var(--border); }',
        '[data-pane="preview"] [data-part="preview-tab"][data-tab-active][data-preview-kind="terminal"] { color: var(--text); }',
        'html[data-ui-preview-kind="browser"] [data-part="preview-divider"] { opacity: 0.7; }',
        'html[data-ui-personal-drawer-open] [data-pane="personal-drawer"] [data-card-kind="task"][data-card-state="running"] { border-color: var(--accent); }',
        '[data-pane="command-palette"], [data-pane="image-lightbox"] { border-color: var(--border-strong); }',
        '[data-part="split-pane-header"], [data-part="brand-mark"] { border-radius: 6px; }',
        '[data-part="preview-empty-card"], [data-part="sidebar-dock"], [data-part="sidebar-tabs"], [data-part="sidebar-search"], [data-part="mode-switch"], [data-part="git-branch"], [data-part="session-banner"], [data-part="reply-files"] { border-radius: 0; }',
        '[data-control="today-open"], [data-control="calendar-open"], [data-control="sidebar-tab-agents"], [data-control="sidebar-tab-topics"], [data-control="mode-engineering"], [data-control="mode-personal"] { cursor: pointer; }',
        '[data-surface="context-menu"], [data-surface="popover"], [data-surface="toast"] { backdrop-filter: blur(var(--panel-blur, 16px)); }',
        ""
      ].join("\n"), "utf8");
      const okRes = runPython(checkScript, [okCss]);
      expect(okRes.status, `${okRes.stdout}\n${okRes.stderr}`).toBe(0);
      expect(okRes.stdout).toContain("[通过]");
      expect(okRes.stdout).not.toContain("[警告]");

      const badCss = join(dir, "bad.css");
      writeFileSync(badCss, [
        ...baseHead,
        '[data-part="not-a-part"] { color: var(--text); }',
        '[data-surface="not-a-surface"] { color: var(--text); }',
        '[data-preview-zone="bogus"] { color: var(--text); }',
        '[data-preview-kind="bogus"] { color: var(--text); }',
        '[data-tab-active="true"] { color: var(--text); }',
        '[data-card-kind="bogus"] { color: var(--text); }',
        '[data-card-state="bogus"] { color: var(--text); }',
        'html[data-ui-preview-kind="bogus"] { color: var(--text); }',
        ""
      ].join("\n"), "utf8");
      const badRes = runPython(checkScript, [badCss]);
      expect(badRes.status).toBe(1);
      expect(badRes.stdout).toContain('未知的 data-part 取值 "not-a-part"');
      expect(badRes.stdout).toContain('未知的 data-surface 取值 "not-a-surface"');
      expect(badRes.stdout).toContain('未知的 data-preview-zone 取值 "bogus"');
      expect(badRes.stdout).toContain('未知的 data-preview-kind 取值 "bogus"');
      expect(badRes.stdout).toContain("[data-tab-active] 为存在性钩子");
      expect(badRes.stdout).toContain('未知的 data-card-kind 取值 "bogus"');
      expect(badRes.stdout).toContain('未知的 data-card-state 取值 "bogus"');
      expect(badRes.stdout).toContain('未知的 [data-ui-preview-kind] 取值 "bogus"');

      const clipCss = join(dir, "clip.css");
      writeFileSync(clipCss, [
        ...baseHead,
        '[data-pane="composer"] { clip-path: polygon(10px 0, 100% 0, 100% 100%, 0 100%); }',
        '[data-role="assistant"] [data-part="bubble"]::after { content: ""; position: absolute; top: -18px; right: 12px; width: 32px; height: 32px; }',
        ""
      ].join("\n"), "utf8");
      const clipRes = runPython(checkScript, [clipCss]);
      expect(clipRes.status).toBe(0);
      expect(clipRes.stdout).toContain("[警告]");
      expect(clipRes.stdout).toContain("clip-path");
      expect(clipRes.stdout).toContain("--message-overflow: visible");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("preview_theme.py --html-only 可为真实主题生成完整预览 HTML", () => {
    if (!hasPython) return;
    const outDir = mkdtempSync(join(tmpdir(), "pidesktop-theme-preview-test-"));
    try {
      const hoshishioCss = join(__dirname, "../../themes/hoshishio/theme.css");
      const res = runPython(previewScript, [hoshishioCss, "--out", outDir, "--html-only"]);
      expect(res.status, `${res.stdout}\n${res.stderr}`).toBe(0);
      const htmlPath = join(outDir, "preview.html");
      expect(existsSync(htmlPath)).toBe(true);
      const html = readFileSync(htmlPath, "utf8");
      expect(html).toContain('data-theme-layer="reading-veil"');
      expect(html).toContain('data-theme-layer="lantern"');
      expect(html).toContain('data-part="bubble"');
      expect(html).toContain('data-part="brand-mark"');
      expect(html).toContain('data-part="preview-empty-card"');
      expect(html).toContain('data-part="sidebar-dock"');
      expect(html).toContain('data-part="mode-switch"');
      expect(html).toContain('data-part="session-banner"');
      expect(html).toContain('data-part="reply-files"');
      expect(html).toContain('data-control="today-open"');
      expect(html).toContain('data-control="calendar-open"');
      expect(html).toContain('data-preview-zone="tabs"');
      expect(html).toContain('data-pane="personal-drawer"');
      expect(html).toContain('data-pane="command-palette"');
      expect(html).toContain('data-surface="context-menu"');
      expect(html).toContain("wallpaper-dark.webp");
    } finally {
      rmSync(outDir, { recursive: true, force: true });
    }
  });

  it("prepare_theme_assets.py 可完成去背挖空、九宫格测算、图标切表与镜像派生", () => {
    if (!hasPython) return;
    const dir = mkdtempSync(join(tmpdir(), "pidesktop-theme-assets-tool-"));
    try {
      // 单进程导入 prepare_theme_assets 并依次走 CLI main()，避免 Windows 上多次拉起 python 超过 1s 预算
      const driver = [
        "import io, json, sys, contextlib, importlib.util",
        "try:",
        "    from PIL import Image, ImageDraw",
        "except ImportError:",
        "    print('SKIP_NO_PILLOW')",
        "    raise SystemExit(0)",
        `d = r"${dir}"`,
        `spec = importlib.util.spec_from_file_location('prep', r"${assetScript}")`,
        "mod = importlib.util.module_from_spec(spec)",
        "spec.loader.exec_module(mod)",
        "frame = Image.new('RGB', (120, 100), (0, 255, 0))",
        "draw = ImageDraw.Draw(frame)",
        "draw.rectangle((10, 10, 109, 89), fill=(120, 72, 34))",
        "draw.rectangle((30, 28, 89, 71), fill=(0, 255, 0))",
        "frame.save(d + '/raw-frame.png')",
        "sheet = Image.new('RGB', (128, 64), (128, 128, 128))",
        "sd = ImageDraw.Draw(sheet)",
        "sd.rectangle((14, 14, 50, 50), fill=(40, 160, 240))",
        "sd.rectangle((78, 14, 114, 50), fill=(240, 180, 40))",
        "sheet.save(d + '/icons-sheet.png')",
        "corner = Image.new('RGBA', (32, 32), (0, 0, 0, 0))",
        "ImageDraw.Draw(corner).rectangle((0, 0, 12, 12), fill=(255, 200, 80, 255))",
        "corner.save(d + '/corner.png')",
        "def run_cmd(argv):",
        "    buf = io.StringIO()",
        "    with contextlib.redirect_stdout(buf):",
        "        rc = mod.main(argv)",
        "    assert rc == 0, f'{argv} -> {rc}: {buf.getvalue()}'",
        "    return buf.getvalue()",
        "run_cmd(['cutout', d + '/raw-frame.png', d + '/frame.png', '--bg', 'auto', '--interior-hole', '--trim', '--pixel'])",
        "s9 = json.loads(run_cmd(['slice9', d + '/frame.png', '--pixel', '--json']))",
        "grid_out = run_cmd(['slice-grid', d + '/icons-sheet.png', '--cols', '2', '--rows', '1', '--out-dir', d + '/icons', '--names', 'browser,file', '--controls', 'preview-add-browser,preview-add-file', '--size', '32', '--pixel'])",
        "run_cmd(['mirror', d + '/corner.png', '--out-dir', d + '/corners', '--dark'])",
        "print(json.dumps({'slice9': s9, 'gridOut': grid_out}, ensure_ascii=False))"
      ].join("\n");
      const res = spawnSync("python", ["-c", driver], {
        encoding: "utf8",
        env: { ...process.env, PYTHONIOENCODING: "utf-8", PYTHONUTF8: "1" }
      });
      expect(res.status, `${res.stdout}\n${res.stderr}`).toBe(0);
      if (res.stdout.trim() === "SKIP_NO_PILLOW") return;

      const parsed = JSON.parse(res.stdout) as {
        slice9: {
          width: number; height: number;
          slice: { top: number; right: number; bottom: number; left: number };
          css: string;
        };
        gridOut: string;
      };
      expect(existsSync(join(dir, "frame.png"))).toBe(true);
      expect(parsed.slice9.width).toBe(100);
      expect(parsed.slice9.height).toBe(80);
      expect(parsed.slice9.slice.left + parsed.slice9.slice.right).toBeLessThanOrEqual(parsed.slice9.width);
      expect(parsed.slice9.slice.top + parsed.slice9.slice.bottom).toBeLessThanOrEqual(parsed.slice9.height);
      expect(parsed.slice9.css).toContain("--message-overflow: visible");
      expect(parsed.slice9.css).toContain("border-image-slice:");
      expect(existsSync(join(dir, "icons", "browser.png"))).toBe(true);
      expect(existsSync(join(dir, "icons", "file.png"))).toBe(true);
      expect(parsed.gridOut).toContain('[data-control="preview-add-browser"]');
      for (const name of ["corner-tl.png", "corner-tr.png", "corner-bl.png", "corner-br.png", "corner-tl-dark.png"]) {
        expect(existsSync(join(dir, "corners", name)), `缺少 ${name}`).toBe(true);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
