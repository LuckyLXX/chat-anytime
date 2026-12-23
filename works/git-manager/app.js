/**
 * Git 管理器 —— 面板逻辑。
 *
 * 数据全部来自本地 Git Bridge（bridge.mjs，由平台在开窗前拉起）：
 *   API_BASE 同源（页面由 bridge 自己 serve 时）或 http://127.0.0.1:8791（面板页，
 *   靠平台给面板窗口放宽的 CORS）。
 *
 * 纪律：
 * - 一切用户/仓库来源的文本都用 textContent 写入（提交信息、文件名、diff 内容都算不可信输入）。
 * - 不引第三方库、不联网比对任何东西；失败一律落到页内的状态块，不白屏。
 * - 只读：这个页面只会发 GET，不会修改仓库（bridge 侧也只实现查询命令）。
 */

import { layoutGraph } from "./graph.js";

/** 面板底座 SDK（仅在 pidesktop-file:// 面板窗口内可用；直连 8791 时静默降级为 null）。 */
let hostSdk = null;
const AI_PREFS_KEY = "git-manager.ai-prefs.v1";
const THINKING_LABEL = { off: "关闭思考", minimal: "极简思考", low: "低思考", medium: "中思考", high: "高思考", xhigh: "很高思考", max: "最高思考" };
const aiState = {
  running: false,
  title: "",
  text: "",
  abort: null,
  memoryHits: null,
  memoryQuery: "",
  pushed: null,
  models: [],
  defaultModel: "",
  defaultThinkingLevel: "medium",
  selectedModel: "",
  selectedThinkingLevel: ""
};
function loadAiPrefs() {
  try {
    const raw = JSON.parse(localStorage.getItem(AI_PREFS_KEY) || "{}");
    if (typeof raw.model === "string") aiState.selectedModel = raw.model;
    if (typeof raw.thinkingLevel === "string") aiState.selectedThinkingLevel = raw.thinkingLevel;
  } catch { /* ignore */ }
}
function saveAiPrefs() {
  try {
    localStorage.setItem(AI_PREFS_KEY, JSON.stringify({ model: aiState.selectedModel, thinkingLevel: aiState.selectedThinkingLevel }));
  } catch { /* ignore */ }
}
async function loadHostSdk() {
  if (location.protocol !== "pidesktop-file:") return null;
  try {
    const mod = await import("./__pidesktop_sdk.js");
    return mod?.pidesktop ?? null;
  } catch {
    return null;
  }
}

const BRIDGE_PORT = 8791;
/**
 * 面板页（pidesktop-file://）连本地桥；由桥自己 serve 时同源直连（开发 / 降级通道）。
 * 判据必须是「确实是桥在服务」：内置浏览器预览本地文件时也会把它映射成 http（随机端口），
 * 那种情况仍然要连 8791。
 */
const API_BASE =
  location.protocol === "http:" && location.port === String(BRIDGE_PORT) ? "" : `http://127.0.0.1:${BRIDGE_PORT}`;
const PAGE_SIZE = 60;
const PREFS_KEY = "git-manager.prefs.v1";
const LANE_W = 16;
const LANE_X0 = 10;
const ROW_H = 44;

/** 真机排查用：任何未捕获的错误都留在这里（browser_eval 读 window.__git_manager_errors）。 */
const errors = [];
window.__git_manager_errors = errors;
window.addEventListener("error", (event) => errors.push(String(event.message)));
window.addEventListener("unhandledrejection", (event) => errors.push(String(event.reason)));

const dom = {
  repoButton: document.getElementById("repoButton"),
  repoName: document.getElementById("repoName"),
  repoBranch: document.getElementById("repoBranch"),
  repoPicker: document.querySelector(".repo-picker"),
  repoMenu: document.getElementById("repoMenu"),
  repoMenuList: document.getElementById("repoMenuList"),
  repoPathInput: document.getElementById("repoPathInput"),
  repoPathAdd: document.getElementById("repoPathAdd"),
  repoState: document.getElementById("repoState"),
  repoStateText: document.getElementById("repoStateText"),
  repoStateUp: document.getElementById("repoStateUp"),
  searchInput: document.getElementById("searchInput"),
  themeBtn: document.getElementById("themeBtn"),
  refreshBtn: document.getElementById("refreshBtn"),
  bridgeStatus: document.getElementById("bridgeStatus"),
  branchList: document.getElementById("branchList"),
  branchCount: document.getElementById("branchCount"),
  tagList: document.getElementById("tagList"),
  tagCount: document.getElementById("tagCount"),
  repoMeta: document.getElementById("repoMeta"),
  listHead: document.getElementById("listHead"),
  listSub: document.getElementById("listSub"),
  filterBox: document.getElementById("filterBox"),
  filterPill: document.getElementById("filterPill"),
  filterPillText: document.getElementById("filterPillText"),
  filterMenu: document.getElementById("filterMenu"),
  listScroll: document.getElementById("listScroll"),
  listRows: document.getElementById("listRows"),
  listSentinel: document.getElementById("listSentinel"),
  detailPane: document.getElementById("detailPane"),
  toast: document.getElementById("toast")
};

// —— 小工具 ——

function el(tag, className, children) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (children !== undefined) {
    for (const child of Array.isArray(children) ? children : [children]) {
      if (child === undefined || child === null || child === false) continue;
      node.append(typeof child === "string" || typeof child === "number" ? document.createTextNode(String(child)) : child);
    }
  }
  return node;
}

function icon(path, extraClass) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "1.7");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  if (extraClass) svg.setAttribute("class", extraClass);
  const node = document.createElementNS("http://www.w3.org/2000/svg", "path");
  node.setAttribute("d", path);
  svg.append(node);
  return svg;
}

/** 概览与提交头共用的小标签（一行装下元信息）。 */
function chipNode(label, options = {}) {
  const node = el("span", `chip${options.accent ? " is-accent" : ""}`);
  if (options.icon) node.append(icon(options.icon, "ico"));
  node.append(el("span", undefined, label));
  return node;
}

function chipButton(label, onClick, options = {}) {
  const node = el("button", `chip${options.accent ? " is-accent" : ""}`);
  node.type = "button";
  if (options.title) node.title = options.title;
  if (options.icon) node.append(icon(options.icon, "ico"));
  node.append(el("span", undefined, label));
  node.addEventListener("click", onClick);
  return node;
}

const ICONS = {
  branch: "M6 3v12M6 9h6a3 3 0 0 0 3-3V4M6 4v0",
  tag: "M20.6 12.3 12.3 20.6a2 2 0 0 1-2.8 0l-6.1-6.1a2 2 0 0 1-.6-1.4V4.5A1.5 1.5 0 0 1 4.3 3h8.6a2 2 0 0 1 1.4.6l6.3 6.3a2 2 0 0 1 0 2.4zM7.5 7.5h.01",
  clock: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 7.5V12l3 2",
  file: "M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8zM14 3v5h5",
  plug: "M9 3v6M15 3v6M7 9h10v3a5 5 0 0 1-5 5v4",
  up: "M12 19V5M5 12l7-7 7 7",
  check: "m20 6-11 11L5 12",
  close: "M6 6l12 12M18 6 6 18"
};

function clear(node) {
  while (node.firstChild) node.removeChild(node.firstChild);
}

function relTime(epochSeconds) {
  if (!epochSeconds) return "";
  const diff = Date.now() / 1000 - epochSeconds;
  if (diff < 60) return "刚刚";
  if (diff < 3600) return `${Math.floor(diff / 60)} 分钟前`;
  if (diff < 86400) return `${Math.floor(diff / 3600)} 小时前`;
  if (diff < 86400 * 30) return `${Math.floor(diff / 86400)} 天前`;
  if (diff < 86400 * 365) return `${Math.floor(diff / (86400 * 30))} 个月前`;
  return `${(diff / (86400 * 365)).toFixed(1)} 年前`;
}

const STATUS_LABEL = { A: "增", M: "改", D: "删", R: "名", C: "拷", T: "型", U: "冲" };
const WORKTREE_STATUS = { M: "改", A: "增", D: "删", R: "名", "?": "新", "!": "忽", T: "型", U: "冲" };

/** 文本里高亮查询串（返回 DocumentFragment；不做 HTML 拼接，避免注入）。 */
function highlighted(text, query) {
  const fragment = document.createDocumentFragment();
  if (!query) {
    fragment.append(document.createTextNode(text));
    return fragment;
  }
  const lower = text.toLowerCase();
  const needle = query.toLowerCase();
  let index = 0;
  while (index < text.length) {
    const found = lower.indexOf(needle, index);
    if (found < 0) {
      fragment.append(document.createTextNode(text.slice(index)));
      break;
    }
    if (found > index) fragment.append(document.createTextNode(text.slice(index, found)));
    const mark = el("span", "highlight", text.slice(found, found + needle.length));
    fragment.append(mark);
    index = found + needle.length;
  }
  return fragment;
}

function copyText(text) {
  if (navigator.clipboard?.writeText) {
    navigator.clipboard.writeText(text).then(() => toast("已复制")).catch(() => toast("复制失败，请手动选择文本"));
    return;
  }
  toast(text);
}

let toastTimer;
function toast(message, isError = false) {
  dom.toast.textContent = message;
  dom.toast.hidden = false;
  dom.toast.classList.toggle("is-error", isError);
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { dom.toast.hidden = true; }, isError ? 6000 : 2200);
}

// —— API ——

async function api(path, params) {
  // 以当前地址为 base：API_BASE 为空（页面由桥同源 serve）时是相对路径，非空时是绝对地址。
  const url = new URL(`${API_BASE}${path}`, location.href);
  for (const [key, value] of Object.entries(params ?? {})) {
    if (value === undefined || value === null || value === "") continue;
    url.searchParams.set(key, String(value));
  }
  const response = await fetch(url.toString(), { cache: "no-store", headers: { accept: "application/json" } });
  if (!response.ok) throw new Error(`桥返回 HTTP ${response.status}`);
  const payload = await response.json();
  if (!payload || payload.ok !== true) throw new Error(payload?.error ?? "请求失败");
  return payload;
}

/** 连通性 + 端点可用性（也给「桥没起来」的引导页用）。 */
async function probeBridge() {
  try {
    const response = await fetch(`${API_BASE}/api/health`, { cache: "no-store" });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    await response.json();
    setBridge("ok", "已连接");
    return true;
  } catch (error) {
    setBridge("bad", API_BASE ? "未连接" : "异常");
    return false;
  }
}

function setBridge(state, text) {
  dom.bridgeStatus.className = `bridge ${state === "ok" ? "is-ok" : state === "bad" ? "is-bad" : ""}`;
  dom.bridgeStatus.querySelector(".bridge-text").textContent = text;
}

// —— 偏好（面板 origin 固定，localStorage 跨启动稳定） ——

const prefs = loadPrefs();

function loadPrefs() {
  // 默认深色：这个作品的基调是深色玻璃拟态（顶栏的主题按钮可在 深色 / 浅色 / 跟随系统 间循环）。
  const fallback = { repos: [], repo: undefined, view: "log", allBranches: true, ref: undefined, theme: "dark" };
  try {
    const raw = JSON.parse(localStorage.getItem(PREFS_KEY) ?? "null");
    if (!raw || typeof raw !== "object") return fallback;
    return { ...fallback, ...raw, repos: Array.isArray(raw.repos) ? raw.repos.filter((item) => item && typeof item.path === "string") : [] };
  } catch {
    return fallback;
  }
}

function savePrefs() {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
  } catch (error) {
    errors.push(`保存偏好失败：${error}`);
  }
}

function rememberRepo(repo) {
  const entry = { path: repo.path, name: repo.name, root: repo.root };
  prefs.repos = [entry, ...prefs.repos.filter((item) => item.path.toLowerCase() !== repo.path.toLowerCase())].slice(0, 12);
  prefs.repo = repo.path;
  savePrefs();
}

function applyTheme() {
  if (prefs.theme === "system") delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = prefs.theme;
}

// —— 状态 ——

const state = {
  repo: undefined,
  refs: { branches: [], tags: [] },
  view: prefs.view === "status" ? "status" : "log",
  commits: [],
  hasMore: false,
  loading: false,
  paging: false,
  allBranches: prefs.allBranches !== false,
  ref: prefs.ref,
  query: "",
  selectedSha: undefined,
  detail: undefined,
  detailLoading: false,
  openFile: undefined,
  patch: undefined,
  patchLoading: false,
  status: undefined,
  statusLoading: false
};

// —— 渲染：顶栏 / 侧栏 ——

function renderRepoButton() {
  dom.repoName.textContent = state.repo ? state.repo.name : "未选择仓库";
  dom.repoBranch.textContent = state.repo?.branch && !state.repo.detached ? state.repo.branch : state.repo?.detached ? "分离 HEAD" : "";
  dom.repoButton.title = state.repo ? state.repo.root : "选择要查看的仓库";
}

/** 顶栏的仓库状态胶囊：工作区改动数 + 领先/落后，点一下进工作区。 */
function renderRepoState() {
  if (!state.repo) {
    dom.repoState.hidden = true;
    return;
  }
  const status = state.status;
  const total = status ? status.stats.staged + status.stats.unstaged + status.stats.untracked : undefined;
  dom.repoState.hidden = false;
  dom.repoState.classList.toggle("is-dirty", Boolean(total));
  dom.repoState.classList.toggle("is-clean", total === 0);
  dom.repoStateText.textContent = total === undefined ? "读取状态" : total === 0 ? "工作区干净" : `${total} 处改动`;
  dom.repoStateUp.hidden = !status?.hasUpstream;
  dom.repoStateUp.textContent = status?.hasUpstream ? `↑${status.ahead} ↓${status.behind}` : "";
  dom.repoState.title = total === undefined
    ? "正在读取工作区状态"
    : total === 0
      ? "工作区没有未提交改动，点击查看工作区"
      : `${total} 处未提交改动，点击查看工作区`;
}

function renderRepoMenu() {
  clear(dom.repoMenuList);
  if (prefs.repos.length === 0) {
    dom.repoMenuList.append(el("div", "repo-menu-head", "还没有打开过仓库，在下面填一个路径"));
  }
  for (const entry of prefs.repos) {
    const button = el("button", `repo-menu-item${entry.path === state.repo?.path ? " is-active" : ""}`);
    button.type = "button";
    button.append(el("strong", undefined, entry.name || entry.path));
    button.append(el("small", undefined, entry.root || entry.path));
    button.addEventListener("click", () => {
      closeRepoMenu();
      void openRepo(entry.path);
    });
    dom.repoMenuList.append(button);
  }
}

function closeRepoMenu() {
  dom.repoMenu.hidden = true;
  dom.repoPicker.classList.remove("is-open");
  dom.repoButton.setAttribute("aria-expanded", "false");
}

/** 侧栏点分支 / 标签：把提交范围收窄到这个引用，并确保回到提交视图。 */
function applyRefFilter(name) {
  state.ref = name;
  prefs.ref = name;
  state.allBranches = false;
  prefs.allBranches = false;
  savePrefs();
  closeFilterMenu();
  if (state.view !== "log") setView("log", { load: false });
  renderFilterPill();
  renderSidebar();
  void reloadCommits();
}

function renderSidebar() {
  clear(dom.branchList);
  // 排序：当前分支 → 本地分支 → 远程分支，同组按名字（面板一打开就知道自己在哪）。
  const branches = [...(state.refs.branches ?? [])].sort((left, right) => {
    if (Boolean(left.current) !== Boolean(right.current)) return left.current ? -1 : 1;
    if (left.kind !== right.kind) return left.kind === "local" ? -1 : 1;
    return left.name.localeCompare(right.name);
  });
  dom.branchCount.textContent = String(branches.length);
  for (const branch of branches) {
    const selected = state.ref === branch.name;
    const item = el("button", `ref-item${branch.current ? " is-current" : ""}${selected ? " is-selected" : ""}`);
    item.type = "button";
    item.title = `${branch.name} · ${branch.sha.slice(0, 10)}`;
    item.append(icon(ICONS.branch, "ico"));
    item.append(el("span", "ref-name", branch.name));
    if (branch.kind === "remote") item.append(el("span", "badge", "远程"));
    item.addEventListener("click", () => applyRefFilter(branch.name));
    dom.branchList.append(item);
  }

  clear(dom.tagList);
  const tags = state.refs.tags ?? [];
  dom.tagCount.textContent = String(tags.length);
  for (const tag of tags) {
    const selected = state.ref === tag.name;
    const item = el("button", `ref-item${selected ? " is-selected" : ""}`);
    item.type = "button";
    item.title = `${tag.name} · ${tag.sha.slice(0, 10)}`;
    item.append(icon(ICONS.tag, "ico"));
    item.append(el("span", "ref-name", tag.name));
    item.addEventListener("click", () => applyRefFilter(tag.name));
    dom.tagList.append(item);
  }

  clear(dom.repoMeta);
  const facts = state.repo
    ? [
        ["路径", state.repo.root],
        ["HEAD", state.repo.head ? state.repo.head.slice(0, 10) : "空仓库"],
        ["远端", state.repo.remote ?? "—"]
      ]
    : [];
  for (const [key, value] of facts) {
    dom.repoMeta.append(el("dt", undefined, key));
    dom.repoMeta.append(el("dd", undefined, value));
  }
}

// —— 渲染：提交列表 ——

function laneColor(index) {
  return `var(--lane-${index % 8})`;
}

function graphSvg(row) {
  const width = Math.max(row.laneCount * LANE_W, LANE_W);
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("class", "graph");
  svg.setAttribute("width", String(width));
  svg.setAttribute("height", String(ROW_H));
  svg.setAttribute("viewBox", `0 0 ${width} ${ROW_H}`);
  const x = (lane) => LANE_X0 + lane * LANE_W;
  const mid = ROW_H / 2;
  for (const edge of row.edges) {
    const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
    path.setAttribute("fill", "none");
    path.setAttribute("stroke-width", "1.8");
    path.setAttribute("stroke-linecap", "round");
    if (edge.kind === "merge") {
      path.setAttribute("stroke", laneColor(edge.from));
      path.setAttribute("d", `M ${x(edge.from)} 0 C ${x(edge.from)} ${mid * 0.55}, ${x(edge.to)} ${mid * 0.45}, ${x(edge.to)} ${mid}`);
    } else if (edge.kind === "branch") {
      path.setAttribute("stroke", laneColor(edge.to));
      path.setAttribute("d", `M ${x(edge.from)} ${mid} C ${x(edge.from)} ${mid * 1.45}, ${x(edge.to)} ${mid * 1.55}, ${x(edge.to)} ${ROW_H}`);
    } else {
      path.setAttribute("stroke", laneColor(edge.from));
      path.setAttribute("d", `M ${x(edge.from)} 0 L ${x(edge.to)} ${ROW_H}`);
    }
    svg.append(path);
  }
  const dot = document.createElementNS("http://www.w3.org/2000/svg", "circle");
  dot.setAttribute("cx", String(x(row.lane)));
  dot.setAttribute("cy", String(mid));
  dot.setAttribute("r", "4");
  dot.setAttribute("fill", laneColor(row.color));
  dot.setAttribute("stroke", "var(--bg)");
  dot.setAttribute("stroke-width", "1.5");
  svg.append(dot);
  return svg;
}

function refBadges(refs) {
  const box = el("span", "refs");
  for (const ref of refs.slice(0, 4)) {
    const kind = ref.kind === "head" ? "is-head" : ref.kind === "tag" ? "is-tag" : "";
    box.append(el("span", `ref-badge ${kind}`, ref.name));
  }
  if (refs.length > 4) box.append(el("span", "ref-badge", `+${refs.length - 4}`));
  return box;
}

function commitRowNode(commit, row) {
  const button = el("button", `commit-row${state.selectedSha === commit.sha ? " is-active" : ""}`);
  button.type = "button";
  button.dataset.sha = commit.sha;
  button.style.setProperty("--graph-w", `${Math.max(row.laneCount * LANE_W, LANE_W) + 6}px`);
  button.append(graphSvg(row));

  const main = el("div", "commit-main");
  const subject = el("div", "commit-subject");
  subject.append(el("span", "text", highlighted(commit.subject || "(无提交信息)", state.query)));
  if (commit.refs.length) subject.append(refBadges(commit.refs));
  main.append(subject);
  const meta = el("div", "commit-meta");
  meta.append(el("span", "sha", commit.shortSha));
  meta.append(el("span", "author", commit.author));
  main.append(meta);
  button.append(main);
  button.append(el("span", "when", relTime(commit.epoch)));
  button.addEventListener("click", () => void selectCommit(commit.sha));
  return button;
}

function filteredCommits() {
  if (!state.query) return state.commits.map((commit, index) => ({ commit, index }));
  const needle = state.query.toLowerCase();
  return state.commits
    .map((commit, index) => ({ commit, index }))
    .filter(({ commit }) =>
      commit.subject.toLowerCase().includes(needle) ||
      commit.author.toLowerCase().includes(needle) ||
      commit.sha.toLowerCase().includes(needle) ||
      commit.shortSha.toLowerCase().includes(needle)
    );
}

function renderList() {
  clear(dom.listRows);
  const statusView = state.view === "status";
  dom.listHead.classList.toggle("is-status", statusView);
  renderFilterPill();
  if (statusView) {
    renderStatusList();
    return;
  }
  const items = filteredCommits();
  const rows = layoutGraph(items.map(({ commit }) => commit));
  dom.listSub.textContent = state.commits.length
    ? state.query
      ? `在已加载的 ${state.commits.length} 条里匹配${state.hasMore ? "（更早的提交还没加载）" : ""}`
      : `已加载 ${state.commits.length} 条${state.hasMore ? " · 滚动继续加载" : ""}`
    : "";

  if (state.loading && state.commits.length === 0) {
    for (let index = 0; index < 8; index += 1) {
      const skeleton = el("div", "skeleton-row");
      skeleton.append(el("div", "skeleton w40"));
      skeleton.append(el("div", "skeleton w70"));
      skeleton.append(el("div", "skeleton w20"));
      dom.listRows.append(skeleton);
    }
    return;
  }
  if (!state.repo) return;
  if (items.length === 0) {
    const box = el("div", "placeholder");
    const badge = el("div", "ph-icon");
    badge.append(icon(ICONS.clock));
    box.append(badge);
    box.append(el("h4", undefined, state.query ? "没有匹配的提交" : "还没有提交"));
    box.append(el("p", undefined, state.query ? "换个关键词试试，或者往下滚动加载更早的提交。" : "这个仓库还没有任何提交。"));
    dom.listRows.append(box);
    return;
  }
  for (const [position, item] of items.entries()) {
    const graphRow = rows[position];
    if (!graphRow) continue;
    dom.listRows.append(commitRowNode(item.commit, graphRow));
  }
}

// —— 提交范围（过滤 chip） ——

function closeFilterMenu() {
  dom.filterMenu.hidden = true;
  dom.filterPill.setAttribute("aria-expanded", "false");
}

function renderFilterPill() {
  const statusView = state.view === "status";
  dom.filterPill.dataset.mode = statusView ? "refresh" : "scope";
  dom.filterPill.classList.toggle("is-active", !statusView && (!state.allBranches || Boolean(state.ref)));
  if (statusView) {
    dom.filterPill.removeAttribute("aria-haspopup");
    dom.filterPill.removeAttribute("aria-expanded");
    dom.filterPillText.textContent = "刷新状态";
    dom.filterPill.title = "重新读取工作区状态";
    return;
  }
  dom.filterPill.setAttribute("aria-haspopup", "listbox");
  dom.filterPill.setAttribute("aria-expanded", String(!dom.filterMenu.hidden));
  dom.filterPillText.textContent = state.ref ? `仅 ${state.ref}` : state.allBranches ? "所有分支" : "当前分支";
  dom.filterPill.title = state.ref ? `提交范围：${state.ref}（点开可清除）` : "选择提交范围";
}

function renderFilterMenu() {
  clear(dom.filterMenu);
  const branch = state.repo?.detached ? undefined : state.repo?.branch;
  const options = [
    { key: "all", label: "所有分支", icon: ICONS.branch, active: state.allBranches && !state.ref },
    ...(branch ? [{ key: "current", label: `仅当前分支 · ${branch}`, icon: ICONS.branch, active: !state.allBranches && !state.ref }] : []),
    ...(state.ref ? [{ key: "clear", label: `清除筛选 · ${state.ref}`, icon: ICONS.close }] : [])
  ];
  dom.filterMenu.append(el("div", "filter-menu-head", "提交范围"));
  for (const option of options) {
    const item = el("button", `filter-item${option.active ? " is-active" : ""}`);
    item.type = "button";
    item.setAttribute("role", "option");
    item.setAttribute("aria-selected", String(Boolean(option.active)));
    item.append(icon(option.icon, "ico"));
    item.append(el("span", "label", option.label));
    item.append(icon(ICONS.check, "check"));
    item.addEventListener("click", () => {
      closeFilterMenu();
      state.ref = undefined;
      state.allBranches = option.key !== "current";
      prefs.ref = undefined;
      prefs.allBranches = state.allBranches;
      savePrefs();
      renderFilterPill();
      renderSidebar();
      if (state.view !== "log") setView("log", { load: false });
      void reloadCommits();
    });
    dom.filterMenu.append(item);
  }
}

// —— 渲染：提交详情 ——

function detailPlaceholder(title, body, actions) {
  const box = el("div", "placeholder");
  const badge = el("div", "ph-icon");
  badge.append(icon(ICONS.plug));
  box.append(badge);
  box.append(el("h4", undefined, title));
  if (body) box.append(el("p", undefined, body));
  if (actions?.length) {
    const row = el("div", "actions");
    for (const action of actions) {
      const button = el("button", action.primary ? "primary" : undefined, action.label);
      button.type = "button";
      button.addEventListener("click", action.run);
      row.append(button);
    }
    box.append(row);
  }
  return box;
}

/** 提交正文过长时默认折叠（详情头部不该把变更文件挤到屏幕外）。 */
const BODY_COLLAPSE_CHARS = 320;

/** 当前分支的上游（refs 里带 upstream 字段，这里只取当前分支）。 */
function currentUpstream() {
  return (state.refs.branches ?? []).find((branch) => branch.current)?.upstream;
}

/** 日志视图的空态：不再是一句占位，而是仓库概览（分支 / HEAD / 改动 / 上游 / 最近提交）。 */
function renderOverview() {
  clear(dom.detailPane);
  const repo = state.repo;
  if (!repo) {
    dom.detailPane.append(detailPlaceholder("选一个仓库", "上面的仓库选择器里可以粘贴任意本地仓库路径。"));
    return;
  }
  const status = state.status;
  const box = el("div", "overview");

  const head = el("div");
  head.append(el("div", "eyebrow", "仓库概览"));
  head.append(el("h2", undefined, repo.name || "仓库"));
  head.append(el("div", "overview-path", repo.root ?? repo.path));
  box.append(head);

  const chips = el("div", "chips");
  const branchLabel = repo.empty ? "空仓库" : repo.detached ? "分离 HEAD" : repo.branch || "—";
  chips.append(chipNode(branchLabel, { icon: ICONS.branch, accent: true }));
  if (repo.head) chips.append(chipNode(`HEAD ${repo.head.slice(0, 7)}`));
  const upstream = currentUpstream();
  if (upstream) chips.append(chipNode(upstream, { icon: ICONS.up }));
  box.append(chips);

  const grid = el("div", "stat-grid");
  const stats = status?.stats;
  const entries = [
    ["已暂存", stats?.staged],
    ["未暂存", stats?.unstaged],
    ["未跟踪", stats?.untracked]
  ];
  for (const [label, count] of entries) {
    const hot = label === "未跟踪" && count > 0;
    const node = el("button", `stat-card${hot ? " is-hot" : ""}${count === 0 ? " is-zero" : ""}`);
    node.type = "button";
    node.title = "查看工作区";
    node.append(el("span", "n", count === undefined ? "—" : String(count)));
    node.append(el("span", "k", label));
    node.addEventListener("click", () => setView("status"));
    grid.append(node);
  }
  box.append(grid);

  const upRow = el("div", "upstream-row");
  if (!status) {
    upRow.append(el("span", undefined, "正在读取工作区状态…"));
  } else if (status.hasUpstream) {
    if (status.ahead === 0 && status.behind === 0) {
      upRow.append(el("span", undefined, "与上游同步"));
      upRow.append(el("span", "spacer"));
      upRow.append(el("span", "mini", currentUpstream() ?? ""));
    } else {
      const ahead = status.ahead > 0;
      upRow.append(el("span", `arrow${ahead ? "" : " down"}`, ahead ? `↑${status.ahead}` : `↓${status.behind}`));
      upRow.append(el("span", undefined, ahead ? "领先上游" : "落后上游"));
      upRow.append(el("span", "spacer"));
      upRow.append(el("span", "mini", ahead ? `落后 ${status.behind}` : `领先 ${status.ahead}`));
    }
  } else {
    upRow.append(el("span", undefined, "当前分支没有上游"));
    upRow.append(el("span", "spacer"));
    upRow.append(el("span", "mini", "只读视图"));
  }
  box.append(upRow);

  const hint = el("div", "overview-hint");
  if (repo.empty) {
    hint.append(el("b", undefined, "这个仓库还没有提交"));
    hint.append("：做出第一个提交后，历史会出现在左侧。");
  } else {
    hint.append("左侧点任意一条提交，这里会显示");
    hint.append(el("b", undefined, "作者、时间、变更文件"));
    hint.append("与逐文件补丁。也可以切到「工作区」查看未提交的改动。");
  }
  box.append(hint);

  const recent = state.commits[0];
  if (recent) {
    const button = el("button", "recent-row");
    button.type = "button";
    button.title = "打开最近一条提交";
    button.append(el("i", "dot"));
    button.append(el("span", "recent-time", relTime(recent.epoch)));
    button.append(el("span", "recent-text", recent.subject || "(无提交信息)"));
    button.addEventListener("click", () => void selectCommit(recent.sha));
    box.append(button);
  }

  dom.detailPane.append(box);
}

function renderDetail() {
  clear(dom.detailPane);
  if (state.view === "status") {
    renderStatusDetail();
    return;
  }
  if (!state.repo) {
    dom.detailPane.append(detailPlaceholder("选一个仓库", "上面的仓库选择器里可以粘贴任意本地仓库路径。"));
    return;
  }
  if (!state.selectedSha) {
    renderOverview();
    return;
  }
  if (state.detailLoading) {
    const skeleton = el("div", "detail-head");
    skeleton.append(el("div", "skeleton w70"));
    skeleton.append(el("div", "skeleton w40"));
    dom.detailPane.append(skeleton);
    return;
  }
  const detail = state.detail;
  if (!detail) {
    dom.detailPane.append(detailPlaceholder("读不到这个提交", "可能是仓库被改动过，刷新试试。"));
    return;
  }

  const head = el("div", "detail-head");
  head.append(el("h2", undefined, detail.commit.subject || "(无提交信息)"));
  const meta = el("div", "detail-meta");
  meta.append(chipButton(detail.commit.shortSha, () => copyText(detail.commit.sha), { title: "复制完整 SHA" }));
  const author = chipNode(detail.commit.author);
  author.title = `${detail.commit.author} <${detail.commit.email}>`;
  meta.append(author);
  const date = new Date(detail.commit.date || detail.commit.epoch * 1000);
  if (!Number.isNaN(date.getTime())) {
    meta.append(chipNode(date.toLocaleString(undefined, { year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" })));
  }
  if (detail.commit.parents.length === 0) {
    meta.append(chipNode("根提交"));
  } else {
    for (const parent of detail.commit.parents) {
      meta.append(chipButton(`父 ${parent.slice(0, 7)}`, () => void selectCommit(parent), { title: parent }));
    }
  }
  for (const ref of detail.commit.refs.slice(0, 4)) {
    meta.append(chipNode(ref.name, { accent: true }));
  }
  if (detail.commit.refs.length > 4) meta.append(chipNode(`+${detail.commit.refs.length - 4}`));
  head.append(meta);

  if (detail.commit.body) {
    const body = el("pre", "detail-body", detail.commit.body);
    if (detail.commit.body.length > BODY_COLLAPSE_CHARS) {
      body.classList.add("is-collapsed");
      const toggle = el("button", "body-toggle", "展开完整提交信息");
      toggle.type = "button";
      toggle.addEventListener("click", () => {
        const collapsed = body.classList.toggle("is-collapsed");
        toggle.textContent = collapsed ? "展开完整提交信息" : "收起提交信息";
      });
      head.append(body, toggle);
    } else {
      head.append(body);
    }
  }
  if (hostSdk) {
    head.append(buildCommitAiBar(detail));
  }
  dom.detailPane.append(head);
  appendHostPanels();

  const sectionHead = el("div", "section-head");
  sectionHead.append(el("h3", undefined, `${detail.stats.files} 个文件变更`));
  sectionHead.append(el("span", "spacer"));
  const stats = el("span", "stat-pill");
  stats.append(el("span", "plus", `+${detail.stats.add}`));
  stats.append(el("span", "minus", `-${detail.stats.del}`));
  sectionHead.append(stats);
  dom.detailPane.append(sectionHead);

  const list = el("div", "file-list");
  for (const file of detail.files) {
    list.append(fileRowNode(file, detail.commit.sha));
  }
  dom.detailPane.append(list);
}

function fileRowNode(file, sha) {
  const open = state.openFile === file.path;
  const row = el("button", `file-row${open ? " is-open" : ""}`);
  row.type = "button";
  row.append(el("span", "file-status", STATUS_LABEL[file.status] ?? file.status));
  row.querySelector(".file-status").dataset.status = file.status;
  const path = el("span", "file-path", file.path);
  path.title = file.oldPath ? `${file.oldPath} → ${file.path}` : file.path;
  row.append(path);
  const nums = el("span", "file-nums");
  if (file.binary) nums.append(el("span", "binary", "二进制"));
  else {
    if (file.add) nums.append(el("span", "plus", `+${file.add}`));
    if (file.del) nums.append(el("span", "minus", `-${file.del}`));
    if (!file.add && !file.del) nums.append(el("span", "binary", "无行变更"));
  }
  row.append(nums);
  row.addEventListener("click", () => void toggleFile(file, sha));
  const wrapper = el("div");
  wrapper.append(row);
  if (open) wrapper.append(diffNode());
  return wrapper;
}

function diffNode() {
  const box = el("div", "diff-box");
  const toolbar = el("div", "diff-toolbar");
  toolbar.append(el("span", undefined, state.patch?.truncated ? "补丁过大，已截断" : "补丁"));
  toolbar.append(el("span", "spacer"));
  if (state.patch) {
    const copy = el("button", undefined, "复制补丁");
    copy.type = "button";
    copy.addEventListener("click", () => copyText(state.patch.patch));
    toolbar.append(copy);
  }
  box.append(toolbar);
  if (state.patchLoading) {
    const skeleton = el("div", "detail-head");
    skeleton.append(el("div", "skeleton w70"));
    skeleton.append(el("div", "skeleton w40"));
    box.append(skeleton);
    return box;
  }
  if (!state.patch) {
    box.append(el("div", "placeholder", el("p", undefined, "没有补丁内容（可能是二进制文件或纯改名）。")));
    return box;
  }
  const table = el("table", "diff-table");
  const tbody = el("tbody");
  const allLines = parsePatch(state.patch.patch);
  // 超大补丁（几万行）不一次性铺进 DOM：截断渲染并如实告知（避免面板卡死）。
  const MAX_RENDER_LINES = 3000;
  const truncated = allLines.length > MAX_RENDER_LINES;
  const lines = truncated ? allLines.slice(0, MAX_RENDER_LINES) : allLines;
  for (const line of lines) {
    const tr = el("tr", `diff-line-${line.kind}`);
    const oldCell = el("td", "num");
    const newCell = el("td", "num");
    if (line.oldNo !== undefined) oldCell.textContent = String(line.oldNo);
    if (line.newNo !== undefined) newCell.textContent = String(line.newNo);
    const codeCell = el("td", "code");
    if (line.kind === "add") codeCell.append(el("span", "diff-mark", "+"));
    else if (line.kind === "del") codeCell.append(el("span", "diff-mark", "-"));
    else if (line.kind === "ctx") codeCell.append(el("span", "diff-mark", " "));
    if (line.kind === "add" || line.kind === "del" || line.kind === "ctx") {
      for (const token of tokenize(line.text)) {
        codeCell.append(token.type === "plain" ? document.createTextNode(token.text) : el("span", `tok-${token.type}`, token.text));
      }
    } else {
      codeCell.textContent = line.text;
    }
    tr.append(oldCell, newCell, codeCell);
    tbody.append(tr);
  }
  table.append(tbody);
  box.append(table);
  if (truncated) box.append(el("div", "placeholder", el("p", undefined, `补丁太长，只渲染了前 ${MAX_RENDER_LINES} 行（共 ${allLines.length} 行）。完整内容可以点上面的「复制补丁」。`)));
  return box;
}

/** 极简补丁解析：只区分 hunk 头、文件元信息、增/删/上下文行，并给出两侧行号。 */
function parsePatch(text) {
  const rows = [];
  let oldNo = 0;
  let newNo = 0;
  for (const line of text.split("\n")) {
    if (line.startsWith("@@")) {
      const match = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/u.exec(line);
      if (match) {
        oldNo = Number(match[1]);
        newNo = Number(match[2]);
      }
      rows.push({ kind: "hunk", text: line });
      continue;
    }
    if (/^(diff --git|index |--- |\+\+\+ |new file|deleted file|similarity |rename |Binary files|old mode|new mode|mode change)/u.test(line)) {
      rows.push({ kind: "meta", text: line });
      continue;
    }
    if (line.startsWith("\\")) {
      rows.push({ kind: "meta", text: line });
      continue;
    }
    if (line.startsWith("+")) {
      rows.push({ kind: "add", text: line.slice(1), newNo });
      newNo += 1;
      continue;
    }
    if (line.startsWith("-")) {
      rows.push({ kind: "del", text: line.slice(1), oldNo });
      oldNo += 1;
      continue;
    }
    rows.push({ kind: "ctx", text: line.replace(/^ /u, ""), oldNo, newNo });
    oldNo += 1;
    newNo += 1;
  }
  while (rows.length && rows[rows.length - 1].text === "") rows.pop();
  return rows;
}

const KEYWORDS = new Set([
  "const", "let", "var", "function", "return", "if", "else", "for", "while", "class", "new", "import", "export", "from",
  "await", "async", "try", "catch", "finally", "throw", "typeof", "instanceof", "null", "undefined", "true", "false",
  "this", "super", "extends", "interface", "type", "enum", "public", "private", "protected", "readonly", "static",
  "void", "as", "in", "of", "default", "break", "continue", "switch", "case", "do", "yield", "def", "self", "None",
  "True", "False", "elif", "lambda", "pass", "raise", "with", "end", "then", "fi", "done", "esac", "select", "fmt"
]);

/** 轻量着色：注释 / 字符串 / 数字 / 关键字。误判只影响颜色，不影响内容。 */
function tokenize(line) {
  const out = [];
  let index = 0;
  while (index < line.length) {
    const char = line[index];
    // 注释只认「行首或空白后」的 `//` / `#`：宽泛匹配会把 `_//_`、`http://x`、`a#b` 这类
    // 正文片段也染成注释色（实测在 markdown 与 URL 上很难看）。
    const atLineStart = index === 0 || /\s/u.test(line[index - 1] ?? "");
    if (atLineStart && ((char === "/" && line[index + 1] === "/") || char === "#")) {
      out.push({ type: "comment", text: line.slice(index) });
      break;
    }
    if (char === '"' || char === "'" || char === "`") {
      let cursor = index + 1;
      while (cursor < line.length && line[cursor] !== char) {
        if (line[cursor] === "\\") cursor += 1;
        cursor += 1;
      }
      const end = Math.min(cursor + 1, line.length);
      out.push({ type: "string", text: line.slice(index, end) });
      index = end;
      continue;
    }
    if (/[0-9]/u.test(char) && !/[\w$]/u.test(line[index - 1] ?? "")) {
      let cursor = index;
      while (cursor < line.length && /[0-9a-fA-FxX._]/u.test(line[cursor])) cursor += 1;
      out.push({ type: "number", text: line.slice(index, cursor) });
      index = cursor;
      continue;
    }
    if (/[A-Za-z_$]/u.test(char)) {
      let cursor = index;
      while (cursor < line.length && /[\w$]/u.test(line[cursor])) cursor += 1;
      const word = line.slice(index, cursor);
      out.push({ type: KEYWORDS.has(word) ? "keyword" : "plain", text: word });
      index = cursor;
      continue;
    }
    let cursor = index;
    while (cursor < line.length && !/[\w$"'`#]/u.test(line[cursor]) && !(line[cursor] === "/" && line[cursor + 1] === "/")) cursor += 1;
    if (cursor === index) cursor = index + 1;
    out.push({ type: "plain", text: line.slice(index, cursor) });
    index = cursor;
  }
  return out;
}

// —— 渲染：工作区状态 ——

function renderStatusList() {
  dom.listSub.textContent = state.status
    ? state.status.hasUpstream
      ? `领先 ${state.status.ahead} · 落后 ${state.status.behind}`
      : "无上游分支"
    : "";
  if (!state.repo) return;
  if (state.statusLoading) {
    for (let index = 0; index < 6; index += 1) {
      const skeleton = el("div", "skeleton-row");
      skeleton.append(el("div", "skeleton w20"));
      skeleton.append(el("div", "skeleton w70"));
      skeleton.append(el("div", "skeleton w20"));
      dom.listRows.append(skeleton);
    }
    return;
  }
  const status = state.status;
  if (!status) {
    dom.listRows.append(detailPlaceholder("读不到工作区状态", "刷新试试。"));
    return;
  }
  const groups = [
    ["已暂存", status.staged, "index"],
    ["未暂存", status.unstaged, "worktree"],
    ["未跟踪", status.untracked, "untracked"]
  ];
  const total = status.stats.staged + status.stats.unstaged + status.stats.untracked;
  if (total === 0) {
    dom.listRows.append(detailPlaceholder("工作区是干净的", `${status.detached ? "分离 HEAD" : status.branch || "当前分支"} 上没有未提交的改动。`));
    return;
  }
  for (const [title, rows, mode] of groups) {
    if (!rows.length) continue;
    const group = el("div", "status-group");
    const head = el("div", "status-group-head");
    head.append(el("span", undefined, title));
    head.append(el("span", "count", String(rows.length)));
    group.append(head);
    for (const row of rows) {
      const node = el("div", "status-row");
      node.append(el("span", "code", WORKTREE_STATUS[row.status ?? "?"] ?? row.status ?? "?"));
      const path = el("span", "path", row.path);
      path.title = row.oldPath ? `${row.oldPath} → ${row.path}` : row.path;
      node.append(path);
      if (row.oldPath) node.append(el("span", "old", `← ${row.oldPath}`));
      else node.append(el("span"));
      // 未跟踪项里 git 会把整个目录聚合成一条（`works/`）：目录本身没有内容可预览，
      // 点了只会报错，所以那一类不绑事件，只给光标与提示上的区别。
      const isDirectory = row.path.endsWith("/");
      const clickable = Boolean(mode) && !isDirectory;
      if (clickable) {
        node.style.cursor = "pointer";
        node.title = mode === "untracked" ? "点击查看文件内容" : "点击查看未提交的改动";
        node.addEventListener("click", () => void toggleWorktreeFile(row, mode));
      } else if (isDirectory) {
        node.title = "未跟踪目录（git 按目录聚合，展开请在文件管理器里看）";
        node.classList.add("is-dir");
      }
      group.append(node);
    }
    dom.listRows.append(group);
  }
}

function renderStatusDetail() {
  // 与 renderDetail 一致：每次重渲染先清空（少了这一行，点一个文件就多叠一份卡片）。
  clear(dom.detailPane);
  if (!state.repo) {
    dom.detailPane.append(detailPlaceholder("选一个仓库", "上面的仓库选择器里可以粘贴任意本地仓库路径。"));
    return;
  }
  const status = state.status;
  if (!status) {
    dom.detailPane.append(detailPlaceholder("工作区", "正在读取工作区状态…"));
    return;
  }
  if (!state.openFile) {
    renderStatusOverview(status);
    return;
  }
  const sectionHead = el("div", "section-head");
  // openFile 是 `mode:path`（工作区视图）；提交视图里就是 path。标题只取文件名。
  const fullPath = state.openFile.replace(/^[a-z]+:/u, "");
  sectionHead.append(el("h3", "file-title", fullPath.split("/").pop()));
  sectionHead.append(el("span", "spacer"));
  sectionHead.append(chipButton("返回概览", () => {
    state.openFile = undefined;
    state.patch = undefined;
    renderStatusDetail();
  }));
  dom.detailPane.append(sectionHead);
  dom.detailPane.append(diffNode());
}

/** 工作区视图的空态：只回答「现在有什么」，不再重复顶栏已经说过的仓库身份。 */
function renderStatusOverview(status) {
  clear(dom.detailPane);
  const total = status.stats.staged + status.stats.unstaged + status.stats.untracked;
  const box = el("div", "overview");

  const head = el("div");
  head.append(el("div", "eyebrow", "工作区概览"));
  head.append(el("h2", undefined, status.detached ? "分离 HEAD" : status.branch || (state.repo?.empty ? "空仓库" : "工作区")));
  if (state.repo?.root) head.append(el("div", "overview-path", state.repo.root));
  box.append(head);

  const chips = el("div", "chips");
  if (state.repo?.head) chips.append(chipNode(`HEAD ${state.repo.head.slice(0, 7)}`));
  if (status.hasUpstream) {
    chips.append(chipNode(`↑ ${status.ahead} · ↓ ${status.behind}`, { icon: ICONS.up, accent: true }));
    const upstream = currentUpstream();
    if (upstream) chips.append(chipNode(upstream));
  } else {
    chips.append(chipNode("无上游分支"));
  }
  box.append(chips);

  const grid = el("div", "stat-grid");
  for (const [label, count] of [["已暂存", status.stats.staged], ["未暂存", status.stats.unstaged], ["未跟踪", status.stats.untracked]]) {
    const hot = label === "未跟踪" && count > 0;
    const card = el("div", `stat-card${hot ? " is-hot" : ""}${count === 0 ? " is-zero" : ""}`);
    card.append(el("span", "n", String(count)));
    card.append(el("span", "k", label));
    grid.append(card);
  }
  box.append(grid);

  const hint = el("div", "overview-hint");
  if (total === 0) {
    hint.append(el("b", undefined, "工作区是干净的"));
    hint.append("：当前没有已暂存、未暂存或未跟踪的改动。");
  } else {
    hint.append("左侧点任意文件，这里会显示");
    hint.append(el("b", undefined, "逐文件补丁"));
    hint.append("。未跟踪的目录按目录聚合，展开请用文件管理器。");
  }
  box.append(hint);

  const note = el("div", "recent-row is-static");
  note.append(el("i", "dot"));
  note.append(el("span", "recent-text", "这个作品是只读的：不做暂存、提交、丢弃改动"));
  box.append(note);

  if (hostSdk && total > 0) {
    box.append(buildStatusAiBar(status));
  }

  dom.detailPane.append(box);
  appendHostPanels();
}

// —— PiDesktop 底座能力（AI 审查 / 提交说明 / 记忆联动 / 主会话派发 / AI 反向推送） ——

function buildAiModelPickers() {
  const wrap = el("div", "ai-pickers");
  const modelSelect = document.createElement("select");
  modelSelect.className = "ai-select";
  modelSelect.title = "选择零 Key 推理模型（不选则用默认）";
  const defaultOpt = document.createElement("option");
  defaultOpt.value = "";
  defaultOpt.textContent = aiState.defaultModel ? `默认模型（${aiState.defaultModel.split("/").pop()}）` : "跟随默认模型";
  modelSelect.append(defaultOpt);
  for (const m of aiState.models) {
    const opt = document.createElement("option");
    opt.value = m.ref;
    opt.textContent = `${m.name} (${m.provider})`;
    modelSelect.append(opt);
  }
  modelSelect.value = aiState.selectedModel;
  modelSelect.addEventListener("change", () => {
    aiState.selectedModel = modelSelect.value;
    saveAiPrefs();
    renderDetail();
  });

  const activeRef = aiState.selectedModel || aiState.defaultModel;
  const activeMeta = aiState.models.find((m) => m.ref === activeRef);
  const levels = activeMeta?.thinkingLevels?.length ? activeMeta.thinkingLevels : ["off", "minimal", "low", "medium", "high"];
  const thinkSelect = document.createElement("select");
  thinkSelect.className = "ai-select";
  thinkSelect.title = "选择思考等级";
  const defaultThinkOpt = document.createElement("option");
  defaultThinkOpt.value = "";
  defaultThinkOpt.textContent = `默认思考（${THINKING_LABEL[aiState.defaultThinkingLevel] || aiState.defaultThinkingLevel}）`;
  thinkSelect.append(defaultThinkOpt);
  for (const lv of levels) {
    const opt = document.createElement("option");
    opt.value = lv;
    opt.textContent = THINKING_LABEL[lv] || lv;
    thinkSelect.append(opt);
  }
  thinkSelect.value = levels.includes(aiState.selectedThinkingLevel) ? aiState.selectedThinkingLevel : "";
  thinkSelect.addEventListener("change", () => {
    aiState.selectedThinkingLevel = thinkSelect.value;
    saveAiPrefs();
  });
  wrap.append(modelSelect, thinkSelect);
  return wrap;
}

function buildCommitAiBar(detail) {
  const bar = el("div", "ai-actions");
  const reviewBtn = chipButton(aiState.running ? "停止 AI 审查" : "AI 审查此提交", () => void runCommitReview(detail), {
    title: "零 Key 调用 PiDesktop 已配模型审查本次变更"
  });
  reviewBtn.classList.add("is-ai");
  const sendBtn = chipButton("发到主会话分析", () => void sendCommitToSession(detail), {
    title: "把提交 SHA、变更文件与审查结果填入 PiDesktop 主会话输入框"
  });
  const memBtn = chipButton("查相关记忆", () => void searchCommitMemories(detail), {
    title: "按变更文件路径与关键词检索项目长期记忆"
  });
  const saveBtn = chipButton("沉淀为项目记忆", () => void saveCommitMemory(detail), {
    title: "将本次提交要点或审查结论写入项目记忆库"
  });
  bar.append(reviewBtn, sendBtn, memBtn, saveBtn, buildAiModelPickers());
  return bar;
}

function buildStatusAiBar(status) {
  const bar = el("div", "ai-actions");
  const msgBtn = chipButton(aiState.running ? "停止生成" : "AI 生成提交说明", () => void runCommitMessageDraft(status), {
    title: "基于当前工作区变更文件零 Key 生成规范 Commit Message"
  });
  msgBtn.classList.add("is-ai");
  const sendBtn = chipButton("把变更发到主会话", () => void sendStatusToSession(status), {
    title: "将当前工作区改动清单发送到 PiDesktop 主会话"
  });
  bar.append(msgBtn, sendBtn, buildAiModelPickers());
  return bar;
}

function appendHostPanels() {
  if (aiState.pushed) {
    const rec = aiState.pushed;
    const card = el("div", "ai-panel is-push");
    const head = el("div", "ai-panel-head");
    head.append(el("strong", undefined, `AI 反向推送 · ${rec.channel}`));
    if (rec.summary) head.append(el("span", "ai-panel-sub", rec.summary));
    const headActions = el("div", "ai-panel-tools");
    const targetSha = rec.data && typeof rec.data === "object" && typeof rec.data.sha === "string" ? rec.data.sha : undefined;
    if (targetSha) {
      headActions.append(chipButton(`查看 ${targetSha.slice(0, 7)}`, () => void selectCommit(targetSha)));
    }
    headActions.append(chipButton("收起", () => { aiState.pushed = null; renderDetail(); }));
    head.append(headActions);
    const body = el("pre", "ai-panel-body", typeof rec.data === "string" ? rec.data : JSON.stringify(rec.data, null, 2));
    card.append(head, body);
    dom.detailPane.prepend(card);
  }
  if (aiState.text || aiState.running) {
    const card = el("div", "ai-panel");
    const head = el("div", "ai-panel-head");
    head.append(el("strong", undefined, aiState.title || "AI 分析"));
    const tools = el("div", "ai-panel-tools");
    if (aiState.text && !aiState.running) {
      tools.append(chipButton("复制", () => copyText(aiState.text)));
      tools.append(chipButton("清空", () => { aiState.text = ""; aiState.title = ""; renderDetail(); }));
    }
    head.append(tools);
    const body = el("pre", "ai-panel-body", aiState.text || "正在分析…");
    body.id = "gitAiStreamOut";
    card.append(head, body);
    dom.detailPane.append(card);
  }
  if (aiState.memoryHits) {
    const card = el("div", "ai-panel");
    const head = el("div", "ai-panel-head");
    head.append(el("strong", undefined, `相关长期记忆（${aiState.memoryHits.length}）`));
    if (aiState.memoryQuery) head.append(el("span", "ai-panel-sub", aiState.memoryQuery));
    const tools = el("div", "ai-panel-tools");
    tools.append(chipButton("关闭", () => { aiState.memoryHits = null; renderDetail(); }));
    head.append(tools);
    card.append(head);
    if (aiState.memoryHits.length === 0) {
      card.append(el("div", "ai-panel-empty", "当前工作区记忆库未命中与此次改动相关的条目。"));
    } else {
      const ul = el("div", "ai-mem-list");
      for (const hit of aiState.memoryHits) {
        const row = el("div", "ai-mem-item");
        row.append(el("div", "ai-mem-title", `[${hit.entry.kind}] ${hit.entry.title}`));
        row.append(el("div", "ai-mem-body", hit.entry.body));
        ul.append(row);
      }
      card.append(ul);
    }
    dom.detailPane.append(card);
  }
}

async function runCommitReview(detail) {
  if (!hostSdk) return;
  if (aiState.running && aiState.abort) {
    aiState.abort.abort();
    return;
  }
  const filesText = detail.files.slice(0, 30).map((f) => `${f.status} ${f.path} (+${f.add}/-${f.del})`).join("\n");
  const patchSnippet = state.patch?.text ? `\n\n当前展开文件的补丁片段：\n${state.patch.text.slice(0, 6000)}` : "";
  aiState.running = true;
  aiState.title = `AI 审查 · ${detail.commit.shortSha}`;
  aiState.text = "";
  aiState.abort = new AbortController();
  renderDetail();
  try {
    const done = await hostSdk.ai.stream({
      ...(aiState.selectedModel ? { model: aiState.selectedModel } : {}),
      ...(aiState.selectedThinkingLevel ? { thinkingLevel: aiState.selectedThinkingLevel } : {}),
      systemPrompt: "你是资深代码审查工程师。请用中文分点输出：1) 变更摘要；2) 潜在风险与边界问题；3) 可落地的改进建议。简洁直接。",
      prompt: `仓库：${state.repo?.root ?? ""}\n提交：${detail.commit.sha}\n标题：${detail.commit.subject}\n作者：${detail.commit.author}\n统计：${detail.stats.files} 文件 (+${detail.stats.add}/-${detail.stats.del})\n\n变更文件：\n${filesText}${patchSnippet}`,
      signal: aiState.abort.signal,
      onDelta: (chunk) => {
        aiState.text += chunk;
        const out = document.getElementById("gitAiStreamOut");
        if (out) out.textContent = aiState.text;
      }
    });
    if (!aiState.text && done?.text) aiState.text = done.text;
    if (done?.model) aiState.title = `AI 审查 · ${detail.commit.shortSha}（${done.model.split("/").pop()}${done.thinkingLevel ? ` · ${done.thinkingLevel}` : ""}）`;
  } catch (error) {
    toast(error?.message || "AI 审查失败（请在作品编辑中开启 AI 对话推理能力）");
  } finally {
    aiState.running = false;
    aiState.abort = null;
    renderDetail();
  }
}

async function runCommitMessageDraft(status) {
  if (!hostSdk) return;
  if (aiState.running && aiState.abort) {
    aiState.abort.abort();
    return;
  }
  const list = [
    ...(status.staged || []).map((f) => `[staged ${f.status}] ${f.path}`),
    ...(status.unstaged || []).map((f) => `[unstaged ${f.status}] ${f.path}`),
    ...(status.untracked || []).map((f) => `[untracked] ${f.path}`)
  ].slice(0, 60).join("\n");
  aiState.running = true;
  aiState.title = "AI 提交说明建议";
  aiState.text = "";
  aiState.abort = new AbortController();
  renderDetail();
  try {
    const done = await hostSdk.ai.stream({
      ...(aiState.selectedModel ? { model: aiState.selectedModel } : {}),
      ...(aiState.selectedThinkingLevel ? { thinkingLevel: aiState.selectedThinkingLevel } : {}),
      systemPrompt: "请根据改动文件清单给出 2 条 Conventional Commits 风格的中文提交信息建议（标题 + 简短要点）。",
      prompt: `仓库：${state.repo?.root ?? ""}\n分支：${status.branch || "HEAD"}\n改动文件：\n${list}`,
      signal: aiState.abort.signal,
      onDelta: (chunk) => {
        aiState.text += chunk;
        const out = document.getElementById("gitAiStreamOut");
        if (out) out.textContent = aiState.text;
      }
    });
    if (!aiState.text && done?.text) aiState.text = done.text;
  } catch (error) {
    toast(error?.message || "AI 生成失败");
  } finally {
    aiState.running = false;
    aiState.abort = null;
    renderDetail();
  }
}

async function sendCommitToSession(detail) {
  if (!hostSdk) return;
  const files = detail.files.slice(0, 20).map((f) => `- ${f.status} ${f.path} (+${f.add}/-${f.del})`).join("\n");
  const reviewPart = aiState.text ? `\n\n面板初审意见：\n${aiState.text}` : "";
  const text = `请帮我深入分析这个提交：\n仓库：${state.repo?.root ?? ""}\n提交：${detail.commit.shortSha} ${detail.commit.subject}\n文件：\n${files}${reviewPart}`;
  try {
    if (hostSdk.composer?.insert) {
      await hostSdk.composer.insert({
        badge: "GIT",
        title: `${detail.commit.shortSha} ${detail.commit.subject.slice(0, 32)}`,
        summary: `${detail.files.length} 个变更文件`,
        source: "Git 管理器",
        workspace: state.repo?.root ?? "",
        text
      });
      toast("已挂载上下文胶囊到主会话输入框");
    } else {
      await hostSdk.session.send({ text, mode: "insert" });
      toast("已填入 PiDesktop 主会话输入框");
    }
  } catch (error) {
    toast(error?.message || "发送失败（请在作品编辑中开启「向主会话派发」）");
  }
}

async function sendStatusToSession(status) {
  if (!hostSdk) return;
  const staged = status.staged || [];
  const unstaged = status.unstaged || [];
  const untracked = status.untracked || [];
  const files = [
    ...staged.map((f) => `- [staged] ${f.path}`),
    ...unstaged.map((f) => `- [unstaged] ${f.path}`),
    ...untracked.map((f) => `- [untracked] ${f.path}`)
  ].slice(0, 30).join("\n");
  const text = `请帮我检查当前工作区改动：\n仓库：${state.repo?.root ?? ""}\n分支：${status.branch || "HEAD"}\n${files}`;
  try {
    if (hostSdk.composer?.insert) {
      await hostSdk.composer.insert({
        badge: "GIT",
        title: `工作区改动（${status.branch || "HEAD"}）`,
        summary: `暂存 ${staged.length} · 未暂存 ${unstaged.length} · 未跟踪 ${untracked.length}`,
        source: "Git 管理器",
        workspace: state.repo?.root ?? "",
        text
      });
      toast("已挂载上下文胶囊到主会话输入框");
    } else {
      await hostSdk.session.send({ text, mode: "insert" });
      toast("已填入 PiDesktop 主会话输入框");
    }
  } catch (error) {
    toast(error?.message || "发送失败");
  }
}

async function searchCommitMemories(detail) {
  if (!hostSdk) return;
  const firstFile = detail.files[0]?.path;
  const query = detail.commit.subject.slice(0, 40);
  try {
    const res = await hostSdk.memory.search({
      ...(firstFile ? { anchor: firstFile } : {}),
      query,
      limit: 6
    });
    aiState.memoryHits = res?.data?.hits ?? [];
    aiState.memoryQuery = firstFile ? `锚点 ${firstFile}` : query;
    renderDetail();
  } catch (error) {
    toast(error?.message || "读取记忆失败（请在作品编辑中开启「读取长期记忆」）");
  }
}

async function saveCommitMemory(detail) {
  if (!hostSdk) return;
  const anchors = detail.files.slice(0, 4).map((f) => f.path);
  const body = (aiState.text || `${detail.commit.subject}（涉及 ${detail.stats.files} 个文件，+${detail.stats.add}/-${detail.stats.del}）`).slice(0, 760);
  try {
    const res = await hostSdk.memory.save({
      kind: "decision",
      title: `提交要点：${detail.commit.subject}`.slice(0, 80),
      body,
      evidence: `git commit ${detail.commit.shortSha} (${detail.commit.author})`,
      anchors
    });
    if (res?.data?.saved) toast(`已沉淀到项目记忆库（${res.data.entry.id}）`);
    else toast(res?.data?.reason || "未写入（可能已有相似记忆）");
  } catch (error) {
    toast(error?.message || "写入记忆失败（请在作品编辑中开启「写入长期记忆」）");
  }
}

// —— 动作 ——

function setLoading(value) {
  state.loading = value;
  dom.refreshBtn.classList.toggle("is-spinning", value);
}

async function reloadCommits() {
  if (!state.repo || state.view !== "log") return;
  setLoading(true);
  state.commits = [];
  state.hasMore = false;
  state.selectedSha = undefined;
  state.detail = undefined;
  renderList();
  renderDetail();
  await loadMore(true);
  setLoading(false);
}

async function loadMore(reset = false) {
  if (!state.repo || state.paging) return;
  if (!reset && !state.hasMore) return;
  state.paging = true;
  try {
    const payload = await api("/api/log", {
      path: state.repo.root ?? state.repo.path,
      skip: reset ? 0 : state.commits.length,
      limit: PAGE_SIZE,
      all: state.allBranches ? 1 : 0,
      ref: state.ref
    });
    state.commits = reset ? payload.commits : [...state.commits, ...payload.commits];
    state.hasMore = payload.hasMore;
    renderList();
    // 概览里的「最近提交」跟着首屏数据出现（翻页不再重绘详情，避免滚动位置跳动）。
    if (!state.selectedSha && reset) renderDetail();
  } catch (error) {
    errors.push(`加载提交失败：${error}`);
    toast(`加载提交失败：${error.message}`, true);
    state.hasMore = false;
  } finally {
    state.paging = false;
  }
}

async function openRepo(path) {
  if (!path) return;
  setLoading(true);
  try {
    const repo = await api("/api/repo", { path });
    state.repo = repo;
    state.refs = { branches: [], tags: [] };
    state.status = undefined;
    state.commits = [];
    state.hasMore = false;
    state.selectedSha = undefined;
    state.detail = undefined;
    state.openFile = undefined;
    state.patch = undefined;
    state.ref = undefined;
    prefs.ref = undefined;
    savePrefs();
    rememberRepo(repo);
    renderRepoButton();
    renderRepoState();
    renderRepoMenu();
    renderSidebar();

    // 引用、工作区状态、首屏提交并行拉：三者互不依赖，打开仓库不再等两轮。
    const rest = repo.root ?? repo.path;
    const [refsResult, statusResult] = await Promise.allSettled([
      api("/api/refs", { path: rest }),
      api("/api/status", { path: rest }),
      reloadCommits()
    ]);
    if (refsResult.status === "fulfilled") state.refs = refsResult.value;
    else errors.push(`读取分支失败：${refsResult.reason}`);
    if (statusResult.status === "fulfilled") state.status = statusResult.value;
    else errors.push(`读取工作区失败：${statusResult.reason}`);
    renderSidebar();
    renderRepoState();
    renderList();
    renderDetail();
  } catch (error) {
    errors.push(`打开仓库失败：${error}`);
    toast(`打开仓库失败：${error.message}`, true);
    state.repo = undefined;
    state.refs = { branches: [], tags: [] };
    state.status = undefined;
    renderRepoButton();
    renderRepoState();
    renderSidebar();
    renderList();
    renderDetail();
  } finally {
    setLoading(false);
  }
}

async function reloadStatus() {
  if (!state.repo) return;
  state.statusLoading = true;
  renderList();
  try {
    state.status = await api("/api/status", { path: state.repo.root ?? state.repo.path });
  } catch (error) {
    errors.push(`读取工作区失败：${error}`);
    toast(`读取工作区失败：${error.message}`, true);
  } finally {
    state.statusLoading = false;
    renderRepoState();
    renderList();
    renderDetail();
  }
}

async function selectCommit(sha) {
  if (!sha || !state.repo) return;
  state.selectedSha = sha;
  state.detail = undefined;
  state.detailLoading = true;
  state.openFile = undefined;
  state.patch = undefined;
  renderList();
  renderDetail();
  try {
    state.detail = await api("/api/commit", { path: state.repo.root ?? state.repo.path, sha });
  } catch (error) {
    errors.push(`读取提交失败：${error}`);
    toast(`读取提交失败：${error.message}`, true);
  } finally {
    state.detailLoading = false;
    renderDetail();
  }
}

async function toggleFile(file, sha) {
  if (state.openFile === file.path) {
    state.openFile = undefined;
    state.patch = undefined;
    renderDetail();
    return;
  }
  state.openFile = file.path;
  state.patch = undefined;
  state.patchLoading = true;
  renderDetail();
  try {
    state.patch = await api("/api/diff", { path: state.repo.root ?? state.repo.path, sha, file: file.path });
  } catch (error) {
    errors.push(`读取补丁失败：${error}`);
    toast(`读取补丁失败：${error.message}`, true);
  } finally {
    state.patchLoading = false;
    renderDetail();
  }
}

async function toggleWorktreeFile(row, mode) {
  if (state.openFile === `${mode}:${row.path}`) {
    state.openFile = undefined;
    state.patch = undefined;
    renderStatusDetail();
    return;
  }
  state.openFile = `${mode}:${row.path}`;
  state.patch = undefined;
  state.patchLoading = true;
  renderStatusDetail();
  try {
    state.patch = await api("/api/diff", { path: state.repo.root ?? state.repo.path, mode, file: row.path });
  } catch (error) {
    errors.push(`读取补丁失败：${error}`);
    toast(`读取补丁失败：${error.message}`, true);
  } finally {
    state.patchLoading = false;
    renderStatusDetail();
  }
}

function setView(view, options = {}) {
  state.view = view === "status" ? "status" : "log";
  prefs.view = state.view;
  savePrefs();
  closeFilterMenu();
  // 两个视图各自的展开状态不通用（一个提交里的文件路径在「工作区」里可能不存在）：
  // 切视图时把展开项与补丁一并清掉，否则会把上一个视图的补丁残留到新视图里。
  state.openFile = undefined;
  state.patch = undefined;
  for (const tab of document.querySelectorAll(".view-tab")) {
    const active = tab.dataset.view === state.view;
    tab.classList.toggle("is-active", active);
    tab.setAttribute("aria-selected", String(active));
  }
  renderList();
  renderDetail();
  // 两个视图的数据各自按需拉：切回历史时若还没加载过（比如上次退出时停在「工作区」）要补拉，
  // 否则会看到一个空列表（只有点刷新才出来）。ref 变更后由调用方直接 reloadCommits，
  // 用 { load: false } 跳过这里，避免两路请求互相覆盖。
  if (options.load === false) return;
  if (state.view === "log" && state.repo && state.commits.length === 0 && !state.paging) void loadMore(true);
  if (state.view === "status" && state.repo && !state.status) void reloadStatus();
}

// —— 启动 ——

async function initialRepoPath() {
  if (prefs.repo) return prefs.repo;
  if (prefs.repos.length) return prefs.repos[0].path;
  try {
    const response = await fetch("./__pidesktop_state.json", { cache: "no-store" });
    if (response.ok) {
      const payload = await response.json();
      const workspace = payload?.app?.workspace;
      if (typeof workspace === "string" && workspace) return workspace;
    }
  } catch {
    /* 从桥的 http origin 打开时没有这个端点，正常 */
  }
  return undefined;
}

function bindEvents() {
  dom.repoButton.addEventListener("click", (event) => {
    event.stopPropagation();
    const open = dom.repoMenu.hidden;
    renderRepoMenu();
    dom.repoMenu.hidden = !open;
    dom.repoPicker.classList.toggle("is-open", open);
    dom.repoButton.setAttribute("aria-expanded", String(open));
    if (open) dom.repoPathInput.focus();
  });
  document.addEventListener("click", (event) => {
    if (!dom.repoPicker.contains(event.target)) closeRepoMenu();
    if (!dom.filterBox.contains(event.target)) closeFilterMenu();
  });
  const submitRepo = () => {
    const value = dom.repoPathInput.value.trim();
    if (!value) return;
    dom.repoPathInput.value = "";
    closeRepoMenu();
    void openRepo(value);
  };
  dom.repoPathAdd.addEventListener("click", submitRepo);
  dom.repoPathInput.addEventListener("keydown", (event) => {
    if (event.key === "Enter") submitRepo();
  });

  dom.repoState.addEventListener("click", () => {
    if (state.repo) setView("status");
  });

  dom.filterPill.addEventListener("click", (event) => {
    event.stopPropagation();
    if (state.view === "status") {
      void reloadStatus();
      return;
    }
    if (dom.filterMenu.hidden) {
      renderFilterMenu();
      dom.filterMenu.hidden = false;
      dom.filterPill.setAttribute("aria-expanded", "true");
    } else {
      closeFilterMenu();
    }
  });

  dom.refreshBtn.addEventListener("click", () => {
    if (!state.repo) {
      toast("先选一个仓库");
      return;
    }
    void (async () => {
      try {
        state.refs = await api("/api/refs", { path: state.repo.root ?? state.repo.path });
        renderSidebar();
      } catch (error) {
        errors.push(String(error));
      }
      if (state.view === "status") {
        await reloadStatus();
        return;
      }
      try {
        state.status = await api("/api/status", { path: state.repo.root ?? state.repo.path });
        renderRepoState();
      } catch (error) {
        errors.push(String(error));
      }
      await reloadCommits();
    })();
  });

  dom.themeBtn.addEventListener("click", () => {
    prefs.theme = prefs.theme === "dark" ? "light" : prefs.theme === "light" ? "system" : "dark";
    savePrefs();
    applyTheme();
    toast(`主题：${prefs.theme === "system" ? "跟随系统" : prefs.theme === "dark" ? "深色" : "浅色"}`);
  });

  dom.searchInput.addEventListener("input", () => {
    state.query = dom.searchInput.value.trim();
    renderList();
  });

  for (const tab of document.querySelectorAll(".view-tab")) {
    tab.addEventListener("click", () => setView(tab.dataset.view));
  }

  document.addEventListener("keydown", (event) => {
    const typing = event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement;
    if (event.key === "Escape" && !dom.filterMenu.hidden) {
      closeFilterMenu();
      return;
    }
    if (event.key === "/" && !typing) {
      event.preventDefault();
      dom.searchInput.focus();
      dom.searchInput.select();
      return;
    }
    if (event.key === "Escape" && typing) {
      dom.searchInput.value = "";
      state.query = "";
      dom.searchInput.blur();
      renderList();
      return;
    }
    if (typing || state.view !== "log") return;
    if (event.key === "j" || event.key === "ArrowDown" || event.key === "k" || event.key === "ArrowUp") {
      const items = filteredCommits();
      if (items.length === 0) return;
      event.preventDefault();
      const current = items.findIndex(({ commit }) => commit.sha === state.selectedSha);
      const delta = event.key === "j" || event.key === "ArrowDown" ? 1 : -1;
      const next = Math.min(Math.max(current + delta, 0), items.length - 1);
      const target = items[current < 0 ? (delta > 0 ? 0 : items.length - 1) : next];
      if (target) {
        void selectCommit(target.commit.sha);
        requestAnimationFrame(() => {
          dom.listRows.querySelector(`[data-sha="${target.commit.sha}"]`)?.scrollIntoView({ block: "nearest" });
        });
      }
    }
  });

  new IntersectionObserver((entries) => {
    if (entries.some((entry) => entry.isIntersecting) && state.hasMore && state.view === "log" && !state.query) void loadMore();
  }, { root: dom.listScroll, rootMargin: "400px" }).observe(dom.listSentinel);
}

async function boot() {
  applyTheme();
  setView(state.view);
  bindEvents();
  renderRepoButton();
  renderRepoState();
  renderRepoMenu();
  renderDetail();

  hostSdk = await loadHostSdk();
  if (hostSdk) {
    loadAiPrefs();
    void hostSdk.ai.models().then((res) => {
      if (res?.ok && Array.isArray(res.models)) {
        aiState.models = res.models;
        aiState.defaultModel = res.defaultModel || "";
        aiState.defaultThinkingLevel = res.defaultThinkingLevel || "medium";
        renderDetail();
      }
    }).catch(() => undefined);
    hostSdk.onPush((record) => {
      aiState.pushed = record;
      renderDetail();
      toast(`收到 AI 推送（${record.channel}）`);
    });
    void hostSdk.getPushedState().then((snap) => {
      if (snap?.latest) {
        aiState.pushed = snap.latest;
        renderDetail();
      }
    }).catch(() => undefined);

    // —— 自动跟随 PiDesktop 工作区切换（支持右上角「跟随工作区 / 锁定仓库」） ——
    const FOLLOW_KEY = "git-manager.follow-ws.v1";
    let followWorkspace = true;
    try { followWorkspace = localStorage.getItem(FOLLOW_KEY) !== "false"; } catch { /* ignore */ }
    const followBtn = document.getElementById("followWsBtn");
    const followLabel = document.getElementById("followWsLabel");
    const renderFollow = () => {
      if (!followBtn || !followLabel) return;
      followBtn.hidden = false;
      followLabel.textContent = followWorkspace ? "跟随工作区：开" : "已锁定仓库";
      followBtn.title = followWorkspace ? "切工作区时自动切换仓库（点击锁定）" : "已锁定当前仓库（点击恢复跟随）";
    };
    if (followBtn) {
      followBtn.addEventListener("click", () => {
        followWorkspace = !followWorkspace;
        try { localStorage.setItem(FOLLOW_KEY, String(followWorkspace)); } catch { /* ignore */ }
        renderFollow();
        toast(followWorkspace ? "已恢复跟随当前工作区" : "已锁定当前仓库");
      });
      renderFollow();
    }
    if (hostSdk.workspace?.onChange) {
      let lastWsPath = "";
      hostSdk.workspace.onChange((ws) => {
        const nextPath = ws?.path || "";
        if (!followWorkspace || !nextPath || nextPath === lastWsPath) return;
        const prevWs = lastWsPath;
        lastWsPath = nextPath;
        // 首次连接仅记录当前工作区；后续切换时自动切仓库（非 Git 目录仅轻提示不清空原仓库）
        if (!prevWs) return;
        const curRoot = state.repo?.root || "";
        if (curRoot && curRoot.replaceAll("\\", "/").toLowerCase() === nextPath.replaceAll("\\", "/").toLowerCase()) return;
        void openRepo(nextPath).catch(() => {
          toast(`工作区 ${ws.name || nextPath} 不是 Git 仓库，已保留当前仓库`);
        });
      });
    }
  }

  const online = await probeBridge();
  if (!online) {
    const guide = el("div", "placeholder");
    const badge = el("div", "ph-icon");
    badge.append(icon(ICONS.plug));
    guide.append(badge);
    guide.append(el("h4", undefined, "连不上本地 Git Bridge"));
    guide.append(el("p", undefined, [
      "面板需要本地服务读 git 数据。正常情况下点作品墙的「运行」会自动把它拉起来；",
      "如果这个面板是手动打开的，请在作品目录里先执行：",
      document.createElement("br"),
      el("code", undefined, "node bridge.mjs")
    ]));
    const actions = el("div", "actions");
    const retry = el("button", "primary", "重试连接");
    retry.type = "button";
    retry.addEventListener("click", () => void boot());
    actions.append(retry);
    const direct = el("button", undefined, "在浏览器里直连打开");
    direct.type = "button";
    direct.title = "桥自己把这个页面也 serve 在同一地址上（同源，零跨域）";
    direct.addEventListener("click", () => {
      location.href = `http://127.0.0.1:${BRIDGE_PORT}/`;
    });
    actions.append(direct);
    guide.append(actions);
    clear(dom.listRows);
    dom.listRows.append(guide);
    return;
  }

  const path = await initialRepoPath();
  if (path) await openRepo(path);
  else {
    renderList();
    clear(dom.listRows);
    dom.listRows.append(detailPlaceholder("先选一个仓库", "点顶栏的仓库选择器，粘贴一个本地仓库路径。"));
  }
}

void boot();

// 调试与控制台入口（真机排查用；不参与页面自身逻辑）。
window.__git_manager = { openRepo, setView, selectCommit, refresh: boot, state };
