import { describe, expect, it, vi } from "vitest";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { permissionAction, toolRisk } from "./permissions.js";
import { summarizeArgs } from "./runtime-permissions.js";
import {
  buildComputerSkillReminder,
  buildComputerTools,
  createComputerSkillExtension,
  describeHelperFailure,
  describeWindowAmbiguity,
  formatExternalActivityNotice,
  formatHeldInputsNotice,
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
    expect(permissionAction("workspace", "computer_act", "desktop")).toBe("allow");
    expect(permissionAction("full", "computer_act", "desktop")).toBe("allow");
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
    expect(text).toContain(".pidesktop/computer/shot.jpg");
    expect(text).toContain("[@c2] Button");
    expect(text).toContain("手动操作了窗口");
    expect(res.content[1]).toEqual({ type: "image", data: "AAAA", mimeType: "image/jpeg" });
  });

  it("computer_act executes batch steps, pushes window highlight bounds + click point to overlay, and attaches observeAfter", async () => {
    const signals: ComputerOverlaySignal[] = [];
    const caller: DesktopHelperCaller = vi.fn(async () => ({
      ok: true,
      data: {
        hwnd: 777,
        title: "表单窗口",
        bounds: { x: 120, y: 80, width: 640, height: 480 },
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

    const tools = buildComputerTools(makeDeps(caller, { notify: (s) => signals.push(s) }));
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

    // Pre-call banner + post-call window highlight frame with point ripple
    expect(signals.length).toBe(2);
    expect(signals[1]).toMatchObject({
      kind: "show",
      bounds: { x: 120, y: 80, width: 640, height: 480 },
      point: { x: 300, y: 260 },
      mode: "background"
    });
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
