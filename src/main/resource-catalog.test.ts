import { describe, expect, it } from "vitest";
import type { McpServerSummary, SkillSummary } from "../shared/protocol.js";
import { buildResourceCatalog, emptyResourceCatalog } from "./resource-catalog.js";

describe("buildResourceCatalog", () => {
  it("returns an empty catalog when no providers are given", () => {
    expect(buildResourceCatalog({})).toEqual({
      skills: [],
      commands: [],
      mcpServers: [],
      todos: [],
      memory: [],
      subagents: [],
      hooks: [],
      hooksEnabled: true,
      automation: [],
      automationRuns: [],
      gallery: [],
      diagnostics: []
    });
  });

  it("passes through skills, mcp servers and diagnostics", () => {
    const skill: SkillSummary = {
      id: "skill:abc",
      name: "review",
      description: "Review code",
      source: "用户资源",
      scope: "global",
      defaultEnabled: true,
      enabled: true,
      toggleable: true,
      disableModelInvocation: false
    };
    const server: McpServerSummary = {
      name: "context7",
      scope: "project",
      transport: "stdio",
      command: "npx",
      status: "connected",
      toolCount: 3,
      disabled: false
    };

    const catalog = buildResourceCatalog({ skills: [skill], mcpServers: [server], diagnostics: ["boom"] });

    expect(catalog.skills).toEqual([skill]);
    expect(catalog.mcpServers).toEqual([server]);
    expect(catalog.diagnostics).toEqual(["boom"]);
  });

  it("clones inputs so later mutation does not leak into the catalog", () => {
    const skills: SkillSummary[] = [{
      id: "skill:x",
      name: "x",
      description: "d",
      source: "s",
      scope: "global",
      defaultEnabled: true,
      enabled: true,
      toggleable: true,
      disableModelInvocation: false
    }];
    const catalog = buildResourceCatalog({ skills });
    skills.push({ ...skills[0]!, id: "skill:y" });

    expect(catalog.skills).toHaveLength(1);
  });

  it("passes through and clones allSkills only when provided", () => {
    const projectSkill: SkillSummary = {
      id: "skill:proj",
      name: "CA 发版",
      description: "发版流程",
      source: "当前项目",
      scope: "project",
      workspacePath: "D:/Utools插件/PiDesktop",
      defaultEnabled: true,
      enabled: true,
      toggleable: true,
      disableModelInvocation: false
    };
    const allSkills = [projectSkill];
    const catalog = buildResourceCatalog({ skills: [], allSkills });
    allSkills.push({ ...projectSkill, id: "skill:proj-2" });

    expect(catalog.allSkills).toEqual([projectSkill]);
    expect(buildResourceCatalog({}).allSkills).toBeUndefined();
  });

  it("exposes an empty catalog constant", () => {
    expect(emptyResourceCatalog).toEqual({
      skills: [],
      commands: [],
      mcpServers: [],
      todos: [],
      memory: [],
      subagents: [],
      hooks: [],
      hooksEnabled: true,
      automation: [],
      automationRuns: [],
      gallery: [],
      diagnostics: []
    });
  });
});
