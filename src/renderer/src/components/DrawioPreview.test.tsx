// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  buildDrawioConfigurePayload,
  buildDrawioEmbedUrl,
  drawioExportFileName,
  DrawioPreview,
  parseDrawioMessage
} from "./DrawioPreview";

describe("DrawioPreview helpers", () => {
  it("builds offline embed URL pointing to pidesktop-file://drawio/index.html", () => {
    const lightUrl = buildDrawioEmbedUrl(false);
    expect(lightUrl).toContain("pidesktop-file://drawio/index.html?");
    expect(lightUrl).toContain("embed=1");
    expect(lightUrl).toContain("proto=json");
    expect(lightUrl).toContain("offline=1");
    expect(lightUrl).toContain("dark=0");
    expect(buildDrawioEmbedUrl(true)).toContain("dark=1");
  });

  it("disables XML compression in configure payload so AI can read/edit plain XML", () => {
    const payload = buildDrawioConfigurePayload();
    expect(payload.action).toBe("configure");
    expect((payload.config as Record<string, unknown>).compressXml).toBe(false);
  });

  it("parses valid JSON messages and ignores unrelated traffic", () => {
    expect(parseDrawioMessage('{"event":"init"}')).toEqual({ event: "init", xml: undefined, data: undefined, format: undefined, message: undefined });
    expect(parseDrawioMessage({ event: "autosave", xml: "<mxfile/>" })?.xml).toBe("<mxfile/>");
    expect(parseDrawioMessage("not-json")).toBeUndefined();
    expect(parseDrawioMessage({ type: "other" })).toBeUndefined();
  });

  it("formats export filenames cleanly", () => {
    expect(drawioExportFileName("arch.drawio", "png")).toBe("arch.drawio.png");
    expect(drawioExportFileName("flow.drawio.xml", "svg")).toBe("flow.drawio.svg");
  });
});

describe("DrawioPreview component", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    vi.useFakeTimers();
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("handshakes configure/init, hot-reloads remote updates, and debounces autosave back to disk", async () => {
    const writeWorkspaceFile = vi.fn().mockResolvedValue({ saved: true, size: 12, relativePath: "diagrams/a.drawio" });
    (window as unknown as { piDesktop: Record<string, unknown> }).piDesktop = { writeWorkspaceFile };
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(null, { status: 200 }));

    const onSaved = vi.fn();
    const initialXml = "<mxfile><diagram id='1'><mxGraphModel><root><mxCell id='0'/><mxCell id='1' parent='0'/></root></mxGraphModel></diagram></mxfile>";

    await act(async () => {
      root.render(
        <DrawioPreview
          tabId="tab-1"
          relativePath="diagrams/a.drawio"
          name="a.drawio"
          initialContent={initialXml}
          workspace="D:/ws"
          onSaved={onSaved}
        />
      );
      await Promise.resolve();
    });

    const iframe = container.querySelector("iframe.drawio-frame") as HTMLIFrameElement | null;
    expect(iframe).not.toBeNull();
    const posted: Record<string, unknown>[] = [];
    const fakeWindow = {
      postMessage: (msg: string) => {
        posted.push(JSON.parse(msg));
      }
    };
    Object.defineProperty(iframe!, "contentWindow", { value: fakeWindow, configurable: true });

    // 1. configure handshake
    await act(async () => {
      window.dispatchEvent(new MessageEvent("message", { source: fakeWindow as unknown as Window, data: JSON.stringify({ event: "configure" }) }));
    });
    expect(posted.at(-1)?.action).toBe("configure");

    // 2. init handshake loads initial XML
    await act(async () => {
      window.dispatchEvent(new MessageEvent("message", { source: fakeWindow as unknown as Window, data: JSON.stringify({ event: "init" }) }));
    });
    expect(posted.at(-1)).toMatchObject({ action: "load", xml: initialXml, autosave: 1 });

    // 3. user edits canvas -> autosave debounces and writes to workspace
    const editedXml = "<mxfile><diagram id='1'>edited</diagram></mxfile>";
    await act(async () => {
      window.dispatchEvent(new MessageEvent("message", { source: fakeWindow as unknown as Window, data: JSON.stringify({ event: "autosave", xml: editedXml }) }));
    });
    expect(writeWorkspaceFile).not.toHaveBeenCalled();
    await act(async () => {
      vi.advanceTimersByTime(700);
      await Promise.resolve();
    });
    expect(writeWorkspaceFile).toHaveBeenCalledWith("diagrams/a.drawio", editedXml, "D:/ws");
    expect(onSaved).toHaveBeenCalledWith("tab-1", editedXml);

    // 4. AI updates file on disk -> remoteReload pushes load without recreating iframe
    const aiXml = "<mxfile><diagram id='1'>from-ai</diagram></mxfile>";
    await act(async () => {
      root.render(
        <DrawioPreview
          tabId="tab-1"
          relativePath="diagrams/a.drawio"
          name="a.drawio"
          initialContent={initialXml}
          workspace="D:/ws"
          remoteReload={{ content: aiXml, nonce: 1 }}
          onSaved={onSaved}
        />
      );
    });
    expect(posted.at(-1)).toMatchObject({ action: "load", xml: aiXml, autosave: 1 });
  });

  it("ignores metadata-only autosave echoes and reloads latest disk content on manual refresh", async () => {
    const writeWorkspaceFile = vi.fn().mockResolvedValue({ saved: true, size: 12, relativePath: "diagrams/a.drawio" });
    const freshDiskXml = "<mxfile><diagram id='1'><mxGraphModel><root><mxCell id='0'/><mxCell id='1' parent='0'/><mxCell id='n2' value='FromDisk' vertex='1' parent='1'/></root></mxGraphModel></diagram></mxfile>";
    const readWorkspaceFile = vi.fn().mockResolvedValue({
      relativePath: "diagrams/a.drawio",
      name: "a.drawio",
      kind: "drawio",
      size: freshDiskXml.length,
      content: freshDiskXml
    });
    (window as unknown as { piDesktop: Record<string, unknown> }).piDesktop = { writeWorkspaceFile, readWorkspaceFile };
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(null, { status: 200 }));

    const onDirtyChange = vi.fn();
    const onSaved = vi.fn();
    const initialXml = "<mxfile host='PiDesktop'><diagram id='1'><mxGraphModel dx='1000'><root><mxCell id='0'/><mxCell id='1' parent='0'/></root></mxGraphModel></diagram></mxfile>";

    await act(async () => {
      root.render(
        <DrawioPreview
          tabId="tab-3"
          relativePath="diagrams/a.drawio"
          name="a.drawio"
          initialContent={initialXml}
          workspace="D:/ws"
          onDirtyChange={onDirtyChange}
          onSaved={onSaved}
        />
      );
      await Promise.resolve();
    });

    const iframe = container.querySelector("iframe.drawio-frame") as HTMLIFrameElement;
    const posted: Record<string, unknown>[] = [];
    const fakeWindow = {
      postMessage: (msg: string) => {
        posted.push(JSON.parse(msg));
      }
    };
    Object.defineProperty(iframe, "contentWindow", { value: fakeWindow, configurable: true });

    await act(async () => {
      window.dispatchEvent(new MessageEvent("message", { source: fakeWindow as unknown as Window, data: JSON.stringify({ event: "init" }) }));
    });

    // 元数据变化但 <root> 未变的 autosave 回显，不应误标 dirty 或触发回写
    const metadataOnlyEcho = "<mxfile host='PiDesktop' modified='2026-12-01T10:00:00Z' etag='abc'><diagram id='1'><mxGraphModel dx='1234'><root><mxCell id='0'/><mxCell id='1' parent='0'/></root></mxGraphModel></diagram></mxfile>";
    await act(async () => {
      window.dispatchEvent(new MessageEvent("message", { source: fakeWindow as unknown as Window, data: JSON.stringify({ event: "autosave", xml: metadataOnlyEcho }) }));
      vi.advanceTimersByTime(700);
      await Promise.resolve();
    });
    expect(onDirtyChange).not.toHaveBeenCalledWith(true);
    expect(writeWorkspaceFile).not.toHaveBeenCalled();

    // 点击刷新按钮：重读磁盘最新文件并热推给画布
    const reloadBtn = container.querySelector<HTMLButtonElement>("button[aria-label='重新同步画布']");
    expect(reloadBtn).not.toBeNull();
    await act(async () => {
      reloadBtn!.click();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(readWorkspaceFile).toHaveBeenCalledWith("diagrams/a.drawio", "D:/ws");
    expect(onSaved).toHaveBeenCalledWith("tab-3", freshDiskXml);
    expect(posted.at(-1)).toMatchObject({ action: "load", xml: freshDiskXml, autosave: 1 });
  });

  it("shows a helpful setup message when offline draw.io assets are missing", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("missing", { status: 503 }));
    await act(async () => {
      root.render(
        <DrawioPreview
          tabId="tab-2"
          relativePath="diagrams/b.drawio"
          name="b.drawio"
          initialContent="<mxfile/>"
        />
      );
      await Promise.resolve();
    });
    expect(container.textContent).toContain("npm run prepare:drawio");
  });
});
