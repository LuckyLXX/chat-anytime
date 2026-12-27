import { spawnSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { isDrawioFileName, readWorkspaceFilePreview } from "./workspace-preview.js";
// @ts-expect-error 纯 JS 校验脚本，直接导入测其导出函数
import { validateDrawioXml } from "../../resources/skills/drawio/scripts/validate_drawio.mjs";

const tempDirs: string[] = [];

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await rm(dir, { recursive: true, force: true });
  }
});

const SAMPLE_VALID_DRAWIO = `<mxfile host="PiDesktop" version="24.0.0" type="device">
  <diagram id="p1" name="Page-1">
    <mxGraphModel dx="1000" dy="600" grid="1" gridSize="10" page="1">
      <root>
        <mxCell id="0"/>
        <mxCell id="1" parent="0"/>
        <mxCell id="a" value="A" style="rounded=1;whiteSpace=wrap;html=1;" vertex="1" parent="1">
          <mxGeometry x="40" y="80" width="120" height="60" as="geometry"/>
        </mxCell>
        <mxCell id="b" value="B" style="rounded=1;whiteSpace=wrap;html=1;" vertex="1" parent="1">
          <mxGeometry x="260" y="80" width="120" height="60" as="geometry"/>
        </mxCell>
        <mxCell id="e1" style="edgeStyle=orthogonalEdgeStyle;html=1;" edge="1" parent="1" source="a" target="b">
          <mxGeometry relative="1" as="geometry"/>
        </mxCell>
      </root>
    </mxGraphModel>
  </diagram>
</mxfile>`;

describe("drawio workspace preview detection", () => {
  it("recognizes .drawio and .drawio.xml but not plain .xml", () => {
    expect(isDrawioFileName("arch.drawio")).toBe(true);
    expect(isDrawioFileName("arch.DRAWIO")).toBe(true);
    expect(isDrawioFileName("system.drawio.xml")).toBe(true);
    expect(isDrawioFileName("pom.xml")).toBe(false);
  });

  it("reads .drawio and .drawio.xml files as kind=drawio", async () => {
    const ws = await mkdtemp(join(tmpdir(), "pidesktop-drawio-ws-"));
    tempDirs.push(ws);
    await writeFile(join(ws, "flow.drawio"), SAMPLE_VALID_DRAWIO, "utf8");
    await writeFile(join(ws, "arch.drawio.xml"), SAMPLE_VALID_DRAWIO, "utf8");
    await writeFile(join(ws, "config.xml"), "<config><ok/></config>", "utf8");

    const drawio = await readWorkspaceFilePreview(ws, "flow.drawio");
    expect(drawio.kind).toBe("drawio");
    expect(drawio.language).toBe("xml");
    expect(drawio.content).toContain("<mxfile");

    const drawioXml = await readWorkspaceFilePreview(ws, "arch.drawio.xml");
    expect(drawioXml.kind).toBe("drawio");

    const plainXml = await readWorkspaceFilePreview(ws, "config.xml");
    expect(plainXml.kind).toBe("code");
  });
});

describe("validate_drawio.mjs", () => {
  it("passes a well-formed draw.io diagram", () => {
    const res = validateDrawioXml(SAMPLE_VALID_DRAWIO);
    expect(res.ok).toBe(true);
    expect(res.errors).toEqual([]);
    expect(res.warnings).toEqual([]);
    expect(res.stats).toEqual({ diagrams: 1, vertices: 2, edges: 1 });
  });

  it("detects duplicate IDs, missing edge targets, and broken XML", () => {
    const broken = `<mxfile><diagram id="p1"><mxGraphModel><root>
      <mxCell id="0"/>
      <mxCell id="1" parent="0"/>
      <mxCell id="n1" value="One" vertex="1" parent="1"><mxGeometry x="0" y="0" width="100" height="50" as="geometry"/></mxCell>
      <mxCell id="n1" value="Dup" vertex="1" parent="1"><mxGeometry x="0" y="0" width="100" height="50" as="geometry"/></mxCell>
      <mxCell id="e1" edge="1" parent="1" source="n1" target="missing-node"><mxGeometry relative="1" as="geometry"/></mxCell>
    </root></mxGraphModel></diagram></mxfile>`;
    const res = validateDrawioXml(broken);
    expect(res.ok).toBe(false);
    expect(res.errors.some((e: string) => e.includes('重复的 cell id="n1"'))).toBe(true);
    expect(res.errors.some((e: string) => e.includes('target="missing-node"'))).toBe(true);
  });

  it("warns on heavily overlapping sibling vertices", () => {
    const overlap = `<mxfile><diagram id="p1"><mxGraphModel><root>
      <mxCell id="0"/>
      <mxCell id="1" parent="0"/>
      <mxCell id="n1" value="A" vertex="1" parent="1"><mxGeometry x="100" y="100" width="120" height="60" as="geometry"/></mxCell>
      <mxCell id="n2" value="B" vertex="1" parent="1"><mxGeometry x="110" y="105" width="120" height="60" as="geometry"/></mxCell>
    </root></mxGraphModel></diagram></mxfile>`;
    const res = validateDrawioXml(overlap);
    expect(res.ok).toBe(true);
    expect(res.warnings.some((w: string) => w.includes("严重重叠"))).toBe(true);
  });

  it("warns when children overflow parent container, overlap swimlane header, or miss parent attr", () => {
    const overflow = `<mxfile><diagram id="p1"><mxGraphModel><root>
      <mxCell id="0"/>
      <mxCell id="1" parent="0"/>
      <mxCell id="box" value="业务层" style="swimlane;startSize=32;whiteSpace=wrap;html=1;" vertex="1" parent="1"><mxGeometry x="40" y="40" width="300" height="160" as="geometry"/></mxCell>
      <mxCell id="c1" value="标题压线" style="rounded=1;whiteSpace=wrap;html=1;" vertex="1" parent="box"><mxGeometry x="20" y="10" width="100" height="40" as="geometry"/></mxCell>
      <mxCell id="c2" value="越界节点" style="rounded=1;whiteSpace=wrap;html=1;" vertex="1" parent="box"><mxGeometry x="240" y="60" width="120" height="50" as="geometry"/></mxCell>
      <mxCell id="orphan" value="漏设parent" style="rounded=1;whiteSpace=wrap;html=1;" vertex="1" parent="1"><mxGeometry x="60" y="80" width="120" height="50" as="geometry"/></mxCell>
    </root></mxGraphModel></diagram></mxfile>`;
    const res = validateDrawioXml(overflow);
    expect(res.ok).toBe(true);
    expect(res.warnings.some((w: string) => w.includes("压住了泳道/容器"))).toBe(true);
    expect(res.warnings.some((w: string) => w.includes("溢出父容器"))).toBe(true);
    expect(res.warnings.some((w: string) => w.includes('漏设 parent="box"'))).toBe(true);
  });

  it("warns when vertex text is likely truncated inside a tight box", () => {
    const tight = `<mxfile><diagram id="p1"><mxGraphModel><root>
      <mxCell id="0"/>
      <mxCell id="1" parent="0"/>
      <mxCell id="tight-box" value="这是一段非常长而且塞不下小框里的中文标题说明文字内容" style="rounded=1;whiteSpace=wrap;html=1;fontSize=13;" vertex="1" parent="1"><mxGeometry x="40" y="40" width="90" height="32" as="geometry"/></mxCell>
    </root></mxGraphModel></diagram></mxfile>`;
    const res = validateDrawioXml(tight);
    expect(res.ok).toBe(true);
    expect(res.warnings.some((w: string) => w.includes("文字截断风险"))).toBe(true);
  });

  it("executes properly as a CLI even when invoked from a non-ASCII (Chinese) script path", async () => {
    const ws = await mkdtemp(join(tmpdir(), "pidesktop-drawio-cli-中文-"));
    tempDirs.push(ws);
    const validPath = join(ws, "ok.drawio");
    const brokenPath = join(ws, "broken.drawio");
    await writeFile(validPath, SAMPLE_VALID_DRAWIO, "utf8");
    await writeFile(brokenPath, "<mxfile><diagram><mxGraphModel><root><mxCell id='a' vertex='1' parent='1'/></root></mxGraphModel></diagram></mxfile>", "utf8");

    const scriptPath = resolve(__dirname, "../../resources/skills/drawio/scripts/validate_drawio.mjs");
    const okRun = spawnSync(process.execPath, [scriptPath, validPath], { encoding: "utf8" });
    expect(okRun.status).toBe(0);
    expect(okRun.stdout).toContain("PASS: draw.io XML 校验通过");

    const failRun = spawnSync(process.execPath, [scriptPath, brokenPath], { encoding: "utf8" });
    expect(failRun.status).toBe(1);
    expect(failRun.stderr).toContain("[ERR]");
  });

  it("warns on corner ports, parallel edges sharing ports, oversized page, and dark-mode hostile styles", () => {
    const messy = `<mxfile><diagram id="p1"><mxGraphModel><root>
      <mxCell id="0"/>
      <mxCell id="1" parent="0"/>
      <mxCell id="banner" value="深色大横幅" style="rounded=1;whiteSpace=wrap;html=1;fillColor=#0f172a;fontColor=#ffffff;" vertex="1" parent="1"><mxGeometry x="20" y="20" width="1800" height="50" as="geometry"/></mxCell>
      <mxCell id="lane" value="泳道" style="swimlane;startSize=30;swimlaneFillColor=#ffffff;whiteSpace=wrap;html=1;" vertex="1" parent="1"><mxGeometry x="20" y="100" width="300" height="200" as="geometry"/></mxCell>
      <object id="obj-a" label="节点A" owner="Ops"><mxCell style="rounded=1;whiteSpace=wrap;html=1;" vertex="1" parent="lane"><mxGeometry x="20" y="50" width="100" height="44" as="geometry"/></mxCell></object>
      <mxCell id="b" value="节点B" style="rounded=1;whiteSpace=wrap;html=1;" vertex="1" parent="lane"><mxGeometry x="170" y="50" width="100" height="44" as="geometry"/></mxCell>
      <mxCell id="e1" style="edgeStyle=orthogonalEdgeStyle;exitX=1;exitY=1;entryX=0;entryY=0.5;" edge="1" parent="1" source="obj-a" target="b"><mxGeometry relative="1" as="geometry"/></mxCell>
      <mxCell id="e2" style="edgeStyle=orthogonalEdgeStyle;exitX=1;exitY=1;entryX=0;entryY=0.5;" edge="1" parent="1" source="obj-a" target="b"><mxGeometry relative="1" as="geometry"/></mxCell>
    </root></mxGraphModel></diagram></mxfile>`;
    const res = validateDrawioXml(messy);
    expect(res.ok).toBe(true);
    expect(res.warnings.some((w: string) => w.includes("角点连接"))).toBe(true);
    expect(res.warnings.some((w: string) => w.includes("共用相同起止端口"))).toBe(true);
    expect(res.warnings.some((w: string) => w.includes("单页画布内容过大"))).toBe(true);
    expect(res.warnings.some((w: string) => w.includes("暗色画布反色冲突"))).toBe(true);
    expect(res.warnings.some((w: string) => w.includes("缺少 id"))).toBe(false);
  });
});
