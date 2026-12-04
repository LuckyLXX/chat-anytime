/* ChatAnyTime 产品说明文档站运行时脚本：路由、TOC 滚动监听、全文检索、交互清单、代码复制与双主题 */
(function () {
  "use strict";

  const DATA = window.CHATANYTIME_DOCS;
  if (!DATA || !DATA.groups || !DATA.pages) return;

  const THEME_KEY = "chatanytime-docs-theme";
  const CHECKLIST_KEY = "chatanytime-docs-checklist-v1";

  const orderedPageIds = DATA.groups.flatMap((group) => group.pages);
  const dom = {
    sidebar: document.getElementById("sidebar"),
    sidebarNav: document.getElementById("sidebar-nav"),
    sidebarFilter: document.getElementById("sidebar-filter"),
    sidebarBackdrop: document.getElementById("sidebar-backdrop"),
    menuToggle: document.getElementById("menu-toggle"),
    breadcrumb: document.getElementById("doc-breadcrumb"),
    docBody: document.getElementById("doc-body"),
    docPager: document.getElementById("doc-pager"),
    tocNav: document.getElementById("toc-nav"),
    mainContent: document.getElementById("main-content"),
    themeToggle: document.getElementById("theme-toggle"),
    backToTop: document.getElementById("back-to-top"),
    searchTrigger: document.getElementById("search-trigger"),
    searchModal: document.getElementById("search-modal"),
    searchInput: document.getElementById("search-input"),
    searchResults: document.getElementById("search-results"),
    searchClose: document.getElementById("search-close")
  };

  let currentPageId = "welcome";
  let tocObserver = null;
  let searchActiveIndex = 0;
  let currentSearchMatches = [];

  /* -------------------- 1. 主题切换 -------------------- */
  function readSavedTheme() {
    try {
      const saved = localStorage.getItem(THEME_KEY);
      if (saved === "light" || saved === "dark") return saved;
    } catch {
      /* 忽略受限存储环境 */
    }
    return window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  }

  function applyTheme(theme) {
    document.documentElement.dataset.theme = theme;
    try {
      localStorage.setItem(THEME_KEY, theme);
    } catch {
      /* 忽略 */
    }
  }

  applyTheme(readSavedTheme());
  dom.themeToggle.addEventListener("click", () => {
    const next = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
    applyTheme(next);
  });

  /* -------------------- 2. 移动端 / 窄屏目录抽屉 -------------------- */
  function setSidebarOpen(open) {
    dom.sidebar.classList.toggle("open", open);
    dom.sidebarBackdrop.hidden = !open;
  }

  dom.menuToggle.addEventListener("click", () => {
    setSidebarOpen(!dom.sidebar.classList.contains("open"));
  });
  dom.sidebarBackdrop.addEventListener("click", () => setSidebarOpen(false));

  /* -------------------- 3. 左侧目录渲染与过滤 -------------------- */
  function renderSidebar(filterText) {
    const needle = (filterText || "").trim().toLowerCase();
    const frag = document.createDocumentFragment();
    let totalMatched = 0;

    for (const group of DATA.groups) {
      const matchedPages = group.pages
        .map((id) => DATA.pages[id])
        .filter((page) => {
          if (!page) return false;
          if (!needle) return true;
          const hay = [page.title, page.group, ...(page.keywords || [])].join(" ").toLowerCase();
          return hay.includes(needle);
        });

      if (matchedPages.length === 0) continue;
      totalMatched += matchedPages.length;

      const section = document.createElement("div");
      section.className = "nav-group";

      const title = document.createElement("div");
      title.className = "nav-group-title";
      title.textContent = group.title;
      section.appendChild(title);

      for (const page of matchedPages) {
        const link = document.createElement("a");
        link.className = "nav-item" + (page.id === currentPageId ? " active" : "");
        link.href = `#/${page.id}`;
        link.title = page.title;
        link.dataset.pageId = page.id;

        const label = document.createElement("span");
        label.textContent = page.title;
        link.appendChild(label);

        if (page.badge) {
          const badge = document.createElement("span");
          badge.className = "nav-item-badge";
          badge.textContent = page.badge;
          link.appendChild(badge);
        }

        link.addEventListener("click", () => setSidebarOpen(false));
        section.appendChild(link);
      }

      frag.appendChild(section);
    }

    dom.sidebarNav.innerHTML = "";
    if (totalMatched === 0) {
      const empty = document.createElement("div");
      empty.className = "search-empty";
      empty.textContent = "未找到匹配章节，试试 Ctrl+K 全文搜索";
      dom.sidebarNav.appendChild(empty);
    } else {
      dom.sidebarNav.appendChild(frag);
    }
  }

  dom.sidebarFilter.addEventListener("input", () => renderSidebar(dom.sidebarFilter.value));

  /* -------------------- 4. 代码块增强（语言标 + 一键复制） -------------------- */
  function copyText(text) {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
      return navigator.clipboard.writeText(text).catch(() => fallbackCopy(text));
    }
    return Promise.resolve(fallbackCopy(text));
  }

  function fallbackCopy(text) {
    const area = document.createElement("textarea");
    area.value = text;
    area.style.position = "fixed";
    area.style.opacity = "0";
    document.body.appendChild(area);
    area.select();
    try {
      document.execCommand("copy");
    } finally {
      document.body.removeChild(area);
    }
  }

  function enhanceCodeBlocks() {
    const pres = dom.docBody.querySelectorAll("pre");
    for (const pre of pres) {
      if (pre.parentElement && pre.parentElement.classList.contains("code-block")) continue;
      const lang = pre.dataset.lang || "text";
      const code = pre.querySelector("code");
      const raw = code ? code.textContent : pre.textContent;

      const wrapper = document.createElement("div");
      wrapper.className = "code-block";

      const head = document.createElement("div");
      head.className = "code-head";
      const langSpan = document.createElement("span");
      langSpan.textContent = lang;
      const copyBtn = document.createElement("button");
      copyBtn.type = "button";
      copyBtn.className = "copy-btn";
      copyBtn.textContent = "复制";
      copyBtn.addEventListener("click", () => {
        void copyText(raw).then(() => {
          copyBtn.textContent = "已复制";
          copyBtn.classList.add("copied");
          setTimeout(() => {
            copyBtn.textContent = "复制";
            copyBtn.classList.remove("copied");
          }, 1600);
        });
      });

      head.appendChild(langSpan);
      head.appendChild(copyBtn);
      pre.parentNode.insertBefore(wrapper, pre);
      wrapper.appendChild(head);
      wrapper.appendChild(pre);
    }
  }

  /* -------------------- 5. 快速开始交互进度清单 -------------------- */
  function loadChecklistState() {
    try {
      const parsed = JSON.parse(localStorage.getItem(CHECKLIST_KEY) || "{}");
      return parsed && typeof parsed === "object" ? parsed : {};
    } catch {
      return {};
    }
  }

  function saveChecklistState(state) {
    try {
      localStorage.setItem(CHECKLIST_KEY, JSON.stringify(state));
    } catch {
      /* 忽略 */
    }
  }

  function bindChecklists() {
    const cards = dom.docBody.querySelectorAll("[data-checklist]");
    if (cards.length === 0) return;

    const state = loadChecklistState();
    for (const card of cards) {
      const boxes = Array.from(card.querySelectorAll("input[data-check-id]"));
      const countEl = card.querySelector("[data-checklist-count]");
      const fillEl = card.querySelector("[data-checklist-fill]");
      const resetBtn = card.querySelector("[data-checklist-reset]");

      const sync = () => {
        let done = 0;
        for (const box of boxes) {
          const checked = Boolean(state[box.dataset.checkId]);
          box.checked = checked;
          const row = box.closest(".checklist-item");
          if (row) row.classList.toggle("done", checked);
          if (checked) done += 1;
        }
        if (countEl) {
          countEl.textContent = done === boxes.length
            ? `${done} / ${boxes.length} 全部完成`
            : `${done} / ${boxes.length} 已完成`;
        }
        if (fillEl) {
          fillEl.style.width = boxes.length > 0 ? `${Math.round((done / boxes.length) * 100)}%` : "0%";
        }
      };

      for (const box of boxes) {
        box.addEventListener("change", () => {
          state[box.dataset.checkId] = box.checked;
          saveChecklistState(state);
          sync();
        });
      }

      if (resetBtn) {
        resetBtn.addEventListener("click", () => {
          for (const box of boxes) delete state[box.dataset.checkId];
          saveChecklistState(state);
          sync();
        });
      }

      sync();
    }
  }

  /* -------------------- 6. 右侧本页目录（Scroll Spy） -------------------- */
  function buildToc() {
    if (tocObserver) {
      tocObserver.disconnect();
      tocObserver = null;
    }
    dom.tocNav.innerHTML = "";
    const headings = Array.from(dom.docBody.querySelectorAll("h2, h3"));
    if (headings.length === 0) {
      dom.tocNav.innerHTML = `<span class="toc-link">本页无二级标题</span>`;
      return;
    }

    const linkMap = new Map();
    headings.forEach((heading, idx) => {
      if (!heading.id) heading.id = `section-${idx + 1}`;
      const link = document.createElement("a");
      link.className = `toc-link depth-${heading.tagName === "H3" ? "3" : "2"}`;
      link.href = `#/${currentPageId}#${heading.id}`;
      link.textContent = heading.textContent.trim();
      link.addEventListener("click", (event) => {
        event.preventDefault();
        heading.scrollIntoView({ behavior: "smooth", block: "start" });
        history.replaceState(null, "", `#/${currentPageId}#${heading.id}`);
        setActiveToc(heading.id);
      });
      dom.tocNav.appendChild(link);
      linkMap.set(heading.id, link);
    });

    function setActiveToc(id) {
      for (const [key, link] of linkMap.entries()) {
        link.classList.toggle("active", key === id);
      }
    }

    setActiveToc(headings[0].id);

    if ("IntersectionObserver" in window) {
      tocObserver = new IntersectionObserver(
        (entries) => {
          const visible = entries
            .filter((entry) => entry.isIntersecting)
            .sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top);
          if (visible.length > 0) setActiveToc(visible[0].target.id);
        },
        { rootMargin: "-76px 0px -65% 0px", threshold: 0.1 }
      );
      for (const heading of headings) tocObserver.observe(heading);
    }
  }

  /* -------------------- 7. 上下篇导航与路由渲染 -------------------- */
  function renderPager(pageId) {
    const idx = orderedPageIds.indexOf(pageId);
    const prevId = idx > 0 ? orderedPageIds[idx - 1] : null;
    const nextId = idx >= 0 && idx < orderedPageIds.length - 1 ? orderedPageIds[idx + 1] : null;
    const prev = prevId ? DATA.pages[prevId] : null;
    const next = nextId ? DATA.pages[nextId] : null;

    dom.docPager.innerHTML = [
      prev
        ? `<a class="pager-card prev" href="#/${prev.id}"><span class="pager-dir">← 上一篇</span><span class="pager-title">${escapeHtml(prev.title)}</span></a>`
        : `<div></div>`,
      next
        ? `<a class="pager-card next" href="#/${next.id}"><span class="pager-dir">下一篇 →</span><span class="pager-title">${escapeHtml(next.title)}</span></a>`
        : `<div></div>`
    ].join("");
  }

  function parseRoute(hash) {
    const cleaned = (hash || "").replace(/^#\/?/, "");
    if (!cleaned) return { pageId: "welcome", anchor: "" };
    const [rawPage, rawAnchor] = cleaned.split("#");
    const pageId = DATA.pages[rawPage] ? rawPage : "welcome";
    return { pageId, anchor: rawAnchor || "" };
  }

  function renderPage(pageId, anchor) {
    const page = DATA.pages[pageId] || DATA.pages.welcome;
    currentPageId = page.id;

    document.title = `${page.title} · ChatAnyTime 使用手册`;
    dom.breadcrumb.innerHTML = `<span class="crumb-group">${escapeHtml(page.group)}</span><span>/</span><span>${escapeHtml(page.title)}</span>`;
    dom.docBody.innerHTML = page.html;

    enhanceCodeBlocks();
    bindChecklists();
    buildToc();
    renderPager(page.id);
    renderSidebar(dom.sidebarFilter.value);

    // 高亮顶栏快捷链接
    for (const topLink of document.querySelectorAll("[data-top-route]")) {
      topLink.classList.toggle("active", topLink.dataset.topRoute === page.id);
    }

    if (anchor) {
      const target = document.getElementById(anchor);
      if (target) {
        requestAnimationFrame(() => target.scrollIntoView({ behavior: "smooth", block: "start" }));
        return;
      }
    }
    window.scrollTo({ top: 0, behavior: "instant" });
  }

  function syncFromHash() {
    const { pageId, anchor } = parseRoute(window.location.hash);
    renderPage(pageId, anchor);
  }

  window.addEventListener("hashchange", syncFromHash);
  dom.backToTop.addEventListener("click", () => window.scrollTo({ top: 0, behavior: "smooth" }));

  /* -------------------- 8. 全文检索（Ctrl+K） -------------------- */
  function escapeHtml(text) {
    return String(text)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function stripHtml(html) {
    const temp = document.createElement("div");
    temp.innerHTML = html;
    return (temp.textContent || "").replace(/\s+/g, " ").trim();
  }

  const searchIndex = orderedPageIds.map((id) => {
    const page = DATA.pages[id];
    const temp = document.createElement("div");
    temp.innerHTML = page.html;
    const headings = Array.from(temp.querySelectorAll("h2, h3")).map((el) => ({
      id: el.id || "",
      text: (el.textContent || "").trim()
    }));
    return {
      id: page.id,
      group: page.group,
      title: page.title,
      keywords: (page.keywords || []).join(" "),
      headings,
      plain: stripHtml(page.html)
    };
  });

  function highlight(text, tokens) {
    let out = escapeHtml(text);
    for (const token of tokens) {
      if (!token) continue;
      const safe = token.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      out = out.replace(new RegExp(`(${safe})`, "gi"), "<mark>$1</mark>");
    }
    return out;
  }

  function makeSnippet(plain, tokens) {
    const lower = plain.toLowerCase();
    let firstPos = -1;
    for (const token of tokens) {
      const idx = lower.indexOf(token);
      if (idx >= 0 && (firstPos < 0 || idx < firstPos)) firstPos = idx;
    }
    if (firstPos < 0) return plain.slice(0, 120) + (plain.length > 120 ? "…" : "");
    const start = Math.max(0, firstPos - 36);
    const end = Math.min(plain.length, firstPos + 104);
    return (start > 0 ? "…" : "") + plain.slice(start, end) + (end < plain.length ? "…" : "");
  }

  function runSearch(query) {
    const raw = (query || "").trim().toLowerCase();
    const tokens = raw.split(/\s+/).filter(Boolean);

    if (tokens.length === 0) {
      currentSearchMatches = searchIndex.slice(0, 8).map((doc) => ({
        pageId: doc.id,
        anchor: "",
        group: doc.group,
        title: doc.title,
        snippet: doc.plain.slice(0, 110) + "…"
      }));
    } else {
      const scored = [];
      for (const doc of searchIndex) {
        const titleLower = doc.title.toLowerCase();
        const kwLower = doc.keywords.toLowerCase();
        const plainLower = doc.plain.toLowerCase();
        const combined = `${titleLower} ${doc.group.toLowerCase()} ${kwLower} ${plainLower}`;
        if (!tokens.every((token) => combined.includes(token))) continue;

        let score = 0;
        let matchedHeading = null;
        for (const token of tokens) {
          if (titleLower.includes(token)) score += 30;
          if (kwLower.includes(token)) score += 16;
          for (const h of doc.headings) {
            if (h.text.toLowerCase().includes(token)) {
              score += 12;
              if (!matchedHeading && h.id) matchedHeading = h;
            }
          }
          if (plainLower.includes(token)) score += 5;
        }
        scored.push({
          score,
          pageId: doc.id,
          anchor: matchedHeading ? matchedHeading.id : "",
          group: matchedHeading ? `${doc.group} · ${matchedHeading.text}` : doc.group,
          title: doc.title,
          snippet: makeSnippet(doc.plain, tokens)
        });
      }
      scored.sort((a, b) => b.score - a.score);
      currentSearchMatches = scored.slice(0, 12);
    }

    searchActiveIndex = 0;
    renderSearchResults(tokens);
  }

  function renderSearchResults(tokens) {
    if (currentSearchMatches.length === 0) {
      dom.searchResults.innerHTML = `<div class="search-empty">没有找到与「${escapeHtml(dom.searchInput.value)}」相关的文档内容</div>`;
      return;
    }

    dom.searchResults.innerHTML = currentSearchMatches
      .map((item, index) => `
        <button type="button" class="search-result-item${index === searchActiveIndex ? " active" : ""}" data-search-index="${index}" role="option" aria-selected="${index === searchActiveIndex}">
          <div class="search-result-meta">${escapeHtml(item.group)}</div>
          <div class="search-result-title">${tokens.length ? highlight(item.title, tokens) : escapeHtml(item.title)}</div>
          <div class="search-result-snippet">${tokens.length ? highlight(item.snippet, tokens) : escapeHtml(item.snippet)}</div>
        </button>
      `)
      .join("");

    for (const btn of dom.searchResults.querySelectorAll("[data-search-index]")) {
      btn.addEventListener("click", () => {
        const idx = Number(btn.dataset.searchIndex);
        selectSearchResult(idx);
      });
    }
  }

  function selectSearchResult(index) {
    const item = currentSearchMatches[index];
    if (!item) return;
    closeSearch();
    const nextHash = item.anchor ? `#/${item.pageId}#${item.anchor}` : `#/${item.pageId}`;
    if (window.location.hash === nextHash) renderPage(item.pageId, item.anchor);
    else window.location.hash = nextHash;
  }

  function openSearch() {
    dom.searchModal.hidden = false;
    dom.searchInput.value = "";
    runSearch("");
    requestAnimationFrame(() => dom.searchInput.focus());
  }

  function closeSearch() {
    dom.searchModal.hidden = true;
  }

  dom.searchTrigger.addEventListener("click", openSearch);
  dom.searchClose.addEventListener("click", closeSearch);
  dom.searchModal.addEventListener("click", (event) => {
    if (event.target === dom.searchModal) closeSearch();
  });
  dom.searchInput.addEventListener("input", () => runSearch(dom.searchInput.value));

  document.addEventListener("keydown", (event) => {
    const isModifier = event.ctrlKey || event.metaKey;
    if (isModifier && event.key.toLowerCase() === "k") {
      event.preventDefault();
      if (dom.searchModal.hidden) openSearch();
      else closeSearch();
      return;
    }

    if (!dom.searchModal.hidden) {
      if (event.key === "Escape") {
        event.preventDefault();
        closeSearch();
      } else if (event.key === "ArrowDown" && currentSearchMatches.length > 0) {
        event.preventDefault();
        searchActiveIndex = (searchActiveIndex + 1) % currentSearchMatches.length;
        renderSearchResults(dom.searchInput.value.trim().toLowerCase().split(/\s+/).filter(Boolean));
      } else if (event.key === "ArrowUp" && currentSearchMatches.length > 0) {
        event.preventDefault();
        searchActiveIndex = (searchActiveIndex - 1 + currentSearchMatches.length) % currentSearchMatches.length;
        renderSearchResults(dom.searchInput.value.trim().toLowerCase().split(/\s+/).filter(Boolean));
      } else if (event.key === "Enter" && currentSearchMatches.length > 0) {
        event.preventDefault();
        selectSearchResult(searchActiveIndex);
      }
      return;
    }

    if (event.key === "/" && document.activeElement && !["INPUT", "TEXTAREA"].includes(document.activeElement.tagName)) {
      event.preventDefault();
      openSearch();
    }
  });

  /* 初始化渲染 */
  syncFromHash();
})();
