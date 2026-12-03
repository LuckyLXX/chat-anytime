import { describe, expect, it } from "vitest";
import { matchSkillSlashQuery, parseRawSkillCommand, type SlashSkillCandidate } from "./skill-slash";

const SKILLS: SlashSkillCandidate[] = [
  { name: "ChatAnyTime 配置", slug: "chatanytime-config" },
  { name: "ChatAnyTime 技能创建器", slug: "chatanytime-skill-creator" },
  { name: "draw.io 流程图与架构图", slug: "drawio" },
  { name: "pidesktop-theme-creator", slug: "pidesktop-theme-creator" }
];

describe("matchSkillSlashQuery", () => {
  it("同时匹配 name 与 slug，且支持前缀、分词边界与子串搜索", () => {
    const creator = SKILLS[1]!;
    expect(matchSkillSlashQuery(creator, "/chatanytime", false)).toBe(0);
    expect(matchSkillSlashQuery(creator, "/skill-creator", false)).toBe(1);
    expect(matchSkillSlashQuery(creator, "/技能", false)).toBe(1);
    expect(matchSkillSlashQuery(creator, "/创建", false)).toBe(2);
    expect(matchSkillSlashQuery(creator, "/skill:技能", false)).toBe(1);
    expect(matchSkillSlashQuery(creator, "/skill:skill-creator", false)).toBe(1);
    expect(matchSkillSlashQuery(creator, "/不存在", false)).toBeUndefined();
  });

  it("兼容 /skill: 前缀键入，并在完全命中且无 chips 时收起菜单", () => {
    const creator = SKILLS[1]!;
    expect(matchSkillSlashQuery(creator, "/sk", false)).toBe(0);
    expect(matchSkillSlashQuery(creator, "/skill:", false)).toBe(0);
    expect(matchSkillSlashQuery(creator, "/skill:chatanytime-skill-creator", false)).toBeUndefined();
    expect(matchSkillSlashQuery(creator, "/skill:chatanytime 技能创建器", false)).toBeUndefined();
    expect(matchSkillSlashQuery(creator, "/skill:chatanytime-skill-creator", true)).toBe(0);
  });

  it("支持旧有前缀名技能按后半段检索（/theme → pidesktop-theme-creator，/流程图 → drawio）", () => {
    expect(matchSkillSlashQuery(SKILLS[3]!, "/theme", false)).toBe(1);
    expect(matchSkillSlashQuery(SKILLS[2]!, "/drawio", false)).toBe(0);
    expect(matchSkillSlashQuery(SKILLS[2]!, "/流程图", false)).toBe(1);
  });
});

describe("parseRawSkillCommand", () => {
  it("对带空格的中文技能名与 slug 均能正确拆出技能名和后续要求", () => {
    expect(parseRawSkillCommand("/skill:ChatAnyTime 配置 帮我加一个 MCP", SKILLS)).toEqual({
      name: "ChatAnyTime 配置",
      instructions: "帮我加一个 MCP"
    });
    expect(parseRawSkillCommand("/skill:chatanytime-skill-creator 做一个周报技能", SKILLS)).toEqual({
      name: "ChatAnyTime 技能创建器",
      instructions: "做一个周报技能"
    });
    expect(parseRawSkillCommand("/skill:draw.io 流程图与架构图", SKILLS)).toEqual({
      name: "draw.io 流程图与架构图",
      instructions: ""
    });
  });

  it("未命中已知列表时仍按空白回落，交给后端报「未找到 Skill」", () => {
    expect(parseRawSkillCommand("/skill:unknown-one 试试", SKILLS)).toEqual({
      name: "unknown-one",
      instructions: "试试"
    });
    expect(parseRawSkillCommand("普通消息", SKILLS)).toBeUndefined();
  });
});
