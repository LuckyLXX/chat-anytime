import { existsSync, mkdtempSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { permissionAction, toolRisk } from "./permissions.js";
import {
  CU_RESULT_MARKER,
  OP_CLICK,
  OP_INSPECT,
  OP_MOUSE,
  OP_PRESS,
  OP_SCREENSHOT,
  OP_TYPE,
  OP_WINDOWS,
  buildComputerScript,
  buildComputerTools,
  describeComputerSpawnFailure,
  describeWindowAmbiguity,
  disposeComputerWorkers,
  locateLjqCtrlDir,
  mapScreenshotPoint,
  parseComputerOutput,
  resetComputerPythonDetector,
  type ComputerToolDeps,
  type PythonSpawn
} from "./runtime-computer.js";
import { callPersistentComputerWorker } from "./computer-worker.js";

afterEach(() => {
  resetComputerPythonDetector();
  vi.restoreAllMocks();
});

function makeDeps(overrides: Partial<ComputerToolDeps> = {}): ComputerToolDeps {
  return {
    workspace: () => "/ws",
    enabled: () => true,
    locateScriptDir: () => "/skill-dir",
    ...overrides
  };
}

/** A spawn mock that answers the launcher probe, then replays a scripted payload. */
function mockSpawn(payload: Record<string, unknown>, notes: string[] = []): PythonSpawn {
  return vi.fn(async (_command: string[], script: string) => {
    if (script.includes("cu-ok")) return { stdout: "cu-ok\n", stderr: "", code: 0 };
    const lines = [...notes, `${CU_RESULT_MARKER}${JSON.stringify(payload)}`];
    return { stdout: `${lines.join("\n")}\n`, stderr: "", code: 0 };
  }) as unknown as PythonSpawn;
}

describe("buildComputerScript", () => {
  it("embeds the script dir and base64-encoded args (round-trips exactly, no quoting hazards)", () => {
    const script = buildComputerScript("D:\\skill dir'with quotes", "out({'ok': True})", { window: "记事\"本'", x: 12 });
    expect(script).toContain(`sys.path.insert(0, "D:\\\\skill dir'with quotes")`);
    // the base64 blob must decode back to the original args verbatim
    const match = /b64decode\("([A-Za-z0-9+/=]+)"\)/u.exec(script);
    expect(match).toBeTruthy();
    expect(JSON.parse(Buffer.from(match![1]!, "base64").toString("utf8"))).toEqual({ window: "记事\"本'", x: 12 });
    expect(script).toContain(CU_RESULT_MARKER);
  });
});

describe("parseComputerOutput", () => {
  it("extracts the marker line as JSON and collects Click-check diagnostics as notes", () => {
    const stdout = [
      "[TIPS] always use physical coordinates!",
      "[Click check] changed | 命中 '✓' | fg: \"记事本\" ",
      `${CU_RESULT_MARKER}${JSON.stringify({ ok: true, verdict: "changed", screen: [100, 200] })}`
    ].join("\n");
    const outcome = parseComputerOutput(stdout, "");
    expect(outcome.ok).toBe(true);
    expect(outcome.data?.screen).toEqual([100, 200]);
    expect(outcome.notes).toHaveLength(2);
    expect(outcome.notes[0]).toContain("physical coordinates");
    expect(outcome.notes[1]).toContain("命中");
  });

  it("surfaces the python-side error payload", () => {
    const outcome = parseComputerOutput(`${CU_RESULT_MARKER}${JSON.stringify({ ok: false, error: "RuntimeError: window not found: xyz" })}\n`, "");
    expect(outcome.ok).toBe(false);
    expect(outcome.error).toContain("window not found");
  });

  it("reports a parseable error when the marker line is missing", () => {
    const outcome = parseComputerOutput("Traceback (most recent call last):\n  File ...\nModuleNotFoundError: No module named 'win32gui'", "");
    expect(outcome.ok).toBe(false);
    expect(outcome.error).toContain("ModuleNotFoundError");
  });
});

describe("describeComputerSpawnFailure", () => {
  it("classifies missing script dir / deps / python with actionable guidance", () => {
    expect(describeComputerSpawnFailure(undefined, true)).toContain("ljqCtrl.py");
    expect(describeComputerSpawnFailure(new Error("ModuleNotFoundError: No module named 'win32api'"), false)).toContain("pip install pywin32 pillow");
    expect(describeComputerSpawnFailure(new Error("Command failed: python 不是内部或外部命令 ENOENT"), false)).toContain("Python 3.10+");
    expect(describeComputerSpawnFailure(new Error("boom"), false)).toContain("boom");
  });
});

describe("locateLjqCtrlDir", () => {
  it("prefers the project skill dir, falls back to global, returns undefined when absent", () => {
    const root = mkdtempSync(join(tmpdir(), "cu-locate-"));
    try {
      const project = join(root, "ws", ".pidesktop-skills", "computer-use");
      const global = join(root, "agent", "pidesktop-skills", "computer-use");
      expect(locateLjqCtrlDir(join(root, "agent"), join(root, "ws"))).toBeUndefined();
      mkdirSync(project, { recursive: true });
      writeFileSync(join(project, "ljqCtrl.py"), "# stub");
      expect(locateLjqCtrlDir(join(root, "agent"), join(root, "ws"))).toBe(project);
      mkdirSync(global, { recursive: true });
      writeFileSync(join(global, "ljqCtrl.py"), "# stub");
      expect(locateLjqCtrlDir(join(root, "agent"), join(root, "ws"))).toBe(project);
      expect(locateLjqCtrlDir(join(root, "agent"), undefined)).toBe(global);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("falls back to the bundled app skills dir after project and global", () => {
    const root = mkdtempSync(join(tmpdir(), "cu-bundled-"));
    try {
      const global = join(root, "agent", "pidesktop-skills", "computer-use");
      const bundled = join(root, "resources", "skills", "computer-use");
      mkdirSync(bundled, { recursive: true });
      writeFileSync(join(bundled, "ljqCtrl.py"), "# stub");
      // 仅内置存在：任意工作区都能命中。优先级最低的是共享目录 ~/.agents/skills，
      // 它在开发机上可能也有同名 skill（那时它胜出），所以按优先级推期望值。
      const sharedDir = join(homedir(), ".agents", "skills", "computer-use");
      const onlyBundled = existsSync(sharedDir) ? sharedDir : bundled;
      expect(locateLjqCtrlDir(join(root, "agent"), join(root, "ws"), join(root, "resources", "skills"))).toBe(onlyBundled);
      expect(locateLjqCtrlDir(join(root, "agent"), undefined, join(root, "resources", "skills"))).toBe(onlyBundled);
      // 用户全局存在时优先于内置（用户可覆盖内置行为）
      mkdirSync(global, { recursive: true });
      writeFileSync(join(global, "ljqCtrl.py"), "# stub");
      expect(locateLjqCtrlDir(join(root, "agent"), join(root, "ws"), join(root, "resources", "skills"))).toBe(global);
      // 项目优先于全局与内置
      const project = join(root, "ws", ".pidesktop-skills", "computer-use");
      mkdirSync(project, { recursive: true });
      writeFileSync(join(project, "ljqCtrl.py"), "# stub");
      expect(locateLjqCtrlDir(join(root, "agent"), join(root, "ws"), join(root, "resources", "skills"))).toBe(project);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
  it("treats the shared ~/.agents/skills dir as the last resort", () => {
    const root = mkdtempSync(join(tmpdir(), "cu-last-"));
    try {
      const sharedDir = join(homedir(), ".agents", "skills", "computer-use");
      expect(locateLjqCtrlDir(undefined, undefined, join(root, "missing"))).toBe(existsSync(join(sharedDir, "ljqCtrl.py")) ? sharedDir : undefined);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("coordinate mapping and window matching", () => {
  it("maps screenshot coordinates back through recorded scale, axis scales, and region offsets", () => {
    expect(mapScreenshotPoint(150, 100, 0.5)).toEqual({ x: 300, y: 200 });
    expect(mapScreenshotPoint(151, 100, 0.5)).toEqual({ x: 302, y: 200 });
    expect(mapScreenshotPoint(150, 100, 1)).toEqual({ x: 150, y: 100 });
    expect(mapScreenshotPoint(150, 100, undefined)).toEqual({ x: 150, y: 100 });
    expect(mapScreenshotPoint(150, 100, 0)).toEqual({ x: 150, y: 100 });
    expect(mapScreenshotPoint(50, 40, { scale: 0.5, scaleX: 0.5, scaleY: 0.25, clientW: 1000, clientH: 800, offsetX: 100, offsetY: 200 })).toEqual({ x: 200, y: 360 });
  });

  it("keeps screenshot scale when switching from title to hwnd on click", async () => {
    const calls: Array<{ op: string; args: Record<string, unknown> }> = [];
    const callWorker = vi.fn(async (_dir: string, op: string, args: Record<string, unknown>) => {
      calls.push({ op, args });
      if (op === "screenshot") {
        return {
          ok: true,
          notes: [],
          data: { ok: true, hwnd: 12345, width: 800, height: 450, client_width: 1600, client_height: 900, scale: 0.5, scale_x: 0.5, scale_y: 0.5, origin: [0, 0], title: "记事本", mode: "background", fg_ok: true, mime_type: "image/jpeg", image_b64: "" }
        };
      }
      return {
        ok: true,
        notes: [],
        data: { ok: true, hwnd: 12345, screen: [300, 200], title: "记事本", hit_ok: true, client_changed: true, client_diff_ratio: 0.1, roi_changed: true, fg_ok: true, fg_title_after: "记事本", verdict: "changed", advice: "ok", client_size: [1600, 900] }
      };
    });
    const tools = buildComputerTools(makeDeps({ callWorker }));
    await tools[1]!.execute("id", { window: "记事本", maxWidth: 800 } as never, undefined, undefined, undefined as never);
    // 切换成 hwnd 数字点击，仍必须命中之前记下的 scale=0.5！
    await tools[2]!.execute("id", { window: 12345, x: 150, y: 100 } as never, undefined, undefined, undefined as never);
    expect(calls[1]?.args).toMatchObject({ window: 12345, x: 300, y: 200 });
  });

  it("warns when base64 image size exceeds 1.5MB (including 1.2MB raw PNG)", async () => {
    const tools = buildComputerTools(makeDeps({ spawnPython: mockSpawn({
      ok: true, width: 1920, height: 1080, client_width: 1920, client_height: 1080, scale: 1, png_bytes: 1.2 * 1024 * 1024,
      origin: [0, 0], title: "记事本", mode: "background", fg_ok: true, png_b64: ""
    }) }));
    const result = await tools[1]!.execute("id", { window: "记事本" } as never, undefined, undefined, undefined as never) as { content: { text: string }[] };
    expect(result.content[0]!.text).toContain("超过请求层单图预算");
  });

  it("reports ambiguous title matches instead of silently picking one", () => {
    const note = describeWindowAmbiguity({
      title: "记事本",
      hwnd: 11,
      window_matches: 2,
      window_candidates: [{ hwnd: 11, title: "记事本" }, { hwnd: 12, title: "记事本 - 2.txt" }]
    });
    expect(note).toContain("匹配到 2 个候选");
    expect(note).toContain("hwnd=12「记事本 - 2.txt」");
    expect(describeWindowAmbiguity({ hwnd: 11, window_matches: 1 })).toBe("");
  });

  it("scales a screenshot on request and keeps the coordinate contract visible", async () => {
    const tools = buildComputerTools(makeDeps({ spawnPython: mockSpawn({
      ok: true,
      width: 280,
      height: 180,
      client_width: 560,
      client_height: 360,
      scale: 0.5,
      origin: [10, 40],
      title: "记事本",
      mode: "background",
      fg_ok: true,
      png_b64: "aGVsbG8="
    }) }));
    const result = await tools[1]!.execute("id", { window: "记事本", maxWidth: 280 } as never, undefined, undefined, undefined as never) as { content: { text: string }[] };
    const text = result.content[0]!.text;
    expect(text).toContain("已按长边 280 缩放到 280×180（0.5×，客户区 560×360）");
    expect(text).toContain("仍直接传这张图上的坐标");
  });

  it("warns when the screenshot is over the request image budget", async () => {
    const tools = buildComputerTools(makeDeps({ spawnPython: mockSpawn({
      ok: true, width: 1920, height: 1080, client_width: 1920, client_height: 1080, scale: 1, png_bytes: 2.4 * 1024 * 1024,
      origin: [0, 0], title: "记事本", mode: "background", fg_ok: true, png_b64: ""
    }) }));
    const result = await tools[1]!.execute("id", { window: "记事本" } as never, undefined, undefined, undefined as never) as { content: { text: string }[] };
    expect(result.content[0]!.text).toContain("超过请求层单图预算");
    expect(result.content[0]!.text).toContain("maxWidth=1600");
  });

  it("passes the mapped client coordinates to the click and shows the conversion", async () => {
    const scripts: string[] = [];
    const spawn = vi.fn(async (_command: string[], script: string) => {
      if (script.includes("cu-ok")) return { stdout: "cu-ok\n", stderr: "", code: 0 };
      scripts.push(script);
      const payload = script.includes("GrabWindowBest")
        ? { ok: true, width: 280, height: 180, client_width: 560, client_height: 360, scale: 0.5, origin: [0, 0], title: "记事本", mode: "background", fg_ok: true, png_b64: "" }
        : { ok: true, screen: [300, 200], title: "记事本", hit_ok: true, client_changed: false, client_diff_ratio: 0, roi_changed: false, fg_ok: true, fg_title_after: "记事本", verdict: "warn_static", advice: "x", client_size: [560, 360] };
      return { stdout: `${CU_RESULT_MARKER}${JSON.stringify(payload)}\n`, stderr: "", code: 0 };
    }) as unknown as PythonSpawn;
    const tools = buildComputerTools(makeDeps({ spawnPython: spawn }));
    await tools[1]!.execute("id", { window: "记事本", maxWidth: 280 } as never, undefined, undefined, undefined as never);
    const result = await tools[2]!.execute("id", { window: "记事本", x: 150, y: 100 } as never, undefined, undefined, undefined as never) as { content: { text: string }[] };
    const clickScript = scripts.find((item) => item.includes("ljqCtrl.Click"))!;
    const args = JSON.parse(Buffer.from(/b64decode\("([A-Za-z0-9+/=]+)"\)/u.exec(clickScript)![1]!, "base64").toString("utf8"));
    expect(args).toMatchObject({ x: 300, y: 200 });
    expect(result.content[0]!.text).toContain("截图坐标 (150, 100) × 0.5 → 客户区 (300, 200)");
  });

  it("warns when the window was resized after the screenshot", async () => {
    const spawn = vi.fn(async (_command: string[], script: string) => {
      if (script.includes("cu-ok")) return { stdout: "cu-ok\n", stderr: "", code: 0 };
      const payload = script.includes("GrabWindowBest")
        ? { ok: true, width: 560, height: 360, client_width: 560, client_height: 360, scale: 1, origin: [0, 0], title: "记事本", mode: "background", fg_ok: true, png_b64: "" }
        : { ok: true, screen: [10, 10], title: "记事本", hit_ok: true, client_changed: false, client_diff_ratio: 0, roi_changed: false, fg_ok: true, fg_title_after: "记事本", verdict: "warn_static", advice: "x", client_size: [400, 300] };
      return { stdout: `${CU_RESULT_MARKER}${JSON.stringify(payload)}\n`, stderr: "", code: 0 };
    }) as unknown as PythonSpawn;
    const tools = buildComputerTools(makeDeps({ spawnPython: spawn }));
    await tools[1]!.execute("id", { window: "记事本" } as never, undefined, undefined, undefined as never);
    const result = await tools[2]!.execute("id", { window: "记事本", x: 10, y: 10 } as never, undefined, undefined, undefined as never) as { content: { text: string }[] };
    expect(result.content[0]!.text).toContain("窗口自上次截图后尺寸变了（560×360 → 400×300）");
  });

  it("surfaces ambiguous title matches in a click receipt", async () => {
    const tools = buildComputerTools(makeDeps({ spawnPython: mockSpawn({
      ok: true,
      screen: [10, 10],
      title: "记事本",
      hwnd: 11,
      window_matches: 2,
      window_candidates: [{ hwnd: 11, title: "记事本" }, { hwnd: 12, title: "记事本 - 2.txt" }],
      hit_ok: true,
      client_changed: false,
      client_diff_ratio: 0,
      roi_changed: false,
      fg_ok: true,
      fg_title_after: "记事本",
      verdict: "warn_static",
      advice: "x",
      client_size: [560, 360]
    }) }));
    const result = await tools[2]!.execute("id", { window: "记事本", x: 10, y: 10 } as never, undefined, undefined, undefined as never) as { content: { text: string }[] };
    expect(result.content[0]!.text).toContain("匹配到 2 个候选");
  });
});

describe("buildComputerTools", () => {
  it("exposes the seven tools with labels and promptSnippets", () => {
    const tools = buildComputerTools(makeDeps({ spawnPython: mockSpawn({ ok: true }) }));
    expect(tools.map((tool) => tool.name)).toEqual([
      "computer_windows",
      "computer_screenshot",
      "computer_click",
      "computer_type",
      "computer_press",
      "computer_inspect",
      "computer_mouse"
    ]);
    for (const tool of tools) {
      expect(tool.promptSnippet).toBeTruthy();
    }
  });

  it("triggers overlay notify only on interactive operations, not read-only screenshots/inspect", async () => {
    const notify = vi.fn();
    const callWorker = vi.fn(async (_dir: string, op: string) => {
      if (op === "screenshot") return { ok: true, notes: [], data: { ok: true, hwnd: 11, width: 100, height: 100, origin: [0, 0], title: "记事本", mode: "background", fg_ok: true, mime_type: "image/jpeg", image_b64: "" } };
      if (op === "inspect") return { ok: true, notes: [], data: { ok: true, hwnd: 11, title: "记事本", source: "uia", items: [] } };
      return { ok: true, notes: [], data: { ok: true, key: "enter", fg_title: "记事本" } };
    });
    const tools = buildComputerTools(makeDeps({ callWorker, notify }));
    await tools[1]!.execute("id", { window: "记事本" } as never, undefined, undefined, undefined as never);
    await tools[5]!.execute("id", { window: "记事本" } as never, undefined, undefined, undefined as never);
    expect(notify).not.toHaveBeenCalled();
    await tools[4]!.execute("id", { window: "记事本", key: "enter" } as never, undefined, undefined, undefined as never);
    expect(notify).toHaveBeenCalledTimes(1);
  });

  it("computer_inspect formats @cN controls and supports UIA ref click + screenshotAfter", async () => {
    const saveScreenshot = vi.fn(async () => ".pidesktop/screenshots/computer-after.jpg");
    const callWorker = vi.fn(async (_dir: string, op: string, args: Record<string, unknown>) => {
      if (op === "inspect") {
        return {
          ok: true,
          notes: [],
          data: {
            ok: true,
            hwnd: 11,
            title: "记事本",
            source: "uia",
            items: [{ ref: "@c1", role: "Button", name: "保存", center: [50, 30], rect: [20, 15, 80, 45], enabled: true }]
          }
        };
      }
      if (op === "click") {
        expect(args.ref).toBe("@c1");
        return {
          ok: true,
          notes: [],
          data: {
            ok: true,
            hwnd: 11,
            title: "记事本",
            mode: "uia_pattern",
            pattern: "Invoke",
            ref: "@c1",
            control: "保存",
            verdict: "changed",
            advice: "已触发",
            after_screenshot: {
              ok: true,
              hwnd: 11,
              width: 800,
              height: 600,
              client_width: 800,
              client_height: 600,
              scale: 1,
              origin: [0, 0],
              title: "记事本",
              mode: "background",
              fg_ok: true,
              mime_type: "image/jpeg",
              image_b64: "aGVsbG8="
            }
          }
        };
      }
      return { ok: true, notes: [], data: { ok: true } };
    });
    const tools = buildComputerTools(makeDeps({ callWorker, saveScreenshot }));
    const inspectRes = await tools[5]!.execute("id", { window: "记事本" } as never, undefined, undefined, undefined as never) as { content: { text: string }[] };
    expect(inspectRes.content[0]!.text).toContain("@c1 [Button]");
    expect(inspectRes.content[0]!.text).toContain("保存");

    const clickRes = await tools[2]!.execute("id", { window: "记事本", ref: "@c1", screenshotAfter: true } as never, undefined, undefined, undefined as never) as { content: { type: string; text?: string; mimeType?: string }[] };
    expect(clickRes.content[0]!.text).toContain("UIA Invoke");
    expect(clickRes.content[0]!.text).toContain("[操作后截图]");
    expect(clickRes.content[1]).toEqual({ type: "image", data: "aGVsbG8=", mimeType: "image/jpeg" });
    expect(saveScreenshot).toHaveBeenCalledWith("aGVsbG8=", "image/jpeg");
  });

  it("computer_type supports compound focus + clear + unicode + pressAfter, and computer_mouse supports scroll", async () => {
    const calls: Array<{ op: string; args: Record<string, unknown> }> = [];
    const callWorker = vi.fn(async (_dir: string, op: string, args: Record<string, unknown>) => {
      calls.push({ op, args });
      if (op === "type") {
        return {
          ok: true,
          notes: [],
          data: { ok: true, typed: 5, method: "unicode", clipboard_restored: null, clicked: { client: [100, 50] }, cleared: true, pressed_after: "enter", fg_title: "终端" }
        };
      }
      return { ok: true, notes: [], data: { ok: true, action: "scroll", direction: "down", amount: 5, title: "终端" } };
    });
    const tools = buildComputerTools(makeDeps({ callWorker }));
    const typeRes = await tools[3]!.execute("id", { window: "终端", x: 100, y: 50, text: "hello", clear: true, pressAfter: "enter" } as never, undefined, undefined, undefined as never) as { content: { text: string }[] };
    expect(typeRes.content[0]!.text).toContain("Unicode 直输");
    expect(typeRes.content[0]!.text).toContain("已先聚焦输入框");
    expect(typeRes.content[0]!.text).toContain("已清空原内容");
    expect(typeRes.content[0]!.text).toContain("并发送 enter");

    const mouseRes = await tools[6]!.execute("id", { window: "终端", action: "scroll", direction: "down", amount: 5 } as never, undefined, undefined, undefined as never) as { content: { text: string }[] };
    expect(mouseRes.content[0]!.text).toContain("向 down 滚动 5 格");
    expect(calls[1]?.args).toMatchObject({ action: "scroll", direction: "down", amount: 5 });
  });

  it("computer_windows formats the window list with a next-step hint", async () => {
    const tools = buildComputerTools(makeDeps({ spawnPython: mockSpawn({ ok: true, total: 2, windows: [
      { hwnd: 11, title: "记事本", class: "Notepad", w: 800, h: 600, client_w: 784, client_h: 561, minimized: false, pid: 4321, foreground: true },
      { hwnd: 22, title: "微信", class: "Qt", w: 400, h: 700, client_w: 400, client_h: 700, minimized: true, pid: 8765, foreground: false }
    ] }) }));
    const result = await tools[0]!.execute("id", {} as never, undefined, undefined, undefined as never) as { content: { text: string }[] };
    const text = result.content[0]!.text;
    expect(text).toContain("可见窗口 2 个");
    expect(text).toContain("hwnd=11 [Notepad] 记事本 (客户区 784×561 · 窗口 800×600) · 前台 · pid 4321");
    expect(text).toContain("hwnd=22 [Qt] 微信 (已最小化 · 窗口 400×700) · pid 8765");
    expect(text).toContain("computer_screenshot");
  });

  it("computer_screenshot returns an image part and persists through saveScreenshot", async () => {
    const saveScreenshot = vi.fn(async () => ".pidesktop/screenshots/computer-1.png");
    const tools = buildComputerTools(makeDeps({ spawnPython: mockSpawn({ ok: true, width: 800, height: 600, origin: [10, 40], title: "记事本", png_b64: "aGVsbG8=" }), saveScreenshot }));
    const result = await tools[1]!.execute("id", { window: "记事本" } as never, undefined, undefined, undefined as never) as { content: { type: string; text?: string; data?: string }[] };
    expect(result.content).toHaveLength(2);
    expect(result.content[1]).toEqual({ type: "image", data: "aGVsbG8=", mimeType: "image/png" });
    expect(result.content[0]!.text).toContain("computer-1.png");
    expect(result.content[0]!.text).toContain("截图的坐标系");
    expect(saveScreenshot).toHaveBeenCalledWith("aGVsbG8=", "image/png");
  });

  it("computer_screenshot reports the background path and a minimized restore", async () => {
    const tools = buildComputerTools(makeDeps({ spawnPython: mockSpawn({
      ok: true,
      width: 800,
      height: 600,
      origin: [10, 40],
      title: "记事本",
      mode: "background",
      restored: true,
      fg_ok: true,
      png_b64: "aGVsbG8="
    }) }));
    const result = await tools[1]!.execute("id", { window: "记事本" } as never, undefined, undefined, undefined as never) as { content: { text: string }[] };
    const text = result.content[0]!.text;
    expect(text).toContain("后台渲染截图，未抢占前台");
    expect(text).toContain("窗口原本最小化，已恢复显示");
    expect(text).not.toContain("⚠️");
  });

  it("computer_screenshot says when it fell back to a foreground capture", async () => {
    const tools = buildComputerTools(makeDeps({ spawnPython: mockSpawn({
      ok: true, width: 10, height: 10, origin: [0, 0], title: "记事本", mode: "foreground", restored: false, fg_ok: true, png_b64: ""
    }) }));
    const result = await tools[1]!.execute("id", { window: "记事本" } as never, undefined, undefined, undefined as never) as { content: { text: string }[] };
    expect(result.content[0]!.text).toContain("前台截图，已激活窗口");
  });

  it("computer_click renders the three-signal report (hit / change / foreground)", async () => {
    const spawn = mockSpawn(
      {
        ok: true,
        screen: [410, 640],
        title: "记事本",
        hit_ok: true,
        hit_title: "记事本",
        in_client: true,
        client_changed: true,
        client_diff_ratio: 0.2292,
        roi_changed: false,
        fg_ok: true,
        fg_title_after: "记事本",
        verdict: "changed",
        advice: "点击落到了目标窗口且界面有重绘，看起来生效了；关键动作仍建议截图确认。"
      },
      ["[Click check] changed | 命中 '✓' | 变化 有(整体 0.2292)/无(局部) | fg: '记事本'"]
    );
    const tools = buildComputerTools(makeDeps({ spawnPython: spawn }));
    const result = await tools[2]!.execute("id", { window: "记事本", x: 400, y: 600 } as never, undefined, undefined, undefined as never) as { content: { text: string }[] };
    const text = result.content[0]!.text;
    expect(text).toContain("已点击「记事本」客户区 (400, 600) → 屏幕 (410, 640)");
    expect(text).toContain("命中目标窗口");
    expect(text).toContain("客户区 有（客户区变化 0.2292）");
    expect(text).toContain("光标局部 无");
    expect(text).toContain("结论：点击落到了目标窗口");
    expect(text).toContain("[Click check]");
  });

  it("computer_click names the window the click actually landed on instead of blaming the coordinates", async () => {
    const tools = buildComputerTools(makeDeps({ spawnPython: mockSpawn({
      ok: true,
      screen: [410, 640],
      title: "记事本",
      hit_ok: false,
      hit_title: "微信",
      in_client: true,
      client_changed: false,
      client_diff_ratio: 0,
      roi_changed: false,
      fg_ok: true,
      fg_title_after: "记事本",
      verdict: "warn_hit",
      advice: "点击坐标上的顶层窗口是 hwnd=22（'微信'），不是目标 hwnd=11（'记事本'）。"
    }) }));
    const result = await tools[2]!.execute("id", { window: "记事本", x: 400, y: 600 } as never, undefined, undefined, undefined as never) as { content: { text: string }[] };
    const text = result.content[0]!.text;
    expect(text).toContain("该坐标上的顶层窗口是「微信」，不是目标窗口");
    expect(text).toContain("结论：");
    // 命中失败时绝不能再说“点歪了/坐标错了”式无害描述
    expect(text).not.toContain("0% 像素变化，说明点击落点不对");
  });

  it("treats 「no pixel change」 as a warning, never as a failure", async () => {
    const tools = buildComputerTools(makeDeps({ spawnPython: mockSpawn({
      ok: true,
      screen: [410, 640],
      title: "记事本",
      hit_ok: true,
      hit_title: "记事本",
      client_changed: false,
      client_diff_ratio: 0,
      roi_changed: false,
      fg_ok: true,
      fg_title_after: "记事本",
      verdict: "warn_static",
      advice: "点击后像素无变化——这可能正常（静态区域/无视觉回馈的控件），也可能点歪。"
    }) }));
    const result = await tools[2]!.execute("id", { window: "记事本", x: 10, y: 10 } as never, undefined, undefined, undefined as never) as { content: { text: string }[] };
    const text = result.content[0]!.text;
    expect(text).toContain("客户区 无（客户区变化 0）");
    expect(text).toContain("这可能正常");
    expect(text).toContain("命中目标窗口");
  });

  it("warns when the screenshot's foreground was a different window", async () => {
    const tools = buildComputerTools(makeDeps({ spawnPython: mockSpawn({
      ok: true,
      width: 800,
      height: 600,
      origin: [10, 40],
      title: "记事本",
      fg_ok: false,
      fg_title: "微信",
      png_b64: "aGVsbG8="
    }) }));
    const result = await tools[1]!.execute("id", { window: "记事本" } as never, undefined, undefined, undefined as never) as { content: { text: string }[] };
    const text = result.content[0]!.text;
    expect(text).toContain("截图时前台是「微信」不是目标窗口「记事本」");
    expect(text).toContain("不要基于这张图算坐标");
  });

  it("does not warn when the foreground check passed", async () => {
    const tools = buildComputerTools(makeDeps({ spawnPython: mockSpawn({ ok: true, width: 10, height: 10, origin: [0, 0], title: "记事本", fg_ok: true, fg_title: "记事本", png_b64: "" }) }));
    const result = await tools[1]!.execute("id", { window: "记事本" } as never, undefined, undefined, undefined as never) as { content: { text: string }[] };
    expect(result.content[0]!.text).not.toContain("⚠️");
  });

  it("collects Activate/GrabWindow/Guard diagnostics as notes, not just Click check", () => {
    const outcome = parseComputerOutput([
      "[Activate] ⚠️ 前台切换未生效：想要 hwnd=11",
      "[GrabWindow] ⚠️ 截图时前台不是目标窗口",
      "[Guard] refused_foreground | 前台是 hwnd=22（'微信'）",
      `${CU_RESULT_MARKER}${JSON.stringify({ ok: true })}`
    ].join("\n"), "");
    expect(outcome.notes).toHaveLength(3);
    expect(outcome.notes[0]).toContain("[Activate]");
    expect(outcome.notes[1]).toContain("[GrabWindow]");
    expect(outcome.notes[2]).toContain("[Guard]");
  });

  it("computer_click reports when the change was confirmed through background rendering", async () => {
    const tools = buildComputerTools(makeDeps({ spawnPython: mockSpawn({
      ok: true,
      screen: [410, 640],
      title: "记事本",
      hit_ok: true,
      hit_title: "记事本",
      in_client: true,
      client_changed: true,
      client_diff_ratio: 0.8123,
      client_change_source: "printwindow",
      roi_changed: false,
      fg_ok: true,
      fg_title_after: "记事本",
      verdict: "changed",
      advice: "屏幕像素对比没有发现变化，但后台渲染帧确认界面已经改变。"
    }) }));
    const result = await tools[2]!.execute("id", { window: "记事本", x: 400, y: 600 } as never, undefined, undefined, undefined as never) as { content: { text: string }[] };
    expect(result.content[0]!.text).toContain("后台渲染对比确认");
  });

  it("computer_type refuses to inject keys when the target cannot reach the foreground", async () => {
    const tools = buildComputerTools(makeDeps({ spawnPython: mockSpawn({
      ok: false,
      refused: true,
      verdict: "refused_foreground",
      error: "**未输入**：目标窗口没能切到前台，当前前台是「微信」",
      advice: "先把目标窗口点一下切到前台再试",
      fg_title: "微信"
    }, ["[Guard] refused_foreground | 前台是 hwnd=22（'微信'）"]) }));
    await expect(
      tools[3]!.execute("id", { window: "记事本", text: "你好" } as never, undefined, undefined, undefined as never)
    ).rejects.toThrow(/未输入/);
  });

  it("computer_press refuses to send keys when the target cannot reach the foreground", async () => {
    const tools = buildComputerTools(makeDeps({ spawnPython: mockSpawn({
      ok: false,
      refused: true,
      verdict: "refused_foreground",
      error: "**未发送按键**：目标窗口没能切到前台",
      fg_title: "微信"
    }) }));
    await expect(
      tools[4]!.execute("id", { window: "记事本", key: "ctrl+w" } as never, undefined, undefined, undefined as never)
    ).rejects.toThrow(/未发送按键/);
  });

  it("computer_type names the foreground window and reports an unrestored clipboard", async () => {
    const tools = buildComputerTools(makeDeps({ spawnPython: mockSpawn({ ok: true, typed: 2, clipboard_restored: false, fg_title: "记事本" }) }));
    const result = await tools[3]!.execute("id", { text: "你好", window: "记事本" } as never, undefined, undefined, undefined as never) as { content: { text: string }[] };
    const text = result.content[0]!.text;
    expect(text).toContain("已向「记事本」输入 2 个字符");
    expect(text).toContain("剪贴板原本不是文本，未恢复");
  });

  it("computer_press names where the keys went", async () => {
    const tools = buildComputerTools(makeDeps({ spawnPython: mockSpawn({ ok: true, key: "ctrl+s", fg_title: "记事本" }) }));
    const result = await tools[4]!.execute("id", { key: "ctrl+s", window: "记事本" } as never, undefined, undefined, undefined as never) as { content: { text: string }[] };
    expect(result.content[0]!.text).toContain("已发送按键 ctrl+s（前台「记事本」）");
  });

  it("refuses a click whose coordinates sit on another application's window", async () => {
    // 这是本修复最关键的回归：坐标越界时**不能真的点下去**（实测会点到用户的浏览器）。
    const tools = buildComputerTools(makeDeps({ spawnPython: mockSpawn({
      ok: false,
      refused: true,
      error: "**未点击**：坐标 (2000, 900) 上的顶层窗口是 hwnd=131836（'Edge'），不是目标 hwnd=11（'记事本'）",
      verdict: "refused_hit",
      screen: [2000, 900],
      hit_hwnd: 131836,
      hit_title: "Edge",
      hit_ok: false
    }, ["[Click check] refused_hit | 未点击：该坐标上是 hwnd=131836（'Edge'）"]) }));
    await expect(
      tools[2]!.execute("id", { window: "记事本", x: 2000, y: 900 } as never, undefined, undefined, undefined as never)
    ).rejects.toThrow(/未点击/);
    try {
      await tools[2]!.execute("id", { window: "记事本", x: 2000, y: 900 } as never, undefined, undefined, undefined as never);
    } catch (error) {
      // 拒绝原因（该坐标上是哪个窗口）必须传下去，而不是只给一句“失败”
      expect((error as Error).message).toContain("refused_hit");
      expect((error as Error).message).toContain("Edge");
      // 两个坐标系都要在：模型给客户区坐标，守卫看到屏幕坐标
      expect((error as Error).message).toContain("客户区 (2000, 900) → 屏幕 (2000, 900)");
    }
  });

  it("drives the click script through ljqCtrl.Click with the target hwnd (hit check needs it)", () => {
    const script = buildComputerScript("D:\\skill", OP_CLICK, { window: "记事本", x: 1, y: 2 });
    expect(script).toContain("ljqCtrl.Click(x, y, hwnd=hwnd");
    expect(script).toContain("report['client']");
  });

  it("routes keyboard ops through ForegroundGuard and backs up the clipboard safely", () => {
    const typeScript = buildComputerScript("D:\\skill", OP_TYPE, { text: "你好", window: "记事本" });
    expect(typeScript).toContain("ljqCtrl.ForegroundGuard");
    expect(typeScript).toContain("ljqCtrl.TryGetClipboardText");
    expect(typeScript).toContain("out({**refused");
    // 旧实现直接在顶层备份剪贴板：剪贴板是图片时会抛异常，整次输入作废
    expect(typeScript).not.toContain("bak = ljqCtrl.GetClipboardText()");
    const pressScript = buildComputerScript("D:\\skill", OP_PRESS, { key: "ctrl+s", window: "记事本" });
    expect(pressScript).toContain("ljqCtrl.ForegroundGuard");
    expect(pressScript).toContain("out({**refused");
  });

  it("takes screenshots through the background-first entry", () => {
    const script = buildComputerScript("D:\\skill", OP_SCREENSHOT, { window: "记事本" });
    expect(script).toContain("ljqCtrl.GrabWindowBest");
    expect(script).toContain("cu_mode");
  });

  it("generated operation scripts are valid Python (the transport must not hide a SyntaxError)", () => {
    const scripts = [
      buildComputerScript("D:\\skill", OP_WINDOWS, { query: "notepad" }),
      buildComputerScript("D:\\skill", OP_SCREENSHOT, { window: "记事本" }),
      buildComputerScript("D:\\skill", OP_CLICK, { window: "记事本", x: 1, y: 2, button: "double" }),
      buildComputerScript("D:\\skill", OP_TYPE, { text: "你好", window: "记事本" }),
      buildComputerScript("D:\\skill", OP_PRESS, { key: "ctrl+s", window: "记事本" }),
      buildComputerScript("D:\\skill", OP_INSPECT, { window: "记事本" }),
      buildComputerScript("D:\\skill", OP_MOUSE, { window: "记事本", action: "scroll" })
    ];
    const probe = spawnSync("python", ["-c", "pass"], { encoding: "utf8" });
    if (probe.error) return; // 没有 Python 的机器上只跳过这一层（selfcheck 会跑真链路）
    for (const script of scripts) {
      const parsed = spawnSync("python", ["-c", "import ast,sys;ast.parse(sys.stdin.read())"], {
        input: script,
        encoding: "utf8",
        env: { ...process.env, PYTHONIOENCODING: "utf-8", PYTHONUTF8: "1" }
      });
      expect(parsed.status, parsed.stderr).toBe(0);
    }
  });

  it("fails fast when the script dir is missing", async () => {
    const tools = buildComputerTools(makeDeps({ locateScriptDir: () => undefined, spawnPython: mockSpawn({ ok: true }) }));
    await expect(tools[0]!.execute("id", {} as never, undefined, undefined, undefined as never)).rejects.toThrow("ljqCtrl.py");
  });

  it("fails fast when no python launcher is available", async () => {
    const spawn = vi.fn(async () => ({ stdout: "", stderr: "not found", code: 127 })) as unknown as PythonSpawn;
    const tools = buildComputerTools(makeDeps({ spawnPython: spawn }));
    await expect(tools[0]!.execute("id", {} as never, undefined, undefined, undefined as never)).rejects.toThrow("Python 3.10+");
  });

  it("respects the master switch read live per call", async () => {
    let on = true;
    const tools = buildComputerTools(makeDeps({ enabled: () => on, spawnPython: mockSpawn({ ok: true }) }));
    on = false;
    await expect(tools[0]!.execute("id", {} as never, undefined, undefined, undefined as never)).rejects.toThrow("settings.computer.enabled");
  });

  it("rewrites window-not-found into a self-correcting hint", async () => {
    const tools = buildComputerTools(makeDeps({ spawnPython: mockSpawn({ ok: false, error: "RuntimeError: window not found: 不存在的窗口" }) }));
    await expect(tools[1]!.execute("id", { window: "不存在的窗口" } as never, undefined, undefined, undefined as never)).rejects.toThrow("computer_windows");
  });
});

describe("computer_* permissions", () => {
  it("marks input-injection tools as desktop risk and keeps observation ungated", () => {
    expect(toolRisk("/ws", "computer_click", { window: "x", x: 1, y: 2 })).toBe("desktop");
    expect(toolRisk("/ws", "computer_type", { text: "hi" })).toBe("desktop");
    expect(toolRisk("/ws", "computer_press", { key: "enter" })).toBe("desktop");
    expect(toolRisk("/ws", "computer_mouse", { window: "x", action: "scroll" })).toBe("desktop");
    expect(toolRisk("/ws", "computer_windows", {})).toBeUndefined();
    expect(toolRisk("/ws", "computer_inspect", { window: "x" })).toBeUndefined();
    expect(toolRisk("/ws", "computer_screenshot", { window: "x" })).toBeUndefined();
  });

  it("denies desktop risk in read-only, auto-allows in workspace, asks otherwise", () => {
    expect(permissionAction("read-only", "computer_click", "desktop")).toBe("deny");
    expect(permissionAction("workspace", "computer_click", "desktop")).toBe("allow");
    expect(permissionAction("ask", "computer_click", "desktop")).toBe("ask");
    expect(permissionAction("full", "computer_click", "desktop")).toBe("allow");
  });
});

describe("persistent computer worker integration", () => {
  it("reuses a single live cu_worker.py process across repeated calls and disposes cleanly", async () => {
    const skillDir = join(process.cwd(), "resources", "skills", "computer-use");
    const probe = spawnSync("python", ["-c", "import win32gui, PIL"], { encoding: "utf8" });
    if (probe.status !== 0) return;
    try {
      const r1 = await callPersistentComputerWorker(["python"], skillDir, "ping", {});
      const r2 = await callPersistentComputerWorker(["python"], skillDir, "ping", {});
      expect(r1.ok).toBe(true);
      expect(r2.ok).toBe(true);
      expect(r1.data?.pid).toBeDefined();
      expect(r2.data?.pid).toBe(r1.data?.pid);
    } finally {
      disposeComputerWorkers();
    }
  });
});
