import { readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ImGateway, type ImApiLike, type ImWsHandlers, type ImWsLike } from "./im-gateway.js";
import type { DesktopSettings, ImChannelConfig, PermissionRequest, RuntimeCommand, RuntimeMessage } from "../shared/protocol.js";

const read = (relative: string): string => readFileSync(join(__dirname, relative), "utf8").replace(/\r\n/gu, "\n");

const tempDirs: string[] = [];
afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "pidesktop-personal-"));
  tempDirs.push(dir);
  return dir;
}

const FEISHU: ImChannelConfig = {
  id: "feishu",
  kind: "feishu",
  enabled: true,
  label: "主飞书",
  appId: "cli_main",
  allowFrom: ["ou_owner"],
  accessMode: "workspace"
};

const CUSTOM: ImChannelConfig = {
  id: "custom-bridge",
  kind: "custom",
  enabled: true,
  label: "内网工单",
  appId: "",
  host: "127.0.0.1",
  port: 8799,
  allowFrom: ["alice"],
  accessMode: "workspace"
};

function makeSettings(personalEnabled: boolean): DesktopSettings {
  return {
    version: 2,
    thinkingLevel: "medium",
    accessMode: "workspace",
    providers: [],
    agents: [],
    currentAgentId: "default",
    appearance: { theme: "system", themePreset: "default", customCss: "", customThemes: [], motion: true, showThinking: true, showGalleryWall: true },
    im: { enabled: true, channels: [FEISHU, CUSTOM] },
    ...(personalEnabled
      ? { personal: { enabled: true, primaryChannelId: "feishu", workerAccessMode: "workspace", mainSessionPath: "D:/sessions/personal-main.jsonl" } }
      : { personal: { enabled: false, primaryChannelId: "feishu", workerAccessMode: "workspace" } })
  };
}

describe("Personal Agent IM single-bot takeover & closed-loop behavior", () => {
  it("suspends secondary channels in Personal Mode and restores all channels when returning to Workbench", async () => {
    const dir = await makeTempDir();
    let currentSettings = makeSettings(true);
    const startedIds: string[] = [];
    const handlersByChannel = new Map<string, ImWsHandlers>();
    const sentCommands: RuntimeCommand[] = [];
    const sentCards: Array<{ chatId: string; card: unknown }> = [];

    const gateway = new ImGateway({
      userDataDir: dir,
      getSettings: () => currentSettings,
      getSecret: () => "secret-token",
      sendCommand: (cmd) => sentCommands.push(cmd),
      push: () => undefined,
      makeApprovalCode: () => "ABCD2345",
      createApi: (): ImApiLike => ({
        tenantToken: async () => ({ ok: true, data: "t" }),
        botInfo: async () => ({ ok: true, data: { name: "个人管家 Bot" } }),
        sendText: async () => ({ ok: true, data: { messageId: "m-text" } }),
        sendCard: async (chatId, card) => {
          sentCards.push({ chatId, card });
          return { ok: true, data: { messageId: `m-card-${sentCards.length}` } };
        },
        patchCard: async (messageId) => ({ ok: true, data: { messageId } })
      }),
      createWs: (config, _secret, handlers): ImWsLike => {
        handlersByChannel.set(config.id, handlers);
        return {
          start: async () => {
            startedIds.push(config.id);
            handlers.onStatus("connected");
          },
          dispose: () => undefined
        };
      }
    });

    gateway.start();
    await Promise.resolve();
    expect(startedIds).toEqual(["feishu"]);
    const statusInPersonal = gateway.status();
    expect(statusInPersonal.channels.find((c) => c.channelId === "feishu")?.personalRole).toBe("primary");
    expect(statusInPersonal.channels.find((c) => c.channelId === "custom-bridge")?.personalRole).toBe("suspended");
    expect(statusInPersonal.channels.find((c) => c.channelId === "custom-bridge")?.state).toBe("disabled");

    // Inbound message on primary Feishu channel ensures shared Personal main session.
    handlersByChannel.get("feishu")!.onEvent({
      header: { event_type: "im.message.receive_v1" },
      event: {
        sender: { sender_id: { open_id: "ou_owner" }, sender_type: "user" },
        message: { message_id: "msg-1", chat_id: "oc_chat1", chat_type: "p2p", message_type: "text", content: JSON.stringify({ text: "帮我修一下后端测试" }) }
      }
    });
    await new Promise((r) => setTimeout(r, 10));
    const ensureCmd = sentCommands.find((cmd) => cmd.type === "im.session.ensure") as Extract<RuntimeCommand, { type: "im.session.ensure" }> | undefined;
    expect(ensureCmd).toBeDefined();
    expect(ensureCmd!.personalPrimary).toBe(true);
    expect(ensureCmd!.sessionPath).toBe("D:/sessions/personal-main.jsonl");

    // Simulate runtime session ready so conversation binds to personal main session id.
    gateway.handleRuntimeMessage({
      type: "im.session.ready",
      requestId: ensureCmd!.requestId,
      sessionKey: ensureCmd!.sessionKey,
      sessionId: "sess-personal-main",
      sessionPath: "D:/sessions/personal-main.jsonl",
      created: false
    });

    // Background worker permission request relays to single Personal Bot with worker source label.
    const workerPerm: PermissionRequest = {
      id: "perm-worker-1",
      toolName: "bash",
      summary: "npm test",
      args: { command: "npm test" },
      risk: "command",
      principal: {
        kind: "root-agent",
        sessionId: "sess-bg-worker-99",
        agentId: "coder",
        dispatch: {
          taskId: "task-1",
          taskName: "修登录单测",
          agentName: "代码助手",
          workspace: "D:/Projects/pay-svc",
          replySessionId: "sess-personal-main",
          imSessionKey: ensureCmd!.sessionKey
        }
      }
    };
    const consumedPerm = gateway.handleRuntimeMessage({ type: "permission", request: workerPerm });
    expect(consumedPerm).toBe(false); // Still forwards to renderer for desktop first-wins dialog.
    await Promise.resolve();
    const approvalCardJson = JSON.stringify(sentCards.at(-1)?.card ?? {});
    expect(approvalCardJson).toContain("代码助手");
    expect(approvalCardJson).toContain("pay-svc");
    expect(approvalCardJson).toContain("修登录单测");
    expect(approvalCardJson).toContain("ABCD2345");

    // User approves via /allow on Feishu -> resolves the background worker's permission request!
    handlersByChannel.get("feishu")!.onEvent({
      header: { event_type: "im.message.receive_v1" },
      event: {
        sender: { sender_id: { open_id: "ou_owner" }, sender_type: "user" },
        message: { message_id: "msg-2", chat_id: "oc_chat1", chat_type: "p2p", message_type: "text", content: JSON.stringify({ text: "/allow ABCD2345" }) }
      }
    });
    await new Promise((r) => setTimeout(r, 10));
    expect(sentCommands).toContainEqual({ type: "permission.resolve", id: "perm-worker-1", decision: "allow-once" });

    // Proactive completion push is consumed internally and sent to primary Bot.
    const proactive: RuntimeMessage = {
      type: "im.proactive",
      sessionKey: ensureCmd!.sessionKey,
      sessionId: "sess-personal-main",
      title: "Personal Agent · 修登录单测",
      text: "✅ 已完成，18/18 单测通过",
      tone: "answer"
    };
    expect(gateway.handleRuntimeMessage(proactive)).toBe(true);
    await Promise.resolve();
    expect(JSON.stringify(sentCards.at(-1)?.card ?? {})).toContain("18/18 单测通过");

    // Switch back to Workbench mode -> custom channel resumes cleanly (no config lost).
    currentSettings = makeSettings(false);
    const spyCreateWs = vi.fn();
    gateway.restart();
    await Promise.resolve();
    void spyCreateWs;
    const statusInWorkbench = gateway.status();
    expect(statusInWorkbench.channels.find((c) => c.channelId === "feishu")?.personalRole).toBeUndefined();
    expect(statusInWorkbench.channels.find((c) => c.channelId === "custom-bridge")?.personalRole).toBeUndefined();
    gateway.dispose();
  });

  it("个人总控显式关闭通道后不建连接、全部挂起、且不刷日志（重新开启即恢复）", async () => {
    const dir = await makeTempDir();
    const closedSettings = makeSettings(true);
    closedSettings.personal = { ...closedSettings.personal!, enabled: true, channelEnabled: false };
    let currentSettings = closedSettings;
    const startedIds: string[] = [];
    const createWsCalls: string[] = [];
    const logs: Array<{ level: string; message: string }> = [];
    const sentCards: unknown[] = [];
    const sentCommands: RuntimeCommand[] = [];

    const gateway = new ImGateway({
      userDataDir: dir,
      getSettings: () => currentSettings,
      getSecret: () => "secret-token",
      sendCommand: (cmd) => sentCommands.push(cmd),
      push: () => undefined,
      log: (level, message) => logs.push({ level, message }),
      makeApprovalCode: () => "ABCD2345",
      createApi: (): ImApiLike => ({
        tenantToken: async () => ({ ok: true, data: "t" }),
        botInfo: async () => ({ ok: true, data: { name: "个人管家 Bot" } }),
        sendText: async () => ({ ok: true, data: { messageId: "m-text" } }),
        sendCard: async (chatId, card) => {
          sentCards.push({ chatId, card });
          return { ok: true, data: { messageId: `m-card-${sentCards.length}` } };
        },
        patchCard: async (messageId) => ({ ok: true, data: { messageId } })
      }),
      createWs: (config, _secret, handlers): ImWsLike => {
        createWsCalls.push(config.id);
        return {
          start: async () => {
            startedIds.push(config.id);
            handlers.onStatus("connected");
          },
          dispose: () => undefined
        };
      }
    });

    gateway.start();
    await Promise.resolve();
    // 链路不启动：连 transport 都不建，就不可能报错或抢通道。
    expect(createWsCalls).toEqual([]);
    expect(startedIds).toEqual([]);
    // 两条通道都被安全挂起（不删配置、不丢密钥）。
    const closed = gateway.status();
    expect(closed.channels.map((c) => [c.channelId, c.state, c.personalRole])).toEqual([
      ["feishu", "disabled", "suspended"],
      ["custom-bridge", "disabled", "suspended"]
    ]);
    // 关闭是用户的选择，不是异常：启动过程一条日志都不该刷。
    expect(logs).toEqual([]);

    // 后台任务回报不会误发：没有主通道就没有可推送的会话。
    gateway.handleRuntimeMessage({
      type: "im.proactive",
      sessionId: "sess-personal-main",
      title: "Personal Agent · 任务回报",
      text: "✅ 已完成",
      tone: "answer"
    });
    await Promise.resolve();
    expect(sentCards).toEqual([]);
    expect(sentCommands).toEqual([]);

    // 重新开启：原有单 Bot 收敛语义恢复（主通道连上、其余挂起）。
    currentSettings = makeSettings(true);
    gateway.restart();
    await Promise.resolve();
    expect(createWsCalls).toEqual(["feishu"]);
    expect(startedIds).toEqual(["feishu"]);
    expect(gateway.status().channels.find((c) => c.channelId === "feishu")?.personalRole).toBe("primary");
    expect(gateway.status().channels.find((c) => c.channelId === "custom-bridge")?.personalRole).toBe("suspended");
    gateway.dispose();
  });
});

describe("Personal Agent 跨进程接线契约", () => {
  const protocol = read("../shared/protocol.ts");
  const settings = read("settings.ts");
  const index = read("index.ts");
  const runtime = read("pi-runtime.ts");
  const store = read("../renderer/src/store.ts");
  const app = read("../renderer/src/App.tsx");
  const rollback = read("../renderer/src/lib/settings-rollback.ts");

  it("协议、设置读回与弹窗回滚保持一致（防止下次写入静默抹掉 settings.personal）", () => {
    expect(protocol).toContain("export interface PersonalModeSettings");
    expect(protocol).toContain("personal?: PersonalModeSettings;");
    expect(protocol).toContain('type: "personal.save"');
    expect(protocol).toContain('type: "personal.settings"');
    expect(protocol).toContain('type: "personal.intel.get"');
    expect(protocol).toContain('type: "personal.intel.reset"');
    expect(protocol).toContain('type: "personal.intel"');
    expect(protocol).toContain('type: "im.proactive"');
    expect(settings).toContain("personal: normalizePersonalSettings(source.personal)");
    expect(rollback).toContain("restored.personal = structuredClone(live.personal)");
  });

  it("主进程落盘、重建单 Bot 路由并回推权威快照，同时持久化 mainSessionPath", () => {
    expect(index).toContain('case "personal.save":');
    expect(index).toContain('if (command.type === "personal.save")');
    expect(index).toContain('if (message.type === "personal.mainSession")');
    expect(index).toContain('if (message.type === "personal.routeUpsert")');
  });

  it("utility 接入轻路由工具集、共享主线、回执回流、权限转发、可靠性存储与观察模式", () => {
    expect(runtime).toContain("runtimePersonal.personalSessionToolNames");
    expect(runtime).toContain("async function ensurePersonalMainSession(");
    expect(runtime).toContain("async function deliverPersonalTaskCallback(");
    expect(runtime).toContain('case "personal.save":');
    expect(runtime).toContain('case "personal.newSession":');
    expect(runtime).toContain('case "personal.focusMain":');
    expect(runtime).toContain('case "personal.pause":');
    expect(runtime).toContain('case "personal.callbacks.retry":');
    expect(runtime).toContain('case "personal.callbacks.flush":');
    expect(runtime).toContain("function handlePersonalTaskSettled(");
    expect(runtime).toContain("function coalesceOutboxItemsToBatch(");
    expect(runtime).toContain('case "personal.proposal.resolve":');
    expect(runtime).toContain('case "personal.question.answer":');
    expect(runtime).toContain('case "automation.run.retry":');
    expect(runtime).toContain("buildPersonalWorkerReportTool");
    expect(runtime).toContain("createPersonalReliabilityStore");
    expect(runtime).toContain("createPersonalDispatchIntelStore");
    expect(runtime).toContain('case "personal.intel.get":');
    expect(runtime).toContain('case "personal.intel.reset":');
    expect(runtime).toContain("preparePersonalWorktree");
    expect(runtime).toContain("automationRunSessions.get(command.taskId)");
    expect(runtime).toContain("live.session.prompt(injectedText, { streamingBehavior: mode })");
    expect(runtime).toContain("automationScheduler.appendQueuedPrompt(");
    expect(runtime).toContain("personalDispatchGuard:");
    expect(runtime).toContain("runtimePersonal.inspectWorkspaceSummary(");
    expect(runtime).toContain("filterPersonalDispatchAgents(");
    expect(runtime).toContain("async function allSessionScopes()");
    expect(runtime).toContain("function isPersonalSessionTarget(");
    expect(runtime).toContain("function syncPersonalMainSessionPointer(");
    expect(runtime).toContain("function resolveLivePersonalReplyTarget(");
    expect(runtime).toContain("resolvePersonalReworkAccessMode(settings?.personal");
    expect(runtime).toContain("live.accessModeOverride = task.accessMode;");
    expect(runtime).toContain("options.alreadyDeliveredUrgent");
    expect(runtime).toContain("resolvePersonalTargetRun(automationRuns,");
    expect(runtime).not.toContain("runId: `question-${recordTaskId}-");
    expect(runtime).toContain("mergeRunDeliverables(");
    expect(runtime).toContain("function supersedePendingFailureRuns(");
    expect(runtime).toContain("function restoreSupersededFailureRuns(");
    expect(runtime).toContain("function isPersonalHomeWorkspace(");
    expect(runtime).toContain("function resolveWorkbenchRestoreWorkspace(");
    // P1.3: 主线锁定 + 临时支线 + IM /new freshMain 接线
    expect(runtime).toContain("async function createPersonalSideSession(");
    expect(runtime).toContain("const fresh = command.freshMain === true;");
    expect(app).toContain("pidesktop.personalDrawerOpen");
    expect(app).toContain("classifyPersonalSessionRole(");
    // P1.4: 桌面与飞书统一 `@助手` 确定性直呼 + 背景权限护栏接线
    expect(runtime).toContain("async function tryHandlePersonalDirectMention(");
    expect(runtime).toContain("enforcePersonalBackgroundGuard(");
    expect(app).toContain("personalMentionContext={personalMentionContext}");
  });

  it("渲染端接入个人模式切换、权威快照消费、独立会话列表、独立配置页与后台任务流抽屉", () => {
    const drawer = readFileSync(join(process.cwd(), "src/renderer/src/components/PersonalModeDrawer.tsx"), "utf8");
    const conversation = readFileSync(join(process.cwd(), "src/renderer/src/ConversationPane.tsx"), "utf8");
    const artifactPreview = readFileSync(join(process.cwd(), "src/renderer/src/components/ArtifactPreview.tsx"), "utf8");
    expect(store).toContain('case "personal.settings":');
    expect(store).toContain('case "personal.status":');
    expect(store).toContain('case "personal.intel":');
    expect(store).toContain("request.principal.dispatch?.replySessionId === sessionId");
    expect(app).toContain("<PersonalModeDrawer");
    expect(app).toContain("<PersonalSettings");
    expect(app).toContain("classifyPersonalDrawerState(");
    expect(app).toContain("personalSessionsForView(");
    expect(app).toContain("personal-session-list");
    expect(app).toContain("hideAutomationOriginBanner={!isViewingPersonalMain}");
    expect(app).toContain("onBrowserSendToBackground={sendBrowserTabToBackground}");
    expect(app).toContain("onBrowserForceClose={closeBackgroundBrowserTab}");
    expect(app).toContain('event.action === "background-sessions"');
    expect(runtime).toContain('type: "browser-automation.background-finished"');
    expect(app).toContain('type: "personal.save"');
    expect(app).toContain('type: "personal.focusMain"');
    expect(app).toContain('type: "personal.callbacks.flush"');
    expect(app).toContain('data-pane="personal-batch-banner"');
    expect(app).toContain('type: "automation.session.open"');
    // 总控原地交付物预览闭环：回执交付条 + 任务卡内联交付芯片 + 报告/Diff 预览 + 返回任务流切换
    expect(app).toContain("openRunFileDiff");
    expect(app).toContain("openRunReportPreview");
    expect(app).toContain("openDeliverableUrl");
    expect(app).toContain("workbenchActiveWorkspace");
    expect(app).toContain("sessions={workbenchSessions}");
    expect(drawer).toContain("personal-run-deliverables");
    expect(conversation).toContain("task-callback-deliverables-strip");
    expect(artifactPreview).toContain('type: "report"');
    expect(artifactPreview).toContain("onBackToDrawer");
  });

  it("侧栏纵向滚动 flex 列表子项禁止收缩，防止非全屏溢出压扁行高导致文字压底错位", () => {
    const styles = readFileSync(join(process.cwd(), "src/renderer/src/styles.css"), "utf8").replace(/\r\n?/gu, "\n");
    const ruleBody = (selector: string): string => {
      const start = styles.indexOf(`${selector} {`);
      expect(start, `styles.css 应包含规则 ${selector}`).toBeGreaterThan(-1);
      const open = styles.indexOf("{", start);
      const close = styles.indexOf("}", open);
      return styles.slice(open + 1, close);
    };
    expect(ruleBody(".session-list > *, .agent-list > *, .workspace-tree > *")).toMatch(/\bflex-shrink\s*:\s*0\s*;/u);
    expect(ruleBody(".session-list button")).toMatch(/\bflex-shrink\s*:\s*0\s*;/u);
    expect(ruleBody(".agent-list button")).toMatch(/\bflex-shrink\s*:\s*0\s*;/u);
    expect(ruleBody(".workspace-tree-row")).toMatch(/\bflex-shrink\s*:\s*0\s*;/u);
  });
});
