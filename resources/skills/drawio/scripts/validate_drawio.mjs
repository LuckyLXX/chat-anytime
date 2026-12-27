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
 *   3. ID 唯一性：每个 <mxCell>（或外层 <object>/<UserObject>）在页内必须有唯一 id
 *   4. 引用完整性：vertex/edge 的 parent、edge 的 source/target 均指向已存在的 cell
 *   5. 几何与布局质量：正宽高、文本截断风险、容器溢出、泳道标题遮挡、节点重叠、单页超大尺寸
 *   6. 布线与双主题质量：角点连接、同对节点并行连线重叠、复杂图缺失端口、暗色反色冲突配色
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

function isCornerCoord(xRaw, yRaw) {
  if (xRaw === undefined || yRaw === undefined) return false;
  const x = Number(xRaw);
  const y = Number(yRaw);
  return (x === 0 || x === 1) && (y === 0 || y === 1);
}

function normalizeHex(raw) {
  if (!raw || typeof raw !== "string") return undefined;
  const trimmed = raw.trim().toLowerCase();
  if (/^#[0-9a-f]{3}$/u.test(trimmed)) {
    return `#${trimmed[1]}${trimmed[1]}${trimmed[2]}${trimmed[2]}${trimmed[3]}${trimmed[3]}`;
  }
  if (/^#[0-9a-f]{6}$/u.test(trimmed)) return trimmed;
  return undefined;
}

function hexLuminance(hex) {
  const r = parseInt(hex.slice(1, 3), 16) / 255;
  const g = parseInt(hex.slice(3, 5), 16) / 255;
  const b = parseInt(hex.slice(5, 7), 16) / 255;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** 校验单个 <mxGraphModel> 片段，返回 { ok, errors, warnings, stats }。 */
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

    // 同时支持裸 <mxCell .../> 与外层 <object>/<UserObject id="..." label="..."> 包裹的 <mxCell>。
    const entryRe = /(?:<(object|UserObject)\b([^>]*?)>\s*)?<mxCell\b([^>]*?)(?:\/>|>([\s\S]*?)<\/mxCell>)(?:\s*<\/(?:object|UserObject)>)?/gu;
    const cells = new Map();
    const cellList = [];
    let m;
    while ((m = entryRe.exec(rootBody)) !== null) {
      const wrapperAttrs = m[2] ? parseAttributes(m[2]) : undefined;
      const cellAttrs = parseAttributes(m[3] ?? "");
      const attrs = Object.assign(Object.create(null), cellAttrs);
      if (wrapperAttrs) {
        if (!attrs.id && wrapperAttrs.id) attrs.id = wrapperAttrs.id;
        if (attrs.value === undefined && wrapperAttrs.label !== undefined) attrs.value = wrapperAttrs.label;
      }
      const inner = m[4] ?? "";
      const geoMatch = /<mxGeometry\b([^>]*?)(?:\/>|>)/u.exec(inner);
      const geo = geoMatch ? parseAttributes(geoMatch[1] ?? "") : undefined;
      const id = attrs.id;
      if (!id) {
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
    const edgePortBuckets = new Map();
    let pageEdges = 0;
    let pageEdgesWithoutPorts = 0;
    const darkHostileIds = [];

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
      const styleMap = parseStyleMap(attrs.style ?? "");

      if (isVertex) {
        totalVertices++;
        // 检测暗色画布下会被反色算法破坏的硬编码写法（白底泳道 / 纯黑大横幅）
        const swimFill = normalizeHex(styleMap.swimlaneFillColor);
        const fillHex = normalizeHex(styleMap.fillColor);
        const fontHex = normalizeHex(styleMap.fontColor);
        if (swimFill === "#ffffff") {
          darkHostileIds.push(`${id}(swimlaneFillColor=#ffffff)`);
        } else if (fillHex && fontHex && hexLuminance(fillHex) < 0.08 && hexLuminance(fontHex) > 0.85) {
          darkHostileIds.push(`${id}(深底${fillHex}+白字)`);
        }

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
            const isSwimlane = styleMap.swimlane === "1" || styleMap.shape === "swimlane";
            const isContainer = isSwimlane || styleMap.group === "1" || styleMap.container === "1";
            const startSize = isSwimlane ? (Number.isFinite(Number(styleMap.startSize)) ? Number(styleMap.startSize) : 23) : 0;
            const horizontalSwimlane = isSwimlane && styleMap.horizontal !== "0";
            const box = { id, parent: attrs.parent, x, y, width, height, isContainer, isSwimlane, startSize, horizontalSwimlane, styleMap, value: attrs.value ?? "" };
            vertexBoxesById.set(id, box);
            const list = verticesByParent.get(attrs.parent) ?? [];
            list.push(box);
            verticesByParent.set(attrs.parent, list);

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
        pageEdges++;
        if (attrs.source && !cells.has(attrs.source)) {
          errors.push(`${pageLabel}连线 id="${id}" 的 source="${attrs.source}" 不存在`);
        }
        if (attrs.target && !cells.has(attrs.target)) {
          errors.push(`${pageLabel}连线 id="${id}" 的 target="${attrs.target}" 不存在`);
        }
        if (!attrs.source && !attrs.target && !geo) {
          warnings.push(`${pageLabel}连线 id="${id}" 既未指定 source/target 也无几何点`);
        }
        const hasExit = styleMap.exitX !== undefined && styleMap.exitY !== undefined;
        const hasEntry = styleMap.entryX !== undefined && styleMap.entryY !== undefined;
        if (!hasExit || !hasEntry) {
          pageEdgesWithoutPorts++;
        }
        if (isCornerCoord(styleMap.exitX, styleMap.exitY) || isCornerCoord(styleMap.entryX, styleMap.entryY)) {
          warnings.push(
            `${pageLabel}连线 "${id}" 使用了节点角点连接（exit=${styleMap.exitX ?? "*"},${styleMap.exitY ?? "*"} / entry=${styleMap.entryX ?? "*"},${styleMap.entryY ?? "*"}），建议改用边中点或偏置点`
          );
        }
        if (attrs.source && attrs.target) {
          const portSig = `${attrs.source}->${attrs.target}|${styleMap.exitX ?? ""},${styleMap.exitY ?? ""},${styleMap.entryX ?? ""},${styleMap.entryY ?? ""}`;
          const list = edgePortBuckets.get(portSig) ?? [];
          list.push(id);
          edgePortBuckets.set(portSig, list);
        }
      }
    }

    // 复杂图连线缺少显式端口提示（简单小图不误报）
    if (pageEdges >= 6 && pageEdgesWithoutPorts / pageEdges > 0.7) {
      warnings.push(
        `${pageLabel}有 ${pageEdgesWithoutPorts}/${pageEdges} 条连线未显式指定 exitX/exitY/entryX/entryY，复杂图中容易绕线穿框，建议为主要连线补齐显式端口`
      );
    }

    // 同对节点多条并行连线共用同一端口
    for (const ids of edgePortBuckets.values()) {
      if (ids.length >= 2) {
        warnings.push(
          `${pageLabel}多条并行连线 (${ids.join(", ")}) 共用相同起止端口，容易重叠，建议用 exitY=0.3/0.7 等错开`
        );
      }
    }

    // 暗色反色冲突汇总提示
    if (darkHostileIds.length > 0) {
      warnings.push(
        `${pageLabel}存在暗色画布反色冲突样式：${darkHostileIds.slice(0, 4).join("、")}${darkHostileIds.length > 4 ? ` 等 ${darkHostileIds.length} 处` : ""}，建议省略 swimlaneFillColor / 改用原生柔和色板或 light-dark()`
      );
    }

    // 检查单页总尺寸是否超出合理视口范围
    const topBoxes = verticesByParent.get("1") ?? [];
    if (topBoxes.length > 0) {
      let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
      for (const b of topBoxes) {
        minX = Math.min(minX, b.x);
        minY = Math.min(minY, b.y);
        maxX = Math.max(maxX, b.x + b.width);
        maxY = Math.max(maxY, b.y + b.height);
      }
      const spanW = maxX - minX;
      const spanH = maxY - minY;
      if (spanW > 1600 || spanH > 1400) {
        warnings.push(
          `${pageLabel}单页画布内容过大（约 ${Math.round(spanW)}×${Math.round(spanH)}px），在侧边栏中缩放后文字难以辨认，建议收紧布局（目标 ≤ 1000×720）或拆分为多个 <diagram> 页签`
        );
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
