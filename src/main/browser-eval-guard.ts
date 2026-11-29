// 浏览器自动化的纯辅助算法（无 Electron 依赖，单测全覆盖）：
// 1. 静态只读 JS 守卫：解决 V8 debug-evaluate `throwOnSideEffect` 误杀
//    querySelectorAll / getComputedStyle 等纯读 DOM 查询的问题；
// 2. PNG/JPEG 头部尺寸解析：零 CDP 往返读取截图真实像素宽高；
// 3. 组合键解析：将 "Control+k" / "Shift+Enter" / "Meta+a" 解析为 CDP modifiers + 键规格。

/**
 * 剥离 JS 源码里的字符串字面量与注释（用空格占位，保留符号边界与 token 间隔），
 * 供静态只读守卫安全匹配运算符和标识符，避免字符串内容（如 `"a=b"`、`"click"`）
 * 触发误报。
 */
export function stripJsStringsAndComments(source: string): string {
  let out = "";
  let i = 0;
  const len = source.length;
  while (i < len) {
    const ch = source[i]!;
    const next = source[i + 1];
    // 行注释
    if (ch === "/" && next === "/") {
      i += 2;
      while (i < len && source[i] !== "\n") i++;
      out += " ";
      continue;
    }
    // 块注释
    if (ch === "/" && next === "*") {
      i += 2;
      while (i < len && !(source[i] === "*" && source[i + 1] === "/")) i++;
      i += 2;
      out += " ";
      continue;
    }
    // 单/双引号字符串
    if (ch === "'" || ch === '"') {
      const quote = ch;
      i += 1;
      while (i < len && source[i] !== quote) {
        if (source[i] === "\\") i += 2;
        else i += 1;
      }
      i += 1;
      out += '""';
      continue;
    }
    // 模板字符串：只保留 ${...} 内部表达式，字面量段清为空格（防止把写入藏在插值里）
    if (ch === "`") {
      i += 1;
      out += " ";
      while (i < len && source[i] !== "`") {
        if (source[i] === "\\") {
          i += 2;
          continue;
        }
        if (source[i] === "$" && source[i + 1] === "{") {
          i += 2;
          let depth = 1;
          let expr = "";
          while (i < len && depth > 0) {
            const c = source[i]!;
            if (c === "{") depth += 1;
            else if (c === "}") {
              depth -= 1;
              if (depth === 0) {
                i += 1;
                break;
              }
            }
            expr += c;
            i += 1;
          }
          out += ` (${stripJsStringsAndComments(expr)}) `;
          continue;
        }
        i += 1;
      }
      i += 1;
      out += " ";
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}

/**
 * 判断一条 JS 表达式是否属于「静态可证纯只读」（允许在 V8 `throwOnSideEffect`
 * 误判 DOM 只读方法时安全放行）。
 *
 * 保守原则（fail-closed）：只要命中任何写入/网络/导航/动态执行/赋值迹象即返回
 * `{ safe: false, reason }`，要求调用方升级到 `mode=write` 走用户权限确认。
 */
const MUTATION_PATTERNS: Array<{ pattern: RegExp; reason: string }> = [
  // 动态执行 / 构造器逃逸
  { pattern: /\b(eval|Function|setTimeout|setInterval|queueMicrotask|requestAnimationFrame)\s*\(/u, reason: "包含动态代码执行或定时器调度" },
  { pattern: /\bimport\s*\(/u, reason: "包含动态模块导入" },
  // 网络 / 导航 / 弹窗 / 剪贴板写入
  { pattern: /\b(fetch|XMLHttpRequest|WebSocket|EventSource|sendBeacon|open|close|print|alert|confirm|prompt|postMessage)\b/u, reason: "包含网络、窗口或通信调用" },
  { pattern: /\.(assign|replace|reload|pushState|replaceState|back|forward|go|writeText|write)\s*\(/u, reason: "包含导航或剪贴板写入调用" },
  // 存储与 Cookie 写入
  { pattern: /\b(localStorage|sessionStorage|indexedDB|caches)\s*\.\s*(setItem|removeItem|clear|deleteDatabase|open|delete)\b/u, reason: "包含本地存储写入" },
  { pattern: /\bdocument\s*\.\s*(write|writeln|execCommand)\s*\(/u, reason: "包含文档写入调用" },
  // DOM 变更与事件触发方法
  {
    pattern: /\.\s*(click|submit|reset|focus|blur|select|remove|append|prepend|appendChild|removeChild|replaceChild|replaceWith|insertBefore|insertAdjacentHTML|insertAdjacentElement|insertAdjacentText|setAttribute|removeAttribute|toggleAttribute|dispatchEvent|addEventListener|removeEventListener|scrollIntoView|scrollTo|scrollBy|play|pause|showModal|show|setSelectionRange)\s*\(/u,
    reason: "包含 DOM 交互或修改方法"
  },
  { pattern: /\bclassList\s*\.\s*(add|remove|toggle|replace)\s*\(/u, reason: "包含 classList 修改" },
  { pattern: /\bObject\s*\.\s*(assign|defineProperty|defineProperties|setPrototypeOf)\s*\(/u, reason: "包含对象属性修改" },
  { pattern: /\bReflect\s*\.\s*(set|deleteProperty|defineProperty|setPrototypeOf)\s*\(/u, reason: "包含 Reflect 写入" },
  // 不可控的数组/集合原地变异（只拦截显式改变已有宿主对象；局部新数组一般用 map/filter/slice）
  { pattern: /\bdelete\s+/u, reason: "包含 delete 运算符" },
  // 自增自减
  { pattern: /\+\+|--/u, reason: "包含自增或自减运算" },
  // 复合赋值 += -= *= /= %= **= &= |= ^= <<= >>= >>>= &&= ||= ??=
  { pattern: /(?:[+\-*/%&|^]|<<|>>|>>>|\*\*|&&|\|\||\?\?)=/u, reason: "包含复合赋值运算" },
  // 解构/普通赋值：允许声明语句 `const/let/var x = ...` 和对象字面量外，禁止给已有变量或属性赋值。
  // 先精确拦截常见属性赋值 `a.b = ...`、`a[k] = ...`（排除 `==` `===` `!=` `!==` `<=` `>=` `=>`）。
  { pattern: /(?:\.[A-Za-z_$][\w$]*|\])\s*=(?![=>])/u, reason: "包含属性或元素赋值" },
  // 裸变量重赋值：不在 const/let/var 声明后、且不是默认参数 `(a = 1)` —— 为保守起见，
  // 检测语句开头或分隔符后的 `ident =`（不含 `const/let/var` 前缀）。
  { pattern: /(?:^|[;{}])\s*(?!const\b|let\b|var\b)[A-Za-z_$][\w$]*\s*=(?![=>])/u, reason: "包含变量赋值" }
];

export function checkReadOnlyJs(expression: string): { safe: true } | { safe: false; reason: string } {
  const cleaned = stripJsStringsAndComments(expression);
  // 拒绝通过方括号计算属性调敏感全局（如 window["fetch"]()、document["cookie"]）
  if (/\b(?:window|globalThis|self|document)\s*\[/u.test(cleaned)) {
    return { safe: false, reason: "包含动态全局属性访问" };
  }
  for (const { pattern, reason } of MUTATION_PATTERNS) {
    if (pattern.test(cleaned)) return { safe: false, reason };
  }
  return { safe: true };
}

/**
 * 从 PNG 或 JPEG 二进制头直接解析像素宽高，避免截图后再发一次 `Runtime.evaluate`。
 * 无法识别时返回 undefined，由调用方平滑回退。
 */
export function parseImageDimensions(bytes: Buffer): { width: number; height: number } | undefined {
  if (bytes.length < 24) return undefined;
  // PNG: 8-byte signature + 4-byte length + "IHDR" + 4-byte width + 4-byte height (big-endian)
  if (
    bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47
    && bytes[12] === 0x49 && bytes[13] === 0x48 && bytes[14] === 0x44 && bytes[15] === 0x52
  ) {
    const width = bytes.readUInt32BE(16);
    const height = bytes.readUInt32BE(20);
    if (width > 0 && height > 0) return { width, height };
    return undefined;
  }
  // JPEG: SOI (FF D8) + 扫描 SOF0..SOF3 / SOF5..SOF7 / SOF9..SOF11 / SOF13..SOF15
  if (bytes[0] === 0xff && bytes[1] === 0xd8) {
    let offset = 2;
    while (offset + 9 <= bytes.length) {
      if (bytes[offset] !== 0xff) {
        offset += 1;
        continue;
      }
      while (offset < bytes.length && bytes[offset] === 0xff) offset += 1;
      if (offset >= bytes.length) break;
      const marker = bytes[offset]!;
      offset += 1;
      // 独立无长度段（SOI/EOI/RSTn/TEM）
      if (marker === 0xd8 || marker === 0xd9 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
      if (offset + 2 > bytes.length) break;
      const segLen = bytes.readUInt16BE(offset);
      if (segLen < 2 || offset + segLen > bytes.length) break;
      const isSof = (marker >= 0xc0 && marker <= 0xc3)
        || (marker >= 0xc5 && marker <= 0xc7)
        || (marker >= 0xc9 && marker <= 0xcb)
        || (marker >= 0xcd && marker <= 0xcf);
      if (isSof && segLen >= 7) {
        const height = bytes.readUInt16BE(offset + 3);
        const width = bytes.readUInt16BE(offset + 5);
        if (width > 0 && height > 0) return { width, height };
        return undefined;
      }
      offset += segLen;
    }
  }
  return undefined;
}

/** CDP `Input.dispatchKeyEvent` modifiers 位掩码：Alt=1, Ctrl=2, Meta=4, Shift=8。 */
export interface ParsedKeyChord {
  modifiers: number;
  baseKey: string;
}

const MODIFIER_BITS: Record<string, number> = {
  alt: 1,
  option: 1,
  ctrl: 2,
  control: 2,
  meta: 4,
  cmd: 4,
  command: 4,
  super: 4,
  shift: 8
};

/**
 * 解析按键或组合键：如 `"Enter"` → `{ modifiers: 0, baseKey: "Enter" }`，
 * `"Control+a"` / `"Ctrl+Shift+K"` / `"Shift+Enter"` → 对应 modifiers 位掩码 + 主键。
 * 单个 `"+"` 本身视为普通字符而非分隔符。
 */
export function parseKeyChord(raw: string): ParsedKeyChord {
  const trimmed = raw.trim();
  if (!trimmed || trimmed === "+") return { modifiers: 0, baseKey: trimmed };
  if (!trimmed.includes("+")) return { modifiers: 0, baseKey: trimmed };
  const parts = trimmed.split("+").map((part) => part.trim()).filter(Boolean);
  if (parts.length < 2) return { modifiers: 0, baseKey: trimmed };
  let modifiers = 0;
  for (let index = 0; index < parts.length - 1; index += 1) {
    const bit = MODIFIER_BITS[parts[index]!.toLowerCase()];
    if (bit === undefined) {
      // 不是合法修饰键组合，按原样交给单键处理
      return { modifiers: 0, baseKey: trimmed };
    }
    modifiers |= bit;
  }
  const baseKey = parts[parts.length - 1]!;
  return { modifiers, baseKey };
}

/** 构造字母/数字单字符在组合键里的 CDP key spec（如 Ctrl+A / Ctrl+C / Cmd+K）。 */
export function chordCharKeySpec(ch: string): { key: string; code: string; vk: number } | undefined {
  if (ch.length !== 1) return undefined;
  const upper = ch.toUpperCase();
  const codePoint = upper.charCodeAt(0);
  if (codePoint >= 65 && codePoint <= 90) {
    return { key: ch.toLowerCase(), code: `Key${upper}`, vk: codePoint };
  }
  if (codePoint >= 48 && codePoint <= 57) {
    return { key: ch, code: `Digit${ch}`, vk: codePoint };
  }
  return undefined;
}
