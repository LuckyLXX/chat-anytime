// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  buildDrawioConfigurePayload,
  buildDrawioEmbedUrl,
  buildDrawioThemeCss,
  computeSelectionAskPosition,
  diffDrawioCellIds,
  drawioExportFileName,
  DrawioPreview,
  formatDrawioSelectionPrompt,
  parseDrawioBridgeEvent,
  parseDrawioMessage
} from "./DrawioPreview";

describe("DrawioPreview helpers", () => {
  it("builds offline embed URL pointing to pidesktop-file://drawio/index.html with simple UI default", () => {
    const lightUrl = buildDrawioEmbedUrl(false);
    expect(lightUrl).toContain("pidesktop-file://drawio/index.html?");
    expect(lightUrl).toContain("embed=1");
    expect(lightUrl).toContain("ui=simple");
    expect(lightUrl).toContain("proto=json");
    expect(lightUrl).toContain("offline=1");
    expect(lightUrl).toContain("spin=0");
    expect(lightUrl).toContain("dark=0");
    expect(buildDrawioEmbedUrl(true, "sketch")).toContain("dark=1");
    expect(buildDrawioEmbedUrl(true, "sketch")).toContain("ui=sketch");
  });

  it("configures plain XML, white page defaults, noAutoFocus, preserveViewState, and custom CSS", () => {
    const payload = buildDrawioConfigurePayload();
    const cfg = payload.config as Record<string, unknown>;
    expect(payload.action).toBe("configure");
    expect(cfg.compressXml).toBe(false);
    expect(cfg.defaultPageVisible).toBe(true);
    expect(cfg.defaultGridEnabled).toBe(true);
    expect(cfg.noAutoFocus).toBe(true);
    expect(cfg.preserveViewState).toBe(true);
    expect(String(cfg.customCss)).toContain(".geBackgroundPage");
    expect(buildDrawioThemeCss({ surface: "#101216", accent: "#22c55e" })).toContain("#101216");
  });

  it("diffs added/modified cell IDs and formats selection ask prompts cleanly", () => {
    const prev = `<mxfile><diagram id="p1"><mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/><mxCell id="a" value="Old" vertex="1" parent="1"/><mxCell id="b" value="Same" vertex="1" parent="1"/></root></mxGraphModel></diagram></mxfile>`;
    const next = `<mxfile><diagram id="p1"><mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/><mxCell id="a" value="New" vertex="1" parent="1"/><mxCell id="b" value="Same" vertex="1" parent="1"/><mxCell id="c" value="Added" vertex="1" parent="1"/></root></mxGraphModel></diagram></mxfile>`;
    expect(diffDrawioCellIds(prev, next)).toEqual(["a", "c"]);

    const prompt = formatDrawioSelectionPrompt({
      relativePath: "diagrams/order.drawio",
      pageName: "主流程",
      cells: [
        { id: "check", label: "鉴权通过？", isEdge: false, parent: "lane-1" },
        { id: "e2", label: "通过", isEdge: true, source: "check", target: "biz" }
      ]
    });
    expect(prompt).toContain("diagrams/order.drawio");
    expect(prompt).toContain("主流程");
    expect(prompt).toContain("`check` 节点「鉴权通过？」（容器 lane-1）");
    expect(prompt).toContain("`e2` 连线「通过」（check → biz）");

    expect(parseDrawioBridgeEvent({ event: "pi:bridge-ready", dark: false, formatOpen: false })).toEqual({
      event: "pi:bridge-ready",
      dark: false,
      formatOpen: false
    });
    const pos = computeSelectionAskPosition({ x: 100, y: 120, width: 120, height: 60 }, { width: 640, height: 480 }, 110);
    expect(pos).toBeDefined();
    expect(pos!.left).toBeGreaterThanOrEqual(8);
    expect(pos!.top).toBeGreaterThanOrEqual(8);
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
    window.localStorage.clear();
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

  it("defaults to light paper even in dark host, toggles dark in-place via bridge, replaces in-place with highlights, and asks AI about selection", async () => {
    document.documentElement.setAttribute("data-theme-effective", "dark");
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(null, { status: 200 }));
    const onAskAi = vi.fn();
    const initialXml = "<mxfile><diagram id='1' name='主流程'><mxGraphModel><root><mxCell id='0'/><mxCell id='1' parent='0'/><mxCell id='n1' value='开始' vertex='1' parent='1'/></root></mxGraphModel></diagram></mxfile>";

    await act(async () => {
      root.render(
        <DrawioPreview
          tabId="tab-bridge"
          relativePath="diagrams/flow.drawio"
          name="flow.drawio"
          initialContent={initialXml}
          onAskAi={onAskAi}
        />
      );
      await Promise.resolve();
    });

    const iframe = container.querySelector("iframe.drawio-frame") as HTMLIFrameElement;
    expect(iframe.getAttribute("src")).toContain("dark=0");
    expect(iframe.getAttribute("src")).toContain("ui=simple");

    const posted: Record<string, unknown>[] = [];
    const fakeWindow = { postMessage: (msg: string) => { posted.push(JSON.parse(msg)); } };
    Object.defineProperty(iframe, "contentWindow", { value: fakeWindow, configurable: true });

    // 1. init + bridge-ready handshake
    await act(async () => {
      window.dispatchEvent(new MessageEvent("message", { source: fakeWindow as unknown as Window, data: JSON.stringify({ event: "init" }) }));
      window.dispatchEvent(new MessageEvent("message", { source: fakeWindow as unknown as Window, data: JSON.stringify({ event: "pi:bridge-ready", dark: false, formatOpen: false }) }));
    });

    // 2. Toggle dark canvas in place -> does NOT recreate iframe!
    const darkToggle = container.querySelector<HTMLButtonElement>("button[aria-label='切换到暗色画布']");
    expect(darkToggle).not.toBeNull();
    await act(async () => {
      darkToggle!.click();
    });
    expect(container.querySelector("iframe.drawio-frame")).toBe(iframe);
    expect(posted.some((p) => p.action === "pi:setDarkMode" && p.dark === true)).toBe(true);
    expect(window.localStorage.getItem("pidesktop.drawio-theme")).toBe("dark");

    // 3. AI remoteReload -> uses pi:replaceDiagram with changedIds
    const nextXml = "<mxfile><diagram id='1' name='主流程'><mxGraphModel><root><mxCell id='0'/><mxCell id='1' parent='0'/><mxCell id='n1' value='开始' vertex='1' parent='1'/><mxCell id='n2' value='审核' vertex='1' parent='1'/></root></mxGraphModel></diagram></mxfile>";
    await act(async () => {
      root.render(
        <DrawioPreview
          tabId="tab-bridge"
          relativePath="diagrams/flow.drawio"
          name="flow.drawio"
          initialContent={initialXml}
          remoteReload={{ content: nextXml, nonce: 1 }}
          onAskAi={onAskAi}
        />
      );
    });
    const replaceMsg = posted.find((p) => p.action === "pi:replaceDiagram");
    expect(replaceMsg).toBeDefined();
    expect(replaceMsg?.changedIds).toEqual(["n2"]);

    // 4. Bridge reports selection -> toolbar ask button invokes onAskAi with cell id & label
    await act(async () => {
      window.dispatchEvent(new MessageEvent("message", {
        source: fakeWindow as unknown as Window,
        data: JSON.stringify({
          event: "pi:selection",
          cells: [{ id: "n2", label: "审核", isEdge: false }],
          rect: { x: 100, y: 120, width: 120, height: 60 },
          formatOpen: false,
          freehand: false,
          popupOpen: false,
          pageId: "1",
          pageName: "主流程"
        })
      }));
    });
    const askBtn = container.querySelector<HTMLButtonElement>(".drawio-ask-btn");
    expect(askBtn).not.toBeNull();
    await act(async () => {
      askBtn!.click();
    });
    expect(onAskAi).toHaveBeenCalledTimes(1);
    expect(onAskAi.mock.calls[0]?.[0]).toContain("`n2`");
    expect(onAskAi.mock.calls[0]?.[0]).toContain("审核");

    // 5. Switch UI theme -> reloads iframe with new ui param and persists preference
    const uiSelect = container.querySelector<HTMLSelectElement>("select.drawio-ui-select");
    expect(uiSelect).not.toBeNull();
    await act(async () => {
      // 触发 React 受控 select 变更
      const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")?.set;
      setter?.call(uiSelect, "sketch");
      uiSelect!.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(window.localStorage.getItem("pidesktop.drawio-ui")).toBe("sketch");
    expect(container.querySelector("iframe.drawio-frame")?.getAttribute("src")).toContain("ui=sketch");
    document.documentElement.removeAttribute("data-theme-effective");
  });
});
