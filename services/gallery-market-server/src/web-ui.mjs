/**
 * 内置零构建 Web 管理与上架门户（作品市场 `/` 与主题商店 `/themes` 共用统一视觉规范与顶部导航切换）。
 */

function escapeHtml(text) {
  return String(text)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

const SHARED_STYLES = `
  :root {
    --bg: #0f172a; --surface: #1e293b; --surface-2: #0b1220; --border: #334155;
    --text: #f1f5f9; --muted: #94a3b8; --accent: #38bdf8; --ok: #22c55e; --warn: #f59e0b; --danger: #ef4444;
  }
  * { box-sizing: border-box; }
  body { margin: 0; font-family: system-ui, -apple-system, "Segoe UI", sans-serif; background: var(--bg); color: var(--text); }
  .wrap { max-width: 1120px; margin: 0 auto; padding: 24px 20px 60px; }
  .top-nav { display: flex; align-items: center; gap: 6px; margin-bottom: 18px; padding: 4px; border: 1px solid var(--border); border-radius: 10px; background: var(--surface); width: fit-content; }
  .top-nav a { padding: 6px 14px; border-radius: 7px; font-size: 13px; font-weight: 600; color: var(--muted); text-decoration: none; transition: background .15s, color .15s; }
  .top-nav a:hover { color: var(--text); }
  .top-nav a.active { background: var(--accent); color: #082f49; }
  header { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 16px; margin-bottom: 24px; }
  header h1 { margin: 0; font-size: 22px; }
  header p { margin: 4px 0 0; color: var(--muted); font-size: 13px; }
  .endpoint { display: inline-flex; align-items: center; gap: 8px; padding: 8px 12px; border: 1px solid var(--border); border-radius: 10px; background: var(--surface); font-size: 12px; color: var(--muted); }
  .endpoint code { color: var(--accent); font-family: ui-monospace, SFMono-Regular, monospace; }
  .panel { padding: 18px; border: 1px solid var(--border); border-radius: 14px; background: var(--surface); margin-bottom: 22px; }
  .upload-grid { display: grid; grid-template-columns: 1.25fr 1fr; gap: 14px; align-items: start; }
  @media (max-width: 760px) { .upload-grid { grid-template-columns: 1fr; } }
  .dropzone { border: 2px dashed var(--border); border-radius: 12px; padding: 24px; text-align: center; cursor: pointer; background: var(--surface-2); transition: border-color .15s; }
  .dropzone.drag { border-color: var(--accent); }
  .dropzone strong { display: block; margin-bottom: 6px; font-size: 14px; }
  .dropzone small { color: var(--muted); font-size: 12px; }
  .fields { display: grid; gap: 10px; }
  .fields-2col { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
  label { display: grid; gap: 4px; font-size: 12px; color: var(--muted); }
  input[type="text"], input[type="password"], input[type="search"], select {
    width: 100%; padding: 8px 10px; border: 1px solid var(--border); border-radius: 8px; background: var(--surface-2); color: var(--text); font-size: 13px;
  }
  .row { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; }
  .btn { padding: 8px 14px; border: 1px solid var(--border); border-radius: 8px; background: var(--surface-2); color: var(--text); font-size: 13px; cursor: pointer; text-decoration: none; display: inline-flex; align-items: center; justify-content: center; gap: 6px; }
  .btn.primary { background: var(--accent); border-color: var(--accent); color: #082f49; font-weight: 600; }
  .btn.danger { border-color: rgba(239,68,68,.5); color: #fca5a5; }
  .btn:disabled { opacity: .5; cursor: not-allowed; }
  .msg { padding: 10px 12px; border-radius: 8px; font-size: 12.5px; margin-top: 10px; display: none; }
  .msg.ok { display: block; background: rgba(34,197,94,.12); border: 1px solid rgba(34,197,94,.4); color: #86efac; }
  .msg.err { display: block; background: rgba(239,68,68,.12); border: 1px solid rgba(239,68,68,.4); color: #fca5a5; }
  .toolbar { display: flex; flex-wrap: wrap; gap: 10px; margin-bottom: 16px; }
  .toolbar input[type="search"] { flex: 1 1 240px; }
  .toolbar select { width: auto; }
  .grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(280px, 1fr)); gap: 14px; }
  .theme-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(330px, 1fr)); gap: 16px; }
  .card { display: flex; flex-direction: column; border: 1px solid var(--border); border-radius: 12px; background: var(--surface); overflow: hidden; }
  .thumb { height: 132px; background: var(--surface-2); display: flex; align-items: center; justify-content: center; position: relative; color: var(--muted); font-size: 12px; }
  .thumb img { width: 100%; height: 100%; object-fit: cover; }
  .badge { position: absolute; right: 8px; bottom: 8px; padding: 2px 8px; border-radius: 999px; background: rgba(15,23,42,.82); font-size: 11px; color: #e2e8f0; }
  .body { padding: 12px; display: grid; gap: 6px; flex: 1; }
  .title { display: flex; justify-content: space-between; align-items: baseline; gap: 8px; }
  .title strong { font-size: 14px; }
  .ver { font-size: 11px; color: var(--muted); }
  .desc { margin: 0; font-size: 12px; color: var(--muted); line-height: 1.45; }
  .meta { font-size: 11px; color: var(--muted); display: flex; flex-wrap: wrap; gap: 8px; }
  .pill { display: inline-block; padding: 2px 7px; border-radius: 999px; font-size: 11px; border: 1px solid var(--border); }
  .pill.safe { color: #86efac; border-color: rgba(34,197,94,.4); }
  .pill.warn { color: #fcd34d; border-color: rgba(245,158,11,.45); }
  .actions { display: flex; gap: 8px; margin-top: 6px; }
  .actions a, .actions button { flex: 1; text-align: center; font-size: 12px; padding: 6px 8px; }
  .empty { text-align: center; padding: 48px 16px; color: var(--muted); grid-column: 1 / -1; }
  .wp-pair { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 1px; background: var(--border); border-bottom: 1px solid var(--border); }
  .wp-pair.single { grid-template-columns: minmax(0, 1fr); }
  .wp-shot { position: relative; height: 120px; background-position: center; background-size: cover; }
  .wp-label { position: absolute; left: 8px; top: 8px; padding: 2px 7px; border-radius: 999px; font-size: 10px; font-weight: 700; color: #fff; background: rgba(15,23,42,.62); }
  .bubble-pair { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 1px; background: var(--border); border-bottom: 1px solid var(--border); }
  .bubble-pair.single { grid-template-columns: minmax(0, 1fr); }
  .bubble-strip { display: flex; flex-direction: column; justify-content: center; gap: 6px; padding: 9px 10px; min-height: 64px; }
  .b-user { align-self: flex-end; width: 62%; padding: 6px 8px; border: 1px solid transparent; border-radius: 9px 9px 3px 9px; }
  .b-user i { display: block; width: 78%; height: 4px; border-radius: 99px; }
  .b-ai-row { display: flex; align-items: flex-start; gap: 6px; width: 88%; }
  .b-avatar { width: 12px; height: 12px; margin-top: 2px; border-radius: 4px; flex: 0 0 auto; }
  .b-ai { display: grid; flex: 1; gap: 4px; padding: 6px 8px; border: 1px solid transparent; border-radius: 9px 9px 9px 3px; }
  .b-ai i { display: block; height: 3.5px; border-radius: 99px; }
  .b-ai i:first-child { width: 86%; }
  .b-ai i:last-child { width: 58%; }
  .modal-bg { position: fixed; inset: 0; background: rgba(2,6,23,.72); display: none; align-items: center; justify-content: center; padding: 20px; z-index: 50; }
  .modal-bg.open { display: flex; }
  .modal { width: min(760px, 96vw); max-height: 90vh; overflow: auto; background: var(--surface); border: 1px solid var(--border); border-radius: 14px; padding: 18px; display: grid; gap: 14px; }
  .modal-head { display: flex; align-items: center; justify-content: space-between; gap: 10px; }
  .modal-head h2 { margin: 0; font-size: 17px; }
  .preview-stage { border-radius: 12px; overflow: hidden; border: 1px solid var(--border); display: grid; grid-template-columns: 160px 1fr; min-height: 220px; position: relative; }
  .preview-stage-side { padding: 14px 12px; display: grid; align-content: start; gap: 8px; border-right: 1px solid rgba(148,163,184,.2); }
  .preview-stage-main { padding: 16px; display: flex; flex-direction: column; justify-content: space-between; gap: 12px; background-size: cover; background-position: center; }
  .readme-box { margin: 0; padding: 12px; border: 1px solid var(--border); border-radius: 8px; background: var(--surface-2); color: var(--text); font-size: 12px; line-height: 1.55; white-space: pre-wrap; max-height: 200px; overflow: auto; }
`;

function renderTopNav(active, basePath) {
  const worksHref = `${basePath || ""}/`;
  const themesHref = `${basePath || ""}/themes`;
  return `<nav class="top-nav" aria-label="市场频道切换">
      <a href="${escapeHtml(worksHref)}" class="${active === "works" ? "active" : ""}">作品市场</a>
      <a href="${escapeHtml(themesHref)}" class="${active === "themes" ? "active" : ""}">主题商店</a>
    </nav>`;
}

export function renderMarketWebHtml({ marketName, requiresToken, maxPackageMb, basePath }) {
  const safeName = escapeHtml(marketName);
  const apiPrefix = `${basePath || ""}/api/v1/works`;
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${safeName}</title>
  <style>${SHARED_STYLES}</style>
</head>
<body>
  <div class="wrap">
    ${renderTopNav("works", basePath)}
    <header>
      <div>
        <h1>${safeName}</h1>
        <p>在 ChatAnyTime「作品墙 → 作品市场」填入下方地址，即可一键浏览、安装与升级作品。</p>
      </div>
      <div class="endpoint">
        <span>市场地址：</span>
        <code id="marketUrl"></code>
        <button class="btn" id="copyBtn" type="button">复制</button>
      </div>
    </header>

    <section class="panel">
      <div class="upload-grid">
        <div class="dropzone" id="dropzone">
          <strong id="fileLabel">点击或拖入 .catapp 作品包上架</strong>
          <small>自动解析 pidesktop-work.json、封面图与 README · 单包上限 ${maxPackageMb} MB</small>
          <input id="fileInput" type="file" accept=".catapp,.zip" hidden />
        </div>
        <div class="fields">
          ${requiresToken ? `<label>上传口令（Token）<input id="tokenInput" type="password" placeholder="管理员配置的 UPLOAD_TOKEN" /></label>` : ""}
          <label>更新日志（可选）<input id="changelogInput" type="text" placeholder="本次版本新增或修复了什么" /></label>
          <label style="display:flex;align-items:center;gap:6px;flex-direction:row;color:var(--text);">
            <input id="overwriteInput" type="checkbox" />允许覆盖已存在的相同版本号
          </label>
          <div class="row">
            <button class="btn primary" id="uploadBtn" type="button" disabled>上架作品</button>
            <button class="btn" id="refreshBtn" type="button">刷新列表</button>
          </div>
        </div>
      </div>
      <div id="statusMsg" class="msg"></div>
    </section>

    <div class="toolbar">
      <input id="searchInput" type="search" placeholder="搜索作品标题、slug、作者或标签…" />
      <select id="kindSelect">
        <option value="all">全部类型</option>
        <option value="panel">面板</option>
        <option value="file">网页</option>
        <option value="server">服务</option>
      </select>
      <select id="sortSelect">
        <option value="updated_at">最近更新</option>
        <option value="downloads">下载最多</option>
        <option value="name">按名称</option>
      </select>
    </div>

    <div id="grid" class="grid"></div>
  </div>

  <script>
    const API = ${JSON.stringify(apiPrefix)};
    const marketAddress = location.origin + ${JSON.stringify(basePath || "")};
    document.getElementById("marketUrl").textContent = marketAddress;
    document.getElementById("copyBtn").onclick = () => navigator.clipboard?.writeText(marketAddress);

    let selectedFile = null;
    const dropzone = document.getElementById("dropzone");
    const fileInput = document.getElementById("fileInput");
    const fileLabel = document.getElementById("fileLabel");
    const uploadBtn = document.getElementById("uploadBtn");
    const statusMsg = document.getElementById("statusMsg");
    const tokenInput = document.getElementById("tokenInput");

    function showMsg(ok, text) {
      statusMsg.className = "msg " + (ok ? "ok" : "err");
      statusMsg.textContent = text;
    }
    function pickFile(f) {
      selectedFile = f || null;
      fileLabel.textContent = f ? f.name + " (" + (f.size / 1024).toFixed(1) + " KB)" : "点击或拖入 .catapp 作品包上架";
      uploadBtn.disabled = !selectedFile;
    }
    dropzone.onclick = () => fileInput.click();
    fileInput.onchange = () => pickFile(fileInput.files[0]);
    dropzone.ondragover = (e) => { e.preventDefault(); dropzone.classList.add("drag"); };
    dropzone.ondragleave = () => dropzone.classList.remove("drag");
    dropzone.ondrop = (e) => { e.preventDefault(); dropzone.classList.remove("drag"); pickFile(e.dataTransfer.files[0]); };

    uploadBtn.onclick = async () => {
      if (!selectedFile) return;
      uploadBtn.disabled = true;
      showMsg(true, "正在上传并校验 .catapp 作品包…");
      try {
        const fd = new FormData();
        fd.append("file", selectedFile);
        const changelog = document.getElementById("changelogInput").value.trim();
        if (changelog) fd.append("changelog", changelog);
        if (document.getElementById("overwriteInput").checked) fd.append("overwrite", "true");
        const headers = {};
        if (tokenInput && tokenInput.value.trim()) headers["Authorization"] = "Bearer " + tokenInput.value.trim();
        const res = await fetch(API, { method: "POST", body: fd, headers });
        const json = await res.json();
        if (!res.ok || !json.ok) throw new Error(json?.error?.message || ("HTTP " + res.status));
        showMsg(true, "上架成功：" + json.data.slug + " v" + json.data.version);
        pickFile(null);
        document.getElementById("changelogInput").value = "";
        await loadList();
      } catch (e) {
        showMsg(false, "上架失败：" + (e.message || String(e)));
      } finally {
        uploadBtn.disabled = !selectedFile;
      }
    };

    const kindLabels = { file: "网页", panel: "面板", server: "服务" };
    async function loadList() {
      const params = new URLSearchParams({
        keyword: document.getElementById("searchInput").value.trim(),
        kind: document.getElementById("kindSelect").value,
        sortBy: document.getElementById("sortSelect").value,
        pageSize: "60"
      });
      const res = await fetch(API + "?" + params.toString());
      const json = await res.json();
      const items = json?.data?.items || [];
      const grid = document.getElementById("grid");
      if (!items.length) {
        grid.innerHTML = '<div class="empty">还没有上架作品，把导出的 .catapp 拖到上方即可发布第一个作品。</div>';
        return;
      }
      grid.innerHTML = "";
      for (const w of items) {
        const card = document.createElement("div");
        card.className = "card";
        const thumb = document.createElement("div");
        thumb.className = "thumb";
        if (w.coverUrl) {
          const img = document.createElement("img");
          img.src = w.coverUrl;
          thumb.appendChild(img);
        } else {
          thumb.textContent = kindLabels[w.kind] || w.kind;
        }
        const badge = document.createElement("span");
        badge.className = "badge";
        badge.textContent = kindLabels[w.kind] || w.kind;
        thumb.appendChild(badge);
        card.appendChild(thumb);

        const body = document.createElement("div");
        body.className = "body";
        body.innerHTML =
          '<div class="title"><strong></strong><span class="ver"></span></div>' +
          '<p class="desc"></p>' +
          '<div class="meta"></div>' +
          '<div><span class="pill"></span></div>' +
          '<div class="actions"><a class="btn primary">下载 .catapp</a><button class="btn danger" type="button">下架</button></div>';
        body.querySelector("strong").textContent = w.title;
        body.querySelector(".ver").textContent = "v" + w.version;
        body.querySelector(".desc").textContent = w.description || w.slug;
        body.querySelector(".meta").textContent = [w.author ? "作者：" + w.author : "", (w.downloads || 0) + " 次下载", w.packageBytes ? (w.packageBytes / 1024).toFixed(1) + " KB" : ""].filter(Boolean).join(" · ");
        const pill = body.querySelector(".pill");
        if (w.hasCommand) { pill.className = "pill warn"; pill.textContent = "含本地命令"; }
        else { pill.className = "pill safe"; pill.textContent = "纯前端"; }
        const dl = body.querySelector("a");
        dl.href = API + "/" + encodeURIComponent(w.slug) + "/download?version=" + encodeURIComponent(w.version);
        body.querySelector("button").onclick = async () => {
          if (!confirm("确定要下架「" + w.title + "」的所有版本吗？")) return;
          const headers = {};
          if (tokenInput && tokenInput.value.trim()) headers["Authorization"] = "Bearer " + tokenInput.value.trim();
          const r = await fetch(API + "/" + encodeURIComponent(w.slug), { method: "DELETE", headers });
          const j = await r.json();
          if (!r.ok || !j.ok) { showMsg(false, "下架失败：" + (j?.error?.message || r.status)); return; }
          showMsg(true, "已下架：" + w.title);
          loadList();
        };
        card.appendChild(body);
        grid.appendChild(card);
      }
    }

    document.getElementById("refreshBtn").onclick = loadList;
    document.getElementById("searchInput").oninput = loadList;
    document.getElementById("kindSelect").onchange = loadList;
    document.getElementById("sortSelect").onchange = loadList;
    loadList();
  </script>
</body>
</html>`;
}

export function renderThemeStoreWebHtml({ themeStoreName, requiresToken, maxPackageMb, basePath }) {
  const safeName = escapeHtml(themeStoreName);
  const apiPrefix = `${basePath || ""}/api/v1/themes`;
  const themeBasePath = `${basePath || ""}/themes`;
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${safeName}</title>
  <style>${SHARED_STYLES}</style>
</head>
<body>
  <div class="wrap">
    ${renderTopNav("themes", basePath)}
    <header>
      <div>
        <h1>${safeName}</h1>
        <p>在 ChatAnyTime「外观 → 主题商店 → 在线商店」或「作品墙 → 主题商店」填入下方地址，即可预览、安装与发布主题。</p>
      </div>
      <div class="endpoint">
        <span>商店地址：</span>
        <code id="storeUrl"></code>
        <button class="btn" id="copyBtn" type="button">复制</button>
      </div>
    </header>

    <section class="panel">
      <div class="upload-grid">
        <div class="dropzone" id="dropzone">
          <strong id="fileLabel">点击或拖入 .cattheme / 主题目录 .zip 上传</strong>
          <small>支持桌面端导出的 .cattheme 或包含 theme.css + 壁纸资产的 .zip · 单包上限 ${maxPackageMb} MB</small>
          <input id="fileInput" type="file" accept=".cattheme,.zip" hidden />
        </div>
        <div class="fields">
          ${requiresToken ? `<label>上传口令（Token）<input id="tokenInput" type="password" placeholder="管理员配置的 UPLOAD_TOKEN" /></label>` : ""}
          <div class="fields-2col">
            <label>主题名称（原始 zip 可选覆盖）<input id="nameInput" type="text" placeholder="留空自动读取 Theme Name" /></label>
            <label>版本号（可选）<input id="versionInput" type="text" placeholder="1.0.0" /></label>
          </div>
          <div class="fields-2col">
            <label>作者（可选）<input id="authorInput" type="text" placeholder="作者署名" /></label>
            <label>更新日志（可选）<input id="changelogInput" type="text" placeholder="本次版本调整内容" /></label>
          </div>
          <label style="display:flex;align-items:center;gap:6px;flex-direction:row;color:var(--text);">
            <input id="overwriteInput" type="checkbox" />允许覆盖已存在的相同版本号
          </label>
          <div class="row">
            <button class="btn primary" id="uploadBtn" type="button" disabled>上架主题</button>
            <button class="btn" id="refreshBtn" type="button">刷新列表</button>
          </div>
        </div>
      </div>
      <div id="statusMsg" class="msg"></div>
    </section>

    <div class="toolbar">
      <input id="searchInput" type="search" placeholder="搜索主题名称、slug、作者或标签…" />
      <select id="modeSelect">
        <option value="all">全部模式</option>
        <option value="dual">明暗双模式</option>
        <option value="light">含浅色</option>
        <option value="dark">含深色</option>
      </select>
      <select id="sortSelect">
        <option value="updated_at">最近更新</option>
        <option value="downloads">下载最多</option>
        <option value="name">按名称</option>
      </select>
    </div>

    <div id="grid" class="theme-grid"></div>
  </div>

  <div id="previewModal" class="modal-bg">
    <div class="modal" role="dialog" aria-modal="true">
      <div class="modal-head">
        <div>
          <h2 id="mTitle"></h2>
          <div class="meta" id="mMeta" style="margin-top:4px;"></div>
        </div>
        <div class="row">
          <button class="btn" id="mModeBtn" type="button">切换深/浅预览</button>
          <button class="btn" id="mCloseBtn" type="button">关闭</button>
        </div>
      </div>
      <div id="mStage" class="preview-stage"></div>
      <pre id="mReadme" class="readme-box" style="display:none;"></pre>
      <div class="row" style="justify-content:flex-end;">
        <a class="btn primary" id="mDownload">下载 .cattheme</a>
      </div>
    </div>
  </div>

  <script>
    const API = ${JSON.stringify(apiPrefix)};
    const BASE = ${JSON.stringify(basePath || "")};
    const storeAddress = location.origin + ${JSON.stringify(themeBasePath)};
    document.getElementById("storeUrl").textContent = storeAddress;
    document.getElementById("copyBtn").onclick = () => navigator.clipboard?.writeText(storeAddress);

    let selectedFile = null;
    const dropzone = document.getElementById("dropzone");
    const fileInput = document.getElementById("fileInput");
    const fileLabel = document.getElementById("fileLabel");
    const uploadBtn = document.getElementById("uploadBtn");
    const statusMsg = document.getElementById("statusMsg");
    const tokenInput = document.getElementById("tokenInput");

    function showMsg(ok, text) {
      statusMsg.className = "msg " + (ok ? "ok" : "err");
      statusMsg.textContent = text;
    }
    function pickFile(f) {
      selectedFile = f || null;
      fileLabel.textContent = f ? f.name + " (" + (f.size / 1024).toFixed(1) + " KB)" : "点击或拖入 .cattheme / 主题目录 .zip 上传";
      uploadBtn.disabled = !selectedFile;
    }
    dropzone.onclick = () => fileInput.click();
    fileInput.onchange = () => pickFile(fileInput.files[0]);
    dropzone.ondragover = (e) => { e.preventDefault(); dropzone.classList.add("drag"); };
    dropzone.ondragleave = () => dropzone.classList.remove("drag");
    dropzone.ondrop = (e) => { e.preventDefault(); dropzone.classList.remove("drag"); pickFile(e.dataTransfer.files[0]); };

    uploadBtn.onclick = async () => {
      if (!selectedFile) return;
      uploadBtn.disabled = true;
      showMsg(true, "正在上传并校验主题包…");
      try {
        const fd = new FormData();
        fd.append("file", selectedFile);
        for (const [id, key] of [["nameInput","name"],["versionInput","version"],["authorInput","author"],["changelogInput","changelog"]]) {
          const v = document.getElementById(id).value.trim();
          if (v) fd.append(key, v);
        }
        if (document.getElementById("overwriteInput").checked) fd.append("overwrite", "true");
        const headers = {};
        if (tokenInput && tokenInput.value.trim()) headers["Authorization"] = "Bearer " + tokenInput.value.trim();
        const res = await fetch(API, { method: "POST", body: fd, headers });
        const json = await res.json();
        if (!res.ok || !json.ok) throw new Error(json?.error?.message || ("HTTP " + res.status));
        showMsg(true, "上架成功：" + json.data.slug + " v" + json.data.version);
        pickFile(null);
        document.getElementById("changelogInput").value = "";
        await loadList();
      } catch (e) {
        showMsg(false, "上架失败：" + (e.message || String(e)));
      } finally {
        uploadBtn.disabled = !selectedFile;
      }
    };

    function resolveAssetUrl(rel) {
      if (!rel) return "";
      if (rel.startsWith("./api/")) return BASE + rel.slice(1);
      return rel;
    }

    let previewItem = null;
    let previewMode = "dark";
    const modalBg = document.getElementById("previewModal");
    document.getElementById("mCloseBtn").onclick = () => modalBg.classList.remove("open");
    modalBg.onclick = (e) => { if (e.target === modalBg) modalBg.classList.remove("open"); };
    document.getElementById("mModeBtn").onclick = () => {
      previewMode = previewMode === "dark" ? "light" : "dark";
      renderPreviewStage();
    };

    function renderPreviewStage() {
      if (!previewItem) return;
      const t = previewItem.theme;
      const p = (t.palette && t.palette[previewMode]) || {
        surface: previewMode === "dark" ? "#111114" : "#ffffff",
        sidebar: previewMode === "dark" ? "#09090b" : "#f4f4f5",
        border: previewMode === "dark" ? "#23232a" : "#e4e4e7",
        text: previewMode === "dark" ? "#f4f4f6" : "#18181b",
        textMuted: previewMode === "dark" ? "#8e8e9a" : "#63636e",
        accent: "#3b82f6",
        userBubble: previewMode === "dark" ? "#1e1f26" : "#f1f3f5",
        userBubbleBorder: previewMode === "dark" ? "#2e303a" : "#e2e6ea",
        textOnUserBubble: previewMode === "dark" ? "#ffffff" : "#18181b",
        aiBubble: previewMode === "dark" ? "#111114" : "#ffffff",
        aiBubbleBorder: previewMode === "dark" ? "#23232a" : "#e4e4e7"
      };
      const wp = previewMode === "dark" ? resolveAssetUrl(t.darkWallpaperUrl) : resolveAssetUrl(t.lightWallpaperUrl);
      const stage = document.getElementById("mStage");
      stage.innerHTML = "";
      const side = document.createElement("div");
      side.className = "preview-stage-side";
      side.style.background = p.sidebar;
      side.style.color = p.text;
      side.style.borderColor = p.border;
      // 色板来自上传主题的 CSS，必须走 DOM 属性赋值而非 innerHTML 拼接（防存储型 XSS）
      const sideTitle = document.createElement("div");
      sideTitle.style.cssText = "font-weight:700;font-size:12px;";
      sideTitle.textContent = "ChatAnyTime";
      const sideItem = document.createElement("div");
      sideItem.style.cssText = "padding:6px 8px;border-radius:7px;font-size:11px;color:#fff;";
      sideItem.style.background = p.accent;
      sideItem.textContent = "当前对话";
      const sideNote = document.createElement("div");
      sideNote.style.cssText = "font-size:11px;";
      sideNote.style.color = p.textMuted;
      sideNote.textContent = "主题预览（" + (previewMode === "dark" ? "深色" : "浅色") + "）";
      side.append(sideTitle, sideItem, sideNote);
      const main = document.createElement("div");
      main.className = "preview-stage-main";
      main.style.backgroundColor = p.surface;
      main.style.color = p.text;
      if (wp) main.style.backgroundImage = 'linear-gradient(rgba(0,0,0,.18), rgba(0,0,0,.18)), url("' + wp + '")';
      const msgs = document.createElement("div");
      msgs.style.cssText = "display:grid;gap:10px;";
      const u = document.createElement("div");
      u.style.cssText = "justify-self:end;max-width:72%;padding:9px 12px;border-radius:12px 12px 4px 12px;font-size:12px;border:1px solid;";
      u.style.borderColor = p.userBubbleBorder;
      u.style.background = p.userBubble;
      u.style.color = p.textOnUserBubble;
      u.textContent = "帮我看看这套主题的浅色与深色壁纸效果";
      const a = document.createElement("div");
      a.style.cssText = "justify-self:start;max-width:78%;padding:9px 12px;border-radius:12px 12px 12px 4px;font-size:12px;border:1px solid;";
      a.style.borderColor = p.aiBubbleBorder;
      a.style.background = p.aiBubble;
      a.style.color = p.text;
      a.textContent = "已应用主题配色、壁纸与气泡样式，在桌面端可一键安装并实时预览整窗效果。";
      msgs.append(u, a);
      main.appendChild(msgs);
      stage.append(side, main);
    }

    async function openPreview(slug, version) {
      const r = await fetch(API + "/" + encodeURIComponent(slug) + "?version=" + encodeURIComponent(version));
      const j = await r.json();
      if (!r.ok || !j.ok) { showMsg(false, "加载预览失败：" + (j?.error?.message || r.status)); return; }
      previewItem = j.data;
      const t = previewItem.theme;
      previewMode = (t.modes && t.modes.length === 1) ? t.modes[0] : "dark";
      document.getElementById("mTitle").textContent = t.name + " v" + t.version;
      document.getElementById("mMeta").textContent = [t.slug, t.author ? "作者：" + t.author : "", (t.downloads || 0) + " 次下载", (t.assetCount || 0) + " 个资产"].filter(Boolean).join(" · ");
      const readmeEl = document.getElementById("mReadme");
      if (previewItem.readme) { readmeEl.style.display = "block"; readmeEl.textContent = previewItem.readme; }
      else { readmeEl.style.display = "none"; }
      document.getElementById("mDownload").href = API + "/" + encodeURIComponent(t.slug) + "/download?version=" + encodeURIComponent(t.version);
      renderPreviewStage();
      modalBg.classList.add("open");
    }

    async function loadList() {
      const params = new URLSearchParams({
        keyword: document.getElementById("searchInput").value.trim(),
        mode: document.getElementById("modeSelect").value,
        sortBy: document.getElementById("sortSelect").value,
        pageSize: "60"
      });
      const res = await fetch(API + "?" + params.toString());
      const json = await res.json();
      const items = json?.data?.items || [];
      const grid = document.getElementById("grid");
      if (!items.length) {
        grid.innerHTML = '<div class="empty">还没有上架主题，把 .cattheme 或主题目录 .zip 拖到上方即可发布第一个主题。</div>';
        return;
      }
      grid.innerHTML = "";
      for (const t of items) {
        const modes = Array.isArray(t.modes) && t.modes.length ? t.modes : ["light", "dark"];
        const card = document.createElement("div");
        card.className = "card";

        const wpPair = document.createElement("div");
        wpPair.className = "wp-pair" + (modes.length === 1 ? " single" : "");
        const bPair = document.createElement("div");
        bPair.className = "bubble-pair" + (modes.length === 1 ? " single" : "");

        for (const m of modes) {
          const p = (t.palette && t.palette[m]) || {};
          const shot = document.createElement("div");
          shot.className = "wp-shot";
          const wpUrl = m === "light" ? resolveAssetUrl(t.lightWallpaperUrl) : resolveAssetUrl(t.darkWallpaperUrl);
          shot.style.backgroundColor = p.surface || (m === "dark" ? "#111114" : "#ffffff");
          shot.style.backgroundImage = wpUrl
            ? 'url("' + wpUrl + '")'
            : "linear-gradient(135deg, " + (p.sidebar || "#1e293b") + " 0%, " + (p.surface || "#0f172a") + " 58%, " + (p.accentSoft || "#17253d") + " 100%)";
          const lbl = document.createElement("span");
          lbl.className = "wp-label";
          lbl.textContent = m === "light" ? "浅色" : "深色";
          shot.appendChild(lbl);
          wpPair.appendChild(shot);

          const strip = document.createElement("div");
          strip.className = "bubble-strip";
          strip.style.backgroundColor = p.surface || (m === "dark" ? "#111114" : "#ffffff");
          const stripUser = document.createElement("div");
          stripUser.className = "b-user";
          stripUser.style.background = p.userBubble || "#1e1f26";
          stripUser.style.borderColor = p.userBubbleBorder || "transparent";
          const stripUserLine = document.createElement("i");
          stripUserLine.style.background = p.textOnUserBubble || "#fff";
          stripUserLine.style.opacity = ".78";
          stripUser.appendChild(stripUserLine);
          const stripAiRow = document.createElement("div");
          stripAiRow.className = "b-ai-row";
          const stripAvatar = document.createElement("span");
          stripAvatar.className = "b-avatar";
          stripAvatar.style.background = p.accent || "#38bdf8";
          const stripAi = document.createElement("div");
          stripAi.className = "b-ai";
          stripAi.style.background = p.aiBubble || "#111114";
          stripAi.style.borderColor = p.aiBubbleBorder || "transparent";
          const stripAiLine1 = document.createElement("i");
          stripAiLine1.style.background = p.text || "#fff";
          stripAiLine1.style.opacity = ".8";
          const stripAiLine2 = document.createElement("i");
          stripAiLine2.style.background = p.textMuted || "#94a3b8";
          stripAiLine2.style.opacity = ".65";
          stripAi.append(stripAiLine1, stripAiLine2);
          stripAiRow.append(stripAvatar, stripAi);
          strip.append(stripUser, stripAiRow);
          bPair.appendChild(strip);
        }
        card.append(wpPair, bPair);

        const body = document.createElement("div");
        body.className = "body";
        body.innerHTML =
          '<div class="title"><strong></strong><span class="ver"></span></div>' +
          '<p class="desc"></p>' +
          '<div class="meta"></div>' +
          '<div class="actions"><button class="btn" type="button" data-act="preview">预览</button><a class="btn primary">下载</a><button class="btn danger" type="button" data-act="del">下架</button></div>';
        body.querySelector("strong").textContent = t.name;
        body.querySelector(".ver").textContent = "v" + t.version;
        body.querySelector(".desc").textContent = t.description || t.slug;
        body.querySelector(".meta").textContent = [t.author ? "作者：" + t.author : "", (t.downloads || 0) + " 次下载", t.packageBytes ? (t.packageBytes / 1024).toFixed(1) + " KB" : "", t.hasWallpaper ? "含壁纸" : "纯色"].filter(Boolean).join(" · ");
        body.querySelector('[data-act="preview"]').onclick = () => openPreview(t.slug, t.version);
        const dl = body.querySelector("a");
        dl.href = API + "/" + encodeURIComponent(t.slug) + "/download?version=" + encodeURIComponent(t.version);
        body.querySelector('[data-act="del"]').onclick = async () => {
          if (!confirm("确定要下架主题「" + t.name + "」的所有版本吗？")) return;
          const headers = {};
          if (tokenInput && tokenInput.value.trim()) headers["Authorization"] = "Bearer " + tokenInput.value.trim();
          const r = await fetch(API + "/" + encodeURIComponent(t.slug), { method: "DELETE", headers });
          const j = await r.json();
          if (!r.ok || !j.ok) { showMsg(false, "下架失败：" + (j?.error?.message || r.status)); return; }
          showMsg(true, "已下架：" + t.name);
          loadList();
        };
        card.appendChild(body);
        grid.appendChild(card);
      }
    }

    document.getElementById("refreshBtn").onclick = loadList;
    document.getElementById("searchInput").oninput = loadList;
    document.getElementById("modeSelect").onchange = loadList;
    document.getElementById("sortSelect").onchange = loadList;
    loadList();
  </script>
</body>
</html>`;
}
