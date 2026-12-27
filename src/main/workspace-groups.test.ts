import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  findGroupByHomeWorkspace,
  findGroupByQuery,
  findGroupForWorkspace,
  groupBoundaryWorkspaces,
  groupSiblingWorkspaces,
  normalizeWorkspaceGroups
} from "../shared/workspace-groups.js";
import {
  annotateWorkspaceGroups,
  assignWorkspaceToGroup,
  buildGroupContextPromptBlock,
  deleteWorkspaceGroup,
  ensureWorkspaceGroupHomeDir,
  loadWorkspaceGroups,
  saveWorkspaceGroup,
  workspaceGroupHomeDir,
  workspaceGroupsFilePath,
  workspaceGroupSkillsDir,
  writeWorkspaceGroups
} from "./workspace-groups.js";
import { readConfiguredMcpServers, upsertMcpServerConfig } from "./mcp-config.js";
import { planMcpServerSave } from "./runtime-mcp.js";
import { evaluateHookTrust } from "./hooks-trust.js";
import { deleteLocalSkill } from "./skill-inspect.js";

const tempDirs: string[] = [];

function makeTempDir(prefix = "pidesktop-ws-groups-"): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("workspace-groups 共享逻辑与持久化", () => {
  it("支持新建/编辑/单归属迁移/快速归属/非破坏性删除，并原子落盘与重读", () => {
    const agentDir = makeTempDir();
    const orderSvc = join(agentDir, "repos", "order-svc");
    const paySvc = join(agentDir, "repos", "pay-svc");
    const authSvc = join(agentDir, "repos", "auth-svc");
    mkdirSync(orderSvc, { recursive: true });
    mkdirSync(paySvc, { recursive: true });
    mkdirSync(authSvc, { recursive: true });

    const createdA = saveWorkspaceGroup([], {
      name: "A 系统",
      aliases: "A系统, 核心交易, sys-a",
      note: "Spring Boot 3 微服务，统一走网关鉴权",
      workspaces: [orderSvc, paySvc],
      defaultAgentId: "backend",
      accessMode: "workspace",
      worktreeIsolation: true
    }, { now: 1000, agentDir });

    expect(createdA.created).toBe(true);
    expect(createdA.saved.aliases).toEqual(["A系统", "核心交易", "sys-a"]);
    expect(createdA.saved.workspaces).toEqual([resolve(orderSvc), resolve(paySvc)]);
    expect(createdA.saved.homeWorkspace).toBe(resolve(workspaceGroupHomeDir(agentDir, createdA.saved.id)));

    // 同名分组必须拒绝，避免总控路由歧义
    expect(() => saveWorkspaceGroup(createdA.groups, { name: "a 系统", workspaces: [] }, { agentDir })).toThrow("已存在同名分组");

    // 创建 B 系统并拉入 pay-svc：强制单归属，自动从 A 系统剥离 pay-svc
    const createdB = saveWorkspaceGroup(createdA.groups, {
      name: "B 系统",
      aliases: ["sys-b"],
      workspaces: [paySvc, authSvc]
    }, { now: 2000, agentDir });

    expect(createdB.groups).toHaveLength(2);
    expect(createdB.groups[0]!.workspaces).toEqual([resolve(orderSvc)]);
    expect(createdB.groups[1]!.workspaces).toEqual([resolve(paySvc), resolve(authSvc)]);

    // 快速归属回 A 系统 / 移出为未分组
    const movedBack = assignWorkspaceToGroup(createdB.groups, paySvc, createdA.saved.id, { now: 3000 });
    expect(movedBack[0]!.workspaces).toEqual([resolve(orderSvc), resolve(paySvc)]);
    expect(movedBack[1]!.workspaces).toEqual([resolve(authSvc)]);

    const ungrouped = assignWorkspaceToGroup(movedBack, authSvc, undefined, { now: 4000 });
    expect(ungrouped[1]!.workspaces).toEqual([]);

    // 落盘剥离运行时 homeWorkspace，重读后再 annotate 还原
    const file = workspaceGroupsFilePath(agentDir);
    writeWorkspaceGroups(file, ungrouped);
    const loadedRaw = loadWorkspaceGroups(file);
    expect(loadedRaw[0]!.homeWorkspace).toBeUndefined();
    const annotated = annotateWorkspaceGroups(loadedRaw, agentDir);
    expect(annotated[0]!.homeWorkspace).toBe(resolve(workspaceGroupHomeDir(agentDir, createdA.saved.id)));

    // 确保分组级会话主目录自动创建，且边界覆盖全部成员 + homeWorkspace
    const ensuredHome = ensureWorkspaceGroupHomeDir(agentDir, createdA.saved.id);
    expect(existsSync(ensuredHome)).toBe(true);
    expect(findGroupByHomeWorkspace(annotated, ensuredHome)?.id).toBe(createdA.saved.id);
    expect(findGroupForWorkspace(annotated, orderSvc)).toMatchObject({ group: { id: createdA.saved.id }, isGroupHome: false });
    expect(findGroupForWorkspace(annotated, ensuredHome)).toMatchObject({ group: { id: createdA.saved.id }, isGroupHome: true });
    expect(findGroupByQuery(annotated, "核心交易")?.id).toBe(createdA.saved.id);
    expect(groupBoundaryWorkspaces(annotated, orderSvc)).toEqual([resolve(orderSvc), ensuredHome, resolve(paySvc)]);
    expect(groupSiblingWorkspaces(annotated, orderSvc)).toEqual([resolve(paySvc)]);

    // 删除分组仅移除注册，不碰成员仓库目录
    const removed = deleteWorkspaceGroup(annotated, createdA.saved.id);
    expect(removed.removed?.id).toBe(createdA.saved.id);
    expect(removed.groups).toHaveLength(1);
    expect(existsSync(orderSvc)).toBe(true);
    expect(existsSync(paySvc)).toBe(true);
  });

  it("normalizeWorkspaceGroups 对损坏文件里的多归属自动去重，保持先到先得单归属", () => {
    const normalized = normalizeWorkspaceGroups([
      { id: "g1", name: "A", aliases: [], workspaces: ["D:/work/shared", "D:/work/a"] },
      { id: "g2", name: "B", aliases: [], workspaces: ["d:\\work\\shared", "D:/work/b"] }
    ]);
    expect(normalized[0]!.workspaces).toEqual(["D:/work/shared", "D:/work/a"]);
    expect(normalized[1]!.workspaces).toEqual(["D:/work/b"]);
  });

  it("buildGroupContextPromptBlock 区分成员工作区会话与分组级会话并使用统一前缀标记", () => {
    const group = {
      id: "grp_1",
      name: "A 系统",
      aliases: ["sys-a"],
      note: "接口字段统一驼峰",
      workspaces: ["D:/sys-a/order-svc", "D:/sys-a/pay-svc"],
      homeWorkspace: "C:/agent/pidesktop-groups/grp_1/workspace",
      createdAt: 1,
      updatedAt: 1
    };

    const memberBlock = buildGroupContextPromptBlock({ group, workspace: "D:/sys-a/order-svc", isGroupHome: false });
    expect(memberBlock.startsWith("【工作区分组：A 系统】")).toBe(true);
    expect(memberBlock).toContain("pay-svc");
    expect(memberBlock).not.toContain("- order-svc：");
    expect(memberBlock).toContain("接口字段统一驼峰");

    const homeBlock = buildGroupContextPromptBlock({ group, workspace: group.homeWorkspace, isGroupHome: true });
    expect(homeBlock.startsWith("【工作区分组：A 系统（分组级会话）】")).toBe(true);
    expect(homeBlock).toContain("order-svc");
    expect(homeBlock).toContain("pay-svc");
    expect(homeBlock).toContain("接口字段统一驼峰");
  });

  it("三层 MCP（global < group < project）覆盖合并与三向迁移、分组钩子免审批、分组 Skill 可删", () => {
    const dir = makeTempDir();
    const globalMcp = join(dir, "mcp.json");
    const groupMcp = join(dir, "group.mcp.json");
    const projectMcp = join(dir, "project.mcp.json");

    upsertMcpServerConfig(globalMcp, "shared", { url: "https://global.local/mcp" });
    upsertMcpServerConfig(globalMcp, "only-global", { url: "https://g.local/mcp" });
    upsertMcpServerConfig(groupMcp, "shared", { url: "https://group.local/mcp" });
    upsertMcpServerConfig(groupMcp, "only-group", { url: "https://grp.local/mcp" });
    upsertMcpServerConfig(projectMcp, "shared", { url: "https://project.local/mcp" });

    const merged = readConfiguredMcpServers(projectMcp, globalMcp, groupMcp);
    expect(merged.find((s) => s.name === "shared")).toMatchObject({ scope: "project", entry: { url: "https://project.local/mcp" } });
    expect(merged.find((s) => s.name === "only-group")).toMatchObject({ scope: "group", entry: { url: "https://grp.local/mcp" } });
    expect(merged.find((s) => s.name === "only-global")).toMatchObject({ scope: "global" });

    // 分组级会话（无 project 路径）读取时只含 global + group
    const groupHomeMerged = readConfiguredMcpServers(undefined, globalMcp, groupMcp);
    expect(groupHomeMerged.find((s) => s.name === "shared")).toMatchObject({ scope: "group", entry: { url: "https://group.local/mcp" } });

    // 迁移 MCP：从 project → group 应生成删除原 project 条目的计划
    const movePlan = planMcpServerSave(
      { project: projectMcp, group: groupMcp, global: globalMcp },
      { name: "shared", scope: "group", transport: "http", url: "https://moved.local/mcp" },
      { name: "shared", scope: "project" }
    );
    expect(movePlan.targetPath).toBe(groupMcp);
    expect(movePlan.remove).toEqual({ path: projectMcp, name: "shared" });

    // 分组钩子落在用户自有 agentDir 下，天然受信无需仓库审批
    expect(evaluateHookTrust({
      scope: "group",
      workspace: dir,
      rule: { name: "g-hook", event: "turn_end", action: { kind: "notify", body: "done" } },
      data: { version: 1, workspaces: {}, writable: true }
    })).toBe("global");

    // 分组级 Skill 支持安全删除
    const groupSkillsRoot = workspaceGroupSkillsDir(dir, "grp_1");
    const skillDir = join(groupSkillsRoot, "sys-a-deploy");
    mkdirSync(skillDir, { recursive: true });
    const skillFile = join(skillDir, "SKILL.md");
    writeFileSync(skillFile, "---\nname: deploy\ndescription: deploy\n---\n", "utf8");
    const deleted = deleteLocalSkill(
      { slug: "sys-a-deploy", filePath: skillFile, scope: "group", source: "分组 · A 系统" },
      { globalDir: join(dir, "pidesktop-skills"), groupDir: groupSkillsRoot }
    );
    expect(deleted.scope).toBe("group");
    expect(existsSync(skillDir)).toBe(false);
  });
});
