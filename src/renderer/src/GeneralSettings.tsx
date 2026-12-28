import { Bot, Check, ChevronDown, Computer, FileText, FolderOpen, Globe, KeyRound, Keyboard, LayoutGrid, Minimize2, Monitor, Plus, RotateCcw, Search, Settings, ShieldCheck, Sun, Terminal, Trash2 } from "lucide-react";
import { Fragment, useRef, useState, type FormEvent, type ReactNode } from "react";
import type { AccessMode, CompactionMode, CompactionSettings, DesktopSettings, JevSettings, ModelOption, PastedTextFoldSettings, ProviderOption, ThinkingLevel } from "../../shared/protocol";
import {
  COMPACTION_DEFAULT_KEEP_RECENT_TOKENS,
  COMPACTION_DEFAULT_RESERVE_TOKENS,
  COMPACTION_DEFAULT_THRESHOLD_PERCENT,
  COMPACTION_MAX_THRESHOLD_PERCENT,
  COMPACTION_MIN_THRESHOLD_PERCENT,
  normalizeCompactionSettings
} from "../../shared/compaction";
import {
  PASTED_TEXT_DEFAULT_CHAR_THRESHOLD,
  PASTED_TEXT_DEFAULT_LINE_THRESHOLD,
  PASTED_TEXT_MAX_CHAR_THRESHOLD,
  PASTED_TEXT_MAX_LINE_THRESHOLD,
  PASTED_TEXT_MIN_CHAR_THRESHOLD,
  PASTED_TEXT_MIN_LINE_THRESHOLD,
  normalizePastedTextFoldSettings,
  resolveEffectivePastedTextFoldSettings
} from "../../shared/pasted-text";
import { THINKING_LEVELS } from "../../shared/thinking-levels";
import { thinkingLevelLabels } from "../../shared/locale";
import { PALETTE_HOTKEY, PALETTE_HOTKEY_LABEL } from "../../shared/shortcuts";
import { APP_SHORTCUT_LABELS, type AppShortcutCommand } from "./lib/keyboard-shortcuts";
import { ModelSelect } from "./components/ModelSelect";
import { selectableCatalogModels } from "./lib/model-list";
import { committedAppearance } from "./lib/appearance-commit";
import { useSavedHint } from "./lib/saved-hint";
import { useDesktopStore } from "./store";

/**
 * 通用页（设置页「通用」tab，2026-09-23 从 App.tsx 抽出并重排）。
 *
 * 原实现是 App.tsx 里一行平铺的表单：7 类内容（模型 / 思考等级 / 访问模式 /
 * 默认工作区 / 4 个能力总闸 / Jev 实验区 / 展示思考）混在一条滚动里，零分区
 * 语义；能力总闸是裸复选框、说明全藏在 title；Jev 区块占近一屏喧宾夺主。
 *
 * 本轮按角色页（AgentSettings.tsx）已验证的分区卡片体系重排：
 * ① 七张分区卡片：对话与权限 / 视觉识别（图片兜底）/ 默认工作区 / 能力总闸 /
 *    Jev 快速决策 / 界面 / 快捷键（视觉识别 2026-09-23 从「模型服务」页迁来——它是全局项，
 *    原先挂在每个服务商的滚动内容里；快捷键卡 2026-11-05 新增，列出窗口内直接动作
 *    与全局呼出开关）；
 * ② 能力总闸改整行开关（图标 + 名称 + 一行可见说明 + 右侧开关），
 *    与角色页 agent-switch-row 同构；
 * ③ Jev 折叠成一张卡片，默认收起——头部一行显示标题 + 状态徽标 + 启用开关，
 *    点开才展开字段（实验性能力不该占据首屏）；
 * ④ 「取消 / 保存通用设置」固定在弹窗底部（settings-dialog footer 独立
 *    于滚动内容），不再需要滚到底才能保存。
 *
 * 数据流与旧实现逐字节一致：settings.save 的载荷仍由父级 SettingsDialog 的
 * form 提交（本组件渲染 footer 的 submit 按钮），Jev 的草稿保存仍走独立的
 * jev.save（密钥与配置分开落位，不混进「保存通用设置」的整包提交）。
 * settings-save-contract.test.ts 钉住载荷键集，抽组件时键集不变。
 */

const ACCESS_MODE_OPTIONS: readonly { value: AccessMode; label: string }[] = [
  { value: "read-only", label: "只读" },
  { value: "ask", label: "每次询问" },
  { value: "workspace", label: "工作区访问" },
  { value: "full", label: "完全访问" }
];

/**
 * 能力总闸行配置：说明必须可见（旧版藏在 hover title 里）。
 * `key` 同时是 DesktopSettings 上那个总闸字段名（browser / ssh / computer），
 * 也是 data-control 的后缀（`capability-<key>`），主题与测试都按它定位。
 */
type CapabilityKey = "browser" | "ssh" | "computer";

const CAPABILITY_SWITCHES: Array<{
  key: CapabilityKey;
  title: string;
  hint: string;
  icon: typeof Bot;
}> = [
  { key: "browser", title: "浏览器自动化", hint: "browser_* 工具：AI 可导航、截图与操作内置浏览器页面", icon: Globe },
  { key: "ssh", title: "SSH 远程操作", hint: "ssh_* 工具；只管 AI，不拦你自己在 SSH 面板建立的连接", icon: Terminal },
  { key: "computer", title: "电脑控制", hint: "computer_* 桌面窗口工具；还须在会话顶栏开启才注入", icon: Computer }
];

/**
 * 窗口内快捷键一览（2026-11-05）。
 *
 * 文案与命令面板行尾的徽章同源（`APP_SHORTCUT_LABELS`），所以只维护一份；
 * 命中逻辑在 `lib/keyboard-shortcuts.ts` 的 `matchAppShortcut` 里，可单测。
 * 这些键只在 PiDesktop 窗口内生效，不占其他软件的组合键。
 */
const WINDOW_SHORTCUT_ROWS: Array<{ command: AppShortcutCommand; title: string; hint: string; icon: typeof Keyboard }> = [
  { command: "palette", title: "命令面板", hint: "打开或关闭命令面板", icon: Search },
  { command: "new-session", title: "新建话题", hint: "在当前工作区新建话题（分屏时替换焦点格）", icon: Plus },
  { command: "today", title: "今日驾驶舱", hint: "一键进入或退出今日驾驶舱总览", icon: Sun },
  { command: "browser", title: "打开浏览器", hint: "已有浏览器标签就切过去，没有才新建并聚焦地址栏", icon: Globe },
  { command: "settings", title: "打开设置", hint: "再按一次收起设置", icon: Settings }
];

interface GeneralSettingsProps {
  settings: DesktopSettings;
  models: ModelOption[];
  providers: ProviderOption[];
  /** TypeSafe 密钥是否已保存（来自主进程 bootstrap，明文不进渲染端）。 */
  jevKeyConfigured: boolean;
  /** 「保存通用设置」提交后回调：父级刷新取消回滚基线，弹窗保持打开（2026-12-15 起保存不自动关闭）。 */
  onSaved(nextSettings: DesktopSettings): void;
  /**
   * 组件内部自己落盘的动作（目前只有 Jev 保存）完成后回调：父级只刷新回滚基线，
   * 不关弹窗。
   *
   * 为什么必须有：Jev 走独立的 `jev.save`，保存时只 patchSettings 而不动父级的
   * initialSettingsRef，那么此后点「取消」会把 store 里的 jev 回滚成打开时的旧值
   * （磁盘上却是新值），而下一次「保存通用设置」的 settings.save 载荷带着这个旧值
   * 写回主进程 —— 静默抹掉刚保存的 Jev 配置。这正是 2026-09-21 `settings.jev`
   * 从 settings.json 里消失的同一类故障，所以基线必须在落盘处同步刷新。
   */
  onDraftCommitted(nextSettings: DesktopSettings): void;
  /** 「取消」：父级回滚到打开时的设置快照并关闭弹窗。 */
  onCancel(): void;
}

export function GeneralSettings({ settings, models, providers, jevKeyConfigured, onSaved, onDraftCommitted, onCancel }: GeneralSettingsProps): ReactNode {
  const configuredModels = selectableCatalogModels(models).filter((model) => model.configured);
  const [visionExpanded, setVisionExpanded] = useState(settings.vision?.enabled === true);
  const [jevExpanded, setJevExpanded] = useState(false);
  const [appGrantsExpanded, setAppGrantsExpanded] = useState(false);
  const computerAppGrants = useDesktopStore((state) => state.computerAppGrants);
  const [activeAnchor, setActiveAnchor] = useState<"basics" | "interface" | "capabilities" | "extensions">("basics");
  const basicsSectionRef = useRef<HTMLDivElement | null>(null);
  const interfaceSectionRef = useRef<HTMLDivElement | null>(null);
  const capabilitiesSectionRef = useRef<HTMLDivElement | null>(null);
  const extensionsSectionRef = useRef<HTMLDivElement | null>(null);

  function jumpToSection(key: "basics" | "interface" | "capabilities" | "extensions"): void {
    setActiveAnchor(key);
    const target = key === "basics"
      ? basicsSectionRef.current
      : key === "interface"
        ? interfaceSectionRef.current
        : key === "capabilities"
          ? capabilitiesSectionRef.current
          : extensionsSectionRef.current;
    target?.scrollIntoView({ behavior: "smooth", block: "start" });
  }
  // Jev 快速决策（实验性、缺省关闭）：字段各自本地化，保存走独立的 jev.save 命令
  // （密钥与配置分开落位，不混进「保存通用设置」的整包提交）。
  const [jevEnabled, setJevEnabled] = useState(settings.jev?.enabled === true);
  const [jevBaseUrl, setJevBaseUrl] = useState(settings.jev?.baseUrl ?? "https://api.typesafe.ai/v1");
  const [jevModel, setJevModel] = useState(settings.jev?.model ?? "jev-latest");
  const [jevTextModel, setJevTextModel] = useState(settings.jev?.textProvider && settings.jev?.textModel ? `${settings.jev.textProvider}/${settings.jev.textModel}` : "");
  const [jevMaxSteps, setJevMaxSteps] = useState(String(settings.jev?.maxSteps ?? 30));
  const [jevAutoPilot, setJevAutoPilot] = useState(settings.jev?.autoPilot !== false);
  const [jevApiKey, setJevApiKey] = useState("");
  const [jevSaving, setJevSaving] = useState(false);
  const [jevError, setJevError] = useState<string>();
  // 「测试连接」的状态放全局 store（结果由 utility 以 jev-test-result 推送），与
  // customModelFetchStatus 同一形状：推送 → store 投影 → 控件读。
  const jevTestStatus = useDesktopStore((state) => state.jevTestStatus);
  const jevTestMessage = useDesktopStore((state) => state.jevTestMessage);
  const [jevSaved, setJevSaved] = useState(false);
  // 底部「保存通用设置」的原地已保存提示：保存不再关闭弹窗，这里负责给一句确认。
  const { saved: generalSaved, markSaved: markGeneralSaved, clearSaved: clearGeneralSaved } = useSavedHint();
  // 视觉识别（图片兜底）：全局项（原先挂在「模型服务」页每个服务商的滚动内容里，
  // 2026-09-23 用户指出它是公共选项 → 迁到本页）。与 Jev 一样走独立命令 + 独立保存，
  // 不进「保存通用设置」的 settings.save 载荷（那份 Pick 里没有 vision 键）。
  const [visionEnabled, setVisionEnabled] = useState(settings.vision?.enabled ?? false);
  const [visionModel, setVisionModel] = useState(settings.vision?.provider && settings.vision.model ? `${settings.vision.provider}/${settings.vision.model}` : "");
  const [visionPrompt, setVisionPrompt] = useState(settings.vision?.prompt ?? "");
  const [visionSaving, setVisionSaving] = useState(false);
  const [visionError, setVisionError] = useState<string>();
  const visionModelOptions = selectableCatalogModels(models).filter((model) => model.configured && model.imageInput);

  // 上下文自动压缩：数值输入保留本地字符串草稿（允许退格清空再键入），同步写入 store，
  // 随底部「保存通用设置」统一提交，取消时由父级回滚基线。
  const compactionEnabled = settings.compaction?.enabled !== false;
  const compactionMode: CompactionMode = settings.compaction?.mode ?? "auto";
  const [compactionPercentInput, setCompactionPercentInput] = useState(() => String(settings.compaction?.thresholdPercent ?? COMPACTION_DEFAULT_THRESHOLD_PERCENT));
  const [compactionReserveInput, setCompactionReserveInput] = useState(() => String(settings.compaction?.reserveTokens ?? COMPACTION_DEFAULT_RESERVE_TOKENS));
  const [compactionKeepRecentInput, setCompactionKeepRecentInput] = useState(() => (settings.compaction?.keepRecentTokens !== undefined ? String(settings.compaction.keepRecentTokens) : ""));

  const effectivePastedTextFold = resolveEffectivePastedTextFoldSettings(settings.pastedTextFold);
  const pastedTextFoldEnabled = effectivePastedTextFold.enabled;
  const [pastedFoldCharsInput, setPastedFoldCharsInput] = useState(() => String(effectivePastedTextFold.charThreshold));
  const [pastedFoldLinesInput, setPastedFoldLinesInput] = useState(() => String(effectivePastedTextFold.lineThreshold));

  function updatePastedTextFold(next: PastedTextFoldSettings): void {
    patchSettings({ pastedTextFold: normalizePastedTextFoldSettings(next) });
  }

  function togglePastedTextFoldEnabled(enabled: boolean): void {
    updatePastedTextFold({
      enabled,
      charThreshold: effectivePastedTextFold.charThreshold,
      lineThreshold: effectivePastedTextFold.lineThreshold
    });
  }

  function onPastedFoldCharsChange(raw: string): void {
    setPastedFoldCharsInput(raw);
    const trimmed = raw.trim();
    if (!trimmed) return;
    const parsed = Number(trimmed);
    if (!Number.isFinite(parsed)) return;
    updatePastedTextFold({
      enabled: pastedTextFoldEnabled,
      charThreshold: parsed,
      lineThreshold: effectivePastedTextFold.lineThreshold
    });
  }

  function onPastedFoldCharsBlur(): void {
    const parsed = Number(pastedFoldCharsInput.trim());
    const normalized = Number.isFinite(parsed)
      ? Math.min(PASTED_TEXT_MAX_CHAR_THRESHOLD, Math.max(PASTED_TEXT_MIN_CHAR_THRESHOLD, Math.round(parsed)))
      : PASTED_TEXT_DEFAULT_CHAR_THRESHOLD;
    setPastedFoldCharsInput(String(normalized));
    updatePastedTextFold({
      enabled: pastedTextFoldEnabled,
      charThreshold: normalized,
      lineThreshold: effectivePastedTextFold.lineThreshold
    });
  }

  function onPastedFoldLinesChange(raw: string): void {
    setPastedFoldLinesInput(raw);
    const trimmed = raw.trim();
    if (!trimmed) return;
    const parsed = Number(trimmed);
    if (!Number.isFinite(parsed)) return;
    updatePastedTextFold({
      enabled: pastedTextFoldEnabled,
      charThreshold: effectivePastedTextFold.charThreshold,
      lineThreshold: parsed
    });
  }

  function onPastedFoldLinesBlur(): void {
    const parsed = Number(pastedFoldLinesInput.trim());
    const normalized = Number.isFinite(parsed)
      ? Math.min(PASTED_TEXT_MAX_LINE_THRESHOLD, Math.max(PASTED_TEXT_MIN_LINE_THRESHOLD, Math.round(parsed)))
      : PASTED_TEXT_DEFAULT_LINE_THRESHOLD;
    setPastedFoldLinesInput(String(normalized));
    updatePastedTextFold({
      enabled: pastedTextFoldEnabled,
      charThreshold: effectivePastedTextFold.charThreshold,
      lineThreshold: normalized
    });
  }

  function updateCompaction(next: CompactionSettings): void {
    patchSettings({ compaction: normalizeCompactionSettings(next) });
  }

  function toggleCompactionEnabled(enabled: boolean): void {
    updateCompaction({
      ...settings.compaction,
      enabled,
      mode: compactionMode
    });
  }

  function changeCompactionMode(mode: CompactionMode): void {
    const keepRecentTokens = settings.compaction?.keepRecentTokens;
    if (mode === "percent") {
      const pct = settings.compaction?.thresholdPercent ?? COMPACTION_DEFAULT_THRESHOLD_PERCENT;
      setCompactionPercentInput(String(pct));
      updateCompaction({ enabled: compactionEnabled, mode, thresholdPercent: pct, ...(keepRecentTokens !== undefined ? { keepRecentTokens } : {}) });
      return;
    }
    if (mode === "tokens") {
      const reserve = settings.compaction?.reserveTokens ?? COMPACTION_DEFAULT_RESERVE_TOKENS;
      setCompactionReserveInput(String(reserve));
      updateCompaction({ enabled: compactionEnabled, mode, reserveTokens: reserve, ...(keepRecentTokens !== undefined ? { keepRecentTokens } : {}) });
      return;
    }
    updateCompaction({ enabled: compactionEnabled, mode: "auto", ...(keepRecentTokens !== undefined ? { keepRecentTokens } : {}) });
  }

  function onCompactionPercentChange(raw: string): void {
    setCompactionPercentInput(raw);
    const trimmed = raw.trim();
    if (!trimmed) return;
    const parsed = Number(trimmed);
    if (!Number.isFinite(parsed)) return;
    updateCompaction({
      ...settings.compaction,
      enabled: compactionEnabled,
      mode: "percent",
      thresholdPercent: parsed
    });
  }

  function onCompactionPercentBlur(): void {
    const parsed = Number(compactionPercentInput.trim());
    const normalized = Number.isFinite(parsed)
      ? Math.min(COMPACTION_MAX_THRESHOLD_PERCENT, Math.max(COMPACTION_MIN_THRESHOLD_PERCENT, Math.round(parsed)))
      : COMPACTION_DEFAULT_THRESHOLD_PERCENT;
    setCompactionPercentInput(String(normalized));
    updateCompaction({ ...settings.compaction, enabled: compactionEnabled, mode: "percent", thresholdPercent: normalized });
  }

  function onCompactionReserveChange(raw: string): void {
    setCompactionReserveInput(raw);
    const trimmed = raw.trim();
    if (!trimmed) return;
    const parsed = Number(trimmed);
    if (!Number.isFinite(parsed) || parsed < 0) return;
    updateCompaction({
      ...settings.compaction,
      enabled: compactionEnabled,
      mode: "tokens",
      reserveTokens: parsed
    });
  }

  function onCompactionReserveBlur(): void {
    const parsed = Number(compactionReserveInput.trim());
    const normalized = Number.isFinite(parsed) && parsed >= 0 ? Math.round(parsed) : COMPACTION_DEFAULT_RESERVE_TOKENS;
    setCompactionReserveInput(String(normalized));
    updateCompaction({ ...settings.compaction, enabled: compactionEnabled, mode: "tokens", reserveTokens: normalized });
  }

  function onCompactionKeepRecentChange(raw: string): void {
    setCompactionKeepRecentInput(raw);
    const trimmed = raw.trim();
    if (!trimmed) {
      const rest = { ...settings.compaction, enabled: compactionEnabled, mode: compactionMode };
      delete rest.keepRecentTokens;
      updateCompaction(rest);
      return;
    }
    const parsed = Number(trimmed);
    if (!Number.isFinite(parsed) || parsed < 0) return;
    updateCompaction({
      ...settings.compaction,
      enabled: compactionEnabled,
      mode: compactionMode,
      keepRecentTokens: parsed
    });
  }

  function onCompactionKeepRecentBlur(): void {
    const trimmed = compactionKeepRecentInput.trim();
    if (!trimmed) {
      setCompactionKeepRecentInput("");
      return;
    }
    const parsed = Number(trimmed);
    if (!Number.isFinite(parsed) || parsed < 0) {
      setCompactionKeepRecentInput(settings.compaction?.keepRecentTokens !== undefined ? String(settings.compaction.keepRecentTokens) : "");
      return;
    }
    const normalized = Math.round(parsed);
    setCompactionKeepRecentInput(String(normalized));
    updateCompaction({ ...settings.compaction, enabled: compactionEnabled, mode: compactionMode, keepRecentTokens: normalized });
  }

  function patchSettings(patch: Partial<DesktopSettings>): void {
    useDesktopStore.setState({ settings: { ...settings, ...patch } });
  }

  /** 单个能力总闸开关（缺省启用，与运行时 `enabled !== false` 同一口径）。 */
  function capabilityEnabled(key: CapabilityKey): boolean {
    return settings[key]?.enabled !== false;
  }

  function toggleCapability(key: CapabilityKey, enabled: boolean): void {
    // 四个总闸形状一致（{ enabled }），Pick<DesktopSettings, CapabilityKey> 即它们；
    // 断言只是收窄 computed key，运行时无转换。**合并而不是替换**：ssh 上还挂着
    // autoTrustFingerprint 子开关，整对象覆盖会让「勾一下总闸」把它抹掉。
    const current = settings[key];
    patchSettings({ [key]: { ...current, enabled } } as Pick<DesktopSettings, CapabilityKey>);
  }

  /**
   * SSH 子开关：首次连接自动信任指纹（缺省 false）。
   *
   * 只动这一个键——开启后主机首次连接（人工面板与 AI 一视同仁）直接记录指纹并放行，
   * 不再弹确认卡；指纹一旦记录，之后变化仍会拒绝连接。
   */
  function toggleAutoTrustFingerprint(enabled: boolean): void {
    patchSettings({ ssh: { ...settings.ssh, autoTrustFingerprint: enabled } });
  }

  /**
   * SSH 子开关：允许 AI 输入密码（缺省 false）。
   *
   * 只动这一个键。开启后 `ssh_connect` 可带 password / rememberPassword（等同替用户
   * 在密码卡里输入）；关闭时 AI 传了密码会直接报错，而不是静默等用户。代价必须说清楚：
   * 密码会随工具参数留在会话记录里——模型得先拿到它才能传。
   */
  function toggleAllowAiPassword(enabled: boolean): void {
    patchSettings({ ssh: { ...settings.ssh, allowAiPassword: enabled } });
  }

  function patchComputerOption(patch: { livePreview?: boolean; codeMode?: boolean; groundingVlm?: boolean }): void {
    patchSettings({
      computer: {
        enabled: settings.computer?.enabled !== false,
        ...settings.computer,
        ...patch
      }
    });
  }

  function toggleAppGrantsPanel(): void {
    const next = !appGrantsExpanded;
    setAppGrantsExpanded(next);
    if (next) {
      void window.piDesktop.send({ type: "computer.appGrants.get" });
    }
  }

  function revokeAppGrant(appId: string): void {
    void window.piDesktop.send({ type: "computer.appGrants.revoke", appId });
  }

  function clearAllAppGrants(): void {
    void window.piDesktop.send({ type: "computer.appGrants.clear" });
  }

  async function saveJev(): Promise<void> {
    const slash = jevTextModel.indexOf("/");
    const textProvider = slash > 0 ? jevTextModel.slice(0, slash) : "";
    const textModelId = slash > 0 ? jevTextModel.slice(slash + 1) : "";
    if (jevEnabled && (!textProvider || !textModelId)) {
      setJevError("启用 Jev 前请先选择文本助手模型（用于给字段填值；Jev 本身只做选择）");
      return;
    }
    if (jevEnabled && !jevBaseUrl.trim()) {
      setJevError("请填写 TypeSafe 接口地址");
      return;
    }
    setJevSaving(true);
    setJevError(undefined);
    try {
      const steps = Math.min(100, Math.max(1, Math.round(Number(jevMaxSteps) || 30)));
      const jev: JevSettings = {
        enabled: jevEnabled,
        baseUrl: jevBaseUrl.trim() || "https://api.typesafe.ai/v1",
        model: jevModel.trim() || "jev-latest",
        textProvider,
        textModel: textModelId,
        maxSteps: steps,
        autoPilot: jevAutoPilot
      };
      await window.piDesktop.send({ type: "jev.save", jev, ...(jevApiKey.trim() ? { apiKey: jevApiKey.trim() } : {}) });
      if (jevApiKey.trim()) useDesktopStore.setState({ jevKeyConfigured: true });
      setJevApiKey("");
      patchSettings({ jev });
      // 已落盘 → 同步刷新父级回滚基线（见 onDraftCommitted 的注释）。
      onDraftCommitted({ ...settings, jev });
      setJevSaved(true);
      window.setTimeout(() => setJevSaved(false), 2500);
    } catch (error) {
      setJevError(error instanceof Error ? error.message : "保存 Jev 设置失败");
    } finally {
      setJevSaving(false);
    }
  }

  async function saveVision(): Promise<void> {
    const slash = visionModel.indexOf("/");
    const provider = slash > 0 ? visionModel.slice(0, slash) : "";
    const modelId = slash > 0 ? visionModel.slice(slash + 1) : "";
    if (visionEnabled && (!provider || !modelId)) {
      setVisionError("请先选择一个支持图片输入的模型");
      return;
    }
    setVisionSaving(true);
    setVisionError(undefined);
    try {
      const vision = { enabled: visionEnabled, provider, model: modelId, ...(visionPrompt.trim() ? { prompt: visionPrompt.trim() } : {}) };
      await window.piDesktop.send({ type: "vision.save", vision });
      // 已落盘 → 同步刷新父级回滚基线（与 Jev 保存同一口径）。
      onDraftCommitted({ ...settings, vision });
    } catch (error) {
      setVisionError(error instanceof Error ? error.message : "保存视觉识别设置失败");
    } finally {
      setVisionSaving(false);
    }
  }

  async function testJev(): Promise<void> {
    // 「测试连接」：发一次真实的 TypeSafe 决策请求（只读）。刻意不要求先勾「启用」——
    // 否则用户会卡在「不启用不能测、不测不敢启用」。草稿为空时由 utility 侧回落已保存值。
    useDesktopStore.setState({ jevTestStatus: "loading", jevTestMessage: undefined });
    try {
      await window.piDesktop.send({
        type: "jev.test",
        ...(jevBaseUrl.trim() ? { baseUrl: jevBaseUrl.trim() } : {}),
        ...(jevModel.trim() ? { model: jevModel.trim() } : {}),
        ...(jevApiKey.trim() ? { apiKey: jevApiKey.trim() } : {})
      });
    } catch (error) {
      // 命令通道本身报错（不是探测失败）：也落到同一个提示位上。
      useDesktopStore.setState({ jevTestStatus: "error", jevTestMessage: error instanceof Error ? error.message : "测试连接失败" });
    }
  }

  async function clearJevKey(): Promise<void> {
    try {
      await window.piDesktop.send({ type: "jev.clearKey" });
      useDesktopStore.setState({ jevKeyConfigured: false });
      setJevSaved(true);
      window.setTimeout(() => setJevSaved(false), 2500);
    } catch (error) {
      setJevError(error instanceof Error ? error.message : "清除密钥失败");
    }
  }

  // 默认工作区草稿直接进 store（随「保存通用设置」提交；取消则回滚父级的
  // initialSettingsRef——与旧实现一致）。
  async function chooseDefaultWorkspace(): Promise<void> {
    const path = await window.piDesktop.chooseWorkspace();
    if (path) patchSettings({ defaultWorkspace: path });
  }
  function resetDefaultWorkspace(): void {
    patchSettings({ defaultWorkspace: undefined });
  }

  function onSubmit(event: FormEvent): void {
    event.preventDefault();
    const nextSettings = structuredClone(settings);
    // 外观页的草稿（改到一半的主题 / 滑块 / CSS）不能跟着「保存通用设置」写进磁盘：
    // 只提交「已落盘外观」+ 本页自己负责的两个开关（展示思考过程 / 空态作品墙）。
    // 弹窗没开时 committedAppearance() 为 undefined = store 本身，行为与从前一致。
    const committed = committedAppearance();
    if (committed) {
      nextSettings.appearance = { ...committed, showThinking: settings.appearance.showThinking, showGalleryWall: settings.appearance.showGalleryWall };
    }
    nextSettings.compaction = normalizeCompactionSettings(nextSettings.compaction);
    nextSettings.pastedTextFold = normalizePastedTextFoldSettings(nextSettings.pastedTextFold);
    void window.piDesktop.send({ type: "settings.save", settings: { model: nextSettings.model, thinkingLevel: nextSettings.thinkingLevel, accessMode: nextSettings.accessMode, appearance: nextSettings.appearance, browser: nextSettings.browser, computer: nextSettings.computer, ssh: nextSettings.ssh, jev: nextSettings.jev, defaultWorkspace: nextSettings.defaultWorkspace, shortcuts: nextSettings.shortcuts, compaction: nextSettings.compaction, pastedTextFold: nextSettings.pastedTextFold } });
    // 通知父级「已保存」：父级负责 markSettingsSaved（刷新取消回滚基线），弹窗不自动关闭（2026-12-15）。
    onSaved(nextSettings);
    markGeneralSaved();
  }

  const jevStatus = !jevEnabled
    ? { label: "未启用", tone: "off" as const }
    : jevTestStatus === "loading"
      ? { label: "测试中…", tone: "busy" as const }
      : jevTestStatus === "error"
        ? { label: "连接异常", tone: "warn" as const }
        : jevTestStatus === "success"
          ? { label: "连接正常", tone: "ok" as const }
          : { label: "已启用", tone: "ok" as const };

  const visionSelectedModel = visionModelOptions.find((model) => `${model.provider}/${model.id}` === visionModel);
  const visionStatus = !visionEnabled
    ? { label: "未启用", tone: "off" as const }
    : visionSelectedModel
      ? { label: `已启用 · ${visionSelectedModel.name || visionSelectedModel.id}`, tone: "ok" as const }
      : { label: "已启用 · 待选模型", tone: "warn" as const };

  return (
    <form className="general-settings" data-pane="general-settings" onSubmit={onSubmit} onChange={clearGeneralSaved}>
      <header className="general-page-head">
        <span className="general-page-title">
          <strong>通用设置</strong>
          <small>管理新会话默认值、界面偏好、快捷键与全局能力总闸</small>
        </span>
        <div className="general-section-nav" role="navigation" aria-label="通用设置分区快捷跳转">
          <button type="button" className={activeAnchor === "basics" ? "active" : ""} onClick={() => jumpToSection("basics")}>基础</button>
          <button type="button" className={activeAnchor === "interface" ? "active" : ""} onClick={() => jumpToSection("interface")}>界面与快捷键</button>
          <button type="button" className={activeAnchor === "capabilities" ? "active" : ""} onClick={() => jumpToSection("capabilities")}>能力总闸</button>
          <button type="button" className={activeAnchor === "extensions" ? "active" : ""} onClick={() => jumpToSection("extensions")}>视觉与实验</button>
        </div>
      </header>

      <div className="general-settings-body">
        <div className="general-section-heading" ref={basicsSectionRef}>
          <span>基础配置</span>
          <small>修改后点击底部「保存通用设置」统一生效</small>
        </div>

        <section className="general-card" aria-label="对话与权限">
          <div className="general-card-head"><strong>对话与权限</strong><small>新会话的默认值；访问模式是全局权限轴</small></div>
          <div className="general-card-body">
            <div className="general-field-row">
              <label className="general-field general-field-wide"><span>全局默认模型</span><ModelSelect models={configuredModels} providers={providers} value={settings.model ? `${settings.model.provider}/${settings.model.id}` : ""} placeholder="请选择默认模型" onChange={(value) => { const slash = value.indexOf("/"); patchSettings({ model: slash > 0 ? { provider: value.slice(0, slash), id: value.slice(slash + 1) } : undefined }); }} /></label>
              <label className="general-field"><span>默认思考等级</span><select value={settings.thinkingLevel} onChange={(event) => patchSettings({ thinkingLevel: event.target.value as ThinkingLevel })}>{THINKING_LEVELS.map((level) => <option key={level} value={level}>{thinkingLevelLabels[level]}</option>)}</select></label>
              <label className="general-field"><span>访问模式</span><select value={settings.accessMode} onChange={(event) => patchSettings({ accessMode: event.target.value as AccessMode })}>{ACCESS_MODE_OPTIONS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}</select></label>
            </div>
            {settings.accessMode === "full" && <p className="general-warning">完全访问会允许 CA 直接执行命令并访问工作区外路径，请只在可信项目中使用。</p>}
            {settings.accessMode === "workspace" && <p className="general-hint">工作区内的文件写入会自动允许；bash 命令和工作区外路径仍会询问。</p>}
          </div>
        </section>

        <section className="general-card" aria-label="上下文自动压缩">
          <div className="general-card-head"><strong>上下文自动压缩</strong><small>接近模型窗口上限时自动摘要较早消息；保存后立即对活跃会话生效</small></div>
          <div className="general-card-body">
            <label className="general-switch-row">
              <span className="general-switch-icon"><Minimize2 size={13} /></span>
              <span className="general-switch-copy"><strong>启用自动压缩</strong><small>关闭后不再按阈值自动压缩，仍可随时手动发送 /compact</small></span>
              <input type="checkbox" className="general-switch" checked={compactionEnabled} onChange={(event) => toggleCompactionEnabled(event.target.checked)} />
            </label>
            {compactionEnabled && (
              <div className="general-field-row">
                <label className="general-field">
                  <span>触发方式</span>
                  <select value={compactionMode} onChange={(event) => changeCompactionMode(event.target.value as CompactionMode)}>
                    <option value="auto">跟随 Pi 默认（预留 16k tokens）</option>
                    <option value="percent">按窗口占比触发</option>
                    <option value="tokens">按固定预留空间触发</option>
                  </select>
                  <small>{compactionMode === "auto" ? "沿用 Pi SDK / ~/.pi/agent/settings.json 原生配置" : compactionMode === "percent" ? "按当前模型上下文窗口比例自动换算阈值，适配 64k–1M 模型" : "按固定预留 token 计算：contextWindow − 预留空间"}</small>
                </label>
                {compactionMode === "percent" && (
                  <label className="general-field">
                    <span>触发占比（%）</span>
                    <input
                      inputMode="numeric"
                      value={compactionPercentInput}
                      placeholder={String(COMPACTION_DEFAULT_THRESHOLD_PERCENT)}
                      onChange={(event) => onCompactionPercentChange(event.target.value)}
                      onBlur={onCompactionPercentBlur}
                    />
                    <small>{`${COMPACTION_MIN_THRESHOLD_PERCENT}–${COMPACTION_MAX_THRESHOLD_PERCENT}%；当前 ${settings.compaction?.thresholdPercent ?? COMPACTION_DEFAULT_THRESHOLD_PERCENT}%：200k 窗口约在 ${Math.round(200 * (settings.compaction?.thresholdPercent ?? COMPACTION_DEFAULT_THRESHOLD_PERCENT) / 100)}k、1M 窗口约在 ${Math.round(1000 * (settings.compaction?.thresholdPercent ?? COMPACTION_DEFAULT_THRESHOLD_PERCENT) / 100)}k 触发`}</small>
                  </label>
                )}
                {compactionMode === "tokens" && (
                  <label className="general-field">
                    <span>预留空间（tokens）</span>
                    <input
                      inputMode="numeric"
                      value={compactionReserveInput}
                      placeholder={String(COMPACTION_DEFAULT_RESERVE_TOKENS)}
                      onChange={(event) => onCompactionReserveChange(event.target.value)}
                      onBlur={onCompactionReserveBlur}
                    />
                    <small>填大触发更早；小窗口模型会自动保留至少 10% 可用空间防反复压缩</small>
                  </label>
                )}
                <label className="general-field">
                  <span>保留最近上下文（tokens，可选）</span>
                  <input
                    inputMode="numeric"
                    value={compactionKeepRecentInput}
                    placeholder={`留空沿用 Pi 默认（${COMPACTION_DEFAULT_KEEP_RECENT_TOKENS}）`}
                    onChange={(event) => onCompactionKeepRecentChange(event.target.value)}
                    onBlur={onCompactionKeepRecentBlur}
                  />
                  <small>压缩时尽量保留的最近原文长度，自动压缩与手动 /compact 均生效</small>
                </label>
              </div>
            )}
          </div>
        </section>

        <section className="general-card" aria-label="默认工作区">
          <div className="general-card-head"><strong>默认工作区</strong><small>没有选择过工作区的助手，所有话题都落在这里</small></div>
          <div className="general-card-body">
            <p className="general-hint">未自定义时使用内置目录 workspace-default，开箱即可对话；已选过工作区的助手仍各自记忆、互不影响。</p>
            <div className="general-workspace-row">
              <code className="general-workspace-path" title={settings.defaultWorkspace ?? undefined}>{settings.defaultWorkspace ?? "未自定义（使用内置目录）"}</code>
              <span className="general-workspace-actions">
                <button className="secondary-button compact-button" type="button" onClick={() => void chooseDefaultWorkspace()}><FolderOpen size={13} />选择文件夹</button>
                <button className="secondary-button compact-button" type="button" disabled={!settings.defaultWorkspace} onClick={resetDefaultWorkspace}><RotateCcw size={13} />恢复默认</button>
              </span>
            </div>
          </div>
        </section>

        <div className="general-section-heading" ref={interfaceSectionRef}>
          <span>界面与快捷键</span>
          <small>主题样式请在左栏「外观」中调整</small>
        </div>

        <section className="general-card" aria-label="界面">
          <div className="general-card-head"><strong>界面</strong><small>外观主题在「外观」页；这里只管对话过程与空态的展示开关</small></div>
          <div className="general-card-body">
            <label className="general-switch-row">
              <span className="general-switch-icon"><Bot size={13} /></span>
              <span className="general-switch-copy"><strong>展示思考过程</strong><small>在时间线里展开模型的思考段落</small></span>
              <input type="checkbox" className="general-switch" checked={settings.appearance.showThinking} onChange={(event) => patchSettings({ appearance: { ...settings.appearance, showThinking: event.target.checked } })} />
            </label>
            <label className="general-switch-row">
              <span className="general-switch-icon"><LayoutGrid size={13} /></span>
              <span className="general-switch-copy"><strong>空态展示作品墙</strong><small>新话题的空白首页里显示作品墙；关掉退回「今天想开发什么？」，顶栏「作品」下拉入口不变</small></span>
              {/* 缺省 = 展示（与运行时 showGalleryWallLanding 同一口径）：老配置里没这个字段，开关必须显示为开。 */}
              <input type="checkbox" className="general-switch" checked={settings.appearance.showGalleryWall !== false} onChange={(event) => patchSettings({ appearance: { ...settings.appearance, showGalleryWall: event.target.checked } })} />
            </label>
            <label className="general-switch-row">
              <span className="general-switch-icon"><FileText size={13} /></span>
              <span className="general-switch-copy"><strong>粘贴长文本自动折叠</strong><small>粘贴文字超过设定字数或行数时折叠为行内小文档附件，点击可展开继续编辑</small></span>
              <input type="checkbox" className="general-switch" aria-label="粘贴长文本自动折叠" checked={pastedTextFoldEnabled} onChange={(event) => togglePastedTextFoldEnabled(event.target.checked)} />
            </label>
            {pastedTextFoldEnabled && (
              <div className="general-field-row">
                <label className="general-field">
                  <span>折叠字数阈值（字符）</span>
                  <input
                    inputMode="numeric"
                    aria-label="折叠字数阈值"
                    value={pastedFoldCharsInput}
                    placeholder={String(PASTED_TEXT_DEFAULT_CHAR_THRESHOLD)}
                    onChange={(event) => onPastedFoldCharsChange(event.target.value)}
                    onBlur={onPastedFoldCharsBlur}
                  />
                  <small>{`${PASTED_TEXT_MIN_CHAR_THRESHOLD}–${PASTED_TEXT_MAX_CHAR_THRESHOLD} 字，默认 ${PASTED_TEXT_DEFAULT_CHAR_THRESHOLD} 字`}</small>
                </label>
                <label className="general-field">
                  <span>折叠行数阈值（行）</span>
                  <input
                    inputMode="numeric"
                    aria-label="折叠行数阈值"
                    value={pastedFoldLinesInput}
                    placeholder={String(PASTED_TEXT_DEFAULT_LINE_THRESHOLD)}
                    onChange={(event) => onPastedFoldLinesChange(event.target.value)}
                    onBlur={onPastedFoldLinesBlur}
                  />
                  <small>{`${PASTED_TEXT_MIN_LINE_THRESHOLD}–${PASTED_TEXT_MAX_LINE_THRESHOLD} 行，默认 ${PASTED_TEXT_DEFAULT_LINE_THRESHOLD} 行；字数或行数满足任一即折叠`}</small>
                </label>
              </div>
            )}
          </div>
        </section>

        <section className="general-card" aria-label="快捷键">
          <div className="general-card-head"><strong>快捷键</strong><small>窗口内直接生效，命令面板里也显示同一组按键</small></div>
          <div className="general-card-body">
            {WINDOW_SHORTCUT_ROWS.map((row) => {
              const Icon = row.icon;
              return (
                <div className="general-shortcut-row" key={row.command}>
                  <span className="general-switch-icon"><Icon size={13} /></span>
                  <span className="general-switch-copy"><strong>{row.title}</strong><small>{row.hint}</small></span>
                  <kbd className="general-shortcut-key">{APP_SHORTCUT_LABELS[row.command]}</kbd>
                </div>
              );
            })}
            <label className="general-switch-row">
              <span className="general-switch-icon"><Keyboard size={13} /></span>
              <span className="general-switch-copy"><strong>全局快捷键</strong><small>在任意应用里按 {PALETTE_HOTKEY_LABEL} 呼出命令面板；被其他软件占用时会在保存后提示，关掉即注销</small></span>
              {/* 固定加速键 + 开关：白名单之外的值一律无效（见 shared/shortcuts.ts）。 */}
              <input
                type="checkbox"
                className="general-switch"
                checked={settings.shortcuts?.paletteHotkey === PALETTE_HOTKEY}
                onChange={(event) => patchSettings({ shortcuts: event.target.checked ? { paletteHotkey: PALETTE_HOTKEY } : undefined })}
              />
            </label>
          </div>
        </section>

        <div className="general-section-heading" ref={capabilitiesSectionRef}>
          <span>能力总闸与安全</span>
          <small>控制内置高权限工具族是否允许注入会话</small>
        </div>

        <section className="general-card" aria-label="能力总闸">
          <div className="general-card-head"><strong>能力总闸</strong><small>关掉即从活动集摘除该族工具；会话级开关独立于此</small></div>
          <div className="general-card-body">
            {CAPABILITY_SWITCHES.map(({ key, title, hint, icon: Icon }) => (
              <Fragment key={key}>
                <label className="general-switch-row" title={`总闸：关掉后${title}工具不再注入任何会话`}>
                  <span className="general-switch-icon"><Icon size={13} /></span>
                  <span className="general-switch-copy"><strong>{title}</strong><small>{hint}</small></span>
                  <input type="checkbox" className="general-switch" data-control="capability-switch" data-capability={key} checked={capabilityEnabled(key)} onChange={(event) => toggleCapability(key, event.target.checked)} />
                </label>
                {/* SSH 子开关必须紧跟 SSH 总闸行：挂在列表末尾时会坠在「设计模式」
                    下面，缩进的卡片看着像没对齐（2026-10-20 用户报的 ui bug）。 */}
                {key === "ssh" && (
                  <label className="general-switch-row general-subswitch" title="开启后连接新主机会直接记录并信任其指纹（含 AI 触发的连接），不再弹确认卡；指纹记录后若发生变化仍会拒绝连接（防中间人）。">
                    <span className="general-switch-icon"><ShieldCheck size={13} /></span>
                    <span className="general-switch-copy"><strong>首次连接自动信任指纹</strong><small>新主机直接记录指纹、不弹确认卡（含 AI 连接）；指纹变化仍拒绝</small></span>
                    <input type="checkbox" className="general-switch" data-control="ssh-auto-trust" checked={settings.ssh?.autoTrustFingerprint === true} onChange={(event) => toggleAutoTrustFingerprint(event.target.checked)} />
                  </label>
                )}
                {/* 「允许 AI 输入密码」缺省关：密码会随工具参数留在会话记录里，所以文案必须把
                    代价说在开关旁边（关着时 AI 传密码直接报错，不会静默降级成弹卡）。 */}
                {key === "ssh" && (
                  <label className="general-switch-row general-subswitch" title="开启后 AI 调用 ssh_connect 可直接带密码连接（等于替你在密码卡里输入），并可要求「记住密码」（加密保存在本机主机配置）；密码会随工具参数留在会话记录里。默认关闭：关闭时 AI 传密码会直接报错。">
                    <span className="general-switch-icon"><KeyRound size={13} /></span>
                    <span className="general-switch-copy"><strong>允许 AI 输入密码</strong><small>ssh_connect 可直接带密码（等同替你填密码卡）；密码会留在会话记录里</small></span>
                    <input type="checkbox" className="general-switch" data-control="ssh-ai-password" checked={settings.ssh?.allowAiPassword === true} onChange={(event) => toggleAllowAiPassword(event.target.checked)} />
                  </label>
                )}
                {/* 电脑控制 M3 增强开关与按应用持久化授权子面板：紧跟在「电脑控制」总闸行下方 */}
                {key === "computer" && (
                  <>
                    <div className="general-subpanel general-computer-m3-panel">
                      <label className="general-m3-option" title="AI 在后台操作被遮住的桌面窗口时，在应用内悬浮小窗实时预览进度（纯本地画中画，不耗模型 Token、不破坏前缀缓存）">
                        <span className="general-m3-copy">
                          <strong>后台窗口实时画中画预览</strong>
                          <small>后台操控窗口时浮出可拖拽/缩放的实时小窗（不耗模型 Token）</small>
                        </span>
                        <input
                          type="checkbox"
                          className="general-switch"
                          data-control="computer-live-preview"
                          checked={settings.computer?.livePreview !== false}
                          onChange={(event) => patchComputerOption({ livePreview: event.target.checked })}
                        />
                      </label>
                      <label className="general-m3-option" title="默认关闭。开启后在电脑控制会话额外注入 computer_run_code 持久 JS 编排工具，可用单段脚本批量过滤 UIA 节点并循环执行（仍严格走按应用权限门）">
                        <span className="general-m3-copy">
                          <strong>代码编排模式（computer_run_code）</strong>
                          <small>长流程/表格遍历用单段 JS 脚本批量跑完，显著省轮次与 Token（强模型推荐）</small>
                        </span>
                        <input
                          type="checkbox"
                          className="general-switch"
                          data-control="computer-code-mode"
                          checked={settings.computer?.codeMode === true}
                          onChange={(event) => patchComputerOption({ codeMode: event.target.checked })}
                        />
                      </label>
                      <label className="general-m3-option" title="默认关闭。当 UIA 与系统离线 OCR 均无法定位无文字纯图标或 Canvas 元素时，自动借已配置的多模态视觉模型返回 0..999 精准坐标">
                        <span className="general-m3-copy">
                          <strong>Grounding VLM 视觉坐标路由</strong>
                          <small>无 UIA 且无文字的纯图标/Canvas 自动借视觉模型定位 0..999 坐标</small>
                        </span>
                        <input
                          type="checkbox"
                          className="general-switch"
                          data-control="computer-grounding-vlm"
                          checked={settings.computer?.groundingVlm === true}
                          onChange={(event) => patchComputerOption({ groundingVlm: event.target.checked })}
                        />
                      </label>
                    </div>
                    <div className={appGrantsExpanded ? "general-subpanel expanded" : "general-subpanel"}>
                    <button
                      type="button"
                      className="general-subpanel-toggle"
                      data-control="computer-app-grants-toggle"
                      aria-expanded={appGrantsExpanded}
                      onClick={toggleAppGrantsPanel}
                    >
                      <span className="general-switch-icon"><ShieldCheck size={13} /></span>
                      <span className="general-switch-copy">
                        <strong>已记忆的桌面应用授权</strong>
                        <small>首次访问应用点「始终允许 / 始终禁止」后会记在这里，可随时撤销</small>
                      </span>
                      {computerAppGrants && computerAppGrants.length > 0 && (
                        <em className="general-jev-badge ok">{computerAppGrants.length} 个</em>
                      )}
                      <ChevronDown size={13} className={appGrantsExpanded ? "chevron" : "chevron collapsed"} />
                    </button>
                    {appGrantsExpanded && (
                      <div className="general-subpanel-body">
                        {computerAppGrants === undefined ? (
                          <p className="general-app-grants-empty">正在读取已保存的应用授权…</p>
                        ) : computerAppGrants.length === 0 ? (
                          <p className="general-app-grants-empty">
                            暂无已记住的桌面应用授权。AI 首次尝试观察或操作某个窗口时会弹出授权卡，选择「始终允许」或「始终禁止」后将出现在此处。
                          </p>
                        ) : (
                          <>
                            <ul className="general-app-grants-list">
                              {computerAppGrants.map((grant) => (
                                <li key={grant.appId} className="general-app-grant-row">
                                  <span className="general-app-grant-icon">
                                    {grant.iconDataUrl ? (
                                      <img src={grant.iconDataUrl} alt="" width={20} height={20} />
                                    ) : (
                                      <Monitor size={13} />
                                    )}
                                  </span>
                                  <span className="general-app-grant-copy">
                                    <strong>{grant.appName}</strong>
                                    <small title={grant.exePath || grant.appId}>{grant.exePath || grant.appId}</small>
                                  </span>
                                  <em className={grant.decision === "allow" ? "general-jev-badge ok" : "general-jev-badge warn"}>
                                    {grant.decision === "allow" ? "始终允许" : "始终禁止"}
                                  </em>
                                  <button
                                    type="button"
                                    className="ghost-button compact-button general-app-grant-revoke"
                                    data-control="computer-app-grant-revoke"
                                    title="移除记录，下次访问此应用将重新询问"
                                    onClick={() => revokeAppGrant(grant.appId)}
                                  >
                                    撤销
                                  </button>
                                </li>
                              ))}
                            </ul>
                            <div className="general-app-grants-foot">
                              <small>撤销后立即生效（含已打开的会话），下次访问重新弹出授权卡</small>
                              <button
                                type="button"
                                className="ghost-button danger compact-button"
                                data-control="computer-app-grants-clear"
                                onClick={clearAllAppGrants}
                              >
                                <Trash2 size={12} />全部清除
                              </button>
                            </div>
                          </>
                        )}
                      </div>
                    )}
                    </div>
                  </>
                )}
              </Fragment>
            ))}
          </div>
        </section>

        <div className="general-section-heading" ref={extensionsSectionRef}>
          <span>视觉兜底与实验功能</span>
          <small>下列两项各自独立保存，不受底部「保存通用设置」影响</small>
        </div>

        <section className={visionExpanded ? "general-card general-card-collapsible general-card-vision expanded" : "general-card general-card-collapsible general-card-vision"} aria-label="视觉识别（图片兜底）">
          <div className="general-card-head general-collapsible-head">
            <button type="button" className="general-collapsible-toggle general-vision-toggle" aria-expanded={visionExpanded} onClick={() => setVisionExpanded((open) => !open)}>
              <ChevronDown size={14} className={visionExpanded ? "chevron" : "chevron collapsed"} />
              <strong>视觉识别（图片兜底）</strong>
              <em className={`general-jev-badge ${visionStatus.tone}`}>{visionStatus.label}</em>
            </button>
            <label className="checkbox-setting general-vision-switch" title="对话模型不支持图片输入时，交由指定多模态模型代为识图">
              <input
                type="checkbox"
                checked={visionEnabled}
                onChange={(event) => {
                  const next = event.target.checked;
                  setVisionEnabled(next);
                  if (next) setVisionExpanded(true);
                }}
              />启用
            </label>
          </div>
          {visionExpanded && (
            <div className="general-card-body">
              <p className="general-hint">全局项：对话模型不支持图片输入时，发送的图片交给这里选的多模态模型识别，结果以文本交给对话模型。</p>
              <div className="general-field-row">
                <label className="general-field"><span>视觉模型</span><ModelSelect models={visionModelOptions} providers={providers} value={visionModel} disabled={visionModelOptions.length === 0} emptyMessage="暂无已配置的多模态模型" placeholder="请选择视觉模型" onChange={setVisionModel} /><small>只列已配置且支持图片输入的模型</small></label>
                <label className="general-field general-field-wide"><span>识别提示词（可选）</span><textarea rows={3} value={visionPrompt} placeholder="留空使用默认提示词：转写图中文字、描述物体、布局与配色等" onChange={(event) => setVisionPrompt(event.target.value)} /></label>
              </div>
              {visionError && <p className="form-error general-form-error">{visionError}</p>}
              <div className="general-card-footer">
                <button className="primary-button compact-button" type="button" disabled={visionSaving} onClick={() => void saveVision()}>{visionSaving ? "正在保存" : "保存视觉识别设置"}</button>
                <small>独立保存，不受「保存通用设置」影响</small>
              </div>
            </div>
          )}
        </section>

        <section className={jevExpanded ? "general-card general-card-collapsible general-card-jev expanded" : "general-card general-card-collapsible general-card-jev"} aria-label="Jev 快速决策">
          <div className="general-card-head jev-head">
            <button type="button" className="general-jev-toggle" data-control="jev-expand" aria-expanded={jevExpanded} onClick={() => setJevExpanded((open) => !open)}>
              <ChevronDown size={14} className={jevExpanded ? "chevron" : "chevron collapsed"} />
              <strong>Jev 快速决策</strong>
              <em className="general-jev-badge experimental">实验性</em>
              <em className={jevExpanded ? "general-jev-badge" : `general-jev-badge ${jevStatus.tone}`}>{jevStatus.label}</em>
            </button>
            <label className="checkbox-setting general-jev-switch" title="总闸：关闭时不注入任何工具、不读密钥、不产生请求">
              <input type="checkbox" checked={jevEnabled} onChange={(event) => setJevEnabled(event.target.checked)} />启用 browser_jev_run
            </label>
          </div>
          {jevExpanded && (
            <div className="general-card-body">
              <p className="general-hint">由 Jev（TypeSafe）逐轮决策、主模型只给一次目标，在内置浏览器里连续操作页面。它需要一个能访问的 TypeSafe 端点；<strong>内网环境通常没有，请保持关闭</strong>。关闭时不注入任何工具、不读密钥、不产生请求。</p>
              <div className="general-field-row">
                <label className="general-field"><span>TypeSafe 接口地址</span><input value={jevBaseUrl} placeholder="https://api.typesafe.ai/v1" spellCheck={false} onChange={(event) => setJevBaseUrl(event.target.value)} /><small>含 /v1；也可填自建网关（如 Vercel AI Gateway 的 /typesafe/v1）</small></label>
                <label className="general-field"><span>Jev 模型</span><input value={jevModel} placeholder="jev-latest" spellCheck={false} onChange={(event) => setJevModel(event.target.value)} /><small>可固定版本，例如 jev-1.13.0</small></label>
                <label className="general-field"><span>单次步数上限</span><input inputMode="numeric" value={jevMaxSteps} placeholder="30" onChange={(event) => setJevMaxSteps(event.target.value)} /><small>1–100，默认 30；达到上限会把页面现状交回模型</small></label>
              </div>
              <div className="general-field-row">
                <label className="general-field general-field-wide"><span>文本助手模型</span><ModelSelect models={configuredModels} providers={providers} value={jevTextModel} emptyMessage="暂无已配置模型" placeholder="请选择用于给字段填值的模型" onChange={setJevTextModel} /><small>Jev 只做选择，字段值由这个模型生成（走已配置的模型服务）</small></label>
                <label className="general-field"><span>TypeSafe API Key</span><input type="password" value={jevApiKey} autoComplete="off" placeholder={jevKeyConfigured ? "已保存，留空则继续使用" : "请输入 API 密钥（存本机加密凭据，不进配置文件）"} onChange={(event) => setJevApiKey(event.target.value)} /></label>
              </div>
              <label className="checkbox-setting general-jev-autopilot" title="关闭后每走一步就把控制权交回主模型（不会自动连跑）">
                <input type="checkbox" checked={jevAutoPilot} onChange={(event) => setJevAutoPilot(event.target.checked)} />自动驾驶（连续执行到完成/阻塞；关闭则一次只走一步）
              </label>
              {jevError && <p className="form-error general-form-error">{jevError}</p>}
              {jevTestStatus !== "idle" && <p className={jevTestStatus === "error" ? "form-error jev-test-result" : "form-hint jev-test-result"} data-role="jev-test-result">{jevTestStatus === "loading" ? "正在连接 TypeSafe…" : jevTestMessage}</p>}
              <div className="general-jev-footer">
                <button className="primary-button compact-button" type="button" disabled={jevSaving} onClick={() => void saveJev()}>{jevSaving ? "正在保存" : "保存 Jev 设置"}</button>
                <button className="secondary-button compact-button" type="button" data-control="jev-test" disabled={jevTestStatus === "loading"} onClick={() => void testJev()}>{jevTestStatus === "loading" ? "测试中" : "测试连接"}</button>
                <button className="secondary-button compact-button" type="button" disabled={!jevKeyConfigured} onClick={() => void clearJevKey()}>清除密钥</button>
                {jevSaved && <span className="form-hint">已保存</span>}
              </div>
            </div>
          )}
        </section>
      </div>

      <footer className="general-settings-footer">
        <span className="general-footer-note">{generalSaved && <span className="settings-saved-hint" data-role="saved-hint"><Check size={13} aria-hidden="true" />已保存</span>}基础配置、界面与快捷键、能力总闸随此处统一保存</span>
        <div className="general-footer-actions">
          <button type="button" className="secondary-button" onClick={onCancel}>取消</button>
          <button className="primary-button" type="submit">保存通用设置</button>
        </div>
      </footer>
    </form>
  );
}
