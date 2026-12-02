#!/usr/bin/env node
/**
 * draw.io (.drawio / .drawio.xml) 静态结构与布局校验脚本（零外部依赖，Node 22+）。
 *
 * 用法：
 *   node resources/skills/drawio/scripts/validate_drawio.mjs <file.drawio>
 *
 * 校验项：
 *   1. 基本 XML 结构：<mxfile> / <diagram> / <mxGraphModel> / <root> 与标签配对平衡
 *   2. 根单元完整性：必须存在 id="0" 与 id="1"（parent="0"）
 *   3. ID 唯一性：每个 <mxCell> 必须有唯一 id
 *   4. 引用完整性：vertex/edge 的 parent、edge 的 source/target 均指向已存在的 cell
 *   5. 几何合法性：vertex 必须有正的 width / height；检测同 parent 下严重重叠的节点
 */

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** 解析 XML 开始标签里的属性对（支持双引号与单引号）。 */
export function parseAttributes(attrText) {
  const attrs = Object.create(null);
  const re = /([a-zA-Z_:][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/gu;
  let match;
  while ((match = re.exec(attrText)) !== null) {
    attrs[match[1]] = match[2] ?? match[3] ?? "";
  }
  return attrs;
}

/** 轻量 XML 标签平衡检查（忽略注释、声明、CDATA）。 */
function checkXmlBalance(xml) {
  const cleaned = xml
    .replace(/<!--[\s\S]*?-->/gu, "")
    .replace(/<\?[\s\S]*?\?>/gu, "")
    .replace(/<!\[CDATA\[[\s\S]*?\]\]>/gu, "");
  const stack = [];
  const tagRe = /<(\/?)([a-zA-Z_:][\w:.-]*)((?:\s+[^<>]*?)?)(\/?)>/gu;
  let match;
  while ((match = tagRe.exec(cleaned)) !== null) {
    const [, closing, name, , selfClosing] = match;
    if (selfClosing === "/") continue;
    if (closing === "/") {
      const top = stack.pop();
      if (top !== name) {
        return `XML 标签未正确闭合：遇到 </${name}>，但栈顶为 ${top ? `<${top}>` : "空"}`;
      }
    } else {
      stack.push(name);
    }
  }
  if (stack.length > 0) {
    return `XML 标签未闭合：仍打开 ${stack.map((t) => `<${t}>`).join(" -> ")}`;
  }
  return undefined;
}

/** 提取 style 字符串里的 key=value 映射。 */
function parseStyleMap(style) {
  const map = Object.create(null);
  if (!style) return map;
  for (const part of style.split(";")) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const eq = trimmed.indexOf("=");
    if (eq === -1) {
      map[trimmed] = "1";
    } else {
      map[trimmed.slice(0, eq).trim()] = trimmed.slice(eq + 1).trim();
    }
  }
  return map;
}

/** 将 mxCell 的 value（含常见 HTML 换行/实体）拆成可见纯文本行，用于截断风险估算。 */
function extractVisibleTextLines(value) {
  if (!value) return [];
  const decoded = value
    .replace(/&lt;br\s*\/?&gt;/giu, "\n")
    .replace(/&lt;\/(?:div|p|li|tr)&gt;/giu, "\n")
    .replace(/&lt;[^&]*?&gt;/gu, "")
    .replace(/&#x0*a;|&#0*10;/giu, "\n")
    .replace(/&amp;/gu, "&")
    .replace(/&quot;/gu, '"')
    .replace(/&apos;|&#39;/gu, "'")
    .replace(/&nbsp;/gu, " ")
    .replace(/&lt;/gu, "<")
    .replace(/&gt;/gu, ">");
  return decoded
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter(Boolean);
}

/** 估算单行文本像素宽度（中文/全角约 1.05 * fontSize，ASCII 约 0.58 * fontSize）。 */
function estimateLineWidth(line, fontSize) {
  let width = 0;
  for (const ch of line) {
    width += ch.charCodeAt(0) > 0x7f ? fontSize * 1.05 : fontSize * 0.58;
  }
  return width;
}

/** 校验单个 <mxGraphModel> 片段，返回 { errors, warnings, stats }。 */
export function validateDrawioXml(xml) {
  const errors = [];
  const warnings = [];

  if (!xml || !xml.trim()) {
    return { ok: false, errors: ["文件内容为空"], warnings, stats: { diagrams: 0, vertices: 0, edges: 0 } };
  }

  const balanceError = checkXmlBalance(xml);
  if (balanceError) {
    errors.push(balanceError);
  }

  if (!/<mxGraphModel\b/u.test(xml)) {
    if (/<diagram\b[^>]*>[^<]*[A-Za-z0-9+/=]{32,}[^<]*<\/diagram>/u.test(xml)) {
      errors.push("检测到压缩后的 <diagram> 内容：请使用未压缩明文 <mxGraphModel> 以便校验与局部编辑");
    } else {
      errors.push("缺少 <mxGraphModel> 根节点");
    }
    return { ok: false, errors, warnings, stats: { diagrams: 0, vertices: 0, edges: 0 } };
  }

  const rootMatches = [...xml.matchAll(/<root\b[^>]*>([\s\S]*?)<\/root>/gu)];
  if (rootMatches.length === 0) {
    errors.push("缺少 <root> 容器");
    return { ok: false, errors, warnings, stats: { diagrams: 0, vertices: 0, edges: 0 } };
  }

  let totalVertices = 0;
  let totalEdges = 0;

  rootMatches.forEach((rootMatch, pageIndex) => {
    const pageLabel = rootMatches.length > 1 ? `[第 ${pageIndex + 1} 页] ` : "";
    const rootBody = rootMatch[1] ?? "";

    // 提取 <mxCell .../> 或 <mxCell ...>...</mxCell>（同时支持包在 <object>/<UserObject> 里的 mxCell）
    const cellRe = /<mxCell\b([^>]*?)(?:\/>|>([\s\S]*?)<\/mxCell>)/gu;
    const cells = new Map();
    const cellList = [];
    let m;
    while ((m = cellRe.exec(rootBody)) !== null) {
      const attrs = parseAttributes(m[1] ?? "");
      const inner = m[2] ?? "";
      const geoMatch = /<mxGeometry\b([^>]*?)(?:\/>|>)/u.exec(inner);
      const geo = geoMatch ? parseAttributes(geoMatch[1] ?? "") : undefined;
      const id = attrs.id;
      if (!id) {
        // 如果包在 <UserObject id="..."> / <object id="..."> 中，id 可能在外层，这里按缺失提示
        warnings.push(`${pageLabel}发现缺少 id 属性的 <mxCell>（若非 <object> 包装请补充唯一 id）`);
        continue;
      }
      if (cells.has(id)) {
        errors.push(`${pageLabel}发现重复的 cell id="${id}"`);
      } else {
        const item = { id, attrs, geo };
        cells.set(id, item);
        cellList.push(item);
      }
    }

    if (!cells.has("0")) errors.push(`${pageLabel}缺少必需的根单元 <mxCell id="0"/>`);
    if (!cells.has("1")) {
      errors.push(`${pageLabel}缺少必需的默认图层 <mxCell id="1" parent="0"/>`);
    } else if (cells.get("1").attrs.parent !== "0") {
      errors.push(`${pageLabel}<mxCell id="1"> 的 parent 必须为 "0"`);
    }

    const verticesByParent = new Map();
    const vertexBoxesById = new Map();

    for (const cell of cellList) {
      const { id, attrs, geo } = cell;
      if (id === "0" || id === "1") continue;

      if (!attrs.parent) {
        errors.push(`${pageLabel}cell id="${id}" 缺少 parent 属性`);
      } else if (!cells.has(attrs.parent)) {
        errors.push(`${pageLabel}cell id="${id}" 的 parent="${attrs.parent}" 不存在`);
      }

      const isVertex = attrs.vertex === "1";
      const isEdge = attrs.edge === "1";

      if (isVertex) {
        totalVertices++;
        if (!geo) {
          errors.push(`${pageLabel}节点 id="${id}" 缺少 <mxGeometry>`);
        } else {
          const x = Number(geo.x ?? 0);
          const y = Number(geo.y ?? 0);
          const width = Number(geo.width);
          const height = Number(geo.height);
          if (!Number.isFinite(width) || width <= 0 || !Number.isFinite(height) || height <= 0) {
            errors.push(`${pageLabel}节点 id="${id}" 的 width/height 必须为正数（当前 width=${geo.width}, height=${geo.height}）`);
          } else if (Number.isFinite(x) && Number.isFinite(y)) {
            const style = attrs.style ?? "";
            const styleMap = parseStyleMap(style);
            const isSwimlane = styleMap.swimlane === "1" || styleMap.shape === "swimlane";
            const isContainer = isSwimlane || styleMap.group === "1" || styleMap.container === "1";
            const startSize = isSwimlane ? (Number.isFinite(Number(styleMap.startSize)) ? Number(styleMap.startSize) : 23) : 0;
            const horizontalSwimlane = isSwimlane && styleMap.horizontal !== "0";
            const box = { id, parent: attrs.parent, x, y, width, height, isContainer, isSwimlane, startSize, horizontalSwimlane, styleMap, value: attrs.value ?? "" };
            vertexBoxesById.set(id, box);
            const list = verticesByParent.get(attrs.parent) ?? [];
            list.push(box);
            verticesByParent.set(attrs.parent, list);

            // 估算普通节点的文字截断风险（容器/泳道标题区不按整框估算）
            const lines = extractVisibleTextLines(attrs.value ?? "");
            if (!isContainer && lines.length > 0 && styleMap.text !== "1") {
              const fontSize = Number.isFinite(Number(styleMap.fontSize)) && Number(styleMap.fontSize) > 0 ? Number(styleMap.fontSize) : 12;
              const isRhombus = styleMap.rhombus === "1" || styleMap.shape === "rhombus";
              const usableW = Math.max(20, (isRhombus ? width * 0.58 : width) - 16);
              const usableH = Math.max(16, (isRhombus ? height * 0.62 : height) - 10);
              const wrappedLines = lines.reduce((sum, line) => {
                const needW = estimateLineWidth(line, fontSize);
                return sum + Math.max(1, Math.ceil(needW / usableW));
              }, 0);
              const lineHeight = fontSize * 1.35;
              if (wrappedLines * lineHeight > usableH * 1.18) {
                warnings.push(
                  `${pageLabel}节点 "${id}" 存在文字截断风险（当前 ${Math.round(width)}×${Math.round(height)}px，预计需约 ${wrappedLines} 行 / ${Math.round(wrappedLines * lineHeight + 12)}px 高），建议适当加宽或加高`
                );
              }
            }
          }
        }
      }

      if (isEdge) {
        totalEdges++;
        if (attrs.source && !cells.has(attrs.source)) {
          errors.push(`${pageLabel}连线 id="${id}" 的 source="${attrs.source}" 不存在`);
        }
        if (attrs.target && !cells.has(attrs.target)) {
          errors.push(`${pageLabel}连线 id="${id}" 的 target="${attrs.target}" 不存在`);
        }
        if (!attrs.source && !attrs.target && !geo) {
          warnings.push(`${pageLabel}连线 id="${id}" 既未指定 source/target 也无几何点`);
        }
      }
    }

    // 检查子节点是否溢出父容器或压住泳道标题栏
    for (const box of vertexBoxesById.values()) {
      const parentBox = vertexBoxesById.get(box.parent);
      if (!parentBox) continue;
      if (box.x < -2 || box.y < -2 || box.x + box.width > parentBox.width + 2 || box.y + box.height > parentBox.height + 2) {
        warnings.push(
          `${pageLabel}子节点 "${box.id}" 溢出父容器 "${parentBox.id}"（子区域 [${Math.round(box.x)}, ${Math.round(box.y)}, ${Math.round(box.x + box.width)}, ${Math.round(box.y + box.height)}]，容器尺寸 ${Math.round(parentBox.width)}×${Math.round(parentBox.height)}）`
        );
      } else if (parentBox.isSwimlane && parentBox.horizontalSwimlane && box.y < parentBox.startSize - 2) {
        warnings.push(
          `${pageLabel}子节点 "${box.id}" 的 y=${Math.round(box.y)} 压住了泳道/容器 "${parentBox.id}" 的标题栏（startSize=${parentBox.startSize}），建议将 y 调整到 ≥ ${parentBox.startSize + 10}`
        );
      }
    }

    // 检测同一 parent 下的明显节点重叠（重叠面积超过较小节点面积的 25%）
    for (const [parentId, boxes] of verticesByParent.entries()) {
      for (let i = 0; i < boxes.length; i++) {
        for (let j = i + 1; j < boxes.length; j++) {
          const a = boxes[i];
          const b = boxes[j];
          const ox = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
          const oy = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
          if (ox <= 4 || oy <= 4) continue;
          const overlapArea = ox * oy;
          const minArea = Math.min(a.width * a.height, b.width * b.height);
          if (minArea > 0 && overlapArea / minArea >= 0.25) {
            const containerHint = (a.isContainer !== b.isContainer)
              ? `（若应归属容器内，请检查是否漏设 parent="${a.isContainer ? a.id : b.id}" 并改为相对坐标）`
              : "";
            warnings.push(
              `${pageLabel}同容器(parent="${parentId}")内节点 "${a.id}" 与 "${b.id}" 严重重叠（重叠 ${Math.round(ox)}×${Math.round(oy)}px），建议拉开间距${containerHint}`
            );
          }
        }
      }
    }
  });

  return {
    ok: errors.length === 0,
    errors,
    warnings,
    stats: { diagrams: rootMatches.length, vertices: totalVertices, edges: totalEdges }
  };
}

// 仅作为 CLI 直接执行时运行（用 fileURLToPath 正确解码 Windows 中文/空格路径）
const isMain = Boolean(process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url)));
if (isMain) {
  const target = process.argv[2];
  if (!target) {
    console.error("用法: node validate_drawio.mjs <file.drawio>");
    process.exit(2);
  }
  const content = readFileSync(resolve(target), "utf8");
  const result = validateDrawioXml(content);
  console.log(`校验文件: ${target}`);
  console.log(`统计: ${result.stats.diagrams} 页, ${result.stats.vertices} 个节点, ${result.stats.edges} 条连线`);
  if (result.warnings.length > 0) {
    console.log(`\n告警 (${result.warnings.length}):`);
    for (const w of result.warnings) console.log(`  - [WARN] ${w}`);
  }
  if (result.errors.length > 0) {
    console.error(`\n错误 (${result.errors.length}):`);
    for (const e of result.errors) console.error(`  - [ERR] ${e}`);
    process.exit(1);
  }
  console.log("\nPASS: draw.io XML 校验通过");
}
