import { join, resolve, sep } from "node:path";
import { describe, expect, it } from "vitest";
import { resolveBundledDrawioDir, resolveBundledGalleryDir, resolveBundledSkillsDir, resolveBundledSubagentsDir, resolveBundledThemesDir, resolveBundledToolsDir } from "./bundled-skills.js";

describe("resolveBundledSkillsDir", () => {
  it("maps the packaged asar path to <resources>/skills", () => {
    const appPath = join("C:", "Program Files", "ChatAnyTime", "resources", "app.asar");
    const resolved = resolveBundledSkillsDir(appPath, true, () => true);
    expect(resolved).toBe(resolve(join("C:", "Program Files", "ChatAnyTime", "resources", "skills")));
  });

  it("reads the repo resources/skills in dev", () => {
    const appPath = join("D:", "code", "PiDesktop");
    const resolved = resolveBundledSkillsDir(appPath, false, () => true);
    expect(resolved).toBe(resolve(appPath, "resources", "skills"));
  });

  it("returns undefined when the bundled dir is absent", () => {
    expect(resolveBundledSkillsDir(join("D:", "code", "PiDesktop"), false, () => false)).toBeUndefined();
    // 校验的必须是候选路径本身（而不是仓库根之类的父目录）
    const probed: string[] = [];
    resolveBundledSkillsDir(join("C:", "App", "resources", "app.asar"), true, (path) => {
      probed.push(path);
      return false;
    });
    expect(probed).toHaveLength(1);
    expect(probed[0]!.endsWith(`resources${sep}skills`)).toBe(true);
  });

  it("resolves the bundled subagents dir with the same layout rules", () => {
    const packaged = resolveBundledSubagentsDir(join("C:", "Program Files", "ChatAnyTime", "resources", "app.asar"), true, () => true);
    expect(packaged).toBe(resolve(join("C:", "Program Files", "ChatAnyTime", "resources", "subagents")));
    const dev = resolveBundledSubagentsDir(join("D:", "code", "PiDesktop"), false, () => true);
    expect(dev).toBe(resolve(join("D:", "code", "PiDesktop", "resources", "subagents")));
    expect(resolveBundledSubagentsDir(join("D:", "code", "PiDesktop"), false, () => false)).toBeUndefined();
    // 两个内置目录必须解析到不同子目录（不能因为共用实现而把 subagents 指向 skills）
    expect(packaged).not.toBe(resolveBundledSkillsDir(join("C:", "Program Files", "ChatAnyTime", "resources", "app.asar"), true, () => true));
  });

  it("resolves the bundled tools dir with the same layout rules", () => {
    const packaged = resolveBundledToolsDir(join("C:", "Program Files", "ChatAnyTime", "resources", "app.asar"), true, () => true);
    expect(packaged).toBe(resolve(join("C:", "Program Files", "ChatAnyTime", "resources", "tools")));
    expect(resolveBundledToolsDir(join("D:", "code", "PiDesktop"), false, () => true)).toBe(resolve(join("D:", "code", "PiDesktop", "resources", "tools")));
    expect(resolveBundledToolsDir(join("D:", "code", "PiDesktop"), false, () => false)).toBeUndefined();
    // 三个内置目录互不重叠
    expect(packaged).not.toBe(resolveBundledSkillsDir(join("C:", "Program Files", "ChatAnyTime", "resources", "app.asar"), true, () => true));
    expect(packaged).not.toBe(resolveBundledSubagentsDir(join("C:", "Program Files", "ChatAnyTime", "resources", "app.asar"), true, () => true));
  });

  it("resolves the bundled drawio dir with the same layout rules", () => {
    const packaged = resolveBundledDrawioDir(join("C:", "Program Files", "ChatAnyTime", "resources", "app.asar"), true, () => true);
    expect(packaged).toBe(resolve(join("C:", "Program Files", "ChatAnyTime", "resources", "drawio")));
    expect(resolveBundledDrawioDir(join("D:", "code", "PiDesktop"), false, () => true)).toBe(resolve(join("D:", "code", "PiDesktop", "resources", "drawio")));
    expect(resolveBundledDrawioDir(join("D:", "code", "PiDesktop"), false, () => false)).toBeUndefined();
    expect(packaged).not.toBe(resolveBundledToolsDir(join("C:", "Program Files", "ChatAnyTime", "resources", "app.asar"), true, () => true));
  });

  it("resolves the bundled gallery dir with the same layout rules", () => {
    const packaged = resolveBundledGalleryDir(join("C:", "Program Files", "ChatAnyTime", "resources", "app.asar"), true, () => true);
    expect(packaged).toBe(resolve(join("C:", "Program Files", "ChatAnyTime", "resources", "gallery")));
    expect(resolveBundledGalleryDir(join("D:", "code", "PiDesktop"), false, () => true)).toBe(resolve(join("D:", "code", "PiDesktop", "resources", "gallery")));
    expect(resolveBundledGalleryDir(join("D:", "code", "PiDesktop"), false, () => false)).toBeUndefined();
    expect(packaged).not.toBe(resolveBundledDrawioDir(join("C:", "Program Files", "ChatAnyTime", "resources", "app.asar"), true, () => true));
  });

  it("resolves the bundled themes dir with the same layout rules", () => {
    const packaged = resolveBundledThemesDir(join("C:", "Program Files", "ChatAnyTime", "resources", "app.asar"), true, () => true);
    expect(packaged).toBe(resolve(join("C:", "Program Files", "ChatAnyTime", "resources", "themes")));
    expect(resolveBundledThemesDir(join("D:", "code", "PiDesktop"), false, () => true)).toBe(resolve(join("D:", "code", "PiDesktop", "resources", "themes")));
    expect(resolveBundledThemesDir(join("D:", "code", "PiDesktop"), false, () => false)).toBeUndefined();
    expect(packaged).not.toBe(resolveBundledGalleryDir(join("C:", "Program Files", "ChatAnyTime", "resources", "app.asar"), true, () => true));
  });
});
