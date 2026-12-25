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
  "preview-tab",
  "preview-divider",
  "split-divider",
  "split-pane-header",
  "brand-mark"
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
  const modelMenu = read("../renderer/src/components/ModelMenu.tsx");
  const app = read("../renderer/src/App.tsx");
  const styles = read("../renderer/src/styles.css");

  it("渲染端实际输出全部 data-part、data-surface 与右侧边栏语义钩子", () => {
    expect(conversationPane).toContain('data-part="bubble"');
    expect(conversationPane).toContain('data-part="avatar"');
    expect(conversationPane).toContain('part="avatar"');
    expect(conversationPane).toContain('data-part="actions"');
    expect(conversationPane).toContain('data-part="timeline"');
    expect(conversationPane).toContain('data-part="split-pane-header"');
    expect(agentAvatar).toContain("data-part={part}");
    expect(brandMark).toContain('data-part="brand-mark"');
    expect(richContent).toContain('data-part="code-block"');
    expect(artifactPreview).toContain('data-part="preview-tab"');
    expect(artifactPreview).toContain('data-preview-zone="tabs"');
    expect(artifactPreview).toContain('data-preview-zone="actions"');
    expect(artifactPreview).toContain('data-preview-zone="body"');
    expect(artifactPreview).toContain('data-preview-zone="empty"');
    expect(browserPreview).toContain('data-preview-zone="browser-bar"');
    expect(reviewTray).toContain('data-preview-zone="review-tray"');
    expect(app).toContain('data-part="preview-divider"');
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
        ""
      ].join("\n"), "utf8");
      const clipRes = runPython(checkScript, [clipCss]);
      expect(clipRes.status).toBe(0);
      expect(clipRes.stdout).toContain("[警告]");
      expect(clipRes.stdout).toContain("clip-path");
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
      expect(html).toContain('data-preview-zone="tabs"');
      expect(html).toContain('data-pane="personal-drawer"');
      expect(html).toContain('data-pane="command-palette"');
      expect(html).toContain('data-surface="context-menu"');
      expect(html).toContain("wallpaper-dark.webp");
    } finally {
      rmSync(outDir, { recursive: true, force: true });
    }
  });
});
