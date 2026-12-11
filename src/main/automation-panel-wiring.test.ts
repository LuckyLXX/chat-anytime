import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * 自动化与任务工作台的接线契约（2026-11-26 统一全页工作台升级）。
 *
 * 钉住：
 * - 侧栏入口直达全页任务工作台（AutomationCenter），不再挂冗余的右侧小抽屉；
 * - 侧栏顶部「运行中」默认露出正在执行的后台自动化任务，工作区话题列表与搜索仍默认隐藏历史流水；
 * - 后台会话写入持久 origin，ConversationPane 顶部渲染任务来源条；
 * - 快速派发（automation.dispatch）、并发队列（automation-queue）、策略保存（automation.config.save）
 *   与就地转写预览（automation.run.transcript）全部接通；
 * - 成功/投递保持静默（仅失败/中止弹 toast）与五处主题镜像同步。
 */
const read = (relative: string): string => readFileSync(join(__dirname, relative), "utf8").replace(/\r\n/gu, "\n");

describe("automation workbench wiring contract", () => {
  const app = read("../renderer/src/App.tsx");
  const center = read("../renderer/src/AutomationCenter.tsx");
  const settings = read("../renderer/src/AutomationSettings.tsx");
  const conversation = read("../renderer/src/ConversationPane.tsx");
  const runtime = read("pi-runtime.ts");
  const catalog = read("session-catalog.ts");
  const protocol = read("../shared/protocol.ts");
  const styles = read("../renderer/src/styles.css");

  it("sidebar entry opens the unified full-page workbench directly with no redundant side drawer", () => {
    expect(app).not.toContain("AutomationPanel");
    expect(app).not.toContain("automation-panel-open");
    expect(app).toContain('data-control="automation-open"');
    expect(app).toContain("import { AutomationCenter");
    expect(app).toContain("openAutomationCenter()");
    expect(app).toContain('data-control="automation-sessions-toggle"');
    expect(app).toContain("showAutomationSessions");
    expect(styles).toContain(".automation-center {");
    expect(styles).not.toContain(".automation-panel {");
  });

  it("workbench exposes overview/tasks/runs tabs, quick dispatch, in-place transcript, and controls", () => {
    expect(center).toContain('data-pane="automation-center"');
    expect(center).toContain('data-control="automation-center-back"');
    expect(center).toContain('data-control="automation-runs-tab"');
    expect(center).toContain('data-control="automation-dispatch"');
    expect(center).toContain('data-control="automation-run"');
    expect(center).toContain('data-control="automation-toggle"');
    expect(center).toContain('data-control="automation-stop"');
    expect(center).toContain("<AutomationRuns");
    expect(center).toContain("automation.run.transcript");
    expect(center).toContain("automation.dispatch");
    expect(center).toContain("automation.dispatch.batch");
    expect(center).toContain("automation.run.review");
    expect(center).toContain("automation.run.reject");
    expect(settings).toContain('data-pane="automation-settings"');
    expect(settings).toContain("automation.config.save");
  });

  it("background runs write persistent origin and ConversationPane renders the origin banner", () => {
    expect(protocol).toContain("origin?: SessionOrigin");
    expect(runtime).toContain("appendCustomEntry(AUTOMATION_SESSION_ORIGIN_CUSTOM_TYPE");
    expect(runtime).toContain('sessionOrigin: { kind: "automation", taskId: task.id, taskName: task.name }');
    expect(runtime).toContain("origin: record.origin");
    expect(catalog).toContain("item.origin ? { origin: item.origin }");
    expect(conversation).toContain("automation-origin-banner");
    expect(conversation).toContain("onOpenAutomationWorkbench");
  });

  it("runtime wires stop, dispatch, queue cancel, config save, and transcript preview", () => {
    expect(protocol).toContain('type: "automation.stop"');
    expect(protocol).toContain('type: "automation.dispatch"');
    expect(protocol).toContain('type: "automation.queue.cancel"');
    expect(protocol).toContain('type: "automation.config.save"');
    expect(protocol).toContain('type: "automation.run.transcript"');
    expect(runtime).toContain("const automationRunSessions = new Map<string, string>();");
    expect(runtime).toContain('case "automation.stop":');
    expect(runtime).toContain('await handleCommand({ type: "session.abort", sessionId: runSessionId });');
    expect(runtime).toContain('case "automation.dispatch":');
    expect(runtime).toContain('case "automation.run.transcript":');
    expect(runtime).toContain("inheritTeamMode: task.teamMode === true");
  });

  it("sidebar running section surfaces live automation runs while topic list and search hide history by default", () => {
    expect(app).toContain('sessionsForView(sessionSummaries, "active", { showAutomation: true })');
    expect(app).toContain("sessionsForView(sessionSummaries, sessionView, sessionViewOptions)");
    expect(app).toContain("showAutomation: showAutomationSessions");
    expect(runtime).toContain("isAutomationSessionSummary(session)");
    expect(catalog).toContain("includeAutomation");
  });

  it("keeps successful automation runs silent (only failures/aborts toast)", () => {
    expect(app).toContain("automationRunToastMessage(automationRun)");
    expect(app).not.toContain("运行完成");
    expect(app).not.toContain("已投递到关联会话");
  });

  it("keeps the theme contract mirrors in sync and retires automation-panel hooks cleanly", () => {
    const mirrors = [
      "../shared/theme-contract.ts",
      "../../docs/theme-guide.md",
      "../../resources/skills/pidesktop-theme-creator/SKILL.md",
      "../../resources/skills/pidesktop-theme-creator/references/variables.md",
      "../../resources/skills/pidesktop-theme-creator/scripts/check_theme.py"
    ];
    for (const mirror of mirrors) {
      if (mirror.endsWith("docs/theme-guide.md") && !existsSync(join(__dirname, mirror))) continue;
      const body = read(mirror);
      expect(body).toContain("automation-center");
      expect(body).toContain("automation-dispatch");
    }
    const checker = read("../../resources/skills/pidesktop-theme-creator/scripts/check_theme.py");
    expect(checker).toContain('"automation-panel"');
    expect(checker).toContain('"automation-panel-close"');
    expect(checker).toContain('"automation-panel-manage"');
  });

  it("adapts session-bound delivery for Personal/IM sessions, startup order, and unattended worker guard", () => {
    // 冷恢复 Personal 主线时必须保留 personalMode 与 sessionOrigin。
    const openFn = runtime.slice(
      runtime.indexOf("async function openAutomationSessionRecord("),
      runtime.indexOf("async function runSessionBoundAutomationTask(")
    );
    expect(openFn).toContain("const isPersonal = runAgent.id === PERSONAL_BUILTIN_AGENT_ID;");
    expect(openFn).toContain("personalMode: true");
    expect(openFn).toContain('sessionOrigin: { kind: "personal" as const }');

    // 会话投递失败时补齐 IM 回合收尾；Personal 无活跃 IM 绑定时回合结束后补发 im.proactive。
    const deliverFn = runtime.slice(
      runtime.indexOf("async function runSessionBoundAutomationTask("),
      runtime.indexOf("async function handoffPlanToNewSession(")
    );
    expect(deliverFn).toContain('type: "im.proactive"');
    expect(deliverFn).toContain('type: "im.turn", sessionId: record.session.sessionId, phase: "end", status: "error"');

    // 无人值守后台 Worker 会话显式禁用 target="session"。
    expect(runtime).toContain("allowSessionTarget: false");
    expect(runtime).toContain("unattended: options.unattended === true");

    // 启动顺序：主线/初始会话就绪后再启动调度器，防止开机补投先于 ensurePersonalMainSession 竞态冷开。
    const ensureIdx = runtime.indexOf("await ensurePersonalMainSession({ activate: true });");
    const startIdx = runtime.indexOf("automationScheduler.start();");
    expect(ensureIdx).toBeGreaterThan(-1);
    expect(startIdx).toBeGreaterThan(ensureIdx);

    // 主动延时自检指引接入前台与 Personal 总控系统提示词。
    expect(runtime).toContain("【延时自检】");
    const personal = read("runtime-personal.ts");
    expect(personal).toContain("自主定时与延时盯梢");
    expect(personal).toContain('automation_create(after_seconds=..., target=\\"session\\")');
  });
});
