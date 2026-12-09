import { describe, expect, it } from "vitest";
import {
  composeGalleryPortabilityFixMessage,
  detectHardcodedLocalPaths,
  expandGalleryServiceCommand,
  sanitizeGalleryCommandForPackage,
  suggestRepairedImportCommand
} from "./gallery-command.js";

describe("sanitizeGalleryCommandForPackage（打包便携化）", () => {
  it("移除多余的前导 cd（含 Windows /d 与切盘符 D: &&），并把包内路径转为 ${APP_DIR}", () => {
    const res1 = sanitizeGalleryCommandForPackage(
      'cd /d "D:\\Utools插件\\PiDesktop\\works\\my-app" && node "D:\\Utools插件\\PiDesktop\\works\\my-app\\bridge.mjs"',
      { packageRoot: "D:\\Utools插件\\PiDesktop\\works\\my-app" }
    );
    expect(res1.rewritten).toBe(true);
    expect(res1.suggestedCommand).toBe('node "${APP_DIR}/bridge.mjs"');
    expect(res1.issues).toEqual([]);

    const res2 = sanitizeGalleryCommandForPackage(
      'D: && cd "d:/Utools插件/PiDesktop/works/my-app" && python app.py',
      { packageRoot: "D:\\Utools插件\\PiDesktop\\works\\my-app" }
    );
    expect(res2.suggestedCommand).toBe("python app.py");
    expect(res2.issues).toEqual([]);

    const res3 = sanitizeGalleryCommandForPackage(
      'Set-Location "D:\\works\\my-app"; node server.mjs',
      { packageRoot: "D:\\works\\my-app" }
    );
    expect(res3.suggestedCommand).toBe("node server.mjs");
    expect(res3.issues).toEqual([]);
  });

  it("前导 cd 指向包内子目录时转为跨平台 cd \"${APP_DIR}/sub\"", () => {
    const res = sanitizeGalleryCommandForPackage(
      'cd /d "D:\\works\\my-app\\backend" && python "D:\\works\\my-app\\backend\\app.py" --cfg=D:\\works\\my-app\\config.json',
      { packageRoot: "D:\\works\\my-app" }
    );
    expect(res.suggestedCommand).toBe('cd "${APP_DIR}/backend" && python "${APP_DIR}/backend/app.py" --cfg="${APP_DIR}/config.json"');
    expect(res.issues).toEqual([]);
  });

  it("自动简化 .venv / node_modules/.bin 与本机运行时绝对安装路径，且不误伤兄弟目录前缀", () => {
    const resVenv = sanitizeGalleryCommandForPackage(
      '"D:\\works\\my-app\\.venv\\Scripts\\python.exe" "D:\\works\\my-app\\app.py"',
      { packageRoot: "D:\\works\\my-app" }
    );
    expect(resVenv.suggestedCommand).toBe('python "${APP_DIR}/app.py"');
    expect(resVenv.issues).toEqual([]);

    const resBin = sanitizeGalleryCommandForPackage(
      '"C:\\Program Files\\nodejs\\node.exe" D:\\works\\my-app\\server.mjs',
      { packageRoot: "D:\\works\\my-app" }
    );
    expect(resBin.suggestedCommand).toBe('node "${APP_DIR}/server.mjs"');
    expect(resBin.issues).toEqual([]);

    const resNodeBin = sanitizeGalleryCommandForPackage(
      '"/Users/alice/projects/app/node_modules/.bin/vite" --port 5173',
      { packageRoot: "/Users/alice/projects/app" }
    );
    expect(resNodeBin.suggestedCommand).toBe("npx vite --port 5173");
    expect(resNodeBin.issues).toEqual([]);

    // 兄弟目录 D:\works\my-app2 不能被 D:\works\my-app 前缀误替换，应报外部绝对路径问题
    const resSibling = sanitizeGalleryCommandForPackage(
      'node "D:\\works\\my-app\\server.mjs" --data "D:\\works\\my-app2\\db.sqlite"',
      { packageRoot: "D:\\works\\my-app" }
    );
    expect(resSibling.suggestedCommand).toBe('node "${APP_DIR}/server.mjs" --data "D:\\works\\my-app2\\db.sqlite"');
    expect(resSibling.issues).toHaveLength(1);
    expect(resSibling.issues[0]?.reason).toBe("external-absolute-path");
    expect(resSibling.issues[0]?.path).toBe("D:\\works\\my-app2\\db.sqlite");
  });

  it("子目录打包模式引用了同工作区外部文件时，精准提示切换打包范围为整个工作区", () => {
    const res = sanitizeGalleryCommandForPackage(
      'node "D:\\repo\\shared\\bridge.mjs"',
      {
        packageRoot: "D:\\repo\\works\\pet",
        workspaceRoot: "D:\\repo",
        serviceCwd: "D:\\repo\\works\\pet"
      }
    );
    expect(res.issues).toHaveLength(1);
    expect(res.issues[0]?.reason).toBe("outside-entry-dir-in-workspace");
  });

  it("已便携的命令与 URL 不产生误报", () => {
    const res = sanitizeGalleryCommandForPackage(
      "node server.mjs --upstream http://127.0.0.1:8787/home/api --callback https://example.com/Users/1",
      { packageRoot: "D:\\works\\my-app" }
    );
    expect(res.rewritten).toBe(false);
    expect(res.suggestedCommand).toBe("node server.mjs --upstream http://127.0.0.1:8787/home/api --callback https://example.com/Users/1");
    expect(res.issues).toEqual([]);
  });

  it("检测残留的被排除目录引用（如 ${APP_DIR}/.venv/...）", () => {
    const issues = detectHardcodedLocalPaths('python "${APP_DIR}/.venv/Scripts/activate.bat"');
    expect(issues).toHaveLength(1);
    expect(issues[0]?.reason).toBe("ignored-dir");
  });
});

describe("suggestRepairedImportCommand（旧市场包启发式修复）", () => {
  it("通过 manifest.integrity.files 反推发布者根目录并修复命令", () => {
    const repaired = suggestRepairedImportCommand(
      'cd /d "D:\\Utools插件\\PiDesktop\\works\\git-manager" && node "D:\\Utools插件\\PiDesktop\\works\\git-manager\\bridge.mjs"',
      ["index.html", "app.js", "bridge.mjs"]
    );
    expect(repaired?.rewritten).toBe(true);
    expect(repaired?.suggestedCommand).toBe('node "${APP_DIR}/bridge.mjs"');
    expect(repaired?.issues).toEqual([]);
  });

  it("通过包内脚本子路径反推并修复 PowerShell 启动脚本路径", () => {
    const repaired = suggestRepairedImportCommand(
      'powershell -ExecutionPolicy Bypass -File "C:\\Users\\alice\\Desktop\\tool\\scripts\\start.ps1"',
      ["index.html", "scripts/start.ps1"]
    );
    expect(repaired?.suggestedCommand).toBe('powershell -ExecutionPolicy Bypass -File "${APP_DIR}/scripts/start.ps1"');
    expect(repaired?.issues).toEqual([]);
  });
});

describe("expandGalleryServiceCommand（运行时跨平台展开）", () => {
  it("Windows 展开 ${APP_DIR} 与 ${CWD} 并把紧跟相对路径分隔符规范为反斜杠", () => {
    expect(
      expandGalleryServiceCommand('node "${APP_DIR}/server/index.mjs" --cwd "${CWD}/data"', {
        appDir: "C:\\Users\\Bob Smith\\.pi\\agent\\pidesktop-gallery\\apps\\a1",
        cwd: "C:\\Users\\Bob Smith\\.pi\\agent\\pidesktop-gallery\\apps\\a1\\panel",
        platform: "win32"
      })
    ).toBe(
      'node "C:\\Users\\Bob Smith\\.pi\\agent\\pidesktop-gallery\\apps\\a1\\server\\index.mjs" --cwd "C:\\Users\\Bob Smith\\.pi\\agent\\pidesktop-gallery\\apps\\a1\\panel\\data"'
    );
  });

  it("未加引号的占位符若目标目录含空格，自动补双引号防止参数断裂", () => {
    expect(
      expandGalleryServiceCommand("node ${APP_DIR}/bridge.mjs", {
        cwd: "C:\\Users\\John Doe\\apps\\work1",
        platform: "win32"
      })
    ).toBe('node "C:\\Users\\John Doe\\apps\\work1\\bridge.mjs"');
  });

  it("macOS / Linux 保持正斜杠，且不破坏内联脚本中的 http URL", () => {
    expect(
      expandGalleryServiceCommand(
        'python3 -c "import sys; sys.path.insert(0, \'${APP_DIR}/lib\'); print(\'http://127.0.0.1:8787/ok\')"',
        { cwd: "/Users/bob/apps/work1", platform: "darwin" }
      )
    ).toBe(
      'python3 -c "import sys; sys.path.insert(0, \'/Users/bob/apps/work1/lib\'); print(\'http://127.0.0.1:8787/ok\')"'
    );
  });
});

describe("composeGalleryPortabilityFixMessage（一键交给 AI 修复）", () => {
  it("汇总作品 ID、命令问题、脚本文件行号与服务端拒绝提示，形成可执行闭环提示词", () => {
    const prompt = composeGalleryPortabilityFixMessage({
      app: {
        id: "app-42",
        title: "数据看板",
        kind: "server",
        workspace: "D:\\works\\dash",
        entry: ".",
        command: 'powershell -File "D:\\works\\dash\\start.ps1"',
        url: "http://127.0.0.1:8899"
      },
      packageRoot: "D:\\works\\dash",
      exportCommand: 'node "D:\\Other\\tool.mjs"',
      commandIssues: [{
        path: "D:\\Other\\tool.mjs",
        reason: "external-absolute-path",
        message: "命令包含本机绝对路径（D:\\Other\\tool.mjs）"
      }],
      scriptWarnings: [{ file: "start.ps1", line: 3, path: "D:\\works\\dash" }],
      rejectionError: "上架失败（HTTP 400）：启动命令包含发布者本机绝对路径"
    });
    expect(prompt).toContain("app-42");
    expect(prompt).toContain("start.ps1 第 3 行：D:\\works\\dash");
    expect(prompt).toContain("D:\\Other\\tool.mjs");
    expect(prompt).toContain("上架失败（HTTP 400）");
    expect(prompt).toContain("PIDESKTOP_APP_DIR");
    expect(prompt).toContain("gallery_publish");
  });
});
