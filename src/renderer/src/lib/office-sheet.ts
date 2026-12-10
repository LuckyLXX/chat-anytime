import type { OfficeFileFormat } from "../../../shared/protocol";

export interface ParsedSheetCell {
  text: string;
  formula?: string;
  numeric?: boolean;
}

export interface SheetMergeSpan {
  rowSpan: number;
  colSpan: number;
}

export interface ParsedSheetData {
  name: string;
  totalRows: number;
  totalCols: number;
  rows: ParsedSheetCell[][];
  merges: Map<string, SheetMergeSpan>;
  hiddenCells: Set<string>;
  colWidths: number[];
  truncated: boolean;
}

export interface ParsedWorkbookData {
  sheets: ParsedSheetData[];
}

export const MAX_PREVIEW_ROWS = 2000;
export const MAX_PREVIEW_COLS = 100;

/** 0-based 列号转 Excel 列标（0 → A，25 → Z，26 → AA）。 */
export function columnLabel(index: number): string {
  let value = index + 1;
  let result = "";
  while (value > 0) {
    const rem = (value - 1) % 26;
    result = String.fromCharCode(65 + rem) + result;
    value = Math.floor((value - 1) / 26);
  }
  return result || "A";
}

export function cellCoordKey(row: number, col: number): string {
  return `${row}:${col}`;
}

export function cellAddress(row: number, col: number): string {
  return `${columnLabel(col)}${row + 1}`;
}

/**
 * 解析 .xlsx / .xls / .csv / .tsv 为渲染层可直接消费的二维表格数据。
 * 使用 SheetJS CE（按需动态 import，不进主包），并对超大工作表执行行列渲染上限保护。
 */
export async function parseSpreadsheetBuffer(
  buffer: ArrayBuffer,
  format: Extract<OfficeFileFormat, "xlsx" | "xls" | "csv" | "tsv">
): Promise<ParsedWorkbookData> {
  const XLSX = await import("xlsx");
  let workbook: import("xlsx").WorkBook;
  if (format === "csv" || format === "tsv") {
    const text = decodeSpreadsheetText(buffer);
    workbook = XLSX.read(text, {
      type: "string",
      FS: format === "tsv" ? "\t" : undefined,
      raw: false,
      cellFormula: true,
      cellDates: true,
      // 提前按预览上限 + 1 截断解析，避免 10 万行表格在主线程白解析几万行再丢弃，同时保留 truncated 信号。
      sheetRows: MAX_PREVIEW_ROWS + 1
    });
  } else {
    workbook = XLSX.read(new Uint8Array(buffer), {
      type: "array",
      cellFormula: true,
      cellDates: true,
      cellNF: true,
      sheetRows: MAX_PREVIEW_ROWS + 1
    });
  }

  const sheets: ParsedSheetData[] = [];
  for (const name of workbook.SheetNames) {
    const sheet = workbook.Sheets[name];
    if (!sheet) continue;
    const ref = sheet["!ref"];
    const range = ref ? XLSX.utils.decode_range(ref) : { s: { r: 0, c: 0 }, e: { r: -1, c: -1 } };
    const totalRows = Math.max(0, range.e.r - range.s.r + 1);
    const totalCols = Math.max(0, range.e.c - range.s.c + 1);
    const renderRows = Math.min(totalRows, MAX_PREVIEW_ROWS);
    const renderCols = Math.min(totalCols, MAX_PREVIEW_COLS);
    const truncated = totalRows > renderRows || totalCols > renderCols;

    const merges = new Map<string, SheetMergeSpan>();
    const hiddenCells = new Set<string>();
    for (const merge of sheet["!merges"] ?? []) {
      const startRow = merge.s.r - range.s.r;
      const startCol = merge.s.c - range.s.c;
      if (startRow < 0 || startCol < 0 || startRow >= renderRows || startCol >= renderCols) continue;
      const endRow = Math.min(merge.e.r - range.s.r, renderRows - 1);
      const endCol = Math.min(merge.e.c - range.s.c, renderCols - 1);
      const rowSpan = endRow - startRow + 1;
      const colSpan = endCol - startCol + 1;
      if (rowSpan <= 1 && colSpan <= 1) continue;
      merges.set(cellCoordKey(startRow, startCol), { rowSpan, colSpan });
      for (let r = startRow; r <= endRow; r += 1) {
        for (let c = startCol; c <= endCol; c += 1) {
          if (r === startRow && c === startCol) continue;
          hiddenCells.add(cellCoordKey(r, c));
        }
      }
    }

    const rows: ParsedSheetCell[][] = [];
    for (let r = 0; r < renderRows; r += 1) {
      const rowCells: ParsedSheetCell[] = [];
      for (let c = 0; c < renderCols; c += 1) {
        const addr = XLSX.utils.encode_cell({ r: range.s.r + r, c: range.s.c + c });
        const rawCell = sheet[addr] as import("xlsx").CellObject | undefined;
        if (!rawCell) {
          rowCells.push({ text: "" });
          continue;
        }
        const text = rawCell.w !== undefined ? String(rawCell.w) : rawCell.v !== undefined && rawCell.v !== null ? String(rawCell.v) : "";
        const formula = typeof rawCell.f === "string" && rawCell.f.trim() ? `=${rawCell.f}` : undefined;
        const numeric = rawCell.t === "n";
        rowCells.push({ text, ...(formula ? { formula } : {}), ...(numeric ? { numeric: true } : {}) });
      }
      rows.push(rowCells);
    }

    const rawCols = sheet["!cols"] ?? [];
    const colWidths: number[] = [];
    for (let c = 0; c < renderCols; c += 1) {
      const meta = rawCols[range.s.c + c];
      let widthPx = 110;
      if (meta?.wpx && Number.isFinite(meta.wpx)) widthPx = meta.wpx;
      else if (meta?.wch && Number.isFinite(meta.wch)) widthPx = Math.round(meta.wch * 8.2 + 16);
      else {
        // 未声明列宽时按前 40 行最长文本自动估算，避免文字挤在一起。
        let maxLen = 4;
        const sampleCount = Math.min(renderRows, 40);
        for (let r = 0; r < sampleCount; r += 1) {
          const textLen = rows[r]?.[c]?.text.length ?? 0;
          if (textLen > maxLen) maxLen = textLen;
        }
        widthPx = Math.min(280, Math.max(76, Math.round(maxLen * 8 + 20)));
      }
      colWidths.push(Math.min(360, Math.max(56, widthPx)));
    }

    sheets.push({ name, totalRows, totalCols, rows, merges, hiddenCells, colWidths, truncated });
  }
  return { sheets };
}

/** 兼容 UTF-8（含 BOM）与 UTF-16LE/BE 的 CSV/TSV 文本解码。 */
export function decodeSpreadsheetText(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    return new TextDecoder("utf-16le").decode(bytes.subarray(2));
  }
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    return new TextDecoder("utf-16be").decode(bytes.subarray(2));
  }
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return new TextDecoder("utf-8").decode(bytes.subarray(3));
  }
  return new TextDecoder("utf-8").decode(bytes);
}
