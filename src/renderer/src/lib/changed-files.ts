import type { ChatMessage, ToolExecution } from "../../../shared/protocol";

export type ReplyArtifactKind = "image" | "file";

export interface ReplyChangedFile {
  relativePath: string;
  /** 跨同组兄弟工作区修改时标识目标工作区路径；本工作区改动缺省。 */
  workspace?: string;
  kind: ReplyArtifactKind;
  execution: ToolExecution;
  /** 该文件在本回复内被改动的全部工具调用 id（含去重前的每次写入），单文件回滚的寻址依据。 */
  toolCallIds: string[];
}

const imageExtensions = new Set([".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp", ".avif", ".ico", ".svg"]);

/** 按扩展名判定产物展示类型：图片走图片图标 + 右侧图像预览，其余为普通文件。 */
export function artifactKindForPath(relativePath: string): ReplyArtifactKind {
  const dot = relativePath.lastIndexOf(".");
  return dot < 0 ? "file" : imageExtensions.has(relativePath.slice(dot).toLowerCase()) ? "image" : "file";
}

/**
 * 聚合一条助手消息的工具调用产生的全部交付产物：优先读 execution.changedFiles
 * （产物数组，含 bash/MCP 等产出型工具的生成文件），向后兼容单文件 changedFile。
 * 同一文件被多次写入时合并到一行，toolCallIds 收集每次调用的 id（回滚时主进程
 * 取最早快照 = 回复动手前的状态）。
 */
export function changedFilesForMessage(message: ChatMessage, executions: ToolExecution[]): ReplyChangedFile[] {
  if (message.role !== "assistant") return [];
  const callIds = new Set(message.blocks.filter((block) => block.type === "tool-call").map((block) => block.id));
  const files = new Map<string, ReplyChangedFile>();
  for (const execution of executions) {
    // 中止（aborted）同样不算成功产物：回滚/展示只认真正落盘的调用。
    if (!callIds.has(execution.id) || execution.status === "error" || execution.status === "aborted") continue;
    const items: Array<{ relativePath: string; workspace?: string }> = execution.changedFiles && execution.changedFiles.length > 0
      ? execution.changedFiles
      : execution.changedFile
        ? [execution.changedFile]
        : [];
    for (const item of items) {
      const wsKey = item.workspace ? `${item.workspace.trim().replaceAll("\\", "/").replace(/\/+$/u, "").toLowerCase()}::` : "";
      const key = `${wsKey}${item.relativePath.toLowerCase()}`;
      const existing = files.get(key);
      if (existing) {
        existing.toolCallIds.push(execution.id);
        // last-wins：execution/relativePath 取最后一次调用的（diff 按钮展示最新变更）。
        existing.execution = execution;
        existing.relativePath = item.relativePath;
        if (item.workspace) existing.workspace = item.workspace;
        continue;
      }
      files.set(key, {
        relativePath: item.relativePath,
        ...(item.workspace ? { workspace: item.workspace } : {}),
        kind: artifactKindForPath(item.relativePath),
        execution,
        toolCallIds: [execution.id]
      });
    }
  }
  return [...files.values()];
}