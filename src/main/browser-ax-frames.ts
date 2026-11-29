// CDP 跨域 iframe（OOPIF）与无障碍树（AXTree）增强提取（纯逻辑，注入 cdp 调用器）。
//
// 为什么独立成模块：DOM 脚本天然无法访问跨域 iframe 的 `contentDocument`，遇到
// 第三方嵌入式表单/文档/登录组件时，纯 DOM 快照只能看到一个空壳。利用已挂载的
// CDP 1.3，通过 `Page.getFrameTree` 发现非主源子 frame，再用
// `Accessibility.getFullAXTree({ frameId })` 补充可读的交互元素摘要。
//
// 安全与性能纪律：
// - 仅当页面确实存在异源子 frame 时才调用 AXTree（普通页面零额外 CDP 开销）；
// - 全部包裹在短超时里（fail-open），任何超时/不支持都静默跳过，绝不阻塞主快照；
// - 仅收集可交互角色并带数量上限，避免撑爆快照 Token。

export type CdpSend = (method: string, params?: Record<string, unknown>) => Promise<unknown>;

export interface CrossOriginFrameSummary {
  frameId: string;
  url: string;
  items: Array<{ role: string; name: string; value?: string }>;
}

const INTERACTIVE_AX_ROLES = new Set([
  "button",
  "link",
  "textbox",
  "searchbox",
  "combobox",
  "checkbox",
  "radio",
  "switch",
  "tab",
  "menuitem",
  "option",
  "slider",
  "spinbutton"
]);

interface FrameTreeNode {
  frame?: { id?: string; url?: string; securityOrigin?: string };
  childFrames?: FrameTreeNode[];
}

interface AxNode {
  ignored?: boolean;
  role?: { value?: unknown };
  name?: { value?: unknown };
  value?: { value?: unknown };
}

function originOf(url: string): string {
  try {
    return new URL(url).origin;
  } catch {
    return "";
  }
}

/** 递归收集与主 frame 不同源的有效子 frame（跳过 about:blank / 空 URL）。 */
export function findCrossOriginFrames(tree: FrameTreeNode | undefined, mainUrl: string): Array<{ id: string; url: string }> {
  if (!tree?.frame) return [];
  const mainOrigin = tree.frame.securityOrigin || originOf(tree.frame.url || mainUrl);
  const out: Array<{ id: string; url: string }> = [];
  const visit = (node: FrameTreeNode, isRoot: boolean): void => {
    const id = node.frame?.id;
    const url = node.frame?.url ?? "";
    if (!isRoot && id && /^https?:\/\//iu.test(url)) {
      const childOrigin = node.frame?.securityOrigin || originOf(url);
      if (childOrigin && mainOrigin && childOrigin !== mainOrigin) {
        out.push({ id, url });
      }
    }
    for (const child of node.childFrames ?? []) visit(child, false);
  };
  visit(tree, true);
  return out;
}

/** 从 CDP AXTree 节点列表提取紧凑的交互元素摘要。 */
export function extractInteractiveAxItems(nodes: readonly AxNode[], maxItems = 25): Array<{ role: string; name: string; value?: string }> {
  const items: Array<{ role: string; name: string; value?: string }> = [];
  for (const node of nodes) {
    if (items.length >= maxItems) break;
    if (node.ignored) continue;
    const role = typeof node.role?.value === "string" ? node.role.value.toLowerCase() : "";
    if (!INTERACTIVE_AX_ROLES.has(role)) continue;
    const name = typeof node.name?.value === "string" ? node.name.value.replace(/\s+/g, " ").trim().slice(0, 80) : "";
    const value = typeof node.value?.value === "string" ? node.value.value.trim().slice(0, 40) : "";
    if (!name && !value) continue;
    items.push({ role, name: name || role, ...(value ? { value } : {}) });
  }
  return items;
}

function raceTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<undefined>((resolve) => {
    timer = setTimeout(() => resolve(undefined), timeoutMs);
  });
  return Promise.race([promise.catch(() => undefined), timeout]).finally(() => {
    clearTimeout(timer);
    promise.catch(() => undefined);
  });
}

/**
 * 探测并读取跨域子 frame 的无障碍交互元素摘要（fail-open，总预算 <= 1200ms）。
 * 仅在检测到真实跨域子 frame 时拉取 AXTree；同源页只付出一次极快 `Page.getFrameTree`
 * （或者调用方先在 DOM 里检测到 `hasCrossOriginFrame` 标志才进入此函数，达到**零额外开销**）。
 */
export async function collectCrossOriginFrameSummaries(
  cdp: CdpSend,
  mainUrl: string,
  options: { maxFrames?: number; maxItemsPerFrame?: number; timeoutMs?: number } = {}
): Promise<CrossOriginFrameSummary[]> {
  const maxFrames = options.maxFrames ?? 3;
  const maxItemsPerFrame = options.maxItemsPerFrame ?? 20;
  const timeoutMs = options.timeoutMs ?? 800;

  const treeResp = await raceTimeout(
    cdp("Page.getFrameTree") as Promise<{ frameTree?: FrameTreeNode }>,
    timeoutMs
  );
  const frames = findCrossOriginFrames(treeResp?.frameTree, mainUrl).slice(0, maxFrames);
  if (frames.length === 0) return [];

  const summaries: CrossOriginFrameSummary[] = [];
  for (const frame of frames) {
    const axResp = await raceTimeout(
      cdp("Accessibility.getFullAXTree", { frameId: frame.id, depth: 6 }) as Promise<{ nodes?: AxNode[] }>,
      timeoutMs
    );
    const items = extractInteractiveAxItems(axResp?.nodes ?? [], maxItemsPerFrame);
    if (items.length > 0) {
      summaries.push({ frameId: frame.id, url: frame.url, items });
    }
  }
  return summaries;
}

/** 把跨域 frame 摘要格式化为附在快照末尾的紧凑段落。 */
export function formatCrossOriginFrames(summaries: readonly CrossOriginFrameSummary[]): string {
  if (summaries.length === 0) return "";
  const sections = summaries.map((frame) => {
    const shortUrl = frame.url.length > 80 ? `${frame.url.slice(0, 80)}…` : frame.url;
    const lines = frame.items.map((item) => `  - [${item.role}] ${JSON.stringify(item.name)}${item.value ? ` 值=${JSON.stringify(item.value)}` : ""}`);
    return `【跨域框架（只读观察）】${shortUrl}\n${lines.join("\n")}`;
  });
  return `\n${sections.join("\n")}`;
}
