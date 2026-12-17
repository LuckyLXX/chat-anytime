import { describe, expect, it, vi } from "vitest";
import * as XLSX from "xlsx";
import { fileVisualKind } from "../components/FileTypeIcon";
import {
  clampSlideIndex,
  cloneSlideElementForThumb,
  computeBoxFitScale,
  computePptxGridColumns,
  computePptxSlideMetrics,
  computeThumbRailPlacement,
  stepPptxZoom
} from "./office-pptx";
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

describe("office-pptx layout helpers", () => {
  it("单页适应窗口模式按宽/高双约束铺满且不受 960px 上限限制", () => {
    const wide = computePptxSlideMetrics({
      naturalWidth: 960,
      naturalHeight: 540,
      viewportWidth: 1216,
      viewportHeight: 716,
      viewMode: "slide",
      zoomMode: "fit",
      customZoom: 100,
      paddingX: 16,
      paddingY: 16
    });
    expect(wide.width).toBe(1200);
    expect(wide.height).toBe(675);
    expect(wide.percent).toBe(125);

    const short = computePptxSlideMetrics({
      naturalWidth: 960,
      naturalHeight: 540,
      viewportWidth: 1400,
      viewportHeight: 466,
      viewMode: "slide",
      zoomMode: "fit",
      customZoom: 100,
      paddingX: 16,
      paddingY: 16
    });
    expect(short.height).toBe(450);
    expect(short.width).toBe(800);
  });

  it("连续滚动模式支持适应页面、适应宽度与自定义百分比缩放", () => {
    const fitWidth = computePptxSlideMetrics({
      naturalWidth: 960,
      naturalHeight: 540,
      viewportWidth: 1100,
      viewportHeight: 420,
      viewMode: "list",
      zoomMode: "fit-width",
      customZoom: 100,
      paddingX: 20,
      paddingY: 20
    });
    expect(fitWidth.width).toBe(1080);
    expect(fitWidth.height).toBe(608);

    const custom = computePptxSlideMetrics({
      naturalWidth: 960,
      naturalHeight: 540,
      viewportWidth: 800,
      viewportHeight: 600,
      viewMode: "list",
      zoomMode: "custom",
      customZoom: 150
    });
    expect(custom.width).toBe(1440);
    expect(custom.height).toBe(810);
    expect(custom.percent).toBe(150);
  });

  it("缩放步进从任意适应百分比出发都保持严格单调", () => {
    expect(stepPptxZoom(118, 1)).toBe(125);
    expect(stepPptxZoom(118, -1)).toBe(110);
    expect(stepPptxZoom(125, 1)).toBe(150);
    expect(stepPptxZoom(50, -1)).toBe(50);
    expect(stepPptxZoom(250, 1)).toBe(250);
  });

  it("缩略图栏方位、网格列数与页码钳位符合响应式规则", () => {
    expect(computeThumbRailPlacement(900)).toBe("left");
    expect(computeThumbRailPlacement(560)).toBe("bottom");
    expect(computePptxGridColumns(1500)).toBe(5);
    expect(computePptxGridColumns(1100)).toBe(4);
    expect(computePptxGridColumns(720)).toBe(3);
    expect(computePptxGridColumns(420)).toBe(2);
    expect(computePptxGridColumns(300)).toBe(1);
    expect(computeBoxFitScale(720, 540, 120)).toEqual({ scale: 120 / 720, width: 120, height: 90 });
    expect(clampSlideIndex(-3, 5)).toBe(0);
    expect(clampSlideIndex(9, 5)).toBe(4);
    expect(clampSlideIndex(2, 0)).toBe(0);
  });

  it("缩略图克隆移除重复 id 与视频自动播放属性", () => {
    if (typeof document === "undefined") return;
    const src = document.createElement("div");
    src.innerHTML = `<div id="dup"><video autoplay controls></video></div>`;
    const clone = cloneSlideElementForThumb(src);
    expect(clone.querySelector("[id]")).toBeNull();
    const video = clone.querySelector("video");
    expect(video?.hasAttribute("autoplay")).toBe(false);
    expect(video?.hasAttribute("controls")).toBe(false);
    expect(clone.style.pointerEvents).toBe("none");
  });
});
