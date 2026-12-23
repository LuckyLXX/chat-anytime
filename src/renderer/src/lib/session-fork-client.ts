import type { ChatMessage, RuntimeCommand, RuntimeMessage, SessionForkInfo, SlashInvocation } from "../../../shared/protocol";

export interface SessionForkSuccess {
  sessionId: string;
  path: string;
  workspace: string;
  agentId: string;
  fork: SessionForkInfo;
}

export interface RequestSessionForkOptions {
  sessionId?: string;
  targetRole: "user" | "assistant";
  timestamp?: number;
  text?: string;
  invocations?: SlashInvocation[];
  turnIndex?: number;
  title?: string;
  activate?: boolean;
  requestId: string;
  timeoutMs?: number;
  send: (command: RuntimeCommand) => Promise<unknown>;
  subscribe: (listener: (message: RuntimeMessage) => void) => () => void;
}

/**
 * 向 utility 进程发起非破坏性节点分叉，并按 requestId 等待 `session.fork-result` 回执。
 */
export function requestSessionFork(options: RequestSessionForkOptions): Promise<SessionForkSuccess> {
  const timeoutMs = options.timeoutMs ?? 20_000;
  return new Promise((resolve, reject) => {
    let settled = false;
    let unsubscribe = (): void => {};
    const finish = (error?: Error, result?: SessionForkSuccess): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      unsubscribe();
      if (error) reject(error);
      else resolve(result!);
    };

    const timer = setTimeout(() => {
      finish(new Error("等待会话分叉超时，请稍后检查话题列表"));
    }, timeoutMs);

    unsubscribe = options.subscribe((message) => {
      if (message.type !== "session.fork-result" || message.requestId !== options.requestId) return;
      if (!message.ok) {
        finish(new Error(message.error));
        return;
      }
      finish(undefined, {
        sessionId: message.sessionId,
        path: message.path,
        workspace: message.workspace,
        agentId: message.agentId,
        fork: message.fork
      });
    });

    try {
      void options.send({
        type: "session.fork",
        ...(options.sessionId ? { sessionId: options.sessionId } : {}),
        targetRole: options.targetRole,
        ...(options.timestamp !== undefined ? { timestamp: options.timestamp } : {}),
        ...(options.text !== undefined ? { text: options.text } : {}),
        ...(options.invocations?.length ? { invocations: options.invocations } : {}),
        ...(options.turnIndex !== undefined ? { turnIndex: options.turnIndex } : {}),
        ...(options.title ? { title: options.title } : {}),
        ...(options.activate !== undefined ? { activate: options.activate } : {}),
        requestId: options.requestId
      }).catch((error: unknown) => finish(error instanceof Error ? error : new Error(String(error))));
    } catch (error) {
      finish(error instanceof Error ? error : new Error(String(error)));
    }
  });
}

/**
 * 「分叉改问」后短轮询等待目标新分支的输入框挂载就绪，并回填原用户消息（含附件/Skill）。
 */
export function waitAndPrefillForkMessage(options: {
  sessionId: string;
  message: ChatMessage;
  timeoutMs?: number;
  retryMs?: number;
  getComposer: (id: string) => { prefillFromMessage?: (message: ChatMessage) => void } | undefined;
}): Promise<boolean> {
  const timeoutMs = options.timeoutMs ?? 6_000;
  const retryMs = options.retryMs ?? 50;
  const deadline = Date.now() + timeoutMs;

  return new Promise((resolve) => {
    const check = (): void => {
      const composer = options.getComposer(options.sessionId);
      if (composer?.prefillFromMessage) {
        composer.prefillFromMessage(options.message);
        resolve(true);
        return;
      }
      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        resolve(false);
        return;
      }
      setTimeout(check, Math.min(retryMs, remaining));
    };
    check();
  });
}
