import { defineConfig } from "vitest/config";

/**
 * 测试分层（`npm test` 只跑 unit；`npm run test:all` / CI 跑全部）。
 *
 * integration = 会拉起真实外部进程的测试：git 仓库、node-pty、stdio MCP 服务器、
 * 真实 shell 命令超时/终止、网络端到端等。它们单文件动辄数秒到一分钟，决定了
 * 全量测试的墙钟下限，不适合每次改动都跑。进程内 Pi 会话 + faux provider 的机制
 * 测试不算 integration（够快，且守着核心行为）。
 *
 * 新增此类测试一律命名为 `*.e2e.test.ts`（自动归入），不要扩充下面的遗留清单。
 */
export const INTEGRATION_TESTS = [
  "src/**/*.e2e.test.ts",
  "src/**/*-e2e.test.ts",
  // 遗留命名（历史文件，不再新增）：
  "src/main/mcp-pi-integration.test.ts",
  "src/main/personal-worktree.test.ts",
  "src/main/automation-deliverables.test.ts",
  "src/main/todo-verify.test.ts",
  "src/main/terminal-pty-kill.test.ts"
];

const ALL_TESTS = ["src/**/*.test.{ts,tsx}"];

export default defineConfig({
  test: {
    // 单个用例超过 1s 在报告里标黄，便于发现新的慢测试。
    slowTestThreshold: 1000,
    // include 只在各 project 内声明（根级 include 会被 extends 合并进每个 project）。
    // 只扫 src：works/、.pidesktop/ 等目录的临时测试不属于本项目门禁。
    projects: [
      // unit 层用 threads 池（Windows 上比 forks 启动开销更低）；integration 保留默认 forks 隔离外部进程/原生插件。
      { extends: true, test: { name: "unit", pool: "threads", include: ALL_TESTS, exclude: INTEGRATION_TESTS } },
      { extends: true, test: { name: "integration", include: INTEGRATION_TESTS } }
    ]
  }
});
