import { describe, expect, it } from "vitest";
import {
  collectCrossOriginFrameSummaries,
  extractInteractiveAxItems,
  findCrossOriginFrames,
  formatCrossOriginFrames
} from "./browser-ax-frames.js";

describe("browser-ax-frames", () => {
  it("finds only cross-origin child frames and ignores same-origin or about:blank", () => {
    const tree = {
      frame: { id: "root", url: "https://app.example.com/page", securityOrigin: "https://app.example.com" },
      childFrames: [
        { frame: { id: "same", url: "https://app.example.com/embed", securityOrigin: "https://app.example.com" } },
        { frame: { id: "blank", url: "about:blank", securityOrigin: "null" } },
        {
          frame: { id: "x1", url: "https://auth.partner.com/login", securityOrigin: "https://auth.partner.com" },
          childFrames: [
            { frame: { id: "x2", url: "https://widget.third.org/form", securityOrigin: "https://widget.third.org" } }
          ]
        }
      ]
    };
    expect(findCrossOriginFrames(tree, "https://app.example.com/page")).toEqual([
      { id: "x1", url: "https://auth.partner.com/login" },
      { id: "x2", url: "https://widget.third.org/form" }
    ]);
  });

  it("extracts interactive AX nodes while skipping ignored and non-interactive nodes", () => {
    const items = extractInteractiveAxItems([
      { ignored: true, role: { value: "button" }, name: { value: "Hidden" } },
      { role: { value: "StaticText" }, name: { value: "Title" } },
      { role: { value: "textbox" }, name: { value: "邮箱" }, value: { value: "a@b.com" } },
      { role: { value: "button" }, name: { value: "继续" } }
    ]);
    expect(items).toEqual([
      { role: "textbox", name: "邮箱", value: "a@b.com" },
      { role: "button", name: "继续" }
    ]);
  });

  it("collects and formats cross-origin frame summaries via CDP, failing open on timeout", async () => {
    const summaries = await collectCrossOriginFrameSummaries(async (method, params) => {
      if (method === "Page.getFrameTree") {
        return {
          frameTree: {
            frame: { id: "root", url: "https://app.example.com/" },
            childFrames: [{ frame: { id: "f1", url: "https://embed.other.com/widget" } }]
          }
        };
      }
      if (method === "Accessibility.getFullAXTree" && params?.frameId === "f1") {
        return { nodes: [{ role: { value: "button" }, name: { value: "提交工单" } }] };
      }
      return {};
    }, "https://app.example.com/");

    expect(summaries).toHaveLength(1);
    const formatted = formatCrossOriginFrames(summaries);
    expect(formatted).toContain("跨域框架（只读观察）");
    expect(formatted).toContain("https://embed.other.com/widget");
    expect(formatted).toContain('[button] "提交工单"');

    // 超时场景安全降级返回空数组，不阻塞快照
    const timedOut = await collectCrossOriginFrameSummaries(() => new Promise(() => undefined), "https://app.example.com/", { timeoutMs: 20 });
    expect(timedOut).toEqual([]);
  });
});
