import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import type { AccessMode, ComputerAppSubject, PermissionRequest } from "../shared/protocol.js";
import {
  ComputerAppGrantStore,
  isPersistableComputerAppId,
  normalizeComputerAppId,
  sanitizeIconDataUrl
} from "./computer-app-grants.js";
import { ComputerCodeRunner } from "./computer-code-runner.js";
import { parseGroundingResponse, parseObserveItems } from "./computer-grounding.js";
import { ComputerPreviewCastManager, type ComputerPreviewEmitMessage } from "./computer-preview-cast.js";
import { PermissionBroker } from "./permission-broker.js";
import { computerAppTarget, permissionAction, toolRisk } from "./permissions.js";
import { createPermissionExtension, requestPermission, summarizeArgs } from "./runtime-permissions.js";
import {
  buildComputerCodeTool,
  buildComputerSkillReminder,
  buildComputerTools,
  createComputerSkillExtension,
  describeHelperFailure,
  describeWindowAmbiguity,
  formatExternalActivityNotice,
  formatHeldInputsNotice,
  resolveComputerAppSubject,
  type ComputerOverlaySignal,
  type ComputerToolDeps
} from "./runtime-computer.js";
import type { DesktopHelperCaller } from "./computer-worker.js";

function makeDeps(callHelper: DesktopHelperCaller, overrides: Partial<ComputerToolDeps> = {}): ComputerToolDeps {
  return {
    workspace: () => "/ws",
    enabled: () => true,
    callHelper,
    ...overrides
  };
}

function getTool(tools: ReturnType<typeof buildComputerTools>, name: string) {
  const found = tools.find((t) => t.name === name);
  if (!found) throw new Error(`missing tool ${name}`);
  return found;
}

describe("computer_* permissions & summaries (v2 native helper)", () => {
  it("leaves read-only tools ungated and gates desktop-mutating tools under desktop risk", () => {
    expect(toolRisk(undefined, "computer_apps", { action: "list" })).toBeUndefined();
    expect(toolRisk(undefined, "computer_apps", { action: "find", query: "notepad" })).toBeUndefined();
    expect(toolRisk(undefined, "computer_apps", { action: "launch", app: "notepad" })).toBe("desktop");
    expect(toolRisk(undefined, "computer_observe", { window: 123 })).toBeUndefined();
    expect(toolRisk(undefined, "computer_wait", { window: 123, query: "OK" })).toBeUndefined();
    expect(toolRisk(undefined, "computer_act", { window: 123, action: "invoke", ref: "@c1" })).toBe("desktop");
    expect(toolRisk(undefined, "computer_window", { window: 123, action: "activate" })).toBe("desktop");
    expect(toolRisk(undefined, "computer_window", { action: "release_inputs" })).toBeUndefined();

    expect(permissionAction("read-only", "computer_act", "desktop")).toBe("deny");
    expect(permissionAction("ask", "computer_act", "desktop")).toBe("ask");
    expect(permissionAction("workspace", "computer_act", "desktop")).toBe("ask");
    expect(permissionAction("full", "computer_act", "desktop")).toBe("allow");

    expect(computerAppTarget("computer_observe", { window: 123 })).toEqual({ kind: "window", selector: 123, mutating: false });
    expect(computerAppTarget("computer_wait", { window: "记事本" })).toEqual({ kind: "window", selector: "记事本", mutating: false });
    expect(computerAppTarget("computer_act", { window: 123, action: "invoke" })).toEqual({ kind: "window", selector: 123, mutating: true });
    expect(computerAppTarget("computer_window", { window: 123, action: "show" })).toEqual({ kind: "window", selector: 123, mutating: true });
    expect(computerAppTarget("computer_window", { action: "release_inputs" })).toBeUndefined();
    expect(computerAppTarget("computer_apps", { action: "launch", app: "notepad.exe" })).toEqual({ kind: "app", selector: "notepad.exe", mutating: true });
    expect(computerAppTarget("computer_apps", { action: "list" })).toBeUndefined();
  });

  it("summarizes L4 background vs L1 systemInput actions clearly for permission cards", () => {
    expect(summarizeArgs("computer_act", { window: "记事本", action: "invoke", ref: "@c3" })).toContain("[后台 L4]");
    expect(summarizeArgs("computer_act", { window: "记事本", action: "click", x: 500, y: 500, systemInput: true })).toContain("[前台键鼠 L1]");
    expect(summarizeArgs("computer_act", {
      window: "表单",
      steps: [{ action: "set_value", ref: "@c1", text: "hi" }, { action: "invoke", ref: "@c2" }]
    })).toContain("set_value → invoke");
    expect(summarizeArgs("computer_apps", { action: "launch", app: "记事本" })).toContain("启动桌面应用");
    expect(summarizeArgs("computer_window", { action: "activate", window: "微信" })).toContain("activate");
    expect(summarizeArgs("computer_observe", { window: "记事本", screenshot: true })).toContain("后台观察窗口");
    expect(summarizeArgs("computer_wait", { window: "记事本", query: "保存" })).toContain("等待窗口");
  });
});

describe("helpers formatting", () => {
  it("formats missing helper failure, window ambiguity, external activity, and held inputs", () => {
    expect(describeHelperFailure(undefined, true)).toContain("desktop-helper.exe");
    expect(describeHelperFailure(new Error("boom"), false)).toContain("boom");
    expect(describeWindowAmbiguity({ windowMatches: 1 })).toBe("");
    expect(describeWindowAmbiguity({
      windowMatches: 2,
      hwnd: 101,
      windowCandidates: [{ hwnd: 101, title: "A" }, { hwnd: 202, title: "A - 2" }]
    })).toContain("匹配到 2 个候选");
    expect(formatExternalActivityNotice([])).toBe("");
    expect(formatExternalActivityNotice([{ hwnd: 42, title: "微信", kind: "mouse" }])).toContain("手动操作了窗口");
    expect(formatHeldInputsNotice([{ kind: "keyboard", key: "ctrl" }])).toContain("keyboard:ctrl");
  });
});

describe("computer_* tool execution", () => {
  it("blocks calls immediately when settings.computer.enabled is false", async () => {
    const caller = vi.fn(async () => ({ ok: true, data: {} }));
    const tools = buildComputerTools(makeDeps(caller, { enabled: () => false }));
    await expect(getTool(tools, "computer_apps").execute("1", { action: "list" }, undefined, undefined, undefined as never))
      .rejects.toThrow("settings.computer.enabled");
    expect(caller).not.toHaveBeenCalled();
  });

  it("computer_apps formats list, find, and launch cleanly", async () => {
    const caller: DesktopHelperCaller = vi.fn(async (_op, args) => {
      if (args.action === "list") {
        return {
          ok: true,
          data: {
            totalWindows: 1,
            windows: [{ hwnd: 1001, appName: "记事本", title: "无标题 - 记事本", client_w: 800, client_h: 600, minimized: false, foreground: true }]
          }
        };
      }
      if (args.action === "find") {
        return { ok: true, data: { total: 1, apps: [{ appName: "记事本", appId: "Microsoft.WindowsNotepad", isRunning: false }] } };
      }
      return {
        ok: true,
        data: { launched: "Microsoft.WindowsNotepad", newWindows: [{ hwnd: 2002, title: "记事本", client_w: 900, client_h: 700 }] }
      };
    });
    const tools = buildComputerTools(makeDeps(caller));
    const appTool = getTool(tools, "computer_apps");

    const r1 = await appTool.execute("1", { action: "list" }, undefined, undefined, undefined as never);
    expect((r1.content[0] as { text: string }).text).toContain("hwnd=1001");
    expect((r1.content[0] as { text: string }).text).toContain("前台");

    const r2 = await appTool.execute("2", { action: "find", query: "记事本" }, undefined, undefined, undefined as never);
    expect((r2.content[0] as { text: string }).text).toContain("Microsoft.WindowsNotepad");

    const r3 = await appTool.execute("3", { action: "launch", app: "Microsoft.WindowsNotepad" }, undefined, undefined, undefined as never);
    expect((r3.content[0] as { text: string }).text).toContain("hwnd=2002");
  });

  it("computer_observe returns compact UIA tree, inline WGC screenshot, savedPath, and external activity notice", async () => {
    const saveScreenshot = vi.fn(async () => ".pidesktop/computer/shot.jpg");
    const caller: DesktopHelperCaller = vi.fn(async () => ({
      ok: true,
      data: {
        hwnd: 555,
        title: "记事本",
        appName: "Notepad",
        clientBounds: { x: 100, y: 100, width: 800, height: 600 },
        dpi: 96,
        source: "uia",
        itemCount: 2,
        tree: '- [@c1] Edit "文本编辑器" [Value]\n- [@c2] Button "保存" [Invoke]',
        screenshot: {
          width: 800,
          height: 600,
          mimeType: "image/jpeg",
          imageB64: "AAAA",
          b64Bytes: 4,
          captureMode: "wgc",
          fgOk: true
        },
        popups: [{ hwnd: 888, title: "", normBounds: [200, 500, 450, 900] }],
        inputHint: "检测到 Qt 自绘框架窗口：探测一次无效后可直接传 systemInput=true。",
        activity: [{ hwnd: 555, title: "记事本", kind: "keyboard" }]
      }
    }));

    const tools = buildComputerTools(makeDeps(caller, { saveScreenshot }));
    const res = await getTool(tools, "computer_observe").execute(
      "1",
      { window: 555, screenshot: true, annotate: true },
      undefined,
      undefined,
      undefined as never
    );

    expect(saveScreenshot).toHaveBeenCalledWith("AAAA", "image/jpeg");
    expect(res.content).toHaveLength(2);
    const text = (res.content[0] as { text: string }).text;
    expect(text).toContain("WGC 后台 GPU 截帧");
    expect(text).toContain("坐标=@(0..999) 优先传ref");
    expect(text).toContain("优先传 ref=\"@cN\"");
    expect(text).toContain("[弹出浮层]");
    expect(text).toContain("hwnd=888");
    expect(text).toContain("[输入提示]");
    expect(text).toContain(".pidesktop/computer/shot.jpg");
    expect(text).toContain("[@c2] Button");
    expect(text).toContain("手动操作了窗口");
    expect(res.content[1]).toEqual({ type: "image", data: "AAAA", mimeType: "image/jpeg" });
  });

  it("computer_act suppresses global desktop border on L4 background windows, and emits single smooth highlight when foreground or L1", async () => {
    const signals: ComputerOverlaySignal[] = [];
    const activities: Array<{ hwnd: number; actionLabel?: string }> = [];
    let isForeground = false;
    const caller: DesktopHelperCaller = vi.fn(async () => ({
      ok: true,
      data: {
        hwnd: 777,
        title: "表单窗口",
        foreground: isForeground,
        bounds: { x: 120, y: 80, width: 640, height: 480 },
        clientBounds: { x: 128, y: 110, width: 624, height: 440 },
        lastClientPoint: [172, 150],
        lastScreenPoint: [300, 260],
        steps: [
          { action: "set_value", mode: "uia_pattern", disruptionLevel: 4, pattern: "Value.SetValue", ref: "@c1", control: "姓名" },
          { action: "invoke", mode: "uia_pattern", disruptionLevel: 4, pattern: "Invoke.Invoke", ref: "@c2", control: "提交" }
        ],
        heldInputs: [],
        activity: [],
        afterObserve: {
          hwnd: 777,
          title: "表单窗口",
          clientBounds: { x: 128, y: 110, width: 624, height: 440 },
          dpi: 96,
          source: "uia",
          itemCount: 1,
          tree: '~ PropertyChanged: - [@c3] Text "提交成功"'
        }
      }
    }));

    const tools = buildComputerTools(makeDeps(caller, {
      notify: (s) => signals.push(s),
      onWindowActivity: (ev) => activities.push({ hwnd: ev.hwnd, actionLabel: ev.actionLabel })
    }));
    const res = await getTool(tools, "computer_act").execute(
      "1",
      {
        window: 777,
        steps: [
          { action: "set_value", ref: "@c1", text: "张三" },
          { action: "invoke", ref: "@c2" }
        ],
        observeAfter: "diff"
      },
      undefined,
      undefined,
      undefined as never
    );

    const text = (res.content[0] as { text: string }).text;
    expect(text).toContain("完成 2 步操作");
    expect(text).toContain("Value.SetValue");
    expect(text).toContain("[操作后观察]");
    expect(text).toContain("提交成功");

    // Background L4 window: NO global blue border flashing on screen, while PiP activity still fires!
    expect(signals).toHaveLength(0);
    expect(activities).toHaveLength(1);
    expect(activities[0]!.hwnd).toBe(777);

    // Foreground window: single smooth highlight call with bounds + point (no pre-call 300x44 banner strobe)
    isForeground = true;
    await getTool(tools, "computer_act").execute(
      "2",
      { window: 777, action: "invoke", ref: "@c2" },
      undefined,
      undefined,
      undefined as never
    );
    expect(signals).toHaveLength(1);
    expect(signals[0]).toMatchObject({
      kind: "show",
      bounds: { x: 120, y: 80, width: 640, height: 480 },
      point: { x: 300, y: 260 },
      mode: "background"
    });

    // L1 borrowedFocus surfaces clear temporary-handoff pill text + popup close fallback note
    const borrowedCaller: DesktopHelperCaller = vi.fn(async () => ({
      ok: true,
      data: {
        hwnd: 888,
        title: "微信",
        foreground: true,
        borrowedFocus: true,
        popupClosedFallbackToOwner: true,
        bounds: { x: 100, y: 50, width: 900, height: 700 },
        clientBounds: { x: 100, y: 50, width: 900, height: 700 },
        steps: [{ action: "click", mode: "system_input", disruptionLevel: 1, client: [450, 350] }],
        afterObserve: { hwnd: 555, title: "微信", clientBounds: { x: 100, y: 50, width: 900, height: 700 }, source: "screenshot", itemCount: 0 }
      }
    }));
    const borrowedSignals: ComputerOverlaySignal[] = [];
    const borrowedTools = buildComputerTools(makeDeps(borrowedCaller, { notify: (s) => borrowedSignals.push(s) }));
    const borrowedRes = await getTool(borrowedTools, "computer_act").execute(
      "3",
      { window: 888, action: "click", x: 500, y: 500, systemInput: true, observeAfter: "screenshot" },
      undefined,
      undefined,
      undefined as never
    );
    expect(borrowedSignals[0]?.text).toContain("临时借用焦点（完成后自动切回）");
    expect((borrowedRes.content[0] as { text: string }).text).toContain("原弹出浮层已关闭，已自动回落观察主窗");
  });

  it("surfaces structured USER_ACTIVE / WINDOW_CHANGED / SESSION_LOCKED error codes cleanly", async () => {
    const caller: DesktopHelperCaller = vi.fn(async (_op, args) => {
      if (args.window === "busy") return { ok: false, code: "USER_ACTIVE", error: "检测到用户正在操作键盘" };
      if (args.window === "locked") return { ok: false, code: "SESSION_LOCKED", error: "locked" };
      return { ok: false, code: "WINDOW_CHANGED", error: "窗口尺寸已变化" };
    });
    const tools = buildComputerTools(makeDeps(caller));
    const act = getTool(tools, "computer_act");

    await expect(act.execute("1", { window: "busy", action: "click", x: 100, y: 100, systemInput: true }, undefined, undefined, undefined as never))
      .rejects.toThrow("[USER_ACTIVE]");
    await expect(act.execute("2", { window: "locked", action: "click", x: 100, y: 100 }, undefined, undefined, undefined as never))
      .rejects.toThrow("桌面已锁定");
    await expect(act.execute("3", { window: "resized", action: "click", x: 100, y: 100 }, undefined, undefined, undefined as never))
      .rejects.toThrow("[WINDOW_CHANGED]");
  });

  it("computer_window handles show, activate, and release_inputs; computer_wait reports satisfied/timeout", async () => {
    const caller: DesktopHelperCaller = vi.fn(async (op, args) => {
      if (op === "window" && args.action === "release_inputs") return { ok: true, data: { released: 2 } };
      if (op === "window") return { ok: true, data: { hwnd: 99, title: "终端", foregroundChanged: false } };
      if (op === "wait") return { ok: true, data: { satisfied: true, condition: "appear", elapsedMs: 140, detail: { tree: '- [@c1] Button "完成"' } } };
      return { ok: true, data: {} };
    });
    const tools = buildComputerTools(makeDeps(caller));

    const w1 = await getTool(tools, "computer_window").execute("1", { action: "show", window: 99 }, undefined, undefined, undefined as never);
    expect((w1.content[0] as { text: string }).text).toContain("前台变化：否");

    const w2 = await getTool(tools, "computer_window").execute("2", { action: "release_inputs" }, undefined, undefined, undefined as never);
    expect((w2.content[0] as { text: string }).text).toContain("已释放 2 个");

    const wt = await getTool(tools, "computer_wait").execute("3", { window: 99, query: "完成" }, undefined, undefined, undefined as never);
    expect((wt.content[0] as { text: string }).text).toContain("等待满足");
    expect((wt.content[0] as { text: string }).text).toContain("[@c1]");
  });
});

describe("createComputerSkillExtension (computerMode linkage)", () => {
  function runBeforeStart(
    active: () => boolean,
    skill: () => { name: string; filePath?: string; description?: string } | undefined,
    systemPrompt = "BASE"
  ) {
    let handler: ((event: { systemPrompt: string }) => { systemPrompt: string } | undefined) | undefined;
    const ext = createComputerSkillExtension({ active, skill });
    const fakePi = {
      on: (event: string, cb: typeof handler) => {
        if (event === "before_agent_start") handler = cb;
      }
    } as unknown as ExtensionAPI;
    if (typeof ext === "function") ext(fakePi);
    else ext.factory(fakePi);
    return handler?.({ systemPrompt });
  }

  it("emits zero bytes when computerMode is off or skill is disabled", () => {
    const skill = { name: "电脑控制", filePath: "C:/app/resources/skills/computer-use/SKILL.md", description: "桌面操作指南" };
    expect(runBeforeStart(() => false, () => skill)).toBeUndefined();
    expect(runBeforeStart(() => true, () => undefined)).toBeUndefined();
    expect(buildComputerSkillReminder({ name: "电脑控制" })).toBeUndefined();
  });

  it("appends a byte-stable skill pointer when computerMode is active and stays idempotent on retries", () => {
    const skill = { name: "电脑控制", filePath: "C:/app/resources/skills/computer-use/SKILL.md", description: "桌面操作指南" };
    const first = runBeforeStart(() => true, () => skill, "BASE");
    expect(first?.systemPrompt).toContain("C:/app/resources/skills/computer-use/SKILL.md");
    expect(first?.systemPrompt).toContain("先用 read 工具完整读取");
    // Re-running with the already-augmented prompt is a no-op (prefix stays byte-stable)
    expect(runBeforeStart(() => true, () => skill, first!.systemPrompt)).toBeUndefined();
  });
});

describe("per-app persistent consent store & permission gate (M2)", () => {
  const NOTEPAD: ComputerAppSubject = {
    appId: "c:\\windows\\system32\\notepad.exe",
    appName: "记事本",
    exePath: "C:\\Windows\\System32\\notepad.exe",
    windowTitle: "无标题 - 记事本",
    iconDataUrl: "data:image/png;base64,iVBORw0KGgo=",
    persistable: true
  };
  const WECHAT: ComputerAppSubject = {
    appId: "c:\\program files\\wechat\\wechat.exe",
    appName: "微信",
    exePath: "C:\\Program Files\\WeChat\\WeChat.exe",
    windowTitle: "微信",
    persistable: true
  };

  it("normalizes appIds, rejects ephemeral pid: keys, sanitizes icons, and persists atomically", () => {
    expect(normalizeComputerAppId(" C:/Windows/System32/Notepad.EXE ")).toBe("c:\\windows\\system32\\notepad.exe");
    expect(isPersistableComputerAppId("pid:1234")).toBe(false);
    expect(isPersistableComputerAppId("Microsoft.WindowsCalculator_8wekyb3d8bbwe!App")).toBe(true);
    expect(sanitizeIconDataUrl("data:image/png;base64,AAAA")).toBe("data:image/png;base64,AAAA");
    expect(sanitizeIconDataUrl("https://evil.example/icon.png")).toBeUndefined();

    const dir = mkdtempSync(join(tmpdir(), "pidesktop-app-grants-"));
    try {
      const file = join(dir, "computer-app-grants.json");
      const store = new ComputerAppGrantStore(file);
      store.set(NOTEPAD, "allow", 100);
      store.set(WECHAT, "deny", 200);
      // Ephemeral pid app is ignored for disk persistence
      store.set({ appId: "pid:999", appName: "Temp", persistable: false }, "allow", 300);

      // Reload from disk verifies persistence & ordering (latest first)
      const reloaded = new ComputerAppGrantStore(file);
      expect(reloaded.list().map((g) => `${g.appName}:${g.decision}`)).toEqual(["微信:deny", "记事本:allow"]);
      expect(reloaded.get("C:/WINDOWS/system32/NOTEPAD.EXE")?.decision).toBe("allow");

      const revoked = reloaded.revoke(NOTEPAD.appId);
      expect(revoked.changed).toBe(true);
      expect(reloaded.get(NOTEPAD.appId)).toBeUndefined();

      const cleared = reloaded.clear();
      expect(cleared.changed).toBe(true);
      expect(new ComputerAppGrantStore(file).list()).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("resolveComputerAppSubject calls resolve_app and normalizes returned metadata", async () => {
    const caller: DesktopHelperCaller = vi.fn(async () => ({
      ok: true,
      data: {
        found: true,
        appId: "C:/Windows/System32/notepad.exe",
        appName: "记事本",
        exePath: "C:\\Windows\\System32\\notepad.exe",
        windowTitle: "notes.txt - 记事本",
        persistable: true,
        iconDataUrl: "data:image/png;base64,iVBORw0KGgo="
      }
    }));
    const subject = await resolveComputerAppSubject({ kind: "window", selector: 123, mutating: false }, {
      enabled: () => true,
      callHelper: caller
    });
    expect(subject).toEqual({
      appId: "c:\\windows\\system32\\notepad.exe",
      appName: "记事本",
      exePath: "C:\\Windows\\System32\\notepad.exe",
      windowTitle: "notes.txt - 记事本",
      iconDataUrl: "data:image/png;base64,iVBORw0KGgo=",
      persistable: true
    });
    // Disabled global switch skips helper completely
    const skipped = await resolveComputerAppSubject({ kind: "window", selector: 123, mutating: false }, {
      enabled: () => false,
      callHelper: caller
    });
    expect(skipped).toBeUndefined();
    expect(caller).toHaveBeenCalledTimes(1);
  });

  it("enforces first-touch per-app consent, persistent allow/deny, per-app session isolation, and mode boundaries", async () => {
    const store = new ComputerAppGrantStore();
    const emitted: PermissionRequest[] = [];
    const broker = new PermissionBroker((req) => emitted.push(req));
    let mode: AccessMode = "workspace";

    const deps = {
      broker,
      workspace: () => "/ws",
      accessMode: () => mode,
      session: () => ({ sessionId: "sess-1" } as never),
      agent: () => ({ id: "default" } as never),
      computerAppAccess: {
        resolveApp: async (target: { selector: string | number }) =>
          String(target.selector).includes("微信") ? WECHAT : NOTEPAD,
        getGrant: (id: string) => store.get(id),
        saveGrant: (app: ComputerAppSubject, dec: "allow" | "deny") => { store.set(app, dec); }
      }
    };

    // 1) First touch on Notepad (even observe) in workspace mode prompts with desktopApp metadata
    const p1 = requestPermission(deps, "computer_observe", { window: "记事本" }, "call-1");
    await vi.waitFor(() => expect(emitted).toHaveLength(1));
    expect(emitted[0]!.desktopApp?.appName).toBe("记事本");
    expect(emitted[0]!.desktopApp?.iconDataUrl).toBe("data:image/png;base64,iVBORw0KGgo=");
    broker.resolve(emitted[0]!.id, "allow-session");
    await expect(p1).resolves.toBe("allow-session");

    // 2) Subsequent computer_act on SAME app reuses per-app session grant (no second prompt)
    await expect(requestPermission(deps, "computer_act", { window: "记事本", action: "invoke" }, "call-2"))
      .resolves.toBe("allow-session");
    expect(emitted).toHaveLength(1);

    // 3) Touching a DIFFERENT app (WeChat) MUST prompt independently (per-app isolation!)
    const p3 = requestPermission(deps, "computer_observe", { window: "微信" }, "call-3");
    await vi.waitFor(() => expect(emitted).toHaveLength(2));
    expect(emitted[1]!.desktopApp?.appName).toBe("微信");
    broker.resolve(emitted[1]!.id, "deny-always");
    await expect(p3).resolves.toBe("deny-always");
    expect(store.get(WECHAT.appId)?.decision).toBe("deny");

    // 4) Permanently denied app stays blocked EVEN in full mode (zero popups)
    mode = "full";
    const causes: string[] = [];
    await expect(requestPermission(deps, "computer_act", { window: "微信", action: "invoke" }, "call-4", "root-agent", {
      onSettled: (s) => causes.push(`${s.decision}:${s.cause}`)
    })).resolves.toBe("deny-always");
    expect(emitted).toHaveLength(2);
    expect(causes).toEqual(["deny-always:app-deny"]);

    // 5) Persistent allow-always bypasses future sessions in ask/workspace mode
    mode = "ask";
    broker.reset("sess-1");
    const p5 = requestPermission(deps, "computer_act", { window: "记事本", action: "invoke" }, "call-5");
    await vi.waitFor(() => expect(emitted).toHaveLength(3));
    broker.resolve(emitted[2]!.id, "allow-always");
    await expect(p5).resolves.toBe("allow-always");
    expect(store.get(NOTEPAD.appId)?.decision).toBe("allow");

    broker.reset("sess-1");
    await expect(requestPermission(deps, "computer_act", { window: "记事本", action: "invoke" }, "call-6"))
      .resolves.toBe("allow-always");
    expect(emitted).toHaveLength(3);

    // 6) In read-only mode, mutating act is STILL hard-blocked by mode even if app is allow-always,
    //    while read-only observe on the permanently allowed app succeeds!
    mode = "read-only";
    let toolCallHandler: ((event: { toolName: string; input: Record<string, unknown>; toolCallId: string }) => Promise<unknown>) | undefined;
    const ext = createPermissionExtension(deps, () => undefined);
    const fakePi = { on: (ev: string, cb: typeof toolCallHandler) => { if (ev === "tool_call") toolCallHandler = cb; } } as unknown as ExtensionAPI;
    if (typeof ext === "function") ext(fakePi); else ext.factory(fakePi);

    const blockedAct = await toolCallHandler!({ toolName: "computer_act", input: { window: "记事本", action: "invoke" }, toolCallId: "c-ro-1" }) as { block?: boolean; reason?: string } | undefined;
    expect(blockedAct?.block).toBe(true);
    expect(blockedAct?.reason).toContain("read-only");

    const allowedObs = await toolCallHandler!({ toolName: "computer_observe", input: { window: "记事本" }, toolCallId: "c-ro-2" });
    expect(allowedObs).toBeUndefined();

    const blockedObsWechat = await toolCallHandler!({ toolName: "computer_observe", input: { window: "微信" }, toolCallId: "c-ro-3" }) as { block?: boolean; reason?: string } | undefined;
    expect(blockedObsWechat?.block).toBe(true);
    expect(blockedObsWechat?.reason).toContain("永久禁止");
  });
});

describe("M3: live preview cast, Grounding VLM routing, and computer_run_code REPL", () => {
  it("M3-1 ComputerPreviewCastManager streams frames, enforces LRU cap, honors dismiss, and auto-closes after turn end", async () => {
    vi.useFakeTimers();
    const emitted: ComputerPreviewEmitMessage[] = [];
    const closedHwnds = new Set<number>();
    let enabled = true;
    const manager = new ComputerPreviewCastManager({
      enabled: () => enabled,
      emit: (m) => emitted.push(m),
      captureFrame: async (hwnd) => {
        if (closedHwnds.has(hwnd)) return { ok: true, closed: true, hwnd };
        return {
          ok: true,
          hwnd,
          title: `Win-${hwnd}`,
          appName: `App-${hwnd}`,
          width: 480,
          height: 320,
          mimeType: "image/jpeg",
          imageB64: "AAAA"
        };
      },
      pollIntervalMs: 500,
      turnEndTimeoutMs: 2_000,
      maxWindowsPerSession: 2
    });

    manager.noteActivity({ sessionId: "s1", hwnd: 101, actionLabel: "invoke", point: [500, 400] });
    await Promise.resolve();
    await Promise.resolve();
    expect(emitted.some((m) => m.kind === "frame" && m.frame.hwnd === 101 && m.frame.point?.[0] === 500)).toBe(true);

    // LRU cap = 2: adding 102 and 103 evicts 101
    vi.advanceTimersByTime(10);
    manager.noteActivity({ sessionId: "s1", hwnd: 102 });
    vi.advanceTimersByTime(10);
    manager.noteActivity({ sessionId: "s1", hwnd: 103 });
    expect(manager.activeCount("s1")).toBe(2);
    expect(emitted.some((m) => m.kind === "close" && m.hwnd === 101)).toBe(true);

    // Dismissing 102 blocks subsequent activity in the same session
    manager.dismiss("s1", 102);
    expect(manager.activeCount("s1")).toBe(1);
    const beforeLen = emitted.length;
    manager.noteActivity({ sessionId: "s1", hwnd: 102 });
    expect(manager.activeCount("s1")).toBe(1);
    expect(emitted.length).toBe(beforeLen);

    // Turn end closes remaining previews after turnEndTimeoutMs
    manager.onTurnEnd("s1");
    await vi.advanceTimersByTimeAsync(2_050);
    expect(manager.activeCount("s1")).toBe(0);
    expect(emitted.some((m) => m.kind === "close" && m.hwnd === 103)).toBe(true);

    // Disabling livePreview stops everything cleanly
    enabled = false;
    manager.noteActivity({ sessionId: "s2", hwnd: 201 });
    expect(manager.activeCount()).toBe(0);
    vi.useRealTimers();
  });

  it("M3-3 parses UIA/OCR observe items and Grounding VLM JSON, short-circuiting Tier 1/2 and escalating to Tier 3 VLM", async () => {
    const items = parseObserveItems(
      '- [@c1] Button "保存草稿" [Invoke] @(820,45)\n- [@c2] OcrText "导出报表" @(640,210)'
    );
    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({ ref: "@c1", role: "Button", name: "保存草稿", source: "uia", x: 820, y: 45 });
    expect(items[1]).toMatchObject({ ref: "@c2", role: "OcrText", name: "导出报表", source: "ocr", x: 640, y: 210 });

    expect(parseGroundingResponse('```json\n{"found":true,"x":312.4,"y":488.7,"confidence":0.94,"reason":"裁剪图标"}\n```'))
      .toMatchObject({ found: true, x: 312, y: 489, confidence: 0.94 });
    expect(parseGroundingResponse('{"found":true,"x":100,"y":100,"confidence":0.2}')).toMatchObject({ found: false });
    expect(parseGroundingResponse("not-json")).toMatchObject({ found: false });

    const completeSimple = vi.fn(async () => ({
      role: "assistant" as const,
      content: [{ type: "text" as const, text: '{"found":true,"x":77,"y":285,"confidence":0.95,"reason":"左侧工具栏裁剪图标"}' }]
    }));
    const actCalls: Array<Record<string, unknown>> = [];
    const caller: DesktopHelperCaller = vi.fn(async (op, args) => {
      if (op === "observe" && args.query === "保存草稿") {
        return { ok: true, data: { hwnd: 50, tree: '- [@c4] Button "保存草稿" [Invoke] @(820,45)' } };
      }
      if (op === "observe" && args.query === "左侧裁剪图标") {
        return { ok: true, data: { hwnd: 50, tree: "" } };
      }
      if (op === "observe" && args.screenshot === true) {
        return { ok: true, data: { hwnd: 50, screenshot: { imageB64: "SHOTB64", mimeType: "image/jpeg" } } };
      }
      if (op === "act") {
        actCalls.push(args);
        return { ok: true, data: { hwnd: 50, title: "绘图软件", steps: [{ action: "click", disruptionLevel: 4, client: [77, 285] }] } };
      }
      return { ok: true, data: {} };
    });

    const tools = buildComputerTools(makeDeps(caller, {
      grounding: {
        enabled: () => true,
        resolveModel: () => ({ provider: "test", id: "vision-grounder", input: ["text", "image"] } as never),
        caller: () => ({ completeSimple } as never)
      }
    }));
    const act = getTool(tools, "computer_act");

    // 1) Tier 1 UIA short-circuit: zero VLM calls!
    const rUia = await act.execute("1", { window: 50, action: "invoke", target: "保存草稿" }, undefined, undefined, undefined as never);
    expect(completeSimple).not.toHaveBeenCalled();
    expect(actCalls[0]!.ref).toBe("@c4");
    expect((rUia.content[0] as { text: string }).text).toContain("[视觉路由 UIA]");

    // 2) Tier 3 Grounding VLM escalation: UIA/OCR miss -> VLM returns (77, 285)
    const rVlm = await act.execute("2", { window: 50, action: "click", target: "左侧裁剪图标" }, undefined, undefined, undefined as never);
    expect(completeSimple).toHaveBeenCalledTimes(1);
    expect(actCalls[1]).toMatchObject({ x: 77, y: 285, normalized: true });
    expect((rVlm.content[0] as { text: string }).text).toContain("Grounding VLM");
    expect((rVlm.content[0] as { text: string }).text).toContain("(77, 285)");
  });

  it("M3-2 computer_run_code executes persistent JS orchestration, enforces permission gate, isolates globals, and attaches inspect images", async () => {
    const authCalls: string[] = [];
    let allowAct = true;
    const helperCalls: Array<{ op: string; args: Record<string, unknown> }> = [];
    const caller: DesktopHelperCaller = vi.fn(async (op, args) => {
      helperCalls.push({ op, args });
      if (op === "observe") {
        return {
          ok: true,
          data: {
            hwnd: 88,
            title: "审批表",
            appName: "ERP",
            tree: '- [@c1] CheckBox "待审核 ¥1200" [Toggle]\n- [@c2] CheckBox "已通过 ¥900" [Toggle]\n- [@c3] CheckBox "待审核 ¥3400" [Toggle]',
            ...(args.screenshot ? { screenshot: { imageB64: "PNGDATA", mimeType: "image/png" } } : {})
          }
        };
      }
      if (op === "act") {
        return { ok: true, data: { hwnd: 88, title: "审批表", steps: [{ action: "toggle", disruptionLevel: 4 }] } };
      }
      return { ok: true, data: {} };
    });

    const runner = new ComputerCodeRunner();
    const codeTool = buildComputerCodeTool(makeDeps(caller, {
      authorizeCodeTool: async (toolName, _args) => {
        authCalls.push(toolName);
        if (toolName === "computer_act" && !allowAct) {
          return { allowed: false, reason: "应用已被永久禁止" };
        }
        return { allowed: true };
      }
    }), runner);

    // Turn 1: filter items in JS, toggle matching refs, store count in persistent `state`, attach screenshot via `inspect`
    const r1 = await codeTool.execute("1", {
      code: `
        const obs = await desktop.observe(88, { screenshot: true });
        const targets = obs.items.filter((i) => i.name.includes("待审核"));
        for (const item of targets) {
          await desktop.act(88, { action: "toggle", ref: item.ref });
        }
        state.lastCount = targets.length;
        inspect(obs);
        return { matched: targets.map((t) => t.ref), hasProcess: typeof process !== "undefined", hasRequire: typeof require !== "undefined" };
      `
    }, undefined, undefined, undefined as never);

    expect(authCalls).toEqual(["computer_observe", "computer_act", "computer_act"]);
    expect(r1.content).toHaveLength(2);
    expect(r1.content[1]).toEqual({ type: "image", data: "PNGDATA", mimeType: "image/png" });
    const text1 = (r1.content[0] as { text: string }).text;
    expect(text1).toContain("@c1");
    expect(text1).toContain("@c3");
    expect(text1).toContain('"hasProcess": false');
    expect(text1).toContain('"hasRequire": false');

    // Turn 2: persistent `state.lastCount` survives across turns; object-style calling works too
    const r2 = await codeTool.execute("2", {
      code: `
        const obs2 = await desktop.observe({ window: 88 });
        await desktop.act({ window: 88, action: "click", ref: "@c1", systemInput: true, observeAfter: "screenshot" });
        return { count: state.lastCount, itemCount: obs2.items.length };
      `
    }, undefined, undefined, undefined as never);
    expect((r2.content[0] as { text: string }).text).toContain('"count": 2');
    const lastActCall = helperCalls.filter((c) => c.op === "act").at(-1);
    expect(lastActCall?.args).toMatchObject({ window: 88, action: "click", ref: "@c1", systemInput: true, observeAfter: "screenshot" });

    const rReset = await codeTool.execute("3", { reset: true, code: "return state.lastCount ?? -1;" }, undefined, undefined, undefined as never);
    expect((rReset.content[0] as { text: string }).text).toContain("-1");

    // Permission gate cannot be bypassed from inside script
    allowAct = false;
    await expect(codeTool.execute("4", {
      code: 'await desktop.act(88, { action: "invoke", ref: "@c1" });'
    }, undefined, undefined, undefined as never)).rejects.toThrow("应用已被永久禁止");
  });
});
