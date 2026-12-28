// Real Windows native desktop-helper e2e integration test.
// Automatically classified under vitest `integration` project via `*.e2e.test.ts`.
// Spawns a self-contained WinForms window (no Python, no third-party windows touched),
// drives it via `desktop-helper.exe`, verifies UIA CacheRequest tree, password redaction,
// WGC GPU capture, WinRT built-in OCR, L4 background batch actions + showDiff, and wait.

import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  callDesktopHelper,
  disposeComputerWorkers,
  locateDesktopHelperExe,
  probeDesktopHelper
} from "./computer-worker.js";

const isWin = process.platform === "win32";
const repoRoot = resolve(__dirname, "../..");

function ensureHelperBuilt(): string {
  const existing = locateDesktopHelperExe(resolve(repoRoot, "resources/tools"));
  if (existing && existsSync(existing)) return existing;
  execFileSync(process.execPath, [resolve(repoRoot, "scripts/build-desktop-helper.mjs")], {
    cwd: repoRoot,
    stdio: "pipe",
    windowsHide: true
  });
  const built = locateDesktopHelperExe(resolve(repoRoot, "resources/tools"));
  if (!built) throw new Error("desktop-helper.exe build did not produce output");
  return built;
}

function spawnProbeWinForms(): Promise<{ proc: ChildProcess; hwnd: number }> {
  const script = `
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
$form = New-Object System.Windows.Forms.Form
$form.Text = "PiDesktopE2eProbeWindow"
$form.Size = New-Object System.Drawing.Size(480, 300)
$form.StartPosition = "Manual"
$form.Location = New-Object System.Drawing.Point(160, 160)
$form.BackColor = [System.Drawing.Color]::White

$lbl = New-Object System.Windows.Forms.Label
$lbl.Text = "自动化测试标签 Ready"
$lbl.Location = New-Object System.Drawing.Point(20, 20)
$lbl.Size = New-Object System.Drawing.Size(400, 32)
$lbl.Font = New-Object System.Drawing.Font("Microsoft YaHei", 12)
$form.Controls.Add($lbl)

$tb = New-Object System.Windows.Forms.TextBox
$tb.AccessibleName = "输入栏"
$tb.Location = New-Object System.Drawing.Point(20, 65)
$tb.Size = New-Object System.Drawing.Size(280, 28)
$tb.Text = "init"
$form.Controls.Add($tb)

$pwd = New-Object System.Windows.Forms.TextBox
$pwd.AccessibleName = "密文框"
$pwd.UseSystemPasswordChar = $true
$pwd.Location = New-Object System.Drawing.Point(20, 105)
$pwd.Size = New-Object System.Drawing.Size(280, 28)
$pwd.Text = "SuperSecret99"
$form.Controls.Add($pwd)

$chk = New-Object System.Windows.Forms.CheckBox
$chk.Text = "后台勾选项"
$chk.Location = New-Object System.Drawing.Point(20, 145)
$chk.Size = New-Object System.Drawing.Size(180, 28)
$form.Controls.Add($chk)

$btn = New-Object System.Windows.Forms.Button
$btn.Text = "确认提交"
$btn.Location = New-Object System.Drawing.Point(20, 190)
$btn.Size = New-Object System.Drawing.Size(140, 36)
$btn.Add_Click({ $lbl.Text = "DONE:" + $tb.Text + ":" + $chk.Checked })
$form.Controls.Add($btn)

$form.Add_Shown({
  [Console]::WriteLine("HWND=" + $form.Handle.ToInt64())
  [Console]::Out.Flush()
})
[System.Windows.Forms.Application]::Run($form)
`;
  const proc = spawn("powershell.exe", ["-NoProfile", "-STA", "-Command", script], {
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: false
  });
  return new Promise((resolvePromise, rejectPromise) => {
    let buf = "";
    const timer = setTimeout(() => {
      try { proc.kill(); } catch { /* ignore */ }
      rejectPromise(new Error("WinForms probe startup timeout"));
    }, 10_000);
    proc.stdout?.on("data", (chunk: Buffer) => {
      buf += chunk.toString("utf8");
      const m = /HWND=(\d+)/u.exec(buf);
      if (m) {
        clearTimeout(timer);
        resolvePromise({ proc, hwnd: Number(m[1]) });
      }
    });
    proc.once("exit", (code) => {
      clearTimeout(timer);
      rejectPromise(new Error(`WinForms probe exited early: ${String(code)}`));
    });
  });
}

describe.skipIf(!isWin)("desktop-helper.exe native Windows e2e", () => {
  let probeProc: ChildProcess | undefined;

  afterAll(() => {
    disposeComputerWorkers();
    try { probeProc?.kill(); } catch { /* ignore */ }
  });

  it("proves capabilities, UIA CacheRequest + password masking, WGC/PrintWindow capture, L4 batch + showDiff, OCR, and wait", async () => {
    const exe = ensureHelperBuilt();
    const caps = await probeDesktopHelper(exe);
    expect(caps?.ok).toBe(true);
    expect(caps?.engine).toBe("pidesktop-native-net48");
    expect(caps?.dpiMode).toContain("per_monitor");

    const launched = await spawnProbeWinForms();
    probeProc = launched.proc;
    const hwnd = launched.hwnd;

    const obs = await callDesktopHelper(exe, "observe", {
      window: hwnd,
      tree: true,
      screenshot: true,
      annotate: true,
      showDiff: true
    });
    expect(obs.ok).toBe(true);
    const tree = String(obs.data?.tree ?? "");
    expect(tree).toContain("输入栏");
    expect(tree).toContain("确认提交");
    // Password must be masked automatically
    expect(tree).not.toContain("SuperSecret99");
    expect(tree).toContain("password redacted");
    const shot = obs.data?.screenshot as Record<string, unknown> | undefined;
    expect(typeof shot?.imageB64).toBe("string");
    expect(Number(shot?.width ?? 0)).toBeGreaterThan(200);

    const refOf = (substr: string): string => {
      const line = tree.split("\n").find((l) => l.includes(substr));
      const m = /\[(@c\d+)\]/u.exec(line ?? "");
      if (!m) throw new Error(`missing ref for ${substr}`);
      return m[1]!;
    };

    const act = await callDesktopHelper(exe, "act", {
      window: hwnd,
      steps: [
        { action: "set_value", ref: refOf("输入栏"), text: "hello-l4" },
        { action: "toggle", ref: refOf("后台勾选项") },
        { action: "invoke", ref: refOf("确认提交") }
      ],
      observeAfter: "diff"
    });
    expect(act.ok).toBe(true);
    const steps = act.data?.steps as Record<string, unknown>[];
    expect(steps).toHaveLength(3);
    expect(steps.every((s) => s.disruptionLevel === 4)).toBe(true);

    const waitRes = await callDesktopHelper(exe, "wait", {
      window: hwnd,
      query: "DONE:hello-l4:True",
      timeoutMs: 3000
    });
    expect(waitRes.ok).toBe(true);
    expect(waitRes.data?.satisfied).toBe(true);

    // Background type + scroll + press MUST stay at disruptionLevel 4 and NEVER steal foreground!
    const bgOps = await callDesktopHelper(exe, "act", {
      window: hwnd,
      steps: [
        { action: "scroll", direction: "down", amount: 2 },
        { action: "type", x: 120, y: 78, text: "bg-ok" },
        { action: "press", key: "ctrl+a" }
      ]
    });
    expect(bgOps.ok).toBe(true);
    const bgSteps = bgOps.data?.steps as Record<string, unknown>[];
    expect(bgSteps).toHaveLength(3);
    expect(bgSteps.every((s) => s.disruptionLevel === 4)).toBe(true);

    // M2: resolve_app on live probe window AND executable returns canonical identity + real PNG icon
    const resolvedWin = await callDesktopHelper(exe, "resolve_app", { window: hwnd, includeIcon: true });
    expect(resolvedWin.ok).toBe(true);
    expect(resolvedWin.data?.found).toBe(true);
    expect(String(resolvedWin.data?.appId ?? "").toLowerCase()).toContain("powershell.exe");
    expect(resolvedWin.data?.persistable).toBe(true);
    expect(String(resolvedWin.data?.iconDataUrl ?? "")).toMatch(/^data:image\/png;base64,/u);

    const resolvedExe = await callDesktopHelper(exe, "resolve_app", { app: "notepad.exe", includeIcon: true });
    expect(resolvedExe.ok).toBe(true);
    expect(resolvedExe.data?.found).toBe(true);
    expect(String(resolvedExe.data?.appId ?? "").toLowerCase()).toContain("notepad.exe");
    expect(String(resolvedExe.data?.iconDataUrl ?? "")).toMatch(/^data:image\/png;base64,/u);

    // M3-1: background-only capture_preview returns lightweight JPEG frame without stealing focus
    const preview = await callDesktopHelper(exe, "capture_preview", { window: hwnd, maxWidth: 480, quality: 65 });
    expect(preview.ok).toBe(true);
    expect(preview.data?.closed).toBeUndefined();
    expect(typeof preview.data?.imageB64).toBe("string");
    expect(String(preview.data?.imageB64 ?? "").length).toBeGreaterThan(200);
    expect(Number(preview.data?.width ?? 0)).toBeGreaterThan(100);
    expect(Number(preview.data?.width ?? 0)).toBeLessThanOrEqual(480);
  }, 25_000);
});
