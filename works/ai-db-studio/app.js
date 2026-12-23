import { classifySql } from "./sql-guard.mjs";

const STORAGE_KEYS = {
  CONNECTIONS: "aidb_saved_connections_v1",
  ACTIVE_SAVED_ID: "aidb_active_saved_id_v1",
  THEME: "aidb_theme_v1"
};

const DEFAULT_BRIDGE_ORIGIN = (() => {
  const params = new URLSearchParams(location.search);
  const customPort = params.get("port");
  if (customPort && /^\d+$/.test(customPort)) return `http://127.0.0.1:${customPort}`;
  if (location.protocol === "http:" || location.protocol === "https:") return "";
  return "http://127.0.0.1:8792";
})();

const DEMO_PROFILE = {
  id: "builtin-demo",
  name: "内置演示库 (电商 SaaS · SQLite)",
  dialect: "sqlite",
  isDemo: true,
  filePath: "demo"
};

const state = {
  drivers: { sqlite: true, mysql: false, postgres: false },
  driverStatuses: {
    sqlite: { installed: true, installing: false, status: "installed", label: "SQLite (内置)" },
    mysql: { installed: false, installing: false, status: "missing", pkg: "mysql2", label: "MySQL 驱动 (mysql2)" },
    postgres: { installed: false, installing: false, status: "missing", pkg: "pg", label: "PostgreSQL 驱动 (pg)" }
  },
  modalCleanup: null,
  savedConnections: [],
  activeSavedId: DEMO_PROFILE.id,
  connectionId: null,
  dialect: "sqlite",
  isDemo: true,
  schema: { dialect: "sqlite", database: "", tables: [] },
  activeTable: null,
  tableData: { rows: [], columns: [], primaryKey: null, total: 0, page: 1, pageSize: 50 },
  rowSearch: "",
  orderBy: "",
  orderDir: "asc",
  selectedKeys: new Set(),
  pidesktop: null,
  aiAvailable: false,
  aiRunning: false,
  aiAbort: null,
  aiHistory: []
};

const $ = (id) => document.getElementById(id);

function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function toast(message, kind = "info") {
  const stack = $("toast-stack");
  const el = document.createElement("div");
  el.className = `toast${kind === "ok" ? " is-ok" : kind === "err" ? " is-err" : ""}`;
  el.textContent = message;
  stack.appendChild(el);
  setTimeout(() => el.remove(), 3400);
}

async function api(path, body) {
  const res = await fetch(`${DEFAULT_BRIDGE_ORIGIN}${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: body === undefined ? undefined : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
    cache: "no-store"
  });
  const data = await res.json().catch(() => ({ ok: false, error: `HTTP ${res.status}` }));
  if (!data.ok) throw new Error(data.error || `请求失败（HTTP ${res.status}）`);
  return data;
}

// —— 连接持久化与切换 ——

function loadSavedConnections() {
  try {
    const raw = JSON.parse(localStorage.getItem(STORAGE_KEYS.CONNECTIONS) || "[]");
    const custom = Array.isArray(raw) ? raw.filter((item) => item && item.id && item.id !== DEMO_PROFILE.id) : [];
    state.savedConnections = [DEMO_PROFILE, ...custom];
  } catch {
    state.savedConnections = [DEMO_PROFILE];
  }
  const savedActive = localStorage.getItem(STORAGE_KEYS.ACTIVE_SAVED_ID);
  if (savedActive && state.savedConnections.some((item) => item.id === savedActive)) {
    state.activeSavedId = savedActive;
  } else {
    state.activeSavedId = DEMO_PROFILE.id;
  }
}

function persistSavedConnections() {
  const custom = state.savedConnections.filter((item) => item.id !== DEMO_PROFILE.id);
  localStorage.setItem(STORAGE_KEYS.CONNECTIONS, JSON.stringify(custom));
  localStorage.setItem(STORAGE_KEYS.ACTIVE_SAVED_ID, state.activeSavedId);
}

function renderConnectionSelect() {
  const select = $("connection-select");
  select.innerHTML = state.savedConnections
    .map((item) => `<option value="${escapeHtml(item.id)}"${item.id === state.activeSavedId ? " selected" : ""}>${escapeHtml(item.name)}</option>`)
    .join("");
  const delBtn = $("btn-delete-conn");
  if (delBtn) {
    delBtn.classList.toggle("is-hidden", state.activeSavedId === DEMO_PROFILE.id);
  }
}

function setStatusPill(text, mode) {
  const el = $("conn-status-pill");
  el.textContent = text;
  el.className = `status-pill${mode === "online" ? " is-online" : mode === "offline" ? " is-offline" : ""}`;
}

async function connectProfile(profile) {
  setStatusPill("连接中…", "connecting");
  if (state.connectionId) {
    api("/api/disconnect", { connectionId: state.connectionId }).catch(() => undefined);
    state.connectionId = null;
  }
  try {
    const res = await api("/api/connect", profile);
    state.connectionId = res.connectionId;
    state.dialect = res.dialect;
    state.isDemo = Boolean(res.isDemo);
    state.activeSavedId = profile.id;
    state.schema = res.schema;
    state.aiHistory = [];
    persistSavedConnections();
    renderConnectionSelect();
    setStatusPill(`${res.dialect.toUpperCase()} 已连接`, "online");
    $("btn-reset-demo").classList.toggle("is-hidden", !state.isDemo);

    renderTableList();
    const firstTable = state.schema.tables[0]?.name ?? null;
    if (firstTable) {
      await selectTable(firstTable);
    } else {
      state.activeTable = null;
      renderColumnInspector();
      renderDataGrid();
    }
    return { ok: true };
  } catch (error) {
    setStatusPill("连接失败", "offline");
    toast(`连接失败：${error.message}`, "err");
    return { ok: false, error: error.message };
  }
}

// —— Schema 与表列表渲染 ——

function getActiveTableMeta() {
  return state.schema.tables.find((t) => t.name === state.activeTable) ?? null;
}

async function refreshSchema(keepSelection = true) {
  if (!state.connectionId) return;
  const res = await api("/api/schema", { connectionId: state.connectionId });
  state.schema = res.schema;
  if (!keepSelection || !state.schema.tables.some((t) => t.name === state.activeTable)) {
    state.activeTable = state.schema.tables[0]?.name ?? null;
  }
  renderTableList();
  renderColumnInspector();
}

function renderTableList() {
  const filter = $("table-search").value.trim().toLowerCase();
  const tables = state.schema.tables.filter((t) => !filter || t.name.toLowerCase().includes(filter));
  $("table-count").textContent = String(state.schema.tables.length);
  const list = $("table-list");
  if (tables.length === 0) {
    list.innerHTML = `<div class="empty-state" style="min-height:80px;font-size:12px;">暂无匹配数据表</div>`;
    return;
  }
  list.innerHTML = tables
    .map((t) => {
      const active = t.name === state.activeTable ? " is-active" : "";
      return `<button type="button" class="table-item${active}" data-table="${escapeHtml(t.name)}">
        <span class="table-item-name">${t.type === "view" ? "👁 " : "▦ "}${escapeHtml(t.name)}</span>
        <span class="table-item-count">${t.rowCount}</span>
      </button>`;
    })
    .join("");
}

function renderColumnInspector() {
  const meta = getActiveTableMeta();
  const box = $("column-list");
  if (!meta) {
    box.innerHTML = `<div class="muted" style="padding:8px;">选择表以查看字段</div>`;
    $("active-table-meta").textContent = "未选择数据表";
    return;
  }
  $("active-table-meta").textContent = `${meta.name} · ${meta.columns.length} 列 · ${meta.rowCount} 行${meta.primaryKey ? ` · PK: ${meta.primaryKey}` : ""}`;
  box.innerHTML = meta.columns
    .map((col) => {
      const fk = (meta.foreignKeys || []).find((item) => item.from === col.name);
      return `<div class="col-row" title="${fk ? `外键 → ${fk.table}.${fk.to}` : ""}">
        <span class="col-name">
          ${col.primaryKey ? '<span class="col-pk">PK</span>' : ""}
          ${fk ? '<span class="col-pk" style="background:var(--accent-soft);color:var(--accent);">FK</span>' : ""}
          <span>${escapeHtml(col.name)}</span>
        </span>
        <span class="col-type">${escapeHtml(col.type || "TEXT")}${col.notNull ? " *" : ""}</span>
      </div>`;
    })
    .join("");
}

// —— 数据浏览与增删改查 ——

async function selectTable(tableName, resetPage = true) {
  state.activeTable = tableName;
  if (resetPage) {
    state.tableData.page = 1;
    state.rowSearch = "";
    state.orderBy = "";
    state.orderDir = "asc";
    $("row-search").value = "";
  }
  state.selectedKeys.clear();
  renderTableList();
  renderColumnInspector();
  await loadTableRows();
}

async function loadTableRows() {
  if (!state.connectionId || !state.activeTable) {
    renderDataGrid();
    return;
  }
  try {
    const res = await api("/api/table/rows", {
      connectionId: state.connectionId,
      table: state.activeTable,
      page: state.tableData.page,
      pageSize: state.tableData.pageSize,
      search: state.rowSearch,
      orderBy: state.orderBy,
      orderDir: state.orderDir
    });
    state.tableData = {
      rows: res.rows,
      columns: res.columns,
      primaryKey: res.primaryKey,
      total: res.total,
      page: res.page,
      pageSize: res.pageSize
    };
    state.selectedKeys.clear();
    renderDataGrid();
  } catch (error) {
    toast(`读取表数据失败：${error.message}`, "err");
  }
}

function updateSelectedToolbar() {
  const count = state.selectedKeys.size;
  $("selected-count").textContent = String(count);
  $("btn-delete-selected").disabled = count === 0 || !state.tableData.primaryKey;
}

function renderCellHtml(value) {
  if (value === null || value === undefined) return `<span class="cell-null">NULL</span>`;
  if (typeof value === "number") return `<span class="cell-num">${escapeHtml(value)}</span>`;
  return escapeHtml(value);
}

function renderDataGrid() {
  const wrap = $("data-grid-wrap");
  const { columns, rows, primaryKey, total, page, pageSize } = state.tableData;
  updateSelectedToolbar();
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  $("pagination-info").textContent = `共 ${total} 条记录（当前第 ${rows.length} 行）`;
  $("page-indicator").textContent = `${page} / ${totalPages}`;
  $("btn-prev-page").disabled = page <= 1;
  $("btn-next-page").disabled = page >= totalPages;

  if (!state.activeTable) {
    wrap.innerHTML = `<div class="empty-state">请选择左侧数据表开始浏览或编辑</div>`;
    return;
  }
  if (rows.length === 0) {
    wrap.innerHTML = `<div class="empty-state">当前表暂无数据（可点击右上角「+ 新增行」或让右侧 AI 帮你生成测试数据）</div>`;
    return;
  }

  const headerCols = columns
    .map((col) => {
      const arrow = state.orderBy === col.name ? (state.orderDir === "asc" ? " ↑" : " ↓") : "";
      return `<th class="is-sortable" data-sort="${escapeHtml(col.name)}">${escapeHtml(col.name)}${arrow}</th>`;
    })
    .join("");

  const bodyRows = rows
    .map((row, idx) => {
      const keyVal = primaryKey ? row[primaryKey] : undefined;
      const keyStr = keyVal !== undefined && keyVal !== null ? String(keyVal) : "";
      const checked = keyStr && state.selectedKeys.has(keyStr);
      const cells = columns.map((col) => `<td title="${escapeHtml(row[col.name] ?? "")}">${renderCellHtml(row[col.name])}</td>`).join("");
      return `<tr data-row-index="${idx}" class="${checked ? "is-selected" : ""}">
        <td style="width:32px;text-align:center;">
          ${primaryKey ? `<input type="checkbox" class="row-check" data-key="${escapeHtml(keyStr)}" ${checked ? "checked" : ""} />` : ""}
        </td>
        ${cells}
        <td class="row-actions-cell">
          ${primaryKey
            ? `<button type="button" class="btn btn-xs btn-ghost" data-edit-row="${idx}">编辑</button>
               <button type="button" class="btn btn-xs btn-ghost" style="color:var(--danger);" data-del-row="${idx}">删</button>`
            : `<span class="muted">无主键</span>`}
        </td>
      </tr>`;
    })
    .join("");

  wrap.innerHTML = `<table class="data-table">
    <thead>
      <tr>
        <th style="width:32px;text-align:center;">${primaryKey ? '<input type="checkbox" id="check-all-rows" />' : ""}</th>
        ${headerCols}
        <th style="text-align:right;">操作</th>
      </tr>
    </thead>
    <tbody>${bodyRows}</tbody>
  </table>`;
}

// —— 通用模态框 ——

function openModal({ title, bodyHtml, footHtml, onMount, onClose }) {
  if (state.modalCleanup) {
    try { state.modalCleanup(); } catch { /* ignore */ }
    state.modalCleanup = null;
  }
  $("modal-title").textContent = title;
  $("modal-body").innerHTML = bodyHtml;
  $("modal-foot").innerHTML = footHtml;
  $("modal-backdrop").classList.remove("is-hidden");
  state.modalCleanup = onClose || null;
  onMount?.($("modal-body"), $("modal-foot"));
}

function closeModal() {
  if (state.modalCleanup) {
    try { state.modalCleanup(); } catch { /* ignore */ }
    state.modalCleanup = null;
  }
  $("modal-backdrop").classList.add("is-hidden");
}

function parseTypedInput(raw, colType) {
  if (raw === "") return null;
  const upper = String(colType || "").toUpperCase();
  if (/INT|REAL|FLOAT|DOUBLE|NUMERIC|DECIMAL/u.test(upper)) {
    const num = Number(raw);
    if (!Number.isNaN(num)) return num;
  }
  return raw;
}

function openRowEditorModal(existingRow = null) {
  const meta = getActiveTableMeta();
  if (!meta) return;
  const isEdit = Boolean(existingRow);
  const fieldsHtml = meta.columns
    .map((col) => {
      const val = existingRow ? (existingRow[col.name] ?? "") : "";
      const isAutoPk = !isEdit && col.primaryKey && /INT/iu.test(col.type || "");
      const disabled = isEdit && col.name === meta.primaryKey ? " disabled" : "";
      const placeholder = isAutoPk ? "留空由数据库自增" : col.defaultValue !== null ? `默认：${col.defaultValue}` : col.notNull ? "必填" : "可选（留空为 NULL）";
      return `<div class="form-field">
        <label>
          <span><code>${escapeHtml(col.name)}</code>${col.primaryKey ? " (PK)" : ""}${col.notNull ? " *" : ""}</span>
          <span>${escapeHtml(col.type || "TEXT")}</span>
        </label>
        <input type="text" data-col="${escapeHtml(col.name)}" data-type="${escapeHtml(col.type || "")}" value="${escapeHtml(val)}" placeholder="${escapeHtml(placeholder)}"${disabled} />
      </div>`;
    })
    .join("");

  openModal({
    title: isEdit ? `编辑记录 · ${meta.name}` : `新增记录 · ${meta.name}`,
    bodyHtml: fieldsHtml,
    footHtml: `
      <button type="button" class="btn btn-subtle" id="modal-cancel-btn">取消</button>
      <button type="button" class="btn btn-primary" id="modal-save-btn">${isEdit ? "保存修改" : "插入记录"}</button>
    `,
    onMount: (body, foot) => {
      foot.querySelector("#modal-cancel-btn").onclick = closeModal;
      foot.querySelector("#modal-save-btn").onclick = async () => {
        const values = {};
        for (const input of body.querySelectorAll("input[data-col]")) {
          const colName = input.dataset.col;
          const colType = input.dataset.type;
          const raw = input.value;
          if (!isEdit && raw === "") continue;
          if (isEdit && colName === meta.primaryKey) continue;
          values[colName] = parseTypedInput(raw, colType);
        }
        try {
          if (isEdit) {
            await api("/api/table/update", {
              connectionId: state.connectionId,
              table: meta.name,
              primaryKey: meta.primaryKey,
              keyValue: existingRow[meta.primaryKey],
              values
            });
            toast("记录已更新", "ok");
          } else {
            await api("/api/table/insert", {
              connectionId: state.connectionId,
              table: meta.name,
              values
            });
            toast("已插入新记录", "ok");
          }
          closeModal();
          await refreshSchema(true);
          await loadTableRows();
        } catch (error) {
          toast(`保存失败：${error.message}`, "err");
        }
      };
    }
  });
}

function syncDriverStatuses(statuses) {
  if (!statuses) return;
  state.driverStatuses = statuses;
  state.drivers = {
    sqlite: true,
    mysql: Boolean(statuses.mysql?.installed),
    postgres: Boolean(statuses.postgres?.installed)
  };
}

function openNewConnectionModal() {
  let pollTimer = null;
  const stopPoll = () => {
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
  };

  openModal({
    title: "连接数据库",
    onClose: stopPoll,
    bodyHtml: `
      <div id="driver-pills-row" class="driver-pills-row"></div>
      <div class="form-grid-2">
        <div class="form-field">
          <label>数据库类型</label>
          <select id="conn-dialect">
            <option value="sqlite">SQLite（本地文件 · 内置零依赖）</option>
            <option value="mysql">MySQL</option>
            <option value="postgres">PostgreSQL</option>
          </select>
        </div>
        <div class="form-field">
          <label>连接备注名</label>
          <input id="conn-name" type="text" placeholder="如：本地订单库" />
        </div>
      </div>
      <div id="driver-install-card" class="driver-install-card is-hidden"></div>
      <div id="conn-sqlite-fields" class="form-field">
        <label>SQLite 文件绝对路径（文件不存在将自动创建）</label>
        <input id="conn-file" type="text" placeholder="例如：D:\\data\\app.sqlite" />
      </div>
      <div id="conn-net-fields" class="is-hidden" style="display:flex;flex-direction:column;gap:8px;">
        <div class="form-grid-2">
          <div class="form-field"><label>主机 Host</label><input id="conn-host" type="text" value="127.0.0.1" /></div>
          <div class="form-field"><label>端口 Port</label><input id="conn-port" type="number" value="3306" /></div>
        </div>
        <div class="form-grid-2">
          <div class="form-field"><label>用户名</label><input id="conn-user" type="text" value="root" /></div>
          <div class="form-field"><label>密码</label><input id="conn-pass" type="password" placeholder="可选" /></div>
        </div>
        <div class="form-field"><label>数据库名 Database</label><input id="conn-db" type="text" placeholder="例如：app_prod" /></div>
        <div style="display:flex;flex-direction:column;gap:5px;padding-top:2px;">
          <label class="guard-toggle">
            <input type="checkbox" id="conn-ssl" />
            <span>启用 TLS/SSL 加密连接（云数据库常用）</span>
          </label>
          <label class="guard-toggle" id="conn-pub-key-wrap">
            <input type="checkbox" id="conn-pub-key" checked />
            <span>允许公钥拉取（MySQL 8 非 TLS 默认 <code>caching_sha2_password</code> 认证必需）</span>
          </label>
        </div>
      </div>
      <div id="conn-modal-error" class="driver-card-err is-hidden"></div>
    `,
    footHtml: `
      <button type="button" class="btn btn-subtle" id="modal-cancel-btn">取消</button>
      <button type="button" class="btn btn-primary" id="modal-connect-btn">测试并连接</button>
    `,
    onMount: (body, foot) => {
      const dialectEl = body.querySelector("#conn-dialect");
      const sqliteBox = body.querySelector("#conn-sqlite-fields");
      const netBox = body.querySelector("#conn-net-fields");
      const pillsRow = body.querySelector("#driver-pills-row");
      const installCard = body.querySelector("#driver-install-card");
      const connectBtn = foot.querySelector("#modal-connect-btn");
      const portEl = body.querySelector("#conn-port");
      const userEl = body.querySelector("#conn-user");
      const sslEl = body.querySelector("#conn-ssl");
      const pubKeyEl = body.querySelector("#conn-pub-key");
      const pubKeyWrap = body.querySelector("#conn-pub-key-wrap");
      const modalErrEl = body.querySelector("#conn-modal-error");
      let useMirror = true;

      const renderDriverUI = () => {
        const ds = state.driverStatuses;
        const pill = (name, info) => {
          const cls = info?.installed ? "is-ok" : info?.installing ? "is-busy" : "is-missing";
          const txt = info?.installed ? "已就绪" : info?.installing ? "安装中…" : "未安装";
          return `<span class="driver-pill ${cls}">${escapeHtml(name)} · ${txt}</span>`;
        };
        pillsRow.innerHTML = pill("SQLite", ds.sqlite) + pill("MySQL", ds.mysql) + pill("PostgreSQL", ds.postgres);

        const d = dialectEl.value;
        if (d === "sqlite") {
          installCard.classList.add("is-hidden");
          connectBtn.disabled = false;
          return;
        }
        const info = ds[d];
        if (info?.installed) {
          installCard.className = "driver-install-card is-ready";
          installCard.innerHTML = `<div class="driver-card-head"><strong>✓ ${escapeHtml(info.label)} 已安装并热加载就绪</strong><span class="muted">可直接测试连接</span></div>`;
          connectBtn.disabled = false;
          return;
        }

        connectBtn.disabled = true;
        installCard.className = `driver-install-card${info?.error ? " is-error" : ""}`;
        const elapsedSec = info?.elapsedMs ? Math.max(1, Math.round(info.elapsedMs / 1000)) : 0;
        const pkgName = info?.pkg || (d === "mysql" ? "mysql2" : "pg");
        installCard.innerHTML = `
          <div class="driver-card-head">
            <strong>${info?.installing ? `正在安装 ${escapeHtml(info.label)}…（${elapsedSec}s）` : `尚未安装 ${escapeHtml(info?.label || pkgName)}`}</strong>
            <div class="driver-card-actions">
              ${info?.installing
                ? `<button type="button" class="btn btn-xs btn-danger" id="btn-cancel-driver">取消安装</button>`
                : `<button type="button" class="btn btn-xs btn-primary" id="btn-install-driver">⬇ 一键安装 ${escapeHtml(pkgName)} 驱动</button>`}
            </div>
          </div>
          ${!info?.installing ? `
            <label class="guard-toggle">
              <input type="checkbox" id="chk-driver-mirror" ${useMirror ? "checked" : ""} />
              <span>使用国内镜像源（npmmirror，下载更快；安装完成自动生效无需重启）</span>
            </label>
          ` : ""}
          ${info?.error ? `<div class="driver-card-err">✕ ${escapeHtml(info.error)}</div>` : ""}
          ${info?.logTail ? `<pre class="driver-install-log" id="driver-install-log">${escapeHtml(info.logTail)}</pre>` : ""}
        `;
        const logEl = installCard.querySelector("#driver-install-log");
        if (logEl) logEl.scrollTop = logEl.scrollHeight;

        const mirrorChk = installCard.querySelector("#chk-driver-mirror");
        if (mirrorChk) {
          mirrorChk.onchange = () => { useMirror = mirrorChk.checked; };
        }
        const installBtn = installCard.querySelector("#btn-install-driver");
        if (installBtn) {
          installBtn.onclick = async () => {
            try {
              const res = await api("/api/drivers/install", { driver: d, useMirror });
              syncDriverStatuses(res.drivers);
              renderDriverUI();
              ensurePolling();
            } catch (error) {
              toast(`启动驱动安装失败：${error.message}`, "err");
            }
          };
        }
        const cancelBtn = installCard.querySelector("#btn-cancel-driver");
        if (cancelBtn) {
          cancelBtn.onclick = async () => {
            try {
              const res = await api("/api/drivers/cancel", { driver: d });
              syncDriverStatuses(res.drivers);
              renderDriverUI();
            } catch (error) {
              toast(`取消失败：${error.message}`, "err");
            }
          };
        }
      };

      const pollOnce = async () => {
        try {
          const prevMy = state.driverStatuses.mysql?.installed;
          const prevPg = state.driverStatuses.postgres?.installed;
          const res = await api("/api/drivers");
          syncDriverStatuses(res.drivers);
          renderDriverUI();
          if (!prevMy && state.driverStatuses.mysql?.installed) toast("MySQL 驱动（mysql2）安装成功！", "ok");
          if (!prevPg && state.driverStatuses.postgres?.installed) toast("PostgreSQL 驱动（pg）安装成功！", "ok");
          const anyBusy = Object.values(state.driverStatuses).some((item) => item?.installing);
          if (!anyBusy) stopPoll();
        } catch {
          stopPoll();
        }
      };

      const ensurePolling = () => {
        if (pollTimer) return;
        pollTimer = setInterval(() => { void pollOnce(); }, 600);
      };

      dialectEl.onchange = () => {
        const d = dialectEl.value;
        sqliteBox.classList.toggle("is-hidden", d !== "sqlite");
        netBox.classList.toggle("is-hidden", d === "sqlite");
        pubKeyWrap.classList.toggle("is-hidden", d !== "mysql");
        modalErrEl.classList.add("is-hidden");
        if (d === "mysql") { portEl.value = "3306"; userEl.value = "root"; }
        if (d === "postgres") { portEl.value = "5432"; userEl.value = "postgres"; }
        renderDriverUI();
      };

      renderDriverUI();
      void pollOnce().then(() => {
        if (Object.values(state.driverStatuses).some((item) => item?.installing)) ensurePolling();
      });

      foot.querySelector("#modal-cancel-btn").onclick = closeModal;
      connectBtn.onclick = async () => {
        modalErrEl.classList.add("is-hidden");
        const dialect = dialectEl.value;
        const name = body.querySelector("#conn-name").value.trim();
        const profile = {
          id: `conn-${Date.now()}`,
          dialect,
          name: name || (dialect === "sqlite" ? "本地 SQLite" : `${dialect.toUpperCase()} · ${body.querySelector("#conn-db").value.trim() || body.querySelector("#conn-host").value.trim() || "127.0.0.1"}`)
        };
        if (dialect === "sqlite") {
          const filePath = body.querySelector("#conn-file").value.trim();
          if (!filePath) {
            modalErrEl.textContent = "请输入 SQLite 文件路径";
            modalErrEl.classList.remove("is-hidden");
            return;
          }
          profile.filePath = filePath;
        } else {
          if (!state.driverStatuses[dialect]?.installed) {
            modalErrEl.textContent = "请先点击上方按钮一键安装数据库驱动";
            modalErrEl.classList.remove("is-hidden");
            return;
          }
          profile.host = body.querySelector("#conn-host").value.trim() || "127.0.0.1";
          profile.port = Number(portEl.value) || (dialect === "mysql" ? 3306 : 5432);
          profile.user = userEl.value.trim();
          profile.password = body.querySelector("#conn-pass").value;
          profile.database = body.querySelector("#conn-db").value.trim();
          if (sslEl.checked) profile.ssl = true;
          if (dialect === "mysql") profile.allowPublicKeyRetrieval = pubKeyEl.checked;
        }
        connectBtn.disabled = true;
        connectBtn.textContent = "正在连接…";
        const result = await connectProfile(profile);
        connectBtn.disabled = false;
        connectBtn.textContent = "测试并连接";
        if (!result.ok) {
          modalErrEl.textContent = `✕ ${result.error}`;
          modalErrEl.classList.remove("is-hidden");
          return;
        }
        state.savedConnections.push(profile);
        persistSavedConnections();
        renderConnectionSelect();
        closeModal();
        toast(`已连接到 ${profile.name}`, "ok");
      };
    }
  });
}

// —— SQL 控制台 ——

function updateSqlRiskBadge() {
  const sql = $("sql-input").value;
  const badge = $("sql-risk-badge");
  const info = classifySql(sql);
  if (info.kind === "empty") {
    badge.textContent = "等待输入 SQL";
    badge.className = "risk-badge";
    return;
  }
  const labels = {
    read: "只读查询 (SELECT)",
    write: "数据写入 (WRITE)",
    ddl: "结构变更 (DDL)",
    dangerous: `高危操作 · ${info.warning || "请谨慎"}`
  };
  badge.textContent = labels[info.kind] || info.kind;
  badge.className = `risk-badge is-${info.kind}`;
}

function renderQueryResultTable(columns, rows) {
  if (!columns || columns.length === 0) {
    return `<div class="empty-state">查询返回 0 行</div>`;
  }
  const head = columns.map((c) => `<th>${escapeHtml(c)}</th>`).join("");
  const body = rows
    .map((r) => `<tr>${columns.map((c) => `<td title="${escapeHtml(r[c] ?? "")}">${renderCellHtml(r[c])}</td>`).join("")}</tr>`)
    .join("");
  return `<table class="data-table"><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table>`;
}

async function runConsoleSql() {
  const sql = $("sql-input").value.trim();
  if (!sql) return;
  if (!state.connectionId) {
    toast("尚未连接数据库", "err");
    return;
  }
  const summary = $("sql-result-summary");
  const container = $("sql-result-content");
  summary.textContent = "正在执行 SQL…";
  try {
    const res = await api("/api/query", { connectionId: state.connectionId, sql });
    if (res.classification.isReadOnly) {
      summary.textContent = `查询成功 · 返回 ${res.rowCount} 行${res.truncated ? `（已截断，总计 ${res.totalFetched} 行）` : ""} · 耗时 ${res.durationMs}ms`;
      container.innerHTML = renderQueryResultTable(res.columns, res.rows);
    } else {
      summary.textContent = `执行成功 · 影响 ${res.changes ?? 0} 行 · 耗时 ${res.durationMs}ms`;
      container.innerHTML = `<div class="sql-feedback is-ok">✓ SQL 执行成功，影响 ${res.changes ?? 0} 行${res.lastInsertRowid ? `（lastInsertRowid = ${res.lastInsertRowid}）` : ""}。</div>`;
      await refreshSchema(true);
      await loadTableRows();
    }
  } catch (error) {
    summary.textContent = "执行失败";
    container.innerHTML = `<div class="sql-feedback is-error">✕ ${escapeHtml(error.message)}</div>`;
  }
}

function switchMainTab(tab) {
  const isData = tab === "data";
  $("tab-data").classList.toggle("is-active", isData);
  $("tab-sql").classList.toggle("is-active", !isData);
  $("view-data").classList.toggle("is-hidden", !isData);
  $("view-sql").classList.toggle("is-hidden", isData);
}

// —— 面板零 Key AI 底座与原生 Tool Calling ——

async function initPanelSdk() {
  const banner = $("ai-sdk-banner");
  try {
    const mod = await import("./__pidesktop_sdk.js");
    if (!mod?.pidesktop?.ai?.runTools) throw new Error("SDK 不包含 runTools");
    state.pidesktop = mod.pidesktop;
    const catalog = await state.pidesktop.ai.models();
    state.aiAvailable = true;
    const select = $("model-select");
    const options = [`<option value="">默认模型${catalog.defaultModel ? ` (${escapeHtml(catalog.defaultModel.split("/").pop())})` : ""}</option>`];
    for (const m of catalog.models || []) {
      options.push(`<option value="${escapeHtml(m.ref)}">${escapeHtml(m.name || m.id)} (${escapeHtml(m.provider)})</option>`);
    }
    select.innerHTML = options.join("");
    banner.classList.add("is-hidden");
  } catch (error) {
    state.aiAvailable = false;
    banner.classList.remove("is-hidden");
    const msg = error instanceof Error ? error.message : String(error);
    if (msg.includes("ai.complete")) {
      banner.textContent = "AI 副驾未授权：请在作品墙点击本卡片右上角「编辑」开启「AI 对话推理（ai.complete）」。";
    } else {
      banner.textContent = "当前处于浏览器直连模式，数据库 CRUD 与 SQL 功能完全可用；在 PiDesktop 面板窗口中运行即可零 Key 启用 AI 副驾。";
    }
  }
}

function formatMarkdownLite(text) {
  let safe = escapeHtml(text);
  safe = safe.replace(/```([a-zA-Z0-9_-]*)\n([\s\S]*?)```/gu, (_m, _lang, code) => `<pre><code>${code}</code></pre>`);
  safe = safe.replace(/`([^`\n]+)`/gu, "<code>$1</code>");
  safe = safe.replace(/\*\*([^*]+)\*\*/gu, "<strong>$1</strong>");
  return safe;
}

function scrollChatBottom() {
  const box = $("ai-messages");
  box.scrollTop = box.scrollHeight;
}

/** 弹出内联审批卡片，等待用户确认或拒绝 AI 提出的写操作 SQL。 */
function requestWriteApproval(container, sql, reason, classification) {
  return new Promise((resolveDecision) => {
    const card = document.createElement("div");
    card.className = `approval-card${classification.risk === "high" ? " is-high" : ""}`;
    card.innerHTML = `
      <div class="approval-title">
        <span>${classification.risk === "high" ? "⚠ 高危写操作审批" : "✏ AI 请求执行数据库变更"}</span>
        <span class="risk-badge is-${escapeHtml(classification.kind)}">${escapeHtml(classification.kind.toUpperCase())}</span>
      </div>
      ${reason ? `<div class="approval-reason">${escapeHtml(reason)}</div>` : ""}
      ${classification.warning ? `<div class="approval-reason" style="color:var(--danger);font-weight:600;">提示：${escapeHtml(classification.warning)}</div>` : ""}
      <pre class="tool-step-sql">${escapeHtml(sql)}</pre>
      <div class="approval-actions">
        <button type="button" class="btn btn-xs btn-ghost" data-act="editor">填进 SQL 控制台</button>
        <button type="button" class="btn btn-xs btn-danger" data-act="reject">拒绝</button>
        <button type="button" class="btn btn-xs btn-success" data-act="approve">确认执行</button>
      </div>
    `;
    container.appendChild(card);
    scrollChatBottom();

    const finish = (approved, label) => {
      card.querySelector(".approval-actions").innerHTML = `<span class="muted">${escapeHtml(label)}</span>`;
      resolveDecision(approved);
    };
    card.querySelector('[data-act="editor"]').onclick = () => {
      $("sql-input").value = sql;
      updateSqlRiskBadge();
      switchMainTab("sql");
    };
    card.querySelector('[data-act="reject"]').onclick = () => finish(false, "已拒绝执行");
    card.querySelector('[data-act="approve"]').onclick = () => finish(true, "✓ 已批准执行");
  });
}

const AI_DB_TOOLS = [
  {
    name: "list_tables",
    description: "列出当前连接数据库的所有表/视图名、行数与主键信息。",
    parameters: { type: "object", properties: {} }
  },
  {
    name: "describe_table",
    description: "查看指定表的字段定义、类型、主键、外键、建表 DDL 及前 5 行样例数据。",
    parameters: {
      type: "object",
      properties: {
        table: { type: "string", description: "表名" }
      },
      required: ["table"]
    }
  },
  {
    name: "run_read_sql",
    description: "执行单条只读 SQL 查询（SELECT / WITH / EXPLAIN / PRAGMA / SHOW），返回真实查询结果。",
    parameters: {
      type: "object",
      properties: {
        sql: { type: "string", description: "单条只读 SQL 语句" }
      },
      required: ["sql"]
    }
  },
  {
    name: "execute_write_sql",
    description: "执行写入或结构变更 SQL（INSERT / UPDATE / DELETE / CREATE / ALTER / DROP）。会经安全审批后落库并返回影响行数。",
    parameters: {
      type: "object",
      properties: {
        sql: { type: "string", description: "要执行的写入或 DDL SQL 语句" },
        reason: { type: "string", description: "用简洁中文说明这条 SQL 的目的与预期影响范围" }
      },
      required: ["sql", "reason"]
    }
  },
  {
    name: "focus_table",
    description: "将左侧与中间数据表视图切换到指定表并刷新数据，方便用户立刻看到变更后的结果。",
    parameters: {
      type: "object",
      properties: {
        table: { type: "string", description: "要切换并刷新的表名" }
      },
      required: ["table"]
    }
  }
];

async function sendAiPrompt(promptText) {
  const prompt = String(promptText ?? "").trim();
  if (!prompt || state.aiRunning) return;
  if (!state.connectionId) {
    toast("请先连接一个数据库", "err");
    return;
  }
  if (!state.aiAvailable || !state.pidesktop) {
    toast("AI 副驾需要在 PiDesktop 面板窗口中运行并开启 ai.complete 授权", "err");
    return;
  }

  const messagesBox = $("ai-messages");
  const welcome = messagesBox.querySelector(".ai-welcome");
  if (welcome) welcome.remove();

  // 渲染用户消息
  const userCard = document.createElement("div");
  userCard.className = "msg-card is-user";
  userCard.textContent = prompt;
  messagesBox.appendChild(userCard);

  // 渲染助手容器（动态承载工具步骤、审批卡片、思考与流式正文）
  const assistantCard = document.createElement("div");
  assistantCard.className = "msg-card is-assistant";
  const stepsWrap = document.createElement("div");
  stepsWrap.style.display = "flex";
  stepsWrap.style.flexDirection = "column";
  stepsWrap.style.gap = "6px";
  const thinkingEl = document.createElement("div");
  thinkingEl.className = "msg-thinking is-hidden";
  const bodyEl = document.createElement("div");
  bodyEl.className = "msg-body";
  assistantCard.append(stepsWrap, thinkingEl, bodyEl);
  messagesBox.appendChild(assistantCard);
  scrollChatBottom();

  state.aiRunning = true;
  state.aiAbort = new AbortController();
  $("btn-ai-send").disabled = true;
  $("btn-ai-stop").classList.remove("is-hidden");
  $("ai-status-text").textContent = "AI 思考并调用数据库工具中…";

  const toolEls = new Map();
  const createToolStep = (call) => {
    const el = document.createElement("div");
    el.className = "tool-step";
    const sqlText = call.arguments?.sql || (call.arguments?.table ? `table = ${call.arguments.table}` : "");
    el.innerHTML = `
      <div class="tool-step-head">
        <span class="tool-step-name">⚡ ${escapeHtml(call.name)}</span>
        <span class="tool-step-status">执行中…</span>
      </div>
      ${sqlText ? `<pre class="tool-step-sql">${escapeHtml(sqlText)}</pre>` : ""}
      <div class="tool-step-foot">
        <span class="tool-step-summary">等待回执</span>
        ${call.arguments?.sql ? `<button type="button" class="btn btn-xs btn-ghost" data-fill-sql="1">填入 SQL 控制台</button>` : ""}
      </div>
    `;
    const fillBtn = el.querySelector("[data-fill-sql]");
    if (fillBtn) {
      fillBtn.onclick = () => {
        $("sql-input").value = call.arguments.sql;
        updateSqlRiskBadge();
        switchMainTab("sql");
      };
    }
    stepsWrap.appendChild(el);
    toolEls.set(call.id, el);
    scrollChatBottom();
  };

  const updateToolStep = (callId, ok, summaryText) => {
    const el = toolEls.get(callId);
    if (!el) return;
    const status = el.querySelector(".tool-step-status");
    status.textContent = ok ? "✓ 完成" : "✕ 失败";
    status.className = `tool-step-status ${ok ? "is-ok" : "is-err"}`;
    el.querySelector(".tool-step-summary").textContent = summaryText;
    scrollChatBottom();
  };

  const schemaSummary = state.schema.tables
    .map((t) => `- ${t.name} (${t.rowCount} 行): ${t.columns.map((c) => `${c.name}:${c.type}${c.primaryKey ? "[PK]" : ""}`).join(", ")}`)
    .join("\n");

  const systemPrompt = [
    `你是 AI DB Studio 内置的中文数据库专家副驾，当前连接方言为 ${state.dialect.toUpperCase()}（数据库：${state.schema.database || "default"}）。`,
    "你可以调用原生工具真实操作当前数据库。工作纪律：",
    "1. 回答前先用 run_read_sql 或 describe_table 查真实数据，绝不编造数据；",
    "2. 修改数据或建表必须调用 execute_write_sql 并给出清晰的中文 reason；若用户拒绝审批，尊重用户决定并说明；",
    "3. 变更表数据或新建表完成后，可调用 focus_table 帮用户刷新并切换到对应表；",
    "4. 最终回复请用精炼、结构化的中文汇报真实结果与关键洞察。",
    "",
    "当前数据库表概览：",
    schemaSummary || "（当前库暂无数据表）"
  ].join("\n");

  const nextMessages = [...state.aiHistory.slice(-12), { role: "user", content: prompt }];
  let streamedText = "";
  let streamedThinking = "";

  const handlers = {
    list_tables: async () => {
      await refreshSchema(true);
      return state.schema.tables.map((t) => ({
        name: t.name,
        type: t.type,
        rowCount: t.rowCount,
        primaryKey: t.primaryKey,
        columns: t.columns.map((c) => `${c.name}(${c.type})`)
      }));
    },
    describe_table: async ({ table }) => {
      await refreshSchema(true);
      const meta = state.schema.tables.find((t) => t.name === table);
      if (!meta) throw new Error(`找不到表：${table}`);
      const sample = await api("/api/table/rows", { connectionId: state.connectionId, table, page: 1, pageSize: 5 });
      return { ...meta, sampleRows: sample.rows };
    },
    run_read_sql: async ({ sql }) => {
      const res = await api("/api/query", { connectionId: state.connectionId, sql, readOnly: true });
      return {
        columns: res.columns,
        rowCount: res.rowCount,
        truncated: res.truncated,
        durationMs: res.durationMs,
        rows: res.rows.slice(0, 80)
      };
    },
    execute_write_sql: async ({ sql, reason }) => {
      const classification = classifySql(sql);
      if (classification.kind === "empty") throw new Error("SQL 不能为空");
      const autoWrite = $("chk-auto-write").checked;
      if (!autoWrite) {
        $("ai-status-text").textContent = "等待用户确认写操作…";
        const approved = await requestWriteApproval(stepsWrap, sql, reason, classification);
        $("ai-status-text").textContent = "继续执行中…";
        if (!approved) {
          return { executed: false, rejectedByUser: true, message: "用户拒绝执行此 SQL，请停止该变更或提出替代方案。" };
        }
      }
      const res = await api("/api/query", { connectionId: state.connectionId, sql, readOnly: false });
      await refreshSchema(true);
      await loadTableRows();
      toast(`AI 已执行写操作（影响 ${res.changes ?? 0} 行）`, "ok");
      return {
        executed: true,
        changes: res.changes ?? 0,
        lastInsertRowid: res.lastInsertRowid ?? null,
        durationMs: res.durationMs
      };
    },
    focus_table: async ({ table }) => {
      await refreshSchema(true);
      if (!state.schema.tables.some((t) => t.name === table)) {
        throw new Error(`表 ${table} 不存在`);
      }
      switchMainTab("data");
      await selectTable(table, true);
      return { focused: true, table, rowCount: state.tableData.total };
    }
  };

  try {
    const selectedModel = $("model-select").value || undefined;
    const result = await state.pidesktop.ai.runTools({
      systemPrompt,
      messages: nextMessages,
      tools: AI_DB_TOOLS,
      handlers,
      maxSteps: 10,
      ...(selectedModel ? { model: selectedModel } : {}),
      signal: state.aiAbort.signal,
      onThinking: (chunk) => {
        streamedThinking += chunk;
        thinkingEl.textContent = streamedThinking;
        thinkingEl.classList.remove("is-hidden");
        scrollChatBottom();
      },
      onDelta: (chunk) => {
        streamedText += chunk;
        bodyEl.innerHTML = formatMarkdownLite(streamedText);
        scrollChatBottom();
      },
      onToolCall: (call) => {
        createToolStep(call);
      },
      onToolResult: ({ toolCall, content, isError }) => {
        let summaryText = isError ? content.slice(0, 120) : "已返回结果";
        if (!isError) {
          try {
            const parsed = JSON.parse(content);
            if (parsed.rejectedByUser) summaryText = "用户已拒绝执行";
            else if (parsed.executed) summaryText = `已落库 · 影响 ${parsed.changes} 行 (${parsed.durationMs}ms)`;
            else if (typeof parsed.rowCount === "number") summaryText = `返回 ${parsed.rowCount} 行${parsed.durationMs !== undefined ? ` (${parsed.durationMs}ms)` : ""}`;
            else if (Array.isArray(parsed)) summaryText = `共 ${parsed.length} 张表`;
            else if (parsed.focused) summaryText = `已切换到表 ${parsed.table}`;
          } catch { /* ignore */ }
        }
        updateToolStep(toolCall.id, !isError, summaryText);
      }
    });

    const finalText = result.text || streamedText || "（操作已完成）";
    bodyEl.innerHTML = formatMarkdownLite(finalText);
    state.aiHistory.push({ role: "user", content: prompt }, { role: "assistant", content: finalText });
    $("ai-status-text").textContent = `完成 · ${result.steps} 轮 · ${result.toolCalls.length} 次工具调用`;
  } catch (error) {
    const errText = error instanceof Error ? error.message : String(error);
    const errEl = document.createElement("div");
    errEl.className = "msg-card is-error";
    errEl.textContent = `执行中断：${errText}`;
    messagesBox.appendChild(errEl);
    $("ai-status-text").textContent = "已中断";
  } finally {
    state.aiRunning = false;
    state.aiAbort = null;
    $("btn-ai-send").disabled = false;
    $("btn-ai-stop").classList.add("is-hidden");
    scrollChatBottom();
  }
}

// —— 事件绑定与初始化 ——

function bindEvents() {
  // 主题切换
  const savedTheme = localStorage.getItem(STORAGE_KEYS.THEME) || "dark";
  document.documentElement.dataset.theme = savedTheme;
  $("btn-toggle-theme").onclick = () => {
    const next = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
    document.documentElement.dataset.theme = next;
    localStorage.setItem(STORAGE_KEYS.THEME, next);
  };

  // 连接切换、删除与新建
  $("connection-select").onchange = async (e) => {
    const profile = state.savedConnections.find((item) => item.id === e.target.value);
    if (profile) await connectProfile(profile);
  };
  $("btn-delete-conn").onclick = async () => {
    if (state.activeSavedId === DEMO_PROFILE.id) return;
    const current = state.savedConnections.find((item) => item.id === state.activeSavedId);
    if (!current || !confirm(`确定删除已保存的连接「${current.name}」吗？`)) return;
    state.savedConnections = state.savedConnections.filter((item) => item.id !== state.activeSavedId);
    state.activeSavedId = DEMO_PROFILE.id;
    persistSavedConnections();
    renderConnectionSelect();
    await connectProfile(DEMO_PROFILE);
    toast(`已删除连接「${current.name}」`, "ok");
  };
  $("btn-new-conn").onclick = openNewConnectionModal;
  $("btn-reset-demo").onclick = async () => {
    try {
      const res = await api("/api/demo/reset", {});
      state.connectionId = res.connectionId;
      state.schema = res.schema;
      state.aiHistory = [];
      renderTableList();
      if (state.schema.tables[0]) await selectTable(state.schema.tables[0].name);
      toast("演示数据库已恢复初始状态", "ok");
    } catch (error) {
      toast(`重置失败：${error.message}`, "err");
    }
  };

  // 侧边栏表操作
  $("table-search").oninput = renderTableList;
  $("btn-refresh-schema").onclick = () => refreshSchema(true).then(() => toast("表结构已刷新", "ok"));
  $("table-list").onclick = (e) => {
    const btn = e.target.closest(".table-item");
    if (btn?.dataset.table) void selectTable(btn.dataset.table, true);
  };
  $("btn-view-ddl").onclick = () => {
    const meta = getActiveTableMeta();
    if (!meta) return;
    openModal({
      title: `建表语句 (DDL) · ${meta.name}`,
      bodyHtml: `<pre class="ddl-pre">${escapeHtml(meta.ddl || "（当前方言未提供 DDL）")}</pre>`,
      footHtml: `<button type="button" class="btn btn-primary" id="ddl-close">关闭</button>`,
      onMount: (_b, foot) => { foot.querySelector("#ddl-close").onclick = closeModal; }
    });
  };

  // Tab 切换
  $("tab-data").onclick = () => switchMainTab("data");
  $("tab-sql").onclick = () => switchMainTab("sql");

  // 数据表工具栏
  let searchTimer;
  $("row-search").oninput = (e) => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      state.rowSearch = e.target.value;
      state.tableData.page = 1;
      void loadTableRows();
    }, 220);
  };
  $("btn-reload-rows").onclick = () => void loadTableRows();
  $("btn-add-row").onclick = () => openRowEditorModal(null);
  $("btn-prev-page").onclick = () => {
    if (state.tableData.page > 1) {
      state.tableData.page -= 1;
      void loadTableRows();
    }
  };
  $("btn-next-page").onclick = () => {
    state.tableData.page += 1;
    void loadTableRows();
  };
  $("btn-delete-selected").onclick = async () => {
    const keys = [...state.selectedKeys];
    if (keys.length === 0 || !state.activeTable) return;
    if (!confirm(`确定删除选中的 ${keys.length} 条记录吗？此操作不可撤销。`)) return;
    try {
      const res = await api("/api/table/delete", {
        connectionId: state.connectionId,
        table: state.activeTable,
        primaryKey: state.tableData.primaryKey,
        keyValues: keys
      });
      toast(`已删除 ${res.changes} 条记录`, "ok");
      await refreshSchema(true);
      await loadTableRows();
    } catch (error) {
      toast(`删除失败：${error.message}`, "err");
    }
  };
  if ($("btn-send-context")) {
    $("btn-send-context").onclick = async () => {
      if (!state.activeTable) {
        toast("请先选择一张数据表", "err");
        return;
      }
      if (!state.pidesktop?.composer?.insert) {
        toast("当前不在 PiDesktop 面板宿主中，无法送进主对话", "err");
        return;
      }
      const pk = state.tableData.primaryKey;
      const isSelected = Boolean(pk && state.selectedKeys.size > 0);
      const selectedRows = isSelected
        ? state.tableData.rows.filter((row) => state.selectedKeys.has(String(row[pk])))
        : state.tableData.rows.slice(0, 5);
      const columns = (state.tableData.columns || []).map((col) => (typeof col === "string" ? col : col?.name)).filter(Boolean).join(", ");
      const text = [
        `表：${state.activeTable}`,
        columns ? `字段：${columns}` : "",
        `数据（${isSelected ? `已勾选 ${selectedRows.length} 行` : `前 ${selectedRows.length} 行样例`}）：`,
        JSON.stringify(selectedRows, null, 2).slice(0, 8000)
      ].filter(Boolean).join("\n");
      try {
        await state.pidesktop.composer.insert({
          badge: "DB",
          title: `${state.activeTable} · ${isSelected ? `${selectedRows.length} 行异常数据` : "表结构与样例"}`,
          summary: `数据库：${state.schema.database || state.dialect}`,
          source: "AI DB Studio",
          text
        });
        toast("已挂载数据库上下文胶囊到主对话输入框", "ok");
      } catch (error) {
        toast(error?.message || "送进对话失败（请确认已授权「向主会话派发」）", "err");
      }
    };
  }
  $("btn-export-csv").onclick = () => {
    const { columns, rows } = state.tableData;
    if (!rows.length) { toast("当前页没有可导出的数据", "err"); return; }
    const esc = (v) => {
      const s = v === null || v === undefined ? "" : String(v);
      return /[",\n\r]/u.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
    };
    const csv = [
      columns.map((c) => esc(c.name)).join(","),
      ...rows.map((r) => columns.map((c) => esc(r[c.name])).join(","))
    ].join("\r\n");
    const blob = new Blob(["\uFEFF" + csv], { type: "text/csv;charset=utf-8" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `${state.activeTable || "export"}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };

  // 数据表事件委托（排序 / 勾选 / 编辑 / 删除）
  $("data-grid-wrap").onclick = async (e) => {
    const sortTh = e.target.closest("th[data-sort]");
    if (sortTh) {
      const col = sortTh.dataset.sort;
      if (state.orderBy === col) state.orderDir = state.orderDir === "asc" ? "desc" : "asc";
      else { state.orderBy = col; state.orderDir = "asc"; }
      void loadTableRows();
      return;
    }
    if (e.target.id === "check-all-rows") {
      const checked = e.target.checked;
      state.selectedKeys.clear();
      if (checked && state.tableData.primaryKey) {
        for (const row of state.tableData.rows) {
          state.selectedKeys.add(String(row[state.tableData.primaryKey]));
        }
      }
      renderDataGrid();
      return;
    }
    if (e.target.classList.contains("row-check")) {
      const key = e.target.dataset.key;
      if (e.target.checked) state.selectedKeys.add(key);
      else state.selectedKeys.delete(key);
      e.target.closest("tr")?.classList.toggle("is-selected", e.target.checked);
      updateSelectedToolbar();
      return;
    }
    const editBtn = e.target.closest("[data-edit-row]");
    if (editBtn) {
      const row = state.tableData.rows[Number(editBtn.dataset.editRow)];
      if (row) openRowEditorModal(row);
      return;
    }
    const delBtn = e.target.closest("[data-del-row]");
    if (delBtn) {
      const row = state.tableData.rows[Number(delBtn.dataset.delRow)];
      const pk = state.tableData.primaryKey;
      if (!row || !pk) return;
      if (!confirm(`确定删除 ${pk} = ${row[pk]} 的记录吗？`)) return;
      try {
        await api("/api/table/delete", {
          connectionId: state.connectionId,
          table: state.activeTable,
          primaryKey: pk,
          keyValues: [row[pk]]
        });
        toast("记录已删除", "ok");
        await refreshSchema(true);
        await loadTableRows();
      } catch (error) {
        toast(`删除失败：${error.message}`, "err");
      }
    }
  };
  $("data-grid-wrap").ondblclick = (e) => {
    const tr = e.target.closest("tr[data-row-index]");
    if (!tr || !state.tableData.primaryKey) return;
    const row = state.tableData.rows[Number(tr.dataset.rowIndex)];
    if (row) openRowEditorModal(row);
  };

  // SQL 控制台事件
  $("sql-input").oninput = updateSqlRiskBadge;
  $("sql-input").onkeydown = (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
      e.preventDefault();
      void runConsoleSql();
    }
  };
  $("btn-run-sql").onclick = () => void runConsoleSql();
  $("btn-clear-sql").onclick = () => {
    $("sql-input").value = "";
    updateSqlRiskBadge();
    $("sql-result-summary").textContent = "执行结果将显示在这里";
    $("sql-result-content").innerHTML = `<div class="empty-state">按下 Ctrl + Enter 运行上方 SQL</div>`;
  };
  $("btn-format-sample").onclick = () => {
    $("sql-input").value = `SELECT c.city AS 城市, COUNT(DISTINCT c.id) AS 客户数, COUNT(o.id) AS 订单数, ROUND(SUM(o.total_amount), 2) AS 成交总额\nFROM customers c\nLEFT JOIN orders o ON c.id = o.customer_id\nGROUP BY c.city\nORDER BY 成交总额 DESC;`;
    updateSqlRiskBadge();
  };

  // AI 副驾事件
  $("ai-quick-prompts").onclick = (e) => {
    const chip = e.target.closest(".chip");
    if (chip?.dataset.prompt) void sendAiPrompt(chip.dataset.prompt);
  };
  $("ai-form").onsubmit = (e) => {
    e.preventDefault();
    const input = $("ai-input");
    const text = input.value.trim();
    if (!text) return;
    input.value = "";
    void sendAiPrompt(text);
  };
  $("ai-input").onkeydown = (e) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      $("ai-form").requestSubmit();
    }
  };
  $("btn-ai-stop").onclick = () => {
    state.aiAbort?.abort();
  };
  $("btn-clear-chat").onclick = () => {
    state.aiHistory = [];
    $("ai-messages").innerHTML = `<div class="ai-welcome"><p>对话已清空，可以继续向 <strong>AI 数据库副驾</strong> 提问或下达操作指令。</p></div>`;
    $("ai-status-text").textContent = "就绪";
  };

  // 模态框关闭
  $("modal-close").onclick = closeModal;
  $("modal-backdrop").onclick = (e) => {
    if (e.target === $("modal-backdrop")) closeModal();
  };
}

async function bootstrap() {
  bindEvents();
  loadSavedConnections();
  renderConnectionSelect();
  await initPanelSdk();
  try {
    const health = await api("/api/health");
    state.drivers = health.drivers || state.drivers;
    if (health.driverStatuses) syncDriverStatuses(health.driverStatuses);
    const active = state.savedConnections.find((item) => item.id === state.activeSavedId) || DEMO_PROFILE;
    await connectProfile(active);
  } catch (error) {
    setStatusPill("服务未就绪", "offline");
    toast(`无法连接本地数据库桥接服务：${error.message}`, "err");
  }
}

void bootstrap();
