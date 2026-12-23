import { describe, expect, it } from "vitest";
import {
  compileReviewAnnotationsPrompt,
  extractDiffRangeExcerpt,
  formatBrowserAnchor,
  formatDiffAnchor,
  formatSelectionAnchor,
  parseUnifiedDiff,
  type ReviewAnnotation
} from "./review-annotations";

const MULTI_HUNK_PATCH = [
  "diff --git a/src/auth/AuthGuard.tsx b/src/auth/AuthGuard.tsx",
  "index 1111111..2222222 100644",
  "--- a/src/auth/AuthGuard.tsx",
  "+++ b/src/auth/AuthGuard.tsx",
  "@@ -10,4 +10,5 @@ export function guard() {",
  " const a = 1;",
  "-const b = oldVal;",
  "+const b = newVal;",
  "+const c = extraVal;",
  " return a + b;",
  "@@ -40,3 +41,4 @@ export function refresh() {",
  " const token = read();",
  "-return token;",
  "+if (!token) throw new Error('missing');",
  "+return token.trim();",
  "\\ No newline at end of file"
].join("\r\n");

describe("parseUnifiedDiff", () => {
  it("归一化 CRLF 并正确解析多 hunk 双列真实行号与 meta 行", () => {
    const lines = parseUnifiedDiff(MULTI_HUNK_PATCH);
    const meta = lines.filter((line) => line.kind === "meta");
    expect(meta.length).toBe(5);
    expect(meta.every((line) => !line.commentable)).toBe(true);

    const hunks = lines.filter((line) => line.kind === "hunk");
    expect(hunks.length).toBe(2);

    const removed1 = lines.find((line) => line.text === "const b = oldVal;");
    expect(removed1).toMatchObject({ kind: "remove", oldLine: 11, newLine: null, anchorLine: 11, anchorSide: "old", hunkIndex: 0 });

    const added1 = lines.find((line) => line.text === "const b = newVal;");
    expect(added1).toMatchObject({ kind: "add", oldLine: null, newLine: 11, anchorLine: 11, anchorSide: "new", hunkIndex: 0 });

    const added2 = lines.find((line) => line.text === "const c = extraVal;");
    expect(added2).toMatchObject({ kind: "add", oldLine: null, newLine: 12, anchorLine: 12, anchorSide: "new", hunkIndex: 0 });

    const hunk2Add = lines.find((line) => line.text === "return token.trim();");
    expect(hunk2Add).toMatchObject({ kind: "add", oldLine: null, newLine: 43, anchorLine: 43, anchorSide: "new", hunkIndex: 1 });
  });

  it("无 hunk 头时退化为 1-based 可批注行", () => {
    const lines = parseUnifiedDiff("+line1\n context2\n-old3\n");
    expect(lines.length).toBe(3);
    expect(lines[0]).toMatchObject({ kind: "add", newLine: 1, anchorLine: 1, anchorSide: "new", commentable: true });
    expect(lines[1]).toMatchObject({ kind: "context", oldLine: 1, newLine: 2, anchorLine: 2, anchorSide: "new", commentable: true });
    expect(lines[2]).toMatchObject({ kind: "remove", oldLine: 2, newLine: null, anchorLine: 2, anchorSide: "old", commentable: true });
  });
});

describe("anchor 与 excerpt 格式化", () => {
  it("支持单行、范围、旧行号和 Windows 路径", () => {
    expect(formatDiffAnchor("D:\\repo\\src\\AuthGuard.tsx", 42, 42, "new")).toBe("AuthGuard.tsx:L42");
    expect(formatDiffAnchor("src/AuthGuard.tsx", 48, 46, "new")).toBe("AuthGuard.tsx:L46–L48");
    expect(formatDiffAnchor("src/AuthGuard.tsx", 18, 20, "old")).toBe("AuthGuard.tsx:旧L18–L20");
    expect(formatSelectionAnchor("docs\\方案.md")).toBe("方案.md · 选区");
    expect(formatBrowserAnchor("http://localhost:5173/login", "button.submit")).toBe("button.submit");
    expect(formatBrowserAnchor("http://localhost:5173/login")).toBe("localhost:5173/login · 划词");
  });

  it("提取指定 hunk、侧别与行号范围代码摘录", () => {
    const lines = parseUnifiedDiff(MULTI_HUNK_PATCH);
    expect(extractDiffRangeExcerpt(lines, 0, "new", 11, 12)).toBe("const b = newVal;\nconst c = extraVal;");
    expect(extractDiffRangeExcerpt(lines, 1, "old", 41, 41)).toBe("return token;");
  });
});

describe("compileReviewAnnotationsPrompt", () => {
  it("空列表返回 undefined", () => {
    expect(compileReviewAnnotationsPrompt([])).toBeUndefined();
  });

  it("按来源分组编译四类批注，多行代码摘录必须带语言标注且无裸围栏", () => {
    const items: ReviewAnnotation[] = [
      {
        id: "1",
        kind: "diff",
        source: "src/auth/AuthGuard.tsx",
        anchor: "AuthGuard.tsx:L11–L12",
        lineStart: 11,
        lineEnd: 12,
        lineSide: "new",
        excerpt: "const b = newVal;\nconst c = extraVal;",
        note: "合并为常量对象",
        createdAt: 1
      },
      {
        id: "2",
        kind: "diff",
        source: "src/auth/AuthGuard.tsx",
        anchor: "AuthGuard.tsx:旧L11",
        lineStart: 11,
        lineEnd: 11,
        lineSide: "old",
        excerpt: "const b = oldVal;",
        note: "确认无需兼容旧字段",
        createdAt: 2
      },
      {
        id: "3",
        kind: "selection",
        source: "docs/方案.md",
        anchor: "方案.md · 选区",
        excerpt: "并发 401 直接各自刷新",
        note: "改成单飞 Promise",
        createdAt: 3
      },
      {
        id: "4",
        kind: "browser-element",
        source: "http://localhost:5173/login",
        anchor: "button.login-submit",
        selector: "button.login-submit",
        elementDescription: '<button type="submit"> "登录"',
        excerpt: "立即进入",
        note: "增加 loading 禁用态",
        createdAt: 4
      },
      {
        id: "5",
        kind: "browser-selection",
        source: "http://localhost:5173/login",
        anchor: "localhost:5173/login · 划词",
        excerpt: "a".repeat(900),
        note: "精简安全提示文案",
        createdAt: 5
      }
    ];

    const prompt = compileReviewAnnotationsPrompt(items)!;
    expect(prompt).toContain("请按以下 5 条审阅批注逐项修改");
    expect(prompt).toContain("### src/auth/AuthGuard.tsx");
    expect(prompt).toContain("1. **[L11–L12]** 合并为常量对象");
    expect(prompt).toContain("```tsx");
    expect(prompt).toContain("2. **[旧L11]** 确认无需兼容旧字段");
    expect(prompt).toContain("> `const b = oldVal;`");
    expect(prompt).toContain("3. **[选区批注]** 改成单飞 Promise");
    expect(prompt).toContain("4. **[页面元素 `button.login-submit`]** 增加 loading 禁用态");
    expect(prompt).toContain("5. **[网页选区]** 精简安全提示文案");
    expect(prompt).toContain("```text");
    expect(prompt).not.toContain("a".repeat(700));
    expect(prompt.split("\n").some((line) => /^\s*```\s*$/.test(line))).toBe(true);
    // 确保所有开围栏都带语言标注（偶数是开围栏，奇数是闭围栏）
    const fenceLines = prompt.split("\n").filter((line) => /^\s*```/.test(line));
    expect(fenceLines.length % 2).toBe(0);
    for (let i = 0; i < fenceLines.length; i += 2) {
      expect(fenceLines[i]!.trim()).toMatch(/^```[a-z0-9-]+$/i);
    }
  });
});
