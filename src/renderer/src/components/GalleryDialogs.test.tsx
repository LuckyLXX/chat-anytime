// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { GalleryApp, GalleryDraft, GalleryKind } from "../../../shared/gallery";
import type { ModelOption } from "../../../shared/protocol";
import { GalleryEditDialog, GalleryPublishDialog, GalleryRemoveDialog } from "./GalleryDialogs";

/**
 * 「登记新作品」对话框的行为测试（2026-11-16 整改）。
 *
 * 为什么需要真交互而不是静态字符串断言：面板本地服务的 command / url 从「两个可选
 * 输入框」改成了**成对**关系——只填一项时是配置错误（平台靠 command 起进程、靠 url
 * 探活，缺一个就无法判断服务起没起来）。旧实现里这种半套配置会静默失效：用户以为
 * 服务被托管了，实际命令根本没执行。这类「看起来成功、实际没生效」的缺陷只有模拟
 * 输入 + 提交才能钉住，静态 markup 里没有错误态可看。
 */

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

function renderDialog(initial: { kind?: GalleryKind; path?: string; title?: string } = {}): ReturnType<typeof vi.fn> {
  const onSubmit = vi.fn();
  act(() => root.render(
    <GalleryPublishDialog
      initial={{ kind: initial.kind ?? "panel", path: initial.path ?? "panels/status", title: initial.title ?? "状态面板" }}
      workspace="D:/ws"
      onSubmit={onSubmit}
      onClose={() => {}}
    />
  ));
  return onSubmit;
}

/** 受控 input：绕过 React 的 value tracker，走原生 setter 再发 input 事件。 */
function typeInto(input: HTMLInputElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  act(() => {
    setter.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

/** 按 label 前缀找字段（label 文案里带字段名，前缀足够唯一）。 */
function field(prefix: string): HTMLInputElement | undefined {
  for (const label of container.querySelectorAll("label")) {
    if (!label.textContent?.startsWith(prefix)) continue;
    const input = label.querySelector("input");
    if (input) return input as HTMLInputElement;
  }
  return undefined;
}

function selectKind(kind: GalleryKind): void {
  const select = container.querySelector("select") as HTMLSelectElement;
  const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!;
  act(() => {
    setter.call(select, kind);
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

function submitButton(): HTMLButtonElement {
  return container.querySelector('button[type="submit"]') as HTMLButtonElement;
}

/**
 * 直接派发 submit 事件（不点按钮）：按钮 disabled 时浏览器不派发 click，
 * 于是「按钮禁用了但回车/脚本仍能提交」这类洞只有这条路能测出来。
 */
function submitForm(): void {
  const form = container.querySelector("form") as HTMLFormElement;
  act(() => {
    form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  });
}

function alertText(): string | undefined {
  return container.querySelector('[role="alert"]')?.textContent ?? undefined;
}

describe("面板本地服务：command / url 成对校验", () => {
  it("只填启动命令：可见错误 + 禁用发布 + 提交被挡住", () => {
    const onSubmit = renderDialog();
    typeInto(field("① 启动命令")!, "node bridge.mjs");
    expect(alertText()).toContain("必须成对");
    expect(alertText()).toContain("给了 command 也要给 url");
    expect(submitButton().disabled).toBe(true);
    // 即便绕过按钮（回车 / 脚本提交），也必须在 submit() 里再挡一次
    submitForm();
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("只填探活地址：同样报错并挡住提交", () => {
    const onSubmit = renderDialog();
    typeInto(field("② 探活地址")!, "http://127.0.0.1:8791/api/health");
    expect(alertText()).toContain("必须成对");
    expect(alertText()).toContain("给了 url 也要给 command");
    expect(submitButton().disabled).toBe(true);
    submitForm();
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("两项都填：错误消失，提示先探活（可达=外部服务不接管），草稿带上成对的 command + url", () => {
    const onSubmit = renderDialog();
    typeInto(field("① 启动命令")!, "node bridge.mjs");
    typeInto(field("② 探活地址")!, "http://127.0.0.1:8791/api/health");
    expect(alertText()).toBeUndefined();
    expect(submitButton().disabled).toBe(false);
    // 「已配置」≠「平台一定在托管」：运行时先探活，可达就复用外部服务
    const hint = container.textContent ?? "";
    expect(hint).toContain("先探活");
    expect(hint).toContain("外部服务，平台不启动");
    expect(hint).toContain("关闭面板时只停止平台自己启动的这个服务");
    submitForm();
    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onSubmit.mock.calls[0]![0]).toMatchObject({
      title: "状态面板",
      kind: "panel",
      path: "panels/status",
      command: "node bridge.mjs",
      url: "http://127.0.0.1:8791/api/health"
    });
  });

  it("两项都留空：不报错，面板直连（草稿里没有 command / url）", () => {
    const onSubmit = renderDialog();
    expect(alertText()).toBeUndefined();
    submitForm();
    const draft = onSubmit.mock.calls[0]![0] as GalleryDraft;
    expect(draft.command).toBeUndefined();
    expect(draft.url).toBeUndefined();
  });

  it("探活地址的字段名自带语义（不是面板页面地址）", () => {
    renderDialog();
    expect(field("② 探活地址（不是面板页面地址）")).toBeDefined();
  });
});

describe("path / entry 术语", () => {
  it("file / panel 提供可选的 entry 字段，并随草稿提交（path 是目录时用）", () => {
    const onSubmit = renderDialog({ kind: "panel", path: "panels/status" });
    expect(field("入口网页（path）")?.value).toBe("panels/status");
    typeInto(field("入口（entry，可选）")!, "index.html");
    submitForm();
    expect(onSubmit.mock.calls[0]![0]).toMatchObject({ path: "panels/status", entry: "index.html" });
  });

  it("server 没有 entry 字段（path 必须是项目目录），切换类型后也不带出去", () => {
    const onSubmit = renderDialog({ kind: "file", path: "outputs/demo" });
    typeInto(field("入口（entry，可选）")!, "index.html");
    selectKind("server");
    expect(field("入口（entry，可选）")).toBeUndefined();
    expect(field("项目目录（path）")?.value).toBe("outputs/demo");
    submitForm();
    const draft = onSubmit.mock.calls[0]![0] as GalleryDraft;
    expect(draft.kind).toBe("server");
    expect(draft.entry).toBeUndefined();
  });
});

describe("第一期与第二期弹窗增强（小桌宠尺寸 / 标签 / 能力授权 / 编辑与删除确认）", () => {
  it("面板宽高下限对齐 shared 的 140×120（桌宠不再被原生表单校验拦住），并支持标签与底座能力勾选", () => {
    const onSubmit = renderDialog({ kind: "panel", path: "panels/pet/index.html", title: "小桌宠" });
    const widthInput = field("窗口宽（可选）")!;
    const heightInput = field("窗口高（可选）")!;
    expect(widthInput.min).toBe("140");
    expect(heightInput.min).toBe("120");
    typeInto(widthInput, "160");
    typeInto(heightInput, "140");
    typeInto(field("标签（可选）")!, "桌宠, AI, 效率");
    // 勾选 AI 对话推理能力
    const aiCheckbox = Array.from(container.querySelectorAll<HTMLInputElement>(".gallery-cap-option input[type=\"checkbox\"]"))[0]!;
    act(() => { aiCheckbox.click(); });
    submitForm();
    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onSubmit.mock.calls[0]![0]).toMatchObject({
      title: "小桌宠",
      kind: "panel",
      tags: ["桌宠", "AI", "效率"],
      panel: { width: 160, height: 140 },
      capabilities: ["ai.complete"]
    });
  });

  it("GalleryEditDialog 可编辑标题、标签与面板能力开关并回传 gallery.update patch", () => {
    const app: GalleryApp = {
      id: "g-edit",
      title: "旧标题",
      kind: "panel",
      workspace: "D:/ws",
      entry: "panels/tool/index.html",
      tags: ["旧标签"],
      capabilities: ["ai.complete"],
      createdAt: 1,
      updatedAt: 2
    };
    const onSubmit = vi.fn();
    act(() => root.render(<GalleryEditDialog app={app} onSubmit={onSubmit} onClose={() => {}} />));
    typeInto(field("作品名")!, "新标题");
    typeInto(field("标签（可选）")!, "工具, 润色");
    // 开启第二个能力（session.send）
    const boxes = Array.from(container.querySelectorAll<HTMLInputElement>(".gallery-cap-option input[type=\"checkbox\"]"));
    expect(boxes[0]!.checked).toBe(true);
    expect(boxes[1]!.checked).toBe(false);
    act(() => { boxes[1]!.click(); });
    submitForm();
    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onSubmit.mock.calls[0]![0]).toMatchObject({
      title: "新标题",
      tags: ["工具", "润色"],
      capabilities: ["ai.complete", "session.send"]
    });
  });

  it("GalleryRemoveDialog 对面板作品给出清数据警告，对运行中服务提供同时停止复选框", () => {
    const app: GalleryApp = {
      id: "g-rm",
      title: "监控面板",
      kind: "panel",
      workspace: "D:/ws",
      entry: "panels/mon/index.html",
      createdAt: 1,
      updatedAt: 2
    };
    const onConfirm = vi.fn();
    act(() => root.render(<GalleryRemoveDialog app={app} liveServicesCount={1} onConfirm={onConfirm} onClose={() => {}} />));
    expect(container.textContent).toContain("永久清空其隔离存储");
    expect(container.textContent).toContain("同时停止该作品正在运行的后台服务（1 个）");
    const confirmBtn = container.querySelector(".danger-button") as HTMLButtonElement;
    act(() => { confirmBtn.click(); });
    expect(onConfirm).toHaveBeenCalledWith({ stopServices: true });
  });

  it("勾选 ai.complete 后支持配置作品默认模型与思考等级（按模型能力收窄等级选项）", () => {
    const models: ModelOption[] = [
      {
        provider: "openai",
        id: "gpt-5",
        name: "GPT-5",
        reasoning: true,
        input: ["text", "image"],
        imageInput: true,
        contextWindow: 128000,
        maxTokens: 16384,
        configured: true,
        enabled: true,
        thinkingLevelMap: { minimal: null, low: "low", medium: "medium", high: "high" }
      },
      {
        provider: "openai",
        id: "gpt-4o-mini",
        name: "GPT-4o mini",
        reasoning: false,
        input: ["text", "image"],
        imageInput: true,
        contextWindow: 128000,
        maxTokens: 4096,
        configured: true,
        enabled: true
      }
    ];
    const onSubmit = vi.fn();
    act(() => root.render(
      <GalleryPublishDialog
        initial={{ kind: "panel", path: "panels/ai/index.html", title: "AI 小工具" }}
        workspace="D:/ws"
        models={models}
        onSubmit={onSubmit}
        onClose={() => {}}
      />
    ));
    // 未勾选 ai.complete 时不显示默认模型配置
    expect(container.querySelector(".gallery-ai-defaults")).toBeNull();
    const aiCheckbox = Array.from(container.querySelectorAll<HTMLInputElement>(".gallery-cap-option input[type=\"checkbox\"]"))[0]!;
    act(() => { aiCheckbox.click(); });
    const defaultsBox = container.querySelector(".gallery-ai-defaults")!;
    expect(defaultsBox).not.toBeNull();
    const [modelSelect, thinkingSelect] = Array.from(defaultsBox.querySelectorAll<HTMLSelectElement>("select"));
    const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!;
    act(() => {
      setter.call(modelSelect, "openai/gpt-5");
      modelSelect!.dispatchEvent(new Event("change", { bubbles: true }));
    });
    // gpt-5 的 thinkingLevelMap 只含 low/medium/high（外加默认 + off）
    const thinkingValues = Array.from(thinkingSelect!.options).map((opt) => opt.value);
    expect(thinkingValues).toEqual(["", "off", "low", "medium", "high"]);
    act(() => {
      setter.call(thinkingSelect, "high");
      thinkingSelect!.dispatchEvent(new Event("change", { bubbles: true }));
    });
    submitForm();
    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onSubmit.mock.calls[0]![0]).toMatchObject({
      capabilities: ["ai.complete"],
      aiModel: "openai/gpt-5",
      aiThinkingLevel: "high"
    });
  });
});
