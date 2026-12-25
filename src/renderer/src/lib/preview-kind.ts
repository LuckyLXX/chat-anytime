import type { ThemePreviewKind } from "../../../shared/theme-contract";

export interface PreviewTargetLike {
  type: string;
  file?: {
    kind: string;
    content?: string;
    truncated?: boolean;
  };
}

/**
 * 将右侧预览面板的标签目标归一为稳定的主题契约类型 `data-preview-kind`。
 * 与 `ArtifactPreview` 和 `App`（`<html data-ui-preview-kind>`）共用，确保两处零漂移。
 */
export function resolvePreviewKind(target?: PreviewTargetLike): ThemePreviewKind {
  if (!target) return "empty";
  switch (target.type) {
    case "artifact":
      return "artifact";
    case "file": {
      const file = target.file;
      if (!file) return "media";
      if ((file.kind === "html" || file.kind === "svg") && file.content && !file.truncated) {
        return "artifact";
      }
      if (file.kind === "markdown") return "markdown";
      if (file.kind === "code" || file.kind === "text" || file.kind === "html" || file.kind === "svg") {
        return "code";
      }
      return "media";
    }
    case "plan":
    case "report":
      return "markdown";
    case "diff":
      return "diff";
    case "terminal":
      return "terminal";
    case "ssh":
    case "ssh-batch":
    case "ssh-terminal":
      return "ssh";
    case "browser":
      return "browser";
    case "panel-app":
      return "panel-app";
    case "delegation":
      return "delegation";
    case "loading":
    case "error":
      return "status";
    default:
      return "media";
  }
}
