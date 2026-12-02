import { describe, expect, it, vi } from "vitest";
import * as XLSX from "xlsx";
import { fileVisualKind } from "../components/FileTypeIcon";
import { columnLabel, parseSpreadsheetBuffer } from "./office-sheet";
import { buildFileOpenMenuItems } from "./use-file-context-menu";

describe("fileVisualKind", () => {
  it("准确区分 Office、PDF、Markdown、HTML、代码、图片与其他格式", () => {
    expect(fileVisualKind("docs/季度汇报.docx")).toBe("word");
    expect(fileVisualKind("budget.xlsx")).toBe("excel");
    expect(fileVisualKind("data.csv")).toBe("excel");
    expect(fileVisualKind("slides.pptx")).toBe("ppt");
    expect(fileVisualKind("manual.pdf")).toBe("pdf");
    expect(fileVisualKind("README.md")).toBe("markdown");
    expect(fileVisualKind("index.html")).toBe("html");
    expect(fileVisualKind("src/app.ts")).toBe("code");
    expect(fileVisualKind("banner.png")).toBe("image");
    expect(fileVisualKind("archive.zip")).toBe("archive");
  });
});

describe("office-sheet", () => {
  it("columnLabel 正确换算列标", () => {
    expect(columnLabel(0)).toBe("A");
    expect(columnLabel(25)).toBe("Z");
    expect(columnLabel(26)).toBe("AA");
    expect(columnLabel(27)).toBe("AB");
  });

  it("解析真实 XLSX 工作簿（多 Sheet、合并单元格与公式）", async () => {
    const wb = XLSX.utils.book_new();
    const ws1 = XLSX.utils.aoa_to_sheet([
      ["项目", "Q1", "Q2", "合计"],
      ["研发", 10, 20, { f: "B2+C2", v: 30, t: "n" }]
    ]);
    ws1["!merges"] = [{ s: { r: 0, c: 0 }, e: { r: 0, c: 1 } }];
    XLSX.utils.book_append_sheet(wb, ws1, "预算");
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([["备注"], ["OK"]]), "说明");
    const bytes = XLSX.write(wb, { type: "array", bookType: "xlsx" }) as ArrayBuffer;

    const parsed = await parseSpreadsheetBuffer(bytes, "xlsx");
    expect(parsed.sheets.map((s) => s.name)).toEqual(["预算", "说明"]);
    const first = parsed.sheets[0]!;
    expect(first.totalRows).toBe(2);
    expect(first.totalCols).toBe(4);
    expect(first.merges.get("0:0")).toEqual({ rowSpan: 1, colSpan: 2 });
    expect(first.hiddenCells.has("0:1")).toBe(true);
    expect(first.rows[1]?.[3]).toMatchObject({ text: "30", formula: "=B2+C2", numeric: true });
  });

  it("解析带 UTF-8 BOM 的中文 CSV", async () => {
    const body = new TextEncoder().encode("姓名,分数\n张三,98\n");
    const csvBytes = new Uint8Array(3 + body.length);
    csvBytes.set([0xef, 0xbb, 0xbf], 0);
    csvBytes.set(body, 3);
    const parsed = await parseSpreadsheetBuffer(csvBytes.buffer, "csv");
    expect(parsed.sheets).toHaveLength(1);
    expect(parsed.sheets[0]?.rows[0]?.[0]?.text).toBe("姓名");
    expect(parsed.sheets[0]?.rows[1]?.[1]?.text).toBe("98");
  });
});

describe("buildFileOpenMenuItems", () => {
  it("探测到 WPS 与 Word 时生成默认项、打开方式子菜单及资源管理器定位", () => {
    const onOpenWithApp = vi.fn();
    const onOpenDefault = vi.fn();
    const items = buildFileOpenMenuItems({
      workspace: "D:\\work",
      relativePath: "docs/报告.docx",
      apps: [
        { id: "wps.exe", name: "WPS 文字", isDefault: true },
        { id: "winword.exe", name: "Microsoft Word" }
      ],
      onOpenPreview: vi.fn(),
      onOpenDefault,
      onOpenWithApp,
      onRevealInExplorer: vi.fn(),
      onCopyText: vi.fn()
    });
    expect(items.find((item) => item.key === "open-default")?.label).toBe("用 WPS 文字 打开");
    const openWith = items.find((item) => item.key === "open-with");
    expect(openWith?.children?.map((child) => child.label)).toEqual([
      "WPS 文字",
      "Microsoft Word",
      undefined,
      "在资源管理器中显示"
    ]);
    openWith?.children?.[1]?.onClick?.();
    expect(onOpenWithApp).toHaveBeenCalledWith({ id: "winword.exe", name: "Microsoft Word" });
  });
});
