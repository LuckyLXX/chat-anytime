import { spawn } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const tscBin = resolve(root, "node_modules/typescript/bin/tsc");
const electronViteBin = resolve(root, "node_modules/electron-vite/bin/electron-vite.js");
const typecheckOnly = process.argv.includes("--typecheck-only");

const tasks = [
  { name: "tsc:node", args: [tscBin, "--noEmit", "-p", "tsconfig.node.json"] },
  { name: "tsc:web", args: [tscBin, "--noEmit", "-p", "tsconfig.web.json"] },
  ...(process.platform === "win32" && !typecheckOnly
    ? [{ name: "desktop-helper", args: [resolve(root, "scripts/build-desktop-helper.mjs")] }]
    : []),
  ...(typecheckOnly ? [] : [{ name: "electron-vite", args: [electronViteBin, "build"] }])
];

function runTask(task) {
  return new Promise((resolveTask) => {
    const start = Date.now();
    const child = spawn(process.execPath, task.args, { cwd: root, stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    child.stdout.on("data", (chunk) => { output += chunk.toString(); });
    child.stderr.on("data", (chunk) => { output += chunk.toString(); });
    child.on("close", (code) => {
      resolveTask({ name: task.name, code: code ?? 1, ms: Date.now() - start, output });
    });
  });
}

const started = Date.now();
const results = await Promise.all(tasks.map(runTask));
let failed = false;

for (const result of results) {
  const sec = (result.ms / 1000).toFixed(1);
  if (result.code !== 0) {
    failed = true;
    console.error(`\n[${result.name}] FAILED (${sec}s, exit ${result.code}):\n${result.output}`);
  } else {
    console.log(`[${result.name}] ok (${sec}s)`);
  }
}

console.log(`Total wall: ${((Date.now() - started) / 1000).toFixed(1)}s`);
if (failed) process.exit(1);
