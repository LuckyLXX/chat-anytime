/**
 * 内置零构建单页 Web 管理与上架门户（直接用浏览器访问服务端根路径即可浏览、上传 `.catapp`、下架作品）。
 */

function escapeHtml(text) {
  return String(text)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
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
  <style>
    :root {
      --bg: #0f172a; --surface: #1e293b; --surface-2: #0b1220; --border: #334155;
      --text: #f1f5f9; --muted: #94a3b8; --accent: #38bdf8; --ok: #22c55e; --warn: #f59e0b; --danger: #ef4444;
    }
    * { box-sizing: border-box; }
    body { margin: 0; font-family: system-ui, -apple-system, "Segoe UI", sans-serif; background: var(--bg); color: var(--text); }
    .wrap { max-width: 1120px; margin: 0 auto; padding: 28px 20px 60px; }
    header { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 16px; margin-bottom: 24px; }
    header h1 { margin: 0; font-size: 22px; }
    header p { margin: 4px 0 0; color: var(--muted); font-size: 13px; }
    .endpoint { display: inline-flex; align-items: center; gap: 8px; padding: 8px 12px; border: 1px solid var(--border); border-radius: 10px; background: var(--surface); font-size: 12px; color: var(--muted); }
    .endpoint code { color: var(--accent); font-family: ui-monospace, SFMono-Regular, monospace; }
    .panel { padding: 18px; border: 1px solid var(--border); border-radius: 14px; background: var(--surface); margin-bottom: 22px; }
    .upload-grid { display: grid; grid-template-columns: 1.3fr 1fr; gap: 14px; align-items: start; }
    @media (max-width: 760px) { .upload-grid { grid-template-columns: 1fr; } }
    .dropzone { border: 2px dashed var(--border); border-radius: 12px; padding: 24px; text-align: center; cursor: pointer; background: var(--surface-2); transition: border-color .15s; }
    .dropzone.drag { border-color: var(--accent); }
    .dropzone strong { display: block; margin-bottom: 6px; font-size: 14px; }
    .dropzone small { color: var(--muted); font-size: 12px; }
    .fields { display: grid; gap: 10px; }
    label { display: grid; gap: 4px; font-size: 12px; color: var(--muted); }
    input[type="text"], input[type="password"], input[type="search"], select {
      width: 100%; padding: 8px 10px; border: 1px solid var(--border); border-radius: 8px; background: var(--surface-2); color: var(--text); font-size: 13px;
    }
    .row { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; }
    .btn { padding: 8px 14px; border: 1px solid var(--border); border-radius: 8px; background: var(--surface-2); color: var(--text); font-size: 13px; cursor: pointer; }
    .btn.primary { background: var(--accent); border-color: var(--accent); color: #082f49; font-weight: 600; }
    .btn.danger { border-color: rgba(239,68,68,.5); color: #fca5a5; }
    .btn:disabled { opacity: .5; cursor: not-allowed; }
    .msg { padding: 10px 12px; border-radius: 8px; font-size: 12.5px; margin-top: 10px; display: none; }
    .msg.ok { display: block; background: rgba(34,197,94,.12); border: 1px solid rgba(34,197,94,.4); color: #86efac; }
    .msg.err { display: block; background: rgba(239,68,68,.12); border: 1px solid rgba(239,68,68,.4); color: #fca5a5; }
    .toolbar { display: flex; flex-wrap: wrap; gap: 10px; margin-bottom: 16px; }
    .toolbar input[type="search"] { flex: 1 1 240px; }
    .toolbar select { width: auto; }
    .grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(260px, 1fr)); gap: 14px; }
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
    .actions a, .actions button { flex: 1; text-align: center; text-decoration: none; font-size: 12px; padding: 6px 8px; }
    .empty { text-align: center; padding: 48px 16px; color: var(--muted); }
  </style>
</head>
<body>
  <div class="wrap">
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
