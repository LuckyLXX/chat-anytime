/**
 * 注入离线 draw.io（pidesktop-file://drawio/js/PostConfig.js）的轻量桥接脚本。
 *
 * draw.io 的 bootstrap.js 在非官方域名下会自动于 app.min.js 之后加载 `js/PostConfig.js`。
 * 由主进程协议路由统一提供此脚本，无需重新打包 draw.war 即可让离线画布具备类似
 * next-ai-draw-io 的原生能力：
 *  1. 原地切换亮/暗模式与注入主题 CSS（不销毁重载 iframe）；
 *  2. 启动自动收起侧栏/格式面板、拖拽分栏宽度不误触面板开关、柔和网格；
 *  3. 单页 AI 改动走 ReplaceDiagram 原地替换（保留 Ctrl+Z 撤销栈）+ 3 秒橙金变更高亮；
 *  4. 按图形包围盒智能居中/适配视口（不超 100%），分栏缩放时 keepCenter；
 *  5. 上报当前选中节点（id/文案/坐标/弹窗状态），支持画布旁浮层「让 AI 修改 / 编辑样式」。
 */
export const DRAWIO_BRIDGE_POST_CONFIG_JS = `/* PiDesktop offline draw.io bridge (served as js/PostConfig.js) */
window.ICONSEARCH_PATH = null;
window.ICON_SERVICE_PATH = null;

(function () {
  if (window.__piDrawioBridgeInstalled) return;
  window.__piDrawioBridgeInstalled = true;

  var ui = null;
  var attached = false;
  var pendingCss = null;
  var pendingDark = null;
  var fileTitle = null;
  var fitting = false;
  var lastAutoFitAt = 0;
  var lastOpenedAt = 0;
  var highlights = [];
  var fadeTimer = null;
  var outlineTimer = null;
  var selectionRaf = 0;

  var STYLE_ID = "pi-drawio-theme";
  var OUTLINE_MS = 3000;
  var FADE_MS = 400;
  var HIGHLIGHT_HALO = "#f59e0b";
  var HIGHLIGHT_STROKE = "#b45309";
  var LIGHT_GRID = "#eceef1";
  var DARK_GRID = "#2a2f3a";

  function postToParent(payload) {
    try {
      if (window.parent && window.parent !== window) {
        window.parent.postMessage(JSON.stringify(payload), "*");
      }
    } catch (_) {}
  }

  function getGraph() {
    return ui && ui.editor ? ui.editor.graph : null;
  }

  function applyCss(css) {
    pendingCss = typeof css === "string" ? css : "";
    try {
      var head = document.head || document.documentElement;
      if (!head) return;
      var style = document.getElementById(STYLE_ID);
      if (!style) {
        style = document.createElement("style");
        style.id = STYLE_ID;
        head.appendChild(style);
      }
      style.textContent = pendingCss;
    } catch (_) {}
  }

  function softenGrid() {
    var g = getGraph();
    if (!g || !g.view) return;
    try {
      g.view.defaultGridColor = LIGHT_GRID;
      g.view.defaultDarkGridColor = DARK_GRID;
      if (window.mxUtils && window.mxUtils.lightDarkColorSupported) {
        g.view.gridColor = "light-dark(" + LIGHT_GRID + ", " + DARK_GRID + ")";
      } else {
        var dark = !!(window.Editor && typeof window.Editor.isDarkMode === "function" && window.Editor.isDarkMode());
        g.view.gridColor = dark ? DARK_GRID : LIGHT_GRID;
      }
      g.view.validateBackground();
    } catch (_) {}
  }

  function applyDarkMode(dark) {
    pendingDark = !!dark;
    if (!ui || typeof ui.setDarkMode !== "function") return;
    try {
      var current = window.Editor && typeof window.Editor.isDarkMode === "function" ? !!window.Editor.isDarkMode() : null;
      if (current !== pendingDark) {
        ui.setDarkMode(pendingDark);
      }
      softenGrid();
    } catch (_) {}
  }

  function isFormatPanelOpen() {
    if (!ui) return false;
    try {
      if (typeof ui.isFormatPanelVisible === "function") return !!ui.isFormatPanelVisible();
      return (ui.formatWidth || 0) > 0;
    } catch (_) {
      return false;
    }
  }

  function openFormatPanel() {
    if (!ui) return;
    try {
      if (!isFormatPanelOpen()) {
        var act = ui.actions && ui.actions.get ? ui.actions.get("format") : null;
        if (act && typeof act.funct === "function") act.funct();
      }
    } catch (_) {}
    scheduleSelectionSync();
  }

  function closeSidePanels() {
    if (!ui) return;
    try {
      if (isFormatPanelOpen()) {
        var act = ui.actions && ui.actions.get ? ui.actions.get("format") : null;
        if (act && typeof act.funct === "function") act.funct();
      }
    } catch (_) {}
    try {
      if (ui.sidebarWindow && ui.sidebarWindow.window && typeof ui.sidebarWindow.window.isVisible === "function" && ui.sidebarWindow.window.isVisible()) {
        ui.sidebarWindow.window.setVisible(false);
      } else if (typeof ui.isShapesPanelVisible === "function" && ui.isShapesPanelVisible()) {
        ui.hsplitPosition = 0;
        if (typeof ui.refresh === "function") ui.refresh();
        if (typeof ui.fireEvent === "function" && window.mxEventObject) {
          ui.fireEvent(new window.mxEventObject("shapesPanelChanged"));
        }
      }
    } catch (_) {}
  }

  function keepPanelsOnResize() {
    if (!ui || typeof ui.windowResized !== "function" || ui.windowResized.__piWrapped) return;
    var original = ui.windowResized;
    var wrapped = function () {
      this.lastWindowWidth = null;
      return original.apply(this, arguments);
    };
    wrapped.__piWrapped = true;
    ui.windowResized = wrapped;
  }

  function quietUnload() {
    try {
      if (ui) ui.onBeforeUnload = function () { return undefined; };
    } catch (_) {}
  }

  function nameEmbedFiles() {
    var proto = window.EmbedFile && window.EmbedFile.prototype;
    if (!proto || typeof proto.getTitle !== "function" || proto.getTitle.__piWrapped) return;
    var original = proto.getTitle;
    var wrapped = function () {
      return original.call(this) || fileTitle || "diagram";
    };
    wrapped.__piWrapped = true;
    proto.getTitle = wrapped;
  }

  function isEmptyModel() {
    var g = getGraph();
    var root = g && g.model ? g.model.getRoot() : null;
    if (!root) return true;
    for (var i = 0; i < g.model.getChildCount(root); i++) {
      if (g.model.getChildCount(g.model.getChildAt(root, i)) > 0) return false;
    }
    return true;
  }

  function shapesInView() {
    if (isEmptyModel()) return true;
    var g = getGraph();
    if (!g || !g.container) return true;
    var b = g.getGraphBounds();
    var c = g.container;
    if (!b || c.clientWidth <= 0 || c.clientHeight <= 0) return true;
    var left = b.x - c.scrollLeft;
    var top = b.y - c.scrollTop;
    return left >= 0 && top >= 0 && left + b.width <= c.clientWidth && top + b.height <= c.clientHeight;
  }

  function fitDiagram(border, maxScale) {
    var g = getGraph();
    if (!g || isEmptyModel()) return;
    var pad = typeof border === "number" && isFinite(border) ? border : 72;
    var cap = typeof maxScale === "number" && isFinite(maxScale) && maxScale > 0 ? maxScale : 1;
    fitting = true;
    try {
      var b = g.getGraphBounds();
      var scale = g.view.scale || 1;
      var tr = g.view.translate || { x: 0, y: 0 };
      if (b && b.width > 0 && b.height > 0 && window.mxRectangle && typeof g.fitWindow === "function") {
        var modelRect = new window.mxRectangle(
          b.x / scale - tr.x,
          b.y / scale - tr.y,
          b.width / scale,
          b.height / scale
        );
        g.fitWindow(modelRect, pad, cap);
      } else if (ui && ui.actions && ui.actions.get && ui.actions.get("fitWindow")) {
        ui.actions.get("fitWindow").funct();
        if (g.view.scale > cap) g.zoomTo(cap, true);
      }
    } catch (_) {
    } finally {
      fitting = false;
    }
    lastAutoFitAt = Date.now();
    scheduleSelectionSync();
  }

  function placeOpenedDiagram() {
    var g = getGraph();
    if (!g || isEmptyModel()) return;
    fitting = true;
    try {
      if (ui && typeof ui.resetScrollbars === "function") ui.resetScrollbars();
    } catch (_) {
    } finally {
      fitting = false;
    }
    if (!shapesInView()) {
      fitDiagram(72, 1);
    } else {
      lastAutoFitAt = Date.now();
    }
  }

  function fitOpenedDiagram() {
    if (!getGraph() || isEmptyModel()) return;
    lastOpenedAt = Date.now();
    placeOpenedDiagram();
  }

  function refitIfRecent(windowMs) {
    var span = typeof windowMs === "number" ? windowMs : 1500;
    var now = Date.now();
    if (now - lastOpenedAt < span) {
      placeOpenedDiagram();
      return true;
    }
    if (now - lastAutoFitAt < span) {
      fitDiagram(72, 1);
      return true;
    }
    return false;
  }

  function keepCenter(oldWidth, newWidth) {
    var g = getGraph();
    var c = g && g.container;
    if (!c || !oldWidth || !newWidth) return;
    c.scrollLeft += (oldWidth - newWidth) / 2;
    scheduleSelectionSync();
  }

  function removeOutline() {
    if (fadeTimer) {
      clearTimeout(fadeTimer);
      fadeTimer = null;
    }
    for (var i = 0; i < highlights.length; i++) {
      try {
        highlights[i].destroy();
      } catch (_) {}
    }
    highlights = [];
  }

  function clearHighlights() {
    if (outlineTimer) {
      clearTimeout(outlineTimer);
      outlineTimer = null;
    }
    removeOutline();
  }

  function highlightCells(ids) {
    clearHighlights();
    var g = getGraph();
    if (!g || !window.mxCellHighlight || !Array.isArray(ids) || ids.length === 0) return;
    var limit = Math.min(ids.length, 200);
    for (var i = 0; i < limit; i++) {
      var cell = g.model.getCell(String(ids[i]));
      var state = cell ? g.view.getState(cell) : null;
      if (!state) continue;
      if (!g.model.isEdge(cell)) {
        var halo = new window.mxCellHighlight(g, HIGHLIGHT_HALO, 8);
        halo.opacity = 20;
        halo.highlight(state);
        highlights.push(halo);
      }
      var ring = new window.mxCellHighlight(g, HIGHLIGHT_STROKE, 2);
      ring.opacity = 100;
      ring.highlight(state);
      highlights.push(ring);
    }
    if (highlights.length > 0) {
      fadeTimer = setTimeout(function () {
        for (var j = 0; j < highlights.length; j++) {
          var node = highlights[j].shape && highlights[j].shape.node;
          if (!node) continue;
          node.style.transition = "opacity " + FADE_MS + "ms ease";
          node.style.opacity = "0";
        }
        fadeTimer = setTimeout(removeOutline, FADE_MS);
      }, OUTLINE_MS);
    }
  }

  function currentFileXml() {
    try {
      if (!ui || typeof ui.getXmlFileData !== "function" || !window.mxUtils) return null;
      var node = ui.getXmlFileData(null, null, true);
      return window.mxUtils.getXml(node);
    } catch (_) {
      return null;
    }
  }

  function hasLoadOnlySettings(modelEl) {
    if (!modelEl) return false;
    return (
      modelEl.hasAttribute("backgroundImage") ||
      modelEl.hasAttribute("extFonts") ||
      modelEl.getAttribute("math") === "1" ||
      modelEl.getAttribute("shadow") === "1"
    );
  }

  function canvasHasLoadOnlySettings() {
    var g = getGraph();
    return !!(g && (g.backgroundImage || g.mathEnabled || g.shadowVisible || (g.extFonts && g.extFonts.length > 0)));
  }

  function replaceDiagramInPlace(xml, changedIds) {
    try {
      var g = getGraph();
      if (!ui || !g || !xml) return { ok: false };
      if (typeof window.ReplaceDiagram !== "function" && typeof ui.replaceDiagramData !== "function") {
        return { ok: false };
      }
      var doc = new DOMParser().parseFromString(xml, "text/xml");
      if (doc.querySelector("parsererror")) return { ok: false };
      var root = doc.documentElement;
      if (!root) return { ok: false };

      var modelEl = null;
      var pageName = null;
      var pageId = null;
      var curPageCount = Array.isArray(ui.pages) ? ui.pages.length : 1;

      if (root.nodeName === "mxGraphModel") {
        if (curPageCount > 1) return { ok: false };
        modelEl = root;
      } else if (root.nodeName === "mxfile") {
        var diagrams = Array.prototype.slice.call(root.getElementsByTagName("diagram"));
        if (diagrams.length !== 1 || curPageCount !== 1) return { ok: false };
        var d0 = diagrams[0];
        pageName = d0.getAttribute("name") || null;
        pageId = d0.getAttribute("id") || null;
        modelEl = d0.getElementsByTagName("mxGraphModel")[0] || null;
      } else {
        return { ok: false };
      }

      if (!modelEl || hasLoadOnlySettings(modelEl) || canvasHasLoadOnlySettings()) {
        return { ok: false };
      }

      var modelXml = new XMLSerializer().serializeToString(modelEl);
      var wasEmpty = isEmptyModel();
      var wasInView = !wasEmpty && shapesInView();
      var page = ui.currentPage;

      g.model.beginUpdate();
      try {
        if (typeof window.ReplaceDiagram === "function" && window.mxUtils) {
          var parsed = window.mxUtils.parseXml(modelXml).documentElement;
          g.model.execute(new window.ReplaceDiagram(ui, parsed));
        } else {
          ui.replaceDiagramData(modelXml);
        }
        if (pageName && page && window.RenamePage && typeof page.getName === "function" && page.getName() !== pageName) {
          g.model.execute(new window.RenamePage(ui, page, pageName));
        }
        if (pageId && page && page.node && typeof page.getId === "function" && page.getId() !== pageId) {
          page.node.setAttribute("id", pageId);
        }
      } finally {
        g.model.endUpdate();
      }

      softenGrid();
      if (!isEmptyModel() && (wasEmpty || (wasInView && !shapesInView()))) {
        fitDiagram(72, 1);
      }

      if (Array.isArray(changedIds) && changedIds.length > 0) {
        outlineTimer = setTimeout(function () {
          outlineTimer = null;
          highlightCells(changedIds);
        }, 60);
      }

      scheduleSelectionSync();
      return { ok: true, xml: currentFileXml() || undefined };
    } catch (_) {
      return { ok: false };
    }
  }

  function extractPlainText(raw) {
    if (!raw) return "";
    try {
      var htmlDoc = new DOMParser().parseFromString("<body>" + String(raw) + "</body>", "text/html");
      return (htmlDoc.body && htmlDoc.body.textContent ? htmlDoc.body.textContent : String(raw))
        .replace(/\\s+/g, " ")
        .trim();
    } catch (_) {
      return String(raw).replace(/<[^>]+>/g, " ").replace(/\\s+/g, " ").trim();
    }
  }

  function readSelectionPayload() {
    var g = getGraph();
    if (!g) return null;
    var selected = g.getSelectionCells() || [];
    var cells = [];
    for (var i = 0; i < selected.length; i++) {
      var cell = selected[i];
      if (!cell || !cell.id) continue;
      var isEdge = !!g.model.isEdge(cell);
      var rawLabel = "";
      try {
        rawLabel = g.convertValueToString(cell) || "";
      } catch (_) {}
      var item = {
        id: String(cell.id),
        label: extractPlainText(rawLabel),
        isEdge: isEdge
      };
      if (isEdge) {
        var src = g.model.getTerminal(cell, true);
        var tgt = g.model.getTerminal(cell, false);
        if (src && src.id) item.source = String(src.id);
        if (tgt && tgt.id) item.target = String(tgt.id);
      } else {
        var parentCell = g.model.getParent(cell);
        if (parentCell && parentCell.id && String(parentCell.id) !== "0" && String(parentCell.id) !== "1") {
          item.parent = String(parentCell.id);
        }
      }
      cells.push(item);
    }

    var rect = null;
    if (cells.length > 0 && g.container) {
      var bounds = g.view.getBounds(selected);
      if (bounds) {
        var cRect = g.container.getBoundingClientRect();
        rect = {
          x: Math.round(cRect.left + bounds.x - g.container.scrollLeft),
          y: Math.round(cRect.top + bounds.y - g.container.scrollTop),
          width: Math.round(bounds.width),
          height: Math.round(bounds.height)
        };
      }
    }

    var popupOpen = false;
    try {
      popupOpen = !!(
        (document.body && document.body.querySelector(":scope > .mxPopupMenu, :scope > .geDialog")) ||
        (g.container && g.container.querySelector(":scope > .geShapePicker"))
      );
    } catch (_) {}

    var page = ui && ui.currentPage;
    return {
      event: "pi:selection",
      cells: cells,
      rect: rect,
      formatOpen: isFormatPanelOpen(),
      freehand: !!(g.freehand && typeof g.freehand.isDrawing === "function" && g.freehand.isDrawing()),
      popupOpen: popupOpen,
      pageId: page && typeof page.getId === "function" ? String(page.getId()) : null,
      pageName: page && typeof page.getName === "function" ? String(page.getName()) : null
    };
  }

  function sendSelectionNow() {
    selectionRaf = 0;
    var payload = readSelectionPayload();
    if (payload) postToParent(payload);
  }

  function scheduleSelectionSync() {
    if (selectionRaf) return;
    if (typeof window.requestAnimationFrame === "function") {
      selectionRaf = window.requestAnimationFrame(sendSelectionNow);
    } else {
      sendSelectionNow();
    }
  }

  function installListeners() {
    var g = getGraph();
    if (!g || !window.mxEvent) return;
    var mxEvent = window.mxEvent;

    function listen(src, name, fn) {
      if (src && typeof src.addListener === "function") src.addListener(name, fn);
    }

    function onZoomOrPan() {
      if (!fitting) {
        lastAutoFitAt = 0;
        lastOpenedAt = 0;
      }
      scheduleSelectionSync();
    }

    listen(g.getSelectionModel(), mxEvent.CHANGE, function () {
      clearHighlights();
      scheduleSelectionSync();
    });
    listen(g.model, mxEvent.CHANGE, scheduleSelectionSync);
    listen(g, "freehandStateChanged", scheduleSelectionSync);
    listen(ui, "formatWidthChanged", scheduleSelectionSync);
    listen(ui, "darkModeChanged", function () {
      softenGrid();
      postToParent({
        event: "pi:dark-changed",
        dark: !!(window.Editor && typeof window.Editor.isDarkMode === "function" && window.Editor.isDarkMode())
      });
    });
    listen(g.view, mxEvent.SCALE, onZoomOrPan);
    listen(g.view, mxEvent.TRANSLATE, scheduleSelectionSync);
    listen(g.view, mxEvent.SCALE_AND_TRANSLATE, onZoomOrPan);
    if (ui.editor) {
      listen(ui.editor, "pageSelected", function () {
        removeOutline();
        scheduleSelectionSync();
      });
    }

    if (g.container) {
      g.container.addEventListener("scroll", scheduleSelectionSync, { passive: true });
      g.container.addEventListener("pointerdown", clearHighlights, true);
    }

    if (document.body && g.container && typeof MutationObserver !== "undefined") {
      var observer = new MutationObserver(scheduleSelectionSync);
      observer.observe(document.body, { childList: true });
      observer.observe(g.container, { childList: true });
    }
  }

  function attachEditor(instance) {
    if (!instance || !instance.editor || !instance.editor.graph) return;
    if (attached && ui === instance) return;
    ui = instance;
    attached = true;

    keepPanelsOnResize();
    closeSidePanels();
    quietUnload();
    nameEmbedFiles();
    if (pendingCss !== null) applyCss(pendingCss);
    if (pendingDark !== null) applyDarkMode(pendingDark);
    softenGrid();
    installListeners();

    postToParent({
      event: "pi:bridge-ready",
      dark: !!(window.Editor && typeof window.Editor.isDarkMode === "function" && window.Editor.isDarkMode()),
      formatOpen: isFormatPanelOpen()
    });
    scheduleSelectionSync();
  }

  function hookMethod(proto, name) {
    if (!proto || typeof proto[name] !== "function" || proto[name].__piBridgeWrapped) return;
    var original = proto[name];
    var wrapped = function () {
      try {
        attachEditor(this);
      } catch (_) {}
      return original.apply(this, arguments);
    };
    wrapped.__piBridgeWrapped = true;
    proto[name] = wrapped;
  }

  function installHooks() {
    if (window.EditorUi && window.EditorUi.prototype) {
      hookMethod(window.EditorUi.prototype, "init");
      hookMethod(window.EditorUi.prototype, "updateActionStates");
      hookMethod(window.EditorUi.prototype, "fileLoaded");
    }
    if (window.App && window.App.prototype) {
      hookMethod(window.App.prototype, "fileLoaded");
    }
  }

  installHooks();

  window.addEventListener("message", function (event) {
    var data = event.data;
    if (typeof data === "string") {
      if (data.charAt(0) !== "{") return;
      try {
        data = JSON.parse(data);
      } catch (_) {
        return;
      }
    }
    if (!data || typeof data !== "object" || typeof data.action !== "string") return;
    if (data.action.indexOf("pi:") !== 0) return;

    switch (data.action) {
      case "pi:setCss":
        applyCss(data.css);
        break;
      case "pi:setDarkMode":
        applyDarkMode(!!data.dark);
        break;
      case "pi:setFileTitle":
        fileTitle = typeof data.title === "string" && data.title.trim() ? data.title.trim() : null;
        break;
      case "pi:fit":
        if (data.mode === "opened") {
          fitOpenedDiagram();
        } else if (data.mode === "recent") {
          refitIfRecent(data.windowMs);
        } else {
          fitDiagram(data.border, data.maxScale);
        }
        break;
      case "pi:keepCenter":
        keepCenter(Number(data.oldWidth), Number(data.newWidth));
        break;
      case "pi:resize":
        if (!refitIfRecent(data.windowMs)) {
          keepCenter(Number(data.oldWidth), Number(data.newWidth));
        }
        break;
      case "pi:replaceDiagram": {
        var result = replaceDiagramInPlace(data.xml, data.changedIds);
        postToParent({
          event: "pi:replaced",
          ok: !!result.ok,
          nonce: data.nonce,
          xml: result.xml
        });
        break;
      }
      case "pi:highlight":
        highlightCells(Array.isArray(data.ids) ? data.ids : []);
        break;
      case "pi:openFormatPanel":
        openFormatPanel();
        break;
      case "pi:closeMenus":
        try {
          if (ui && typeof ui.hideCurrentMenu === "function") ui.hideCurrentMenu();
        } catch (_) {}
        break;
      default:
        break;
    }
  });
})();
`;
