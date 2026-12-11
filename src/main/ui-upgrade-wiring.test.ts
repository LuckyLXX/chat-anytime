import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * UI 现代化升级（Proposal D）接线回归网：
 * - 字体栈与等宽变量声明
 * - 对话阅读形态（editorial/bubble）设置持久化与 DOM 投影
 * - Windows titleBarOverlay IPC 接线与主题实时同步
 * - Personal 模式与新控件在五处主题镜像的一致性
 */
const here = dirname(fileURLToPath(import.meta.url));
const read = (relative: string): string => readFileSync(join(here, relative), "utf8").replace(/\r\n?/gu, "\n");

const MIRRORS = [
  "../shared/theme-contract.ts",
  "../../docs/theme-guide.md",
  "../../resources/skills/pidesktop-theme-creator/SKILL.md",
  "../../resources/skills/pidesktop-theme-creator/references/variables.md",
  "../../resources/skills/pidesktop-theme-creator/scripts/check_theme.py"
] as const;

describe("UI 现代化升级接线契约", () => {
  const css = read("../renderer/src/styles.css");
  const app = read("../renderer/src/App.tsx");
  const preload = read("../preload/index.ts");
  const mainIndex = read("index.ts");
  const settings = read("settings.ts");
  const protocol = read("../shared/protocol.ts");
  const appearance = read("../renderer/src/AppearanceSettings.tsx");
  const personalDrawer = read("../renderer/src/components/PersonalModeDrawer.tsx");
  const personalSettings = read("../renderer/src/PersonalSettings.tsx");

  it("声明 --font-sans / --font-mono 并兼容 --mono-font", () => {
    expect(css).toContain("--font-sans:");
    expect(css).toContain("--font-mono:");
    expect(css).toContain("--mono-font: var(--font-mono);");
  });

  it("chatStyle 微调字段经 protocol -> settings -> App -> AppearanceSettings 全链路贯通", () => {
    expect(protocol).toContain('chatStyle?: "editorial" | "bubble"');
    expect(settings).toContain('CHAT_STYLE_OPTIONS');
    expect(app).toContain('["data-ui-chat-style", effectiveChatStyle]');
    expect(appearance).toContain('control="appearance-chat-style"');
  });

  it("Windows titleBarOverlay 主进程/预加载/渲染端同步闭环", () => {
    expect(mainIndex).toContain('titleBarStyle: isMac ? "hiddenInset" : isWin ? "hidden" : "default"');
    expect(mainIndex).toContain('ipcMain.handle("desktop:set-titlebar-overlay"');
    expect(preload).toContain("setTitleBarOverlay:");
    expect(app).toContain("window.piDesktop.setTitleBarOverlay");
    expect(css).toContain('html[data-window-chrome="win-overlay"] .topbar');
  });

  it("Personal 模式与命令面板新钩子在组件及五处主题镜像同步出现", () => {
    expect(personalDrawer).toContain('data-pane="personal-drawer"');
    expect(personalSettings).toContain('data-pane="personal-settings"');
    expect(app).toContain('data-pane="personal-worker-banner"');
    expect(app).toContain('data-control="command-palette-open"');
    expect(app).toContain('["data-ui-personal-mode", personalModeActive]');

    const requiredHooks = [
      "personal-drawer",
      "personal-worker-banner",
      "personal-settings",
      "command-palette-open",
      "appearance-chat-style",
      "personal-mode",
      "chat-style"
    ];
    for (const mirror of MIRRORS) {
      if (mirror.endsWith("docs/theme-guide.md") && !existsSync(join(here, mirror))) continue;
      const body = read(mirror);
      for (const hook of requiredHooks) {
        expect(body, `${mirror} 缺少 ${hook}`).toContain(hook);
      }
    }
  });

  it("输入框底栏防止记忆数字增长换行，并仅保留默认浅色与默认黑色内置主题", () => {
    const presets = read("../renderer/src/lib/theme-presets.ts");
    expect(css).toMatch(/\.composer-footer-right\s*\{[^}]*flex:\s*1 1 220px;[^}]*flex-wrap:\s*nowrap;/u);
    expect(css).toContain(".builtin-theme-grid");
    expect(protocol).toContain('THEME_PRESET_IDS = ["default"] as const');
    expect(presets).toContain("export const BUILTIN_THEMES");
    expect(presets).toContain('mode: "light"');
    expect(presets).toContain('mode: "dark"');
    expect(appearance).toContain("BUILTIN_THEMES.map");
  });

  it("顶栏重组为左工作区入口、中居中搜索、右分组功能区的三段结构", () => {
    expect(app).toContain('className="topbar-left"');
    expect(app).toContain('className="topbar-center"');
    expect(app).toContain('className="workspace-title-trigger"');
    expect(app).toContain('className="topbar-tool-group"');
    expect(app).toContain('className="topbar-sep"');
    expect(app).not.toContain('className="workspace-top-button"');
    expect(css).toContain(".workspace-title-trigger");
    expect(css).toContain(".topbar-tool-group");
    expect(css).toMatch(/\.workspace-switch-menu\s*\{[^}]*left:\s*0;\s*right:\s*auto;/u);
  });

  it("设计模式已彻底下线（保留 Gallery 封面所需的 design-snapshot）", () => {
    const generalSettings = read("../renderer/src/GeneralSettings.tsx");
    const checkTheme = read("../../resources/skills/pidesktop-theme-creator/scripts/check_theme.py");
    expect(protocol).not.toContain("designMode");
    expect(protocol).not.toContain("session.designMode");
    expect(protocol).toContain("DesignSnapshotRequest");
    expect(settings).not.toContain("normalizeDesign");
    expect(app).not.toContain("design-toggle");
    expect(app).not.toContain("data-ui-design-open");
    expect(css).not.toContain(".work-area.design-mode");
    expect(generalSettings).not.toContain('key: "design"');
    expect(checkTheme).toContain('RETIRED_UI_STATES = frozenset({"data-ui-design-open"})');
    expect(checkTheme).toContain('"design-toggle"');
  });
});
