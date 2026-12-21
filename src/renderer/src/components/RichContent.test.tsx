import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { workspaceFilePreviewUrl } from "../../../shared/protocol";
import { CodeBlock, MarkdownPreviewContent, RichContent } from "./RichContent";

describe("RichContent preview rendering", () => {
  it("does not emit KaTeX markup for documents without math", () => {
    // 中文文档里的 ${sessionId} / $ARGUMENTS 曾被当 LaTeX 解析（性能 + 警告刷屏）。
    const markup = renderToStaticMarkup(
      <MarkdownPreviewContent
        content={"启动参数是 $ARGUMENTS，会话 id 是 ${sessionId}，预算 $100 到 $200 元。"}
        artifactPrefix="preview-doc"
        onOpenArtifact={() => undefined}
      />
    );
    expect(markup).not.toContain("katex");
    expect(markup).not.toContain("math-inline");
    // 原文照常显示（不做任何吞掉）
    expect(markup).toContain("$ARGUMENTS");
  });

  it("renders real LaTeX through KaTeX when present", () => {
    const markup = renderToStaticMarkup(
      <MarkdownPreviewContent content={"质能方程 $E = mc^2$ 很简洁。"} artifactPrefix="preview-math" onOpenArtifact={() => undefined} />
    );
    expect(markup).toContain("katex");
  });

  it("renders fences without a language as plain text instead of highlightAuto", () => {
    // highlightAuto 要遍历 192 种语法（150 行无语言围栏实测 703ms），改为纯文本输出。
    const code = Array.from({ length: 20 }, (_, i) => `const value${i} = ${i}; // 注释`).join("\n");
    const markup = renderToStaticMarkup(
      <MarkdownPreviewContent content={`\`\`\`\n${code}\n\`\`\``} artifactPrefix="preview-plain" onOpenArtifact={() => undefined} />
    );
    expect(markup).toContain("code-block");
    // 无语言时工具条显示 text，且不带任何 hljs 高亮 span。
    expect(markup).toContain("<span>text</span>");
    expect(markup).not.toContain("hljs");
  });

  it("still highlights code when a known language is declared", () => {
    const markup = renderToStaticMarkup(
      <MarkdownPreviewContent content={"```ts\nconst value = 1;\n```"} artifactPrefix="preview-ts" onOpenArtifact={() => undefined} />
    );
    expect(markup).toContain("hljs-keyword");
    expect(markup).toContain("<span>ts</span>");
  });

  it("does not nest the code card inside a second <pre>", () => {
    // 回归（2026-10-23）：块级代码由 code 覆盖渲染成 div.code-block，却还被 react-markdown
    // 的 <pre> 外壳套着——非法嵌套，气泡里 `.html-bubble pre` 的边框/底色会把代码卡再框一圈。
    const fence = renderToStaticMarkup(
      <MarkdownPreviewContent content={"```ts\nconst value = 1;\n```"} artifactPrefix="preview-nest" onOpenArtifact={() => undefined} />
    );
    expect(fence).toContain('class="code-block"');
    expect(fence).not.toContain("<pre><div class=\"code-block\"");
    const bubble = renderToStaticMarkup(
      <RichContent artifactPrefix="message-nest" onOpenArtifact={() => undefined} children={'<assistant_html><div><pre><code class="language-js">const a = 1;\nlet b = 2;</code></pre></div></assistant_html>'} />
    );
    expect(bubble).toContain("hljs-keyword");
    expect(bubble).not.toContain("<pre><div class=\"code-block\"");
  });

  it("reads language labels from the class-name variants models actually write", () => {
    // 模型的类名不一定是 language-xxx：lang-xxx / 裸类名 / 写在 <pre> 上都认。
    const variants = [
      '<pre><code class="language-js">const a = 1;\nlet b = 2;</code></pre>',
      '<pre><code class="lang-js">const a = 1;\nlet b = 2;</code></pre>',
      '<pre><code class="js">const a = 1;\nlet b = 2;</code></pre>',
      '<pre class="language-js"><code>const a = 1;\nlet b = 2;</code></pre>'
    ];
    for (const content of variants) {
      const markup = renderToStaticMarkup(
        <RichContent artifactPrefix="message-variant" onOpenArtifact={() => undefined} children={`<assistant_html><div>${content}</div></assistant_html>`} />
      );
      expect(markup).toContain("hljs-keyword");
      expect(markup).toContain("<span>js</span>");
    }
  });

  it("guesses the language when an unmistakable fence has no label", () => {
    // 统计：assistant 写的围栏七成没有语言标注（本机会话 928 / 1280）。
    // 只对「一眼能确定」的形态补标注，其余保持纯文本。
    const shell = renderToStaticMarkup(
      <MarkdownPreviewContent content={"```\n$ npm run build\n$ ls -la\n```"} artifactPrefix="preview-guess-shell" onOpenArtifact={() => undefined} />
    );
    expect(shell).toContain("<span>bash</span>");
    const json = renderToStaticMarkup(
      <MarkdownPreviewContent content={'```\n{\n  "version": "1.10.0"\n}\n```'} artifactPrefix="preview-guess-json" onOpenArtifact={() => undefined} />
    );
    expect(json).toContain("<span>json</span>");
    expect(json).toContain("hljs-attr");
    const diff = renderToStaticMarkup(
      <MarkdownPreviewContent content={"```\ndiff --git a/a.ts b/a.ts\n--- a/a.ts\n+++ b/a.ts\n@@ -1 +1 @@\n-a\n+b\n```"} artifactPrefix="preview-guess-diff" onOpenArtifact={() => undefined} />
    );
    expect(diff).toContain("<span>diff</span>");
  });

  it("keeps logs and explicitly-plain fences as plain text", () => {
    const logs = renderToStaticMarkup(
      <MarkdownPreviewContent content={"```\nTest Files  262 passed (262)\n     Tests  2973 passed (2973)\n  ✓ built in 22.35s\n```"} artifactPrefix="preview-logs" onOpenArtifact={() => undefined} />
    );
    expect(logs).toContain("<span>text</span>");
    expect(logs).not.toContain("hljs");
    // 作者显式写 ```text 时绝不猜（哪怕内容是 $ 开头的命令）
    const explicit = renderToStaticMarkup(
      <MarkdownPreviewContent content={"```text\n$ npm run build\n```"} artifactPrefix="preview-explicit-text" onOpenArtifact={() => undefined} />
    );
    expect(explicit).toContain("<span>text</span>");
    expect(explicit).not.toContain("hljs");
  });

  it("highlights the extra languages models label but the common subset lacks", () => {
    const env = renderToStaticMarkup(
      <MarkdownPreviewContent content={"```env\nAPP_ENV=production\nAPP_PORT=8080\n```"} artifactPrefix="preview-env" onOpenArtifact={() => undefined} />
    );
    // 标注显示作者写的 env，高亮走 hljs 的 properties 语法
    expect(env).toContain("<span>env</span>");
    expect(env).toContain("hljs-attr");
  });

  it("keeps model-authored classes on headings and lists inside bubbles", () => {
    // hast-util-sanitize 默认 schema 给 h2/li/ul/ol/a/code 钉了固定类名，specific
    // 规则短路 "*"：气泡里 <h2 class="card-title"> 的类名会被静默剥掉。
    const markup = renderToStaticMarkup(
      <RichContent artifactPrefix="message-classes" onOpenArtifact={() => undefined} children={'<assistant_html><div><h2 class="card-title">标题</h2><ul class="card-list"><li class="card-item">条目</li></ul></div></assistant_html>'} />
    );
    expect(markup).toContain('<h2 class="card-title"');
    expect(markup).toContain('<ul class="card-list"');
    expect(markup).toContain('<li class="card-item"');
  });

  it("injects heading ids for the outline and keeps them stable", () => {
    const content = "# 第一章\n\n正文\n\n## 小节\n\n### 第一章\n";
    const markup = renderToStaticMarkup(<MarkdownPreviewContent content={content} artifactPrefix="preview-outline" onOpenArtifact={() => undefined} />);
    expect(markup).toContain('<h1 id="第一章">');
    expect(markup).toContain('<h2 id="小节">');
    // 重名标题追加数字后缀（与 extractMarkdownHeadings 的 slugger 一致）。
    expect(markup).toContain('<h3 id="第一章-1">');
  });

  it("keeps heading ids aligned after the component re-renders", () => {
    // 回归（demo 冒烟实测发现）：早期实现用「闭包内计数器」按出现顺序分配 id，
    // 而 markdownComponents 被 useMemo 缓存、计数器会跨渲染持续累加，于是二次
    // 渲染后除个别标题外全部拿不到 id。现按 react-markdown 的 node.position
    // 行号查表，重复渲染必须每个标题都有稳定 id。
    const content = "# 标题甲\n\n## 标题乙\n\n### 标题丙\n\n#### 标题丁\n";
    const render = () => renderToStaticMarkup(<MarkdownPreviewContent content={content} artifactPrefix="preview-stable" onOpenArtifact={() => undefined} />);
    const first = render();
    const second = render();
    expect(first).toContain('<h1 id="标题甲">');
    expect(first).toContain('<h2 id="标题乙">');
    expect(first).toContain('<h3 id="标题丙">');
    expect(first).toContain('<h4 id="标题丁">');
    // 同一份内容重复渲染，id 序列完全一致（无漂移、无丢失）。
    expect(second).toBe(first);
  });

  it("assigns ids across segmented documents without drift", () => {
    // parseRichContent 会把含围栏 artifact 的文档切成多段，每段各自渲染。
    // 段内行号 → 全文条目对齐后，两段里的标题都能拿到正确 id。
    const content = ["# 开头", "", "正文", "", "```mermaid", "flowchart LR", " A --> B", "```", "", "## 图表之后", "", "### 结尾"].join("\n");
    const markup = renderToStaticMarkup(<MarkdownPreviewContent content={content} artifactPrefix="preview-seg" onOpenArtifact={() => undefined} />);
    expect(markup).toContain('id="开头"');
    expect(markup).toContain('id="图表之后"');
    expect(markup).toContain('id="结尾"');
  });

  it("does not inject heading ids when no outline is provided (chat bubbles)", () => {
    const markup = renderToStaticMarkup(
      <RichContent artifactPrefix="message-no-outline" onOpenArtifact={() => undefined}>{"# 气泡标题"}</RichContent>
    );
    expect(markup).toContain("气泡标题");
    expect(markup).not.toContain('id="气泡标题"');
  });

  it("resolves preview images against the markdown file directory", () => {
    const workspace = "D:\\\\workspace\\\\PiDesktop";
    const markup = renderToStaticMarkup(
      <MarkdownPreviewContent content={"![fig](../assets/fig.png)"} markdownPath="docs/guide/note.md" workspace={workspace} artifactPrefix="preview-img" onOpenArtifact={() => undefined} />
    );
    expect(markup).toContain(`src="${workspaceFilePreviewUrl(workspace, "docs/assets/fig.png")}"`);
  });
});

describe("RichContent dynamic bubbles", () => {
  it("renders dynamic assistant HTML directly in the chat bubble with an inert script", () => {
    const markup = renderToStaticMarkup(
      <RichContent
        artifactPrefix="message-1"
        onOpenArtifact={() => undefined}
        children={'<assistant_html><div><canvas id="stage"></canvas><script>requestAnimationFrame(() => {});</script></div></assistant_html>'}
      />
    );

    expect(markup).toContain("html-bubble");
    expect(markup).toContain('type="application/x-pidesktop-bubble-script"');
    expect(markup).not.toContain('class="artifact-card"');
  });

  it("carries the sanitized script source on data-script-source for the bubble runtime", () => {
    // Regression: the sanitizer never wrote dataScriptSource onto the script
    // node, so DynamicHtmlBubble's dataset.scriptSource read came back empty
    // and bubble scripts never executed despite passing the deny-regex gate.
    const markup = renderToStaticMarkup(
      <RichContent
        artifactPrefix="message-script-src"
        onOpenArtifact={() => undefined}
        children={'<assistant_html><div><script>container.querySelector("canvas");</script></div></assistant_html>'}
      />
    );
    expect(markup).toContain('data-script-source="container.querySelector(&quot;canvas&quot;);"');
  });

  it("keeps file URLs on images inside assistant HTML bubbles", () => {
    const markup = renderToStaticMarkup(
      <RichContent
        artifactPrefix="message-file-image"
        onOpenArtifact={() => undefined}
        children={'<assistant_html><div><img src="file:///D:/workspace/PiDesktop/poster.png" alt="poster" /></div></assistant_html>'}
      />
    );

    expect(markup).toContain('src="file:///D:/workspace/PiDesktop/poster.png"');
    expect(markup).toContain('alt="poster"');
  });

  it("maps workspace-relative image paths onto the preview protocol", () => {
    const workspace = "D:\\默认工作区";
    const bubble = renderToStaticMarkup(
      <RichContent
        artifactPrefix="message-relative-image"
        workspace={workspace}
        onOpenArtifact={() => undefined}
        children={'<assistant_html><div><img src="outputs/fox.png" alt="fox" /></div></assistant_html>'}
      />
    );
    expect(bubble).toContain(`src="${workspaceFilePreviewUrl(workspace, "outputs/fox.png")}"`);

    const markdown = renderToStaticMarkup(
      <RichContent artifactPrefix="message-relative-markdown" workspace={workspace} onOpenArtifact={() => undefined}>
        {"![fox](outputs/fox.png)"}
      </RichContent>
    );
    expect(markdown).toContain(`src="${workspaceFilePreviewUrl(workspace, "outputs/fox.png")}"`);
  });

  it("leaves relative image paths untouched without a workspace context", () => {
    const markup = renderToStaticMarkup(
      <RichContent
        artifactPrefix="message-relative-no-workspace"
        onOpenArtifact={() => undefined}
        children={'<assistant_html><div><img src="outputs/fox.png" alt="fox" /></div></assistant_html>'}
      />
    );
    expect(markup).toContain('src="outputs/fox.png"');
  });

  it("renders unclosed assistant HTML as lightweight markdown while streaming", () => {
    // Before the assistant_html closing tag arrives the segment is unclosed and
    // must NOT enter the heavy DynamicHtmlBubble pipeline (rehypeRaw + double
    // sanitize) on every streaming frame. It renders as lightweight markdown;
    // the interactive bubble mounts only once the closing tag lands.
    const markup = renderToStaticMarkup(
      <RichContent
        streaming
        artifactPrefix="message-stream"
        onOpenArtifact={() => undefined}
        children={'<assistant_html><div><canvas id="stage"></canvas><script>requestAnimationFrame(() => {});</script></div>'}
      />
    );
    expect(markup).not.toContain('type="application/x-pidesktop-bubble-script"');
  });

  it("renders indented HTML spans as elements, not a TEXT code block", () => {
    // Regression: assistant_html content with 4-space-indented <span> rows
    // after a blank line was being parsed by CommonMark as an indented code
    // block, producing a "TEXT" panel with escaped markup.
    const markup = renderToStaticMarkup(
      <RichContent
        artifactPrefix="message-spans"
        onOpenArtifact={() => undefined}
        children={'<assistant_html><div>\n\n    <span class="lg-spark s1">alpha</span>\n    <span class="lg-spark s2">beta</span>\n</div></assistant_html>'}
      />
    );
    expect(markup).not.toContain("<pre>");
    expect(markup).not.toContain("<code>");
    expect(markup).toContain('<span class="lg-spark s1"');
    expect(markup).toContain("alpha");
    expect(markup).toContain("beta");
  });

  it("preserves SVG gradient elements and keyframe animations inside bubbles", () => {
    // Regression: the heart bubble uses SVG <linearGradient>/<stop> and CSS
    // @keyframes. Both were silently stripped by the sanitizer and CSS pipeline.
    const markup = renderToStaticMarkup(
      <RichContent
        artifactPrefix="message-heart"
        onOpenArtifact={() => undefined}
        children={'<assistant_html>\n<style>\n@keyframes lg-heartbeat { 0%,100% { transform: scale(1); } 12% { transform: scale(1.16); } }\n.lg-heart-box { animation: lg-heartbeat 1.6s ease-in-out infinite; }\n</style>\n<div class="lg-heart-wrap">\n  <svg class="lg-heart-svg" viewBox="0 0 100 100">\n    <defs>\n      <linearGradient id="lgGrad" x1="0" y1="0" x2="0" y2="1">\n        <stop offset="0%" stop-color="#ff8fa3"></stop>\n        <stop offset="100%" stop-color="#c2253f"></stop>\n      </linearGradient>\n    </defs>\n    <path d="M50,88 C22,68 2,48 2,28" fill="url(#lgGrad)"></path>\n  </svg>\n</div>\n</assistant_html>'}
      />
    );
    expect(markup).not.toContain("<pre>");
    expect(markup).not.toContain("<code>");
    expect(markup).toContain("<svg");
    expect(markup).toContain("linearGradient");
    expect(markup).toContain("<stop");
    expect(markup).toContain("<path");
    // CSS @keyframes are sanitized via an offscreen stylesheet which requires
    // a real CSSOM; in the node test environment that path returns "" so the
    // style node is dropped. We assert the structure is preserved (no code
    // block) and verify keyframe sanitization in the dedicated sanitizer test.
    expect(markup).not.toContain("expression(");
  });

  it("strips dangerous attributes from SVG inside assistant HTML", () => {
    const markup = renderToStaticMarkup(
      <RichContent
        artifactPrefix="message-svg-safe"
        onOpenArtifact={() => undefined}
        children={'<assistant_html><svg viewBox="0 0 10 10"><circle cx="5" cy="5" r="3" onclick="alert(1)"></circle></svg></assistant_html>'}
      />
    );
    expect(markup).toContain("<circle");
    expect(markup).not.toContain("onclick");
  });

  it("keeps element ids unprefixed so CSS #id selectors and url(#id) references resolve", () => {
    // Regression: hast-util-sanitize's default clobber protection rewrites
    // id="badge" to id="user-content-badge", which silently broke every CSS
    // #id selector and SVG url(#id) reference inside bubbles.
    const markup = renderToStaticMarkup(
      <RichContent
        artifactPrefix="message-id-keep"
        onOpenArtifact={() => undefined}
        children={'<assistant_html><div><span id="badge">ok</span></div></assistant_html>'}
      />
    );
    expect(markup).toContain('id="badge"');
    expect(markup).not.toContain("user-content-");
  });

  it("renders data-send buttons, canvas and structural tags as real elements", () => {
    // Regression: none of these tags were in the sanitize schema's tagNames,
    // so the tags were stripped and only their text content survived —
    // data-send quick replies rendered as plain text and Canvas animations
    // vanished entirely.
    const markup = renderToStaticMarkup(
      <RichContent
        artifactPrefix="message-structure"
        onOpenArtifact={() => undefined}
        children={'<assistant_html><div><header class="card-head">标题</header><canvas id="stage" width="120" height="60"></canvas><button data-send="继续">下一步</button><figure><figcaption>说明</figcaption></figure></div></assistant_html>'}
      />
    );
    expect(markup).toContain('<header class="card-head"');
    expect(markup).toContain('<canvas id="stage" width="120" height="60"');
    expect(markup).toContain('class="html-action-button"');
    expect(markup).toContain('data-send="继续"');
    expect(markup).toContain("<figure>");
    expect(markup).toContain("<figcaption>");
  });

  it("preserves SVG filter, mask and clip-path definitions with url() references", () => {
    const markup = renderToStaticMarkup(
      <RichContent
        artifactPrefix="message-svg-fx"
        onOpenArtifact={() => undefined}
        children={'<assistant_html><svg viewBox="0 0 100 100"><defs><filter id="blurFx"><feGaussianBlur stdDeviation="3"></feGaussianBlur></filter><clipPath id="clipRound"><circle cx="50" cy="50" r="40"></circle></clipPath></defs><rect x="10" y="10" width="80" height="80" filter="url(#blurFx)" clip-path="url(#clipRound)"></rect></svg></assistant_html>'}
      />
    );
    expect(markup).toContain("<filter");
    expect(markup).toContain("feGaussianBlur");
    expect(markup).toContain('stdDeviation="3"');
    expect(markup).toContain("<clipPath");
    expect(markup).toContain('filter="url(#blurFx)"');
    expect(markup).toContain('clip-path="url(#clipRound)"');
  });

  it("plays workspace videos and audio through the preview protocol", () => {
    // 2026-10-24：video/audio 的 src 曾被 sanitize 的标签级白名单剥掉（video 列表
    // 里忘了写 src），RichVideo 拿不到 src 又无 children 就直接 return null——
    // 气泡里写了 <video> 什么都不显示，连 https 地址也活不下来。
    const video = renderToStaticMarkup(
      <RichContent
        artifactPrefix="message-video"
        workspace="D:/ws"
        onOpenArtifact={() => undefined}
        children={'<assistant_html><div><video src="outputs/demo.mp4" poster="outputs/poster.png" controls></video></div></assistant_html>'}
      />
    );
    expect(video).toContain('class="rich-media-video"');
    expect(video).toContain(`src="${workspaceFilePreviewUrl("D:/ws", "outputs/demo.mp4")}"`);
    expect(video).toContain(`poster="${workspaceFilePreviewUrl("D:/ws", "outputs/poster.png")}"`);

    const remote = renderToStaticMarkup(
      <RichContent
        artifactPrefix="message-video-remote"
        workspace="D:/ws"
        onOpenArtifact={() => undefined}
        children={'<assistant_html><div><video src="https://cdn.example.com/demo.mp4" controls></video></div></assistant_html>'}
      />
    );
    expect(remote).toContain('src="https://cdn.example.com/demo.mp4"');

    // <video><source> 变体同样要映射（子 source 的 src 走自己的组件覆盖）
    const nested = renderToStaticMarkup(
      <RichContent
        artifactPrefix="message-video-source"
        workspace="D:/ws"
        onOpenArtifact={() => undefined}
        children={'<assistant_html><div><video controls><source src="outputs/demo.mp4" type="video/mp4"></video></div></assistant_html>'}
      />
    );
    expect(nested).toContain(workspaceFilePreviewUrl("D:/ws", "outputs/demo.mp4"));
    expect(nested).toContain('type="video/mp4"');

    const audio = renderToStaticMarkup(
      <RichContent
        artifactPrefix="message-audio"
        workspace="D:/ws"
        onOpenArtifact={() => undefined}
        children={'<assistant_html><div><audio src="outputs/voice.mp3" controls></audio></div></assistant_html>'}
      />
    );
    expect(audio).toContain('class="rich-media-audio"');
    expect(audio).toContain(workspaceFilePreviewUrl("D:/ws", "outputs/voice.mp3"));

    // data: 视频仍拒绝：消毒只放行 data:image（base64 视频体积与注入面）
    const data = renderToStaticMarkup(
      <RichContent
        artifactPrefix="message-video-data"
        workspace="D:/ws"
        onOpenArtifact={() => undefined}
        children={'<assistant_html><div><video src="data:video/mp4;base64,AAAA" controls></video></div></assistant_html>'}
      />
    );
    expect(data).not.toContain("data:video");
    expect(data).not.toContain("rich-media-video");
  });

  it("compresses blank lines while streaming an unclosed bubble", () => {
    // dsh-raw-html v6.38 lesson: a blank line inside the card ends the
    // CommonMark HTML block, so indented follow-up lines would be parsed as
    // a code block (structure tearing / visible source). Compression keeps
    // the whole partial card inside a single HTML block.
    const markup = renderToStaticMarkup(
      <RichContent
        streaming
        artifactPrefix="message-stream-blank"
        onOpenArtifact={() => undefined}
        children={'<assistant_html><div>\n\n    <span class="s1">alpha</span>\n    <span class="s2">beta</span>\n</div>'}
      />
    );
    expect(markup).not.toContain("<pre>");
    expect(markup).not.toContain("<code>");
    expect(markup).toContain('<span class="s1"');
    expect(markup).toContain("beta");
  });

  it("only treats explicit data-send buttons as chat actions and keeps range inputs interactive", () => {
    const markup = renderToStaticMarkup(
      <RichContent
        artifactPrefix="message-controls"
        onOpenArtifact={() => undefined}
        onHtmlAction={() => undefined}
        children={'<assistant_html><div><button id="tab-a">切换视图</button><button data-send="继续分析">下一步</button><input id="workers" type="range" min="1" max="16" value="8" /></div></assistant_html>'}
      />
    );
    // 普通交互按钮不加 html-action-button（留给气泡脚本），只有显式 data-send 才作为快捷回复按钮。
    expect(markup).toContain('<button id="tab-a" type="button">切换视图</button>');
    expect(markup).toContain('class="html-action-button"');
    expect(markup).toContain('data-send="继续分析"');
    // 气泡内表单控件保留 id/min/max/value 且不强制 readOnly。
    expect(markup).toContain('id="workers"');
    expect(markup).toContain('type="range"');
    expect(markup).toContain('min="1"');
    expect(markup).toContain('max="16"');
    expect(markup).toContain('value="8"');
    expect(markup).not.toContain('readOnly');
  });

  it("renders inline widget fences as sandboxed iframes (and placeholder while streaming) without global debug leaks", () => {
    delete (globalThis as Record<string, unknown>).__mdFingerprints;

    const streamingWidget = renderToStaticMarkup(
      <RichContent
        streaming
        artifactPrefix="message-widget-stream"
        onOpenArtifact={() => undefined}
        children={'```widget title="延迟分布"\n<div>loading'}
      />
    );
    expect(streamingWidget).toContain("正在构建交互微件");
    expect(streamingWidget).not.toContain("<iframe");

    const settledWidget = renderToStaticMarkup(
      <RichContent
        artifactPrefix="message-widget-ready"
        onOpenArtifact={() => undefined}
        children={'说明文字\n\n```widget title="延迟分布"\n<div class="p-3">chart</div>\n```'}
      />
    );
    expect(settledWidget).toContain('data-inline-widget="true"');
    expect(settledWidget).toContain("inline-widget is-flush");
    expect(settledWidget).toContain("延迟分布");
    expect(settledWidget).toContain('sandbox="allow-scripts"');
    expect(settledWidget).not.toContain("allow-same-origin");
    expect(settledWidget).toContain("Content-Security-Policy");
    expect(settledWidget).toContain("源码");
    expect(settledWidget).not.toContain("<details class=\"inline-widget-source\"");
    expect(settledWidget).toContain("右侧打开");
    expect((globalThis as Record<string, unknown>).__mdFingerprints).toBeUndefined();

    // 误嵌在 <assistant_html> 内的 ```widget 应提升为沙箱 iframe，不泄漏围栏原文也不被气泡脚本黑名单误杀
    const nestedWidget = renderToStaticMarkup(
      <RichContent
        artifactPrefix="message-widget-nested"
        onOpenArtifact={() => undefined}
        children={[
          '<assistant_html><div style="padding:16px">',
          "<div>告警分析标题</div>",
          '```widget title="理财代销告警"',
          '<div class="lc" hidden><script>Array.prototype.forEach.call([], function(){});</script></div>',
          "```",
          "</div></assistant_html>"
        ].join("\n")}
      />
    );
    expect(nestedWidget).toContain("告警分析标题");
    expect(nestedWidget).toContain('data-inline-widget="true"');
    expect(nestedWidget).toContain("理财代销告警");
    expect(nestedWidget).toContain('sandbox="allow-scripts"');
    expect(nestedWidget).not.toContain("```widget");
  });

  it("resolves language aliases inside direct CodeBlock calls and keeps large files highlighted", () => {
    // 直接传入别名的调用方（如右侧文件预览/工具回执）也应走别名归一并高亮
    const directAlias = renderToStaticMarkup(<CodeBlock language="env" code={"APP_ENV=prod\nPORT=3000"} />);
    expect(directAlias).toContain("<span>env</span>");
    expect(directAlias).toContain("hljs-attr");

    // 超过 800 行的大文件走分块渐进高亮：首屏首块立即可见高亮且全文内容不截断
    const largeCode = Array.from({ length: 950 }, (_, i) => `export const item${i} = ${i};`).join("\n");
    const largeMarkup = renderToStaticMarkup(<CodeBlock language="typescript" code={largeCode} />);
    expect(largeMarkup).toContain("code-chunk");
    expect(largeMarkup).toContain("hljs-keyword");
    expect(largeMarkup).toContain("item0");
    expect(largeMarkup).toContain("item949");

    // 单行压缩文件降级为纯文本转义，不喂给 hljs 阻塞主线程
    const minified = `const payload="${"x".repeat(9000)}";`;
    const minifiedMarkup = renderToStaticMarkup(<CodeBlock language="javascript" code={minified} />);
    expect(minifiedMarkup).not.toContain("hljs-");
    expect(minifiedMarkup).toContain("const payload=");
  });
});
