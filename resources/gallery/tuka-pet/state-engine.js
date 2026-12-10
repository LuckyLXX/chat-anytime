/**
 * 图卡桌面宠物（TuKa Pet）纯状态联动引擎。
 *
 * 将 ChatAnyTime 主进程推送的 `PanelStatePayload` 映射为图卡的 6 种运行态：
 *   1. error    —— 报错 / 工具失败 / 待用户审批权限 / 待用户回答提问（最高优先级提醒）
 *   2. running  —— 正在执行工具、终端命令、文件读写或浏览器/SSH 操作
 *   3. thinking —— 模型正在思考或流式组织回复
 *   4. done     —— 回合刚刚顺利完成（短暂庆祝 10 秒后回落待机）
 *   5. sleep    —— 长时间无活动自动进入后台小憩（或手动小憩）
 *   6. idle     —— 默认待机迎客
 *
 * 零外部依赖，浏览器与 Node vm 单测共用同一份纯函数逻辑。
 */
(function initTuKaPetEngine(root) {
  "use strict";

  var PET_STATES = ["idle", "thinking", "running", "done", "error", "sleep"];

  var STATE_META = {
    idle: { label: "待机", badge: "待命中", tone: "idle", sprite: "assets/tuka-idle.webp" },
    thinking: { label: "思考", badge: "思考中", tone: "thinking", sprite: "assets/tuka-thinking.webp" },
    running: { label: "执行", badge: "执行中", tone: "running", sprite: "assets/tuka-running.webp" },
    done: { label: "完工", badge: "已完工", tone: "done", sprite: "assets/tuka-done.webp" },
    error: { label: "提醒", badge: "需关注", tone: "error", sprite: "assets/tuka-error.webp" },
    sleep: { label: "小憩", badge: "小憩中", tone: "sleep", sprite: "assets/tuka-sleep.webp" }
  };

  var SIZE_PRESETS = {
    sm: { id: "sm", label: "小", width: 196, height: 224 },
    md: { id: "md", label: "中", width: 240, height: 270 },
    lg: { id: "lg", label: "大", width: 296, height: 332 }
  };

  var DEFAULT_CELEBRATE_MS = 10000;
  var DEFAULT_ERROR_HOLD_MS = 18000;
  var RECENT_EVENT_WINDOW_MS = 15000;
  var TOOL_STATUS_PATTERN = /(?:执行|运行|读取|写入|修改|编辑|检索|搜索|命令|终端|浏览|下载|上传|构建|测试|截图|连接|调用|工具)/u;

  function humanizeToolName(rawName) {
    if (typeof rawName !== "string") return "工具";
    var name = rawName.trim();
    if (!name) return "工具";
    var lower = name.toLowerCase();
    if (lower === "bash" || lower === "powershell" || lower === "shell" || lower === "run_command") return "终端命令";
    if (lower === "read" || lower === "read_file") return "读取文件";
    if (lower === "write" || lower === "write_file") return "写入文件";
    if (lower === "edit" || lower === "edit_file" || lower === "apply_edits") return "修改代码";
    if (lower === "grep" || lower === "find" || lower === "ls" || lower === "glob" || lower === "search") return "检索代码";
    if (lower.indexOf("browser") === 0) return "操作浏览器";
    if (lower.indexOf("ssh_") === 0) return "远程 SSH";
    if (lower.indexOf("memory_") === 0) return "查阅记忆";
    if (lower.indexOf("computer_") === 0) return "桌面操控";
    if (lower.indexOf("team_") === 0 || lower.indexOf("subagent") !== -1) return "子代理协作";
    if (lower === "todo_write") return "更新待办";
    if (lower === "ask_question") return "等待作答";
    if (lower.indexOf("web_") === 0 || lower.indexOf("search_web") !== -1) return "联网检索";
    if (lower.indexOf("gallery_") === 0) return "作品墙工具";
    if (lower.indexOf("automation_") === 0) return "自动化任务";
    return name.length > 16 ? name.slice(0, 15) + "…" : name;
  }

  function formatElapsed(startedAt, now) {
    if (typeof startedAt !== "number" || !Number.isFinite(startedAt) || startedAt <= 0) return "";
    var diffSec = Math.max(0, Math.floor((now - startedAt) / 1000));
    var hours = Math.floor(diffSec / 3600);
    var mins = Math.floor((diffSec % 3600) / 60);
    var secs = diffSec % 60;
    var pad = function (n) { return n < 10 ? "0" + n : String(n); };
    if (hours > 0) return hours + ":" + pad(mins) + ":" + pad(secs);
    return pad(mins) + ":" + pad(secs);
  }

  function trimText(value, maxLen) {
    if (typeof value !== "string") return "";
    var clean = value.replace(/\s+/g, " ").trim();
    if (!clean) return "";
    return clean.length > maxLen ? clean.slice(0, maxLen - 1) + "…" : clean;
  }

  function createTracker(now) {
    var ts = typeof now === "number" && Number.isFinite(now) ? now : Date.now();
    return {
      hadBusyIds: [],
      celebrateUntil: 0,
      celebrateLabel: "",
      errorUntil: 0,
      errorLabel: "",
      lastActivityAt: ts,
      seenCompletedKeys: {},
      seenErrorKeys: {}
    };
  }

  function pruneMap(map, now, ttlMs) {
    var out = {};
    if (!map || typeof map !== "object") return out;
    var keys = Object.keys(map);
    for (var i = 0; i < keys.length; i++) {
      var k = keys[i];
      if (now - map[k] < ttlMs) out[k] = map[k];
    }
    return out;
  }

  function isSessionRunningTool(liveItem) {
    if (!liveItem || !liveItem.busy) return false;
    if (Array.isArray(liveItem.currentTools) && liveItem.currentTools.length > 0) return true;
    return typeof liveItem.status === "string" && TOOL_STATUS_PATTERN.test(liveItem.status);
  }

  function pickFocusSession(list, activeSessionId, preferTool) {
    if (!Array.isArray(list) || list.length === 0) return null;
    if (activeSessionId) {
      for (var i = 0; i < list.length; i++) {
        if (list[i].sessionId === activeSessionId && (!preferTool || isSessionRunningTool(list[i]))) {
          return list[i];
        }
      }
    }
    if (preferTool) {
      for (var j = 0; j < list.length; j++) {
        if (isSessionRunningTool(list[j])) return list[j];
      }
    }
    return list[0];
  }

  /**
   * 纯函数：计算图卡当前的展示状态、文案与更新后的状态追踪器。
   */
  function derivePetState(payload, prevTracker, options, now) {
    var ts = typeof now === "number" && Number.isFinite(now) ? now : Date.now();
    var opts = options || {};
    var sleepAfterMs = typeof opts.sleepAfterMs === "number" ? opts.sleepAfterMs : 5 * 60 * 1000;
    var manualState = typeof opts.manualState === "string" && PET_STATES.indexOf(opts.manualState) !== -1
      ? opts.manualState
      : "auto";
    var forceSleep = opts.forceSleep === true;

    var base = prevTracker || createTracker(ts);
    var next = {
      hadBusyIds: [],
      celebrateUntil: base.celebrateUntil || 0,
      celebrateLabel: base.celebrateLabel || "",
      errorUntil: base.errorUntil || 0,
      errorLabel: base.errorLabel || "",
      lastActivityAt: typeof base.lastActivityAt === "number" ? base.lastActivityAt : ts,
      seenCompletedKeys: pruneMap(base.seenCompletedKeys, ts, 120000),
      seenErrorKeys: pruneMap(base.seenErrorKeys, ts, 120000)
    };

    var safePayload = payload && typeof payload === "object" ? payload : null;
    var liveList = safePayload && Array.isArray(safePayload.live) ? safePayload.live : [];
    var sessions = safePayload && Array.isArray(safePayload.sessions) ? safePayload.sessions : [];
    var activeSessionId = safePayload && typeof safePayload.activeSessionId === "string" ? safePayload.activeSessionId : "";
    var pendingPermissions = safePayload && typeof safePayload.pendingPermissions === "number" ? Math.max(0, safePayload.pendingPermissions) : 0;
    var pendingQuestions = safePayload && typeof safePayload.pendingQuestions === "number" ? Math.max(0, safePayload.pendingQuestions) : 0;

    var sessionById = {};
    for (var sIdx = 0; sIdx < sessions.length; sIdx++) {
      var sItem = sessions[sIdx];
      if (sItem && typeof sItem.id === "string") sessionById[sItem.id] = sItem;
    }

    var liveById = {};
    var busyLive = [];
    for (var lIdx = 0; lIdx < liveList.length; lIdx++) {
      var lv = liveList[lIdx];
      if (!lv || typeof lv.sessionId !== "string") continue;
      liveById[lv.sessionId] = lv;
      if (lv.busy) busyLive.push(lv);
    }

    // 统计全部处于运行中的会话（live busy + 仅在 sessions 列表标 running 的会话）
    var busyIdSet = {};
    for (var bIdx = 0; bIdx < busyLive.length; bIdx++) {
      busyIdSet[busyLive[bIdx].sessionId] = true;
    }
    var runningOnlySessions = [];
    for (var rsIdx = 0; rsIdx < sessions.length; rsIdx++) {
      var sess = sessions[rsIdx];
      if (sess && sess.runStatus === "running" && !busyIdSet[sess.id]) {
        busyIdSet[sess.id] = true;
        runningOnlySessions.push(sess);
      }
    }
    var currentBusyIds = Object.keys(busyIdSet);
    next.hadBusyIds = currentBusyIds;

    // 检测「刚从 busy 结束」或「新近终态」
    var prevBusy = Array.isArray(base.hadBusyIds) ? base.hadBusyIds : [];
    for (var pIdx = 0; pIdx < prevBusy.length; pIdx++) {
      var endedId = prevBusy[pIdx];
      if (busyIdSet[endedId]) continue;
      var endedLive = liveById[endedId];
      var endedSummary = sessionById[endedId];
      var outcome = (endedSummary && (endedSummary.completedOutcome || endedSummary.runStatus))
        || (endedLive && endedLive.runStatus)
        || "";
      var endedTitle = trimText((endedLive && endedLive.title) || (endedSummary && endedSummary.title) || "", 16);
      next.lastActivityAt = ts;
      if (outcome === "failed") {
        next.errorUntil = ts + DEFAULT_ERROR_HOLD_MS;
        next.errorLabel = endedTitle ? "「" + endedTitle + "」运行出错" : "会话运行出错";
      } else if (outcome !== "aborted") {
        next.celebrateUntil = ts + DEFAULT_CELEBRATE_MS;
        next.celebrateLabel = endedTitle ? "「" + endedTitle + "」已完工！" : "任务搞定啦！";
      }
    }

    // 检测刚出现的 completedAt / failed / 工具错误（覆盖断线重连后错过 busy->idle 瞬间的场景）
    for (var cIdx = 0; cIdx < sessions.length; cIdx++) {
      var cs = sessions[cIdx];
      if (!cs || typeof cs.id !== "string") continue;
      if (typeof cs.completedAt === "number" && ts - cs.completedAt >= 0 && ts - cs.completedAt <= RECENT_EVENT_WINDOW_MS) {
        var cKey = cs.id + "@" + cs.completedAt;
        if (cs.completedOutcome === "failed" && !next.seenErrorKeys[cKey]) {
          next.seenErrorKeys[cKey] = ts;
          next.errorUntil = Math.max(next.errorUntil, ts + DEFAULT_ERROR_HOLD_MS);
          next.errorLabel = cs.title ? "「" + trimText(cs.title, 16) + "」执行失败" : "有任务执行失败";
          next.lastActivityAt = ts;
        } else if (cs.completedOutcome === "completed" && !next.seenCompletedKeys[cKey]) {
          next.seenCompletedKeys[cKey] = ts;
          next.celebrateUntil = Math.max(next.celebrateUntil, ts + DEFAULT_CELEBRATE_MS);
          next.celebrateLabel = cs.title ? "「" + trimText(cs.title, 16) + "」搞定啦！" : "任务搞定啦！";
          next.lastActivityAt = ts;
        }
      }
    }

    for (var eIdx = 0; eIdx < liveList.length; eIdx++) {
      var elv = liveList[eIdx];
      if (!elv || elv.busy || !elv.lastTool || elv.lastTool.status !== "error") continue;
      var compAt = typeof elv.lastTool.completedAt === "number" ? elv.lastTool.completedAt : elv.updatedAt;
      if (typeof compAt === "number" && ts - compAt >= 0 && ts - compAt <= RECENT_EVENT_WINDOW_MS) {
        var errKey = elv.sessionId + ":tool:" + elv.lastTool.name + "@" + compAt;
        if (!next.seenErrorKeys[errKey]) {
          next.seenErrorKeys[errKey] = ts;
          next.errorUntil = Math.max(next.errorUntil, ts + DEFAULT_ERROR_HOLD_MS);
          next.errorLabel = humanizeToolName(elv.lastTool.name) + " 执行出错";
          next.lastActivityAt = ts;
        }
      }
    }

    var busyCount = currentBusyIds.length;
    var hasUrgent = pendingPermissions > 0 || pendingQuestions > 0;
    if (busyCount > 0 || hasUrgent) {
      next.lastActivityAt = ts;
    }

    // 汇总当前最值得展示的 todoSummary 与标题
    var focusForInfo = pickFocusSession(busyLive, activeSessionId, false)
      || (activeSessionId && liveById[activeSessionId])
      || liveList[0]
      || null;
    var todoSummary = focusForInfo && focusForInfo.todoSummary && focusForInfo.todoSummary.total > 0
      ? focusForInfo.todoSummary
      : null;
    var activeSessionTitle = trimText(
      (focusForInfo && focusForInfo.title)
      || (activeSessionId && sessionById[activeSessionId] && sessionById[activeSessionId].title)
      || "",
      20
    );

    // 1. 手动试看模式
    if (manualState !== "auto") {
      var mMeta = STATE_META[manualState];
      var previewLines = {
        idle: "待机迎客 · 工坊已就绪",
        thinking: "思考中 · 正在梳理方案…",
        running: "执行中 · 终端命令 · 00:12",
        done: "搞定啦！全部验证通过",
        error: "需要你审批工具权限！",
        sleep: "后台小憩中 · 戳我醒来"
      };
      return {
        state: manualState,
        badge: "试看 · " + mMeta.label,
        headline: previewLines[manualState],
        detail: "点击控制台可切回自动联动",
        urgent: manualState === "error",
        busyCount: busyCount,
        startedAt: 0,
        todoSummary: todoSummary,
        activeSessionTitle: activeSessionTitle,
        isPreview: true,
        nextTracker: next
      };
    }

    // 2. 最高优先级：权限审批 / 提问等待
    if (pendingPermissions > 0) {
      return {
        state: "error",
        badge: "待审批 ×" + pendingPermissions,
        headline: "有 " + pendingPermissions + " 项操作等你批准！",
        detail: "点我或双击立刻回主界面处理",
        urgent: true,
        busyCount: busyCount,
        startedAt: 0,
        todoSummary: todoSummary,
        activeSessionTitle: activeSessionTitle,
        isPreview: false,
        nextTracker: next
      };
    }

    if (pendingQuestions > 0) {
      return {
        state: "error",
        badge: "待回复 ×" + pendingQuestions,
        headline: "有 " + pendingQuestions + " 个问题等你拍板～",
        detail: "点我回主界面回答",
        urgent: true,
        busyCount: busyCount,
        startedAt: 0,
        todoSummary: todoSummary,
        activeSessionTitle: activeSessionTitle,
        isPreview: false,
        nextTracker: next
      };
    }

    // 3. 正在运行（优先区分执行工具 vs 思考）
    if (busyCount > 0) {
      var toolSession = pickFocusSession(busyLive, activeSessionId, true);
      if (toolSession && isSessionRunningTool(toolSession)) {
        var firstTool = Array.isArray(toolSession.currentTools) && toolSession.currentTools.length > 0
          ? toolSession.currentTools[0]
          : null;
        var toolLabel = firstTool ? humanizeToolName(firstTool.name) : trimText(toolSession.status || "执行工具", 14);
        var extraTools = firstTool && toolSession.currentTools.length > 1
          ? " +" + (toolSession.currentTools.length - 1)
          : "";
        var runStarted = (firstTool && firstTool.startedAt) || toolSession.startedAt || 0;
        var runElapsed = formatElapsed(runStarted, ts);
        var runDetailParts = [];
        if (toolSession.title) runDetailParts.push(trimText(toolSession.title, 14));
        if (toolSession.todoSummary && toolSession.todoSummary.total > 0) {
          runDetailParts.push("待办 " + toolSession.todoSummary.completed + "/" + toolSession.todoSummary.total);
        }
        return {
          state: "running",
          badge: busyCount > 1 ? "并行 ×" + busyCount : "执行中",
          headline: toolLabel + extraTools + (runElapsed ? " · " + runElapsed : ""),
          detail: runDetailParts.join(" · ") || "全速敲键盘中…",
          urgent: false,
          busyCount: busyCount,
          startedAt: runStarted,
          todoSummary: toolSession.todoSummary && toolSession.todoSummary.total > 0 ? toolSession.todoSummary : todoSummary,
          activeSessionTitle: trimText(toolSession.title || activeSessionTitle, 20),
          isPreview: false,
          nextTracker: next
        };
      }

      var thinkSession = pickFocusSession(busyLive, activeSessionId, false);
      var thinkStarted = (thinkSession && thinkSession.startedAt) || 0;
      var thinkElapsed = formatElapsed(thinkStarted, ts);
      var thinkStatus = trimText(
        (thinkSession && thinkSession.status)
        || (runningOnlySessions[0] && runningOnlySessions[0].title)
        || "正在构思方案…",
        18
      );
      var thinkDetailParts = [];
      if (thinkSession && thinkSession.title) thinkDetailParts.push(trimText(thinkSession.title, 14));
      if (thinkSession && thinkSession.todoSummary && thinkSession.todoSummary.total > 0) {
        thinkDetailParts.push("待办 " + thinkSession.todoSummary.completed + "/" + thinkSession.todoSummary.total);
      }
      return {
        state: "thinking",
        badge: busyCount > 1 ? "运行 ×" + busyCount : "思考中",
        headline: thinkStatus + (thinkElapsed ? " · " + thinkElapsed : ""),
        detail: thinkDetailParts.join(" · ") || "护目镜全功率分析中…",
        urgent: false,
        busyCount: busyCount,
        startedAt: thinkStarted,
        todoSummary: thinkSession && thinkSession.todoSummary && thinkSession.todoSummary.total > 0 ? thinkSession.todoSummary : todoSummary,
        activeSessionTitle: trimText((thinkSession && thinkSession.title) || activeSessionTitle, 20),
        isPreview: false,
        nextTracker: next
      };
    }

    // 4. 刚发生的错误 / 失败提醒（非 busy 状态下保持 18 秒提醒）
    if (ts < next.errorUntil) {
      return {
        state: "error",
        badge: "运行异常",
        headline: next.errorLabel || "刚刚有任务遇到错误",
        detail: "双击回主界面查看详情",
        urgent: true,
        busyCount: 0,
        startedAt: 0,
        todoSummary: todoSummary,
        activeSessionTitle: activeSessionTitle,
        isPreview: false,
        nextTracker: next
      };
    }

    // 5. 刚完工庆祝（10 秒）
    if (ts < next.celebrateUntil) {
      return {
        state: "done",
        badge: "已完工",
        headline: next.celebrateLabel || "任务搞定啦！",
        detail: "双击回主界面验收成果",
        urgent: false,
        busyCount: 0,
        startedAt: 0,
        todoSummary: todoSummary,
        activeSessionTitle: activeSessionTitle,
        isPreview: false,
        nextTracker: next
      };
    }

    // 6. 久置自动休眠 / 手动小憩
    if (forceSleep || (sleepAfterMs > 0 && ts - next.lastActivityAt >= sleepAfterMs)) {
      return {
        state: "sleep",
        badge: "小憩中",
        headline: "工坊安静待命 · 戳我醒来",
        detail: activeSessionTitle ? "上次话题：" + activeSessionTitle : "有新任务会自动醒来哦",
        urgent: false,
        busyCount: 0,
        startedAt: 0,
        todoSummary: todoSummary,
        activeSessionTitle: activeSessionTitle,
        isPreview: false,
        nextTracker: next
      };
    }

    // 7. 默认待机
    var agentName = safePayload && safePayload.app && safePayload.app.agentName
      ? trimText(safePayload.app.agentName, 14)
      : "";
    return {
      state: "idle",
      badge: "待命中",
      headline: activeSessionTitle ? "就绪 · " + activeSessionTitle : (agentName ? agentName + " · 工坊就绪" : "工坊就绪 · 双击回主窗"),
      detail: todoSummary ? "待办进度 " + todoSummary.completed + "/" + todoSummary.total : "随时待命，有活喊我～",
      urgent: false,
      busyCount: 0,
      startedAt: 0,
      todoSummary: todoSummary,
      activeSessionTitle: activeSessionTitle,
      isPreview: false,
      nextTracker: next
    };
  }

  var api = {
    PET_STATES: PET_STATES,
    STATE_META: STATE_META,
    SIZE_PRESETS: SIZE_PRESETS,
    DEFAULT_CELEBRATE_MS: DEFAULT_CELEBRATE_MS,
    DEFAULT_ERROR_HOLD_MS: DEFAULT_ERROR_HOLD_MS,
    humanizeToolName: humanizeToolName,
    formatElapsed: formatElapsed,
    createTracker: createTracker,
    derivePetState: derivePetState
  };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
  if (root && typeof root === "object") {
    root.TuKaPetEngine = api;
  }
})(typeof globalThis !== "undefined" ? globalThis : typeof window !== "undefined" ? window : this);
