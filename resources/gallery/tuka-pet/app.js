(function initTuKaPetApp() {
  "use strict";

  var engine = window.TuKaPetEngine;
  if (!engine) return;

  var PREFS_KEY = "tuka-pet-prefs-v1";
  var STATE_ENDPOINT = "./__pidesktop_state.json";
  var EVENTS_ENDPOINT = "./__pidesktop_events";
  var SIZE_ORDER = ["sm", "md", "lg"];

  var IDLE_QUIPS = [
    ["护目镜已擦亮！", "今天准备搞定什么大工程？"],
    ["图卡随时待命～", "双击我就能秒回 ChatAnyTime 主界面"],
    ["工坊状态满格！", "右键可以试看全部 6 种表情哦"],
    ["喵呜，别光戳我呀", "交给我一个任务跑起来看看！"],
    ["主窗收进托盘也没事", "我会一直在桌面帮你盯着进度"]
  ];

  var WAKE_QUIP = ["唔…醒啦！", "刚刚小憩了一下，随时开工～"];

  var refs = {
    body: document.body,
    root: document.getElementById("petRoot"),
    bubbleHeadline: document.getElementById("bubbleHeadline"),
    bubbleDetail: document.getElementById("bubbleDetail"),
    stage: document.getElementById("petStage"),
    mascotShell: document.getElementById("mascotShell"),
    mascotImg: document.getElementById("mascotImg"),
    todoPill: document.getElementById("todoPill"),
    btnBubbleMain: document.getElementById("btnBubbleMain"),
    btnMain: document.getElementById("btnMain"),
    btnSize: document.getElementById("btnSize"),
    btnNap: document.getElementById("btnNap"),
    btnMenu: document.getElementById("btnMenu"),
    btnClose: document.getElementById("btnClose"),
    sheet: document.getElementById("controlSheet"),
    btnSheetClose: document.getElementById("btnSheetClose"),
    connBadge: document.getElementById("connBadge"),
    liveCountLabel: document.getElementById("liveCountLabel"),
    btnQuietToggle: document.getElementById("btnQuietToggle"),
    quietLabel: document.getElementById("quietLabel"),
    btnSheetMain: document.getElementById("btnSheetMain"),
    btnSheetClosePet: document.getElementById("btnSheetClosePet")
  };

  function loadPrefs() {
    var defaults = { size: "md", sleepAfterMs: 300000, quietIdleBubble: false };
    try {
      var raw = localStorage.getItem(PREFS_KEY);
      if (!raw) return defaults;
      var parsed = JSON.parse(raw);
      return {
        size: engine.SIZE_PRESETS[parsed.size] ? parsed.size : defaults.size,
        sleepAfterMs: typeof parsed.sleepAfterMs === "number" && parsed.sleepAfterMs >= 0 ? parsed.sleepAfterMs : defaults.sleepAfterMs,
        quietIdleBubble: parsed.quietIdleBubble === true
      };
    } catch (_err) {
      return defaults;
    }
  }

  function savePrefs(prefs) {
    try {
      localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
    } catch (_err) {
      /* ignore storage errors */
    }
  }

  var prefs = loadPrefs();
  var params = new URLSearchParams(window.location.search || "");
  var demoParam = params.get("demo");
  var isDemo = Boolean(demoParam && engine.PET_STATES.indexOf(demoParam) !== -1);

  var state = {
    payload: null,
    tracker: engine.createTracker(Date.now()),
    manualState: isDemo ? demoParam : "auto",
    forceSleep: false,
    sheetOpen: params.get("sheet") === "1",
    connection: isDemo ? "演示模式" : "连接中",
    quipUntil: 0,
    quipHeadline: "",
    quipDetail: "",
    quipIndex: 0,
    currentSpriteState: "idle",
    pokeTimer: null
  };

  // 预加载全部 6 张透明精灵，切态零闪烁
  engine.PET_STATES.forEach(function (st) {
    var img = new Image();
    img.src = "./" + engine.STATE_META[st].sprite;
  });

  async function postAction(action, extra) {
    if (isDemo) return true;
    try {
      var body = Object.assign({ action: action }, extra || {});
      var res = await fetch(STATE_ENDPOINT, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body)
      });
      return res.ok;
    } catch (_err) {
      return false;
    }
  }

  async function applySize(sizeId, requestResize) {
    var preset = engine.SIZE_PRESETS[sizeId] || engine.SIZE_PRESETS.md;
    prefs.size = preset.id;
    savePrefs(prefs);
    refs.btnSize.textContent = preset.label;
    syncSheetButtons();
    if (requestResize) {
      await postAction("resize", { width: preset.width, height: preset.height });
    }
  }

  function syncSheetButtons() {
    var manualBtns = document.querySelectorAll("[data-manual]");
    for (var i = 0; i < manualBtns.length; i++) {
      var b = manualBtns[i];
      b.classList.toggle("is-selected", b.getAttribute("data-manual") === state.manualState);
    }
    var sizeBtns = document.querySelectorAll("[data-size]");
    for (var j = 0; j < sizeBtns.length; j++) {
      var sb = sizeBtns[j];
      sb.classList.toggle("is-selected", sb.getAttribute("data-size") === prefs.size);
    }
    var sleepBtns = document.querySelectorAll("[data-sleep]");
    for (var k = 0; k < sleepBtns.length; k++) {
      var sl = sleepBtns[k];
      sl.classList.toggle("is-selected", Number(sl.getAttribute("data-sleep")) === prefs.sleepAfterMs);
    }
    refs.quietLabel.textContent = prefs.quietIdleBubble ? "开" : "关";
    refs.body.classList.toggle("quiet-bubble", prefs.quietIdleBubble);
    refs.btnNap.classList.toggle("is-active", state.forceSleep);
    refs.btnNap.textContent = state.forceSleep ? "唤醒" : "小憩";
    refs.btnMenu.classList.toggle("is-active", state.sheetOpen || state.manualState !== "auto");
    refs.connBadge.textContent = state.connection;
  }

  function setSheetOpen(open) {
    state.sheetOpen = Boolean(open);
    refs.sheet.hidden = !state.sheetOpen;
    refs.body.classList.toggle("sheet-open", state.sheetOpen);
    syncSheetButtons();
  }

  function render() {
    var now = Date.now();
    // 有任务启动或紧急审批时自动解除手动小憩
    if (state.forceSleep && state.payload) {
      var busyNow = Array.isArray(state.payload.live) && state.payload.live.some(function (lv) { return lv && lv.busy; });
      var urgentNow = (state.payload.pendingPermissions || 0) > 0 || (state.payload.pendingQuestions || 0) > 0;
      if (busyNow || urgentNow) state.forceSleep = false;
    }

    var derived = engine.derivePetState(
      state.payload,
      state.tracker,
      {
        sleepAfterMs: prefs.sleepAfterMs,
        manualState: state.manualState,
        forceSleep: state.forceSleep
      },
      now
    );
    state.tracker = derived.nextTracker;

    refs.body.setAttribute("data-state", derived.state);
    if (state.currentSpriteState !== derived.state) {
      state.currentSpriteState = derived.state;
      refs.mascotImg.src = "./" + engine.STATE_META[derived.state].sprite;
      refs.mascotImg.alt = "图卡 · " + engine.STATE_META[derived.state].label;
    }

    var showQuip = now < state.quipUntil && !derived.urgent && derived.busyCount === 0 && !derived.isPreview;
    refs.body.classList.toggle("has-quip", showQuip);

    if (showQuip) {
      refs.bubbleHeadline.textContent = state.quipHeadline;
      refs.bubbleDetail.textContent = state.quipDetail;
    } else {
      refs.bubbleHeadline.textContent = derived.headline;
      refs.bubbleDetail.textContent = derived.detail;
    }

    if (derived.todoSummary && derived.todoSummary.total > 0) {
      refs.todoPill.hidden = false;
      refs.todoPill.textContent = "✓ " + derived.todoSummary.completed + "/" + derived.todoSummary.total;
    } else {
      refs.todoPill.hidden = true;
    }

    refs.liveCountLabel.textContent = derived.busyCount > 0 ? derived.busyCount + " 个运行中" : "全部空闲";
    syncSheetButtons();
  }

  function triggerPoke() {
    var now = Date.now();
    refs.mascotShell.classList.remove("is-poked");
    void refs.mascotShell.offsetWidth;
    refs.mascotShell.classList.add("is-poked");
    if (state.pokeTimer) clearTimeout(state.pokeTimer);
    state.pokeTimer = setTimeout(function () {
      refs.mascotShell.classList.remove("is-poked");
    }, 440);

    var wasSleeping = state.currentSpriteState === "sleep";
    state.forceSleep = false;
    state.tracker.lastActivityAt = now;
    // 点击待机报错提示后清掉已过期的非待审批红标
    if (state.currentSpriteState === "error" && (!state.payload || (!(state.payload.pendingPermissions > 0) && !(state.payload.pendingQuestions > 0)))) {
      state.tracker.errorUntil = 0;
    }

    if (wasSleeping) {
      state.quipHeadline = WAKE_QUIP[0];
      state.quipDetail = WAKE_QUIP[1];
      state.quipUntil = now + 3800;
    } else {
      var quip = IDLE_QUIPS[state.quipIndex % IDLE_QUIPS.length];
      state.quipIndex += 1;
      state.quipHeadline = quip[0];
      state.quipDetail = quip[1];
      state.quipUntil = now + 3600;
    }
    render();
  }

  // ==================== 事件绑定 ====================
  refs.root.addEventListener("mouseenter", function () {
    refs.body.classList.add("is-hovered");
  });
  refs.root.addEventListener("mouseleave", function () {
    refs.body.classList.remove("is-hovered");
  });

  var clickTimer = null;
  refs.stage.addEventListener("click", function () {
    if (clickTimer) clearTimeout(clickTimer);
    clickTimer = setTimeout(function () {
      clickTimer = null;
      triggerPoke();
    }, 180);
  });

  refs.stage.addEventListener("dblclick", function () {
    if (clickTimer) {
      clearTimeout(clickTimer);
      clickTimer = null;
    }
    postAction("show-main");
  });

  refs.stage.addEventListener("contextmenu", function (ev) {
    ev.preventDefault();
    setSheetOpen(!state.sheetOpen);
  });

  refs.btnBubbleMain.addEventListener("click", function () { postAction("show-main"); });
  refs.btnMain.addEventListener("click", function () { postAction("show-main"); });
  refs.btnSheetMain.addEventListener("click", function () {
    setSheetOpen(false);
    postAction("show-main");
  });

  refs.btnClose.addEventListener("click", function () { postAction("close"); });
  refs.btnSheetClosePet.addEventListener("click", function () { postAction("close"); });

  refs.btnSize.addEventListener("click", function () {
    var nextIdx = (SIZE_ORDER.indexOf(prefs.size) + 1) % SIZE_ORDER.length;
    applySize(SIZE_ORDER[nextIdx], true);
  });

  refs.btnNap.addEventListener("click", function () {
    if (state.manualState !== "auto") state.manualState = "auto";
    state.forceSleep = !state.forceSleep;
    if (!state.forceSleep) {
      state.tracker.lastActivityAt = Date.now();
    }
    render();
  });

  refs.btnMenu.addEventListener("click", function () { setSheetOpen(!state.sheetOpen); });
  refs.btnSheetClose.addEventListener("click", function () { setSheetOpen(false); });

  document.addEventListener("keydown", function (ev) {
    if (ev.key === "Escape" && state.sheetOpen) setSheetOpen(false);
  });

  refs.sheet.addEventListener("click", function (ev) {
    var target = ev.target && ev.target.closest ? ev.target.closest("button") : null;
    if (!target) return;
    var manual = target.getAttribute("data-manual");
    if (manual) {
      state.manualState = manual;
      state.forceSleep = false;
      render();
      return;
    }
    var size = target.getAttribute("data-size");
    if (size) {
      applySize(size, true);
      return;
    }
    var sleepVal = target.getAttribute("data-sleep");
    if (sleepVal !== null) {
      prefs.sleepAfterMs = Number(sleepVal) || 0;
      savePrefs(prefs);
      if (prefs.sleepAfterMs === 0) state.forceSleep = false;
      state.tracker.lastActivityAt = Date.now();
      render();
    }
  });

  refs.btnQuietToggle.addEventListener("click", function () {
    prefs.quietIdleBubble = !prefs.quietIdleBubble;
    savePrefs(prefs);
    syncSheetButtons();
  });

  // ==================== 连接实时状态流（SSE + 轮询兜底） ====================
  var sseSource = null;
  var pollTimer = null;
  var sseRetryTimer = null;

  function ingestPayload(payload) {
    if (!payload || typeof payload !== "object") return;
    state.payload = payload;
    render();
  }

  async function fetchSnapshotOnce() {
    try {
      var res = await fetch(STATE_ENDPOINT, { cache: "no-store" });
      if (!res.ok) return;
      var data = await res.json();
      if (state.connection === "连接中") state.connection = "轮询中";
      ingestPayload(data);
    } catch (_err) {
      /* 独立浏览器离线打开时静默降级 */
    }
  }

  function startLiveStream() {
    if (isDemo) {
      state.connection = "演示模式";
      render();
      return;
    }
    fetchSnapshotOnce();

    if (typeof EventSource === "function") {
      try {
        if (sseSource) sseSource.close();
        sseSource = new EventSource(EVENTS_ENDPOINT);
        sseSource.addEventListener("open", function () {
          state.connection = "SSE 实时";
          syncSheetButtons();
        });
        sseSource.addEventListener("state", function (ev) {
          try {
            state.connection = "SSE 实时";
            ingestPayload(JSON.parse(ev.data));
          } catch (_err) {
            /* ignore malformed payload */
          }
        });
        sseSource.onerror = function () {
          state.connection = "重连中";
          syncSheetButtons();
          if (sseSource) {
            sseSource.close();
            sseSource = null;
          }
          if (!sseRetryTimer) {
            sseRetryTimer = setTimeout(function () {
              sseRetryTimer = null;
              startLiveStream();
            }, 4000);
          }
        };
      } catch (_err) {
        state.connection = "轮询中";
      }
    }

    if (!pollTimer) {
      pollTimer = setInterval(function () {
        if (state.connection !== "SSE 实时") fetchSnapshotOnce();
      }, 3000);
    }
  }

  // 初始化尺寸文案与面板显隐，每秒刷新计时器与休眠/庆祝倒计时
  refs.btnSize.textContent = (engine.SIZE_PRESETS[prefs.size] || engine.SIZE_PRESETS.md).label;
  setSheetOpen(state.sheetOpen);
  render();
  startLiveStream();
  setInterval(render, 1000);
})();
