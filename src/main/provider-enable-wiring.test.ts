import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * 「内置服务启用开关」的接线契约（2026-12-09）。
 *
 * 需求：内置服务（`custom: false`）**默认关闭**；关闭时无论其内部模型是否勾选，
 * 该服务分组在**所有**模型选择入口都不出现、不可选。
 *
 * 为什么用源码断言而不是运行时：入口散落在渲染端十来个组件 + 主进程/utility/远端桥
 * 四层，`pi-runtime.ts` / `index.ts` 是进程入口（依赖 `process.parentPort` / Electron），
 * 单测里 import 不了。漏掉任何一处的表现都是**静默**的——用户关掉了服务，某个下拉里
 * 却还选得到它的模型。这里把「过滤条件必须含 providerEnabled」逐个钉死，新增选择入口
 * 时这个测试会红，而不是等用户发现。
 *
 * 行尾：本地 LF / CI 检出 CRLF，读入即归一化（同 settings-save-contract 的做法）。
 */
const read = (relative: string): string => readFileSync(join(__dirname, relative), "utf8").replace(/\r\n?/gu, "\n");

const runtime = read("pi-runtime.ts");
const index = read("index.ts");
const remoteBridge = read("remote-bridge.ts");
const catalog = read("model-catalog.ts");
const settings = read("settings.ts");

/** 渲染端所有「挑模型给下拉/菜单」的组件。 */
const rendererFiles = {
  app: read("../renderer/src/App.tsx"),
  conversationPane: read("../renderer/src/ConversationPane.tsx"),
  general: read("../renderer/src/GeneralSettings.tsx"),
  agent: read("../renderer/src/AgentSettings.tsx"),
  subagent: read("../renderer/src/SubagentSettings.tsx"),
  personal: read("../renderer/src/PersonalSettings.tsx"),
  automationSettings: read("../renderer/src/AutomationSettings.tsx"),
  automationDispatch: read("../renderer/src/AutomationDispatchDialog.tsx"),
  questionPanel: read("../renderer/src/components/QuestionPanel.tsx"),
  galleryDialogs: read("../renderer/src/components/GalleryDialogs.tsx"),
  modelList: read("../renderer/src/lib/model-list.ts")
};

describe("内置服务启用开关：目录与设置口径", () => {
  it("目录逐条下发服务开关（停用服务的模型整组标 providerEnabled:false）", () => {
    expect(catalog).toContain("export function isProviderEnabled(");
    expect(catalog).toContain("...(isProviderEnabled(model.provider, providers) ? {} : { providerEnabled: false })");
  });

  it("模型可用性判定先过服务开关（模型自身勾选不能绕过）", () => {
    const body = catalog.slice(catalog.indexOf("export function isModelEnabled("), catalog.indexOf("export function pickFallbackModel("));
    expect(body).toContain("if (!isProviderEnabled(providerId, providers)) return false;");
  });

  it("内置服务缺省关闭：只有显式 true 才落键（migrateSettings 唯一读入口）", () => {
    expect(settings).toContain("...(provider.custom === false && provider.enabled === true ? { enabled: true as const } : {})");
  });

  it("刷新目录时把服务开关一并下发（设置页左栏徽标）", () => {
    expect(runtime).toContain("enabled: isProviderEnabled(provider.id, settings?.providers)");
  });
});

describe("内置服务启用开关：渲染端每一个模型选择入口", () => {
  it("统一过滤函数同时剔除停用模型与停用服务", () => {
    expect(rendererFiles.modelList).toContain("model.enabled !== false && model.providerEnabled !== false");
  });

  it("所有走 selectableCatalogModels 的入口都经它过滤", () => {
    // 这些文件必须各自调用 selectableCatalogModels（而不是自己写 filter）。
    for (const [label, source] of Object.entries({
      app: rendererFiles.app,
      conversationPane: rendererFiles.conversationPane,
      general: rendererFiles.general,
      subagent: rendererFiles.subagent,
      personal: rendererFiles.personal,
      automationSettings: rendererFiles.automationSettings,
      automationDispatch: rendererFiles.automationDispatch,
      questionPanel: rendererFiles.questionPanel
    })) {
      expect(source, `${label} 没有走 selectableCatalogModels`).toContain("selectableCatalogModels(");
    }
  });

  it("自己写 filter 的入口也必须带上服务开关", () => {
    // 这三处历史上直接 filter（没走统一函数），是漏掉的高危点。
    expect(rendererFiles.agent).toContain("model.configured && model.enabled !== false && model.providerEnabled !== false");
    expect(rendererFiles.galleryDialogs.match(/item\.configured && item\.enabled !== false && item\.providerEnabled !== false/gu)?.length).toBe(2);
    expect(rendererFiles.conversationPane).toContain("item.configured && item.imageInput && item.enabled !== false && item.providerEnabled !== false");
  });
});

describe("内置服务启用开关：主进程 / utility / 远端", () => {
  it("面板 AI 与远端桥的模型列表都剔除停用服务", () => {
    expect(index).toContain("item.configured && item.enabled !== false && item.providerEnabled !== false");
    expect(remoteBridge).toContain("m.configured && m.enabled !== false && m.providerEnabled !== false");
  });

  it("model.select 是最后一道闸：停用服务的模型直接拒绝", () => {
    const body = runtime.slice(runtime.indexOf('case "model.select":'), runtime.indexOf('case "thinking.select":'));
    expect(body).toContain("if (!isModelEnabled(command.provider, command.id, settings?.providers))");
  });

  it("会话恢复 / 新建不得静默沿用停用服务的模型", () => {
    // 应用侧解析出的模型先过可见性，不合格落 undefined 交给 Pi 兜底；
    // Pi 兜底落位的模型再过一道，不合格就地切到可见模型。
    expect(runtime).toContain("const usableRequestedModel = requestedModel && isModelEnabled(requestedModel.provider, requestedModel.id, settings?.providers)");
    expect(runtime).toContain("if (result.session.model && !isModelEnabled(result.session.model.provider, result.session.model.id, settings?.providers))");
  });

  it("保存内置服务时按服务开关落位（停用 = 全部模型不可用）", () => {
    const body = runtime.slice(runtime.indexOf('case "provider.models.save":'), runtime.indexOf('case "provider.delete":'));
    expect(body).toContain("const providerEnabled = isProviderEnabled(command.provider.id, settings?.providers)");
    expect(body).toContain("pruneDisabledModelRefs(settings, command.provider.id, command.provider.models, providerEnabled)");
    // 主进程落盘侧同口径。
    expect(index).toContain("pruneDisabledModelRefs(settings, command.provider.id, command.provider.models, isProviderEnabled(command.provider.id, settings.providers))");
  });

  it("auth.set 只在服务已启用时才自动落位模型（填密钥 ≠ 启用服务）", () => {
    const body = runtime.slice(runtime.indexOf('case "auth.set":'), runtime.indexOf('case "provider.save":'));
    expect(body).toContain("const first = isProviderEnabled(command.provider, settings?.providers)");
    expect(body).toContain(".find((model) => isModelEnabled(command.provider, model.id, settings?.providers))");
  });
});

describe("内置服务启用开关：设置页 UI", () => {
  const modelSettings = read("../renderer/src/ModelSettings.tsx");

  it("内置服务显示启用开关，自定义服务不显示", () => {
    expect(modelSettings).toContain('data-control="model-provider-enable"');
    expect(modelSettings).toContain("{!isCustomProvider && (");
    expect(modelSettings).toContain("setBuiltinProviderEnabled(event.target.checked)");
  });

  it("开关读写乐观副本并随保存落盘（内置条目带 enabled）", () => {
    expect(modelSettings).toContain("const builtinEnabled = isCustomProvider || selectedProvider?.enabled === true;");
    expect(modelSettings).toContain("...(builtinEnabled ? { enabled: true as const } : {})");
  });

  it("停用时模型卡置灰并给出说明", () => {
    expect(modelSettings).toContain("is-provider-disabled");
    expect(modelSettings).toContain("该服务当前已停用");
  });

  it("左栏内置服务条目标出「已停用」", () => {
    expect(modelSettings).toContain('data-provider-enabled={entry.custom ? undefined : entry.enabled ? "true" : "false"}');
    expect(modelSettings).toContain('<em className="model-rail-badge off">已停用</em>');
  });
});
