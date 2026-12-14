#!/usr/bin/env node
/**
 * AI DB Studio Bridge —— 面板作品「AI 数据库工作台」的本地数据库引擎服务（Node 22+）。
 *
 * 设计要点：
 * - **开箱零依赖**：内置 Node 22+ 原生 `node:sqlite`，首次运行自动生成演示业务库 `demo-shop.sqlite`；
 * - **多库可扩展**：动态探测本机/作品目录的 `mysql2/promise`（MySQL）与 `pg`（PostgreSQL），装了驱动即可直连；
 * - **只监听 127.0.0.1**：仅本机可见，默认端口 8792（支持 `--port` / `PORT` 覆盖）；
 * - **安全 CRUD**：表数据增删改查全部走参数化查询 + 标识符校验，任意 SQL 走 `classifySql` 风险分类；
 * - **同源降级 + CORS**：自带 `Access-Control-Allow-Origin: *`，同时托管前端静态文件方便开发调试。
 */

import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, unlinkSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { DatabaseSync } from "node:sqlite";
import { basename, dirname, extname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { classifySql, quoteIdentifier } from "./sql-guard.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const DEFAULT_PORT = 8792;
const DEMO_DB_PATH = join(HERE, "demo-shop.sqlite");
const MAX_BODY_BYTES = 2 * 1024 * 1024;
const MAX_QUERY_ROWS = 500;

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".json": "application/json; charset=utf-8"
};

/** 把 SQLite / MySQL / PG 返回的值归一化成可安全 JSON 序列化的值（处理 BigInt / Buffer / Date）。 */
function normalizeValue(val) {
  if (val === null || val === undefined) return null;
  if (typeof val === "bigint") {
    return val >= Number.MIN_SAFE_INTEGER && val <= Number.MAX_SAFE_INTEGER ? Number(val) : val.toString();
  }
  if (val instanceof Uint8Array || Buffer.isBuffer(val)) {
    return `<BLOB ${val.byteLength}B>`;
  }
  if (val instanceof Date) {
    return val.toISOString();
  }
  return val;
}

function normalizeRows(rows) {
  return rows.map((row) => {
    const out = {};
    for (const [k, v] of Object.entries(row)) {
      out[k] = normalizeValue(v);
    }
    return out;
  });
}

/** 初始化演示 SQLite 数据库（仅在缺失或重置时写入）。 */
export function ensureDemoDatabase(dbPath = DEMO_DB_PATH, forceReset = false) {
  if (forceReset && existsSync(dbPath)) {
    unlinkSync(dbPath);
  }
  const existed = existsSync(dbPath);
  mkdirSync(dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  try {
    db.exec("PRAGMA foreign_keys = ON;");
    if (existed && !forceReset) {
      const hasTables = db.prepare("SELECT count(*) AS cnt FROM sqlite_master WHERE type = 'table' AND name = 'customers'").get();
      if (hasTables && Number(hasTables.cnt) > 0) return dbPath;
    }
    db.exec(`
      CREATE TABLE IF NOT EXISTS customers (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        email TEXT NOT NULL UNIQUE,
        tier TEXT NOT NULL DEFAULT 'Standard',
        city TEXT NOT NULL,
        total_spent REAL NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE TABLE IF NOT EXISTS products (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        sku TEXT NOT NULL UNIQUE,
        name TEXT NOT NULL,
        category TEXT NOT NULL,
        price REAL NOT NULL,
        stock INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'active'
      );

      CREATE TABLE IF NOT EXISTS orders (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        order_no TEXT NOT NULL UNIQUE,
        customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
        total_amount REAL NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending',
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        note TEXT
      );

      CREATE TABLE IF NOT EXISTS order_items (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
        product_id INTEGER NOT NULL REFERENCES products(id),
        quantity INTEGER NOT NULL,
        unit_price REAL NOT NULL
      );
    `);

    const insertCustomer = db.prepare(
      "INSERT INTO customers (name, email, tier, city, total_spent, created_at) VALUES (?, ?, ?, ?, ?, ?)"
    );
    const customers = [
      ["林知夏", "zhixia.lin@example.com", "VIP", "杭州", 18960, "2026-01-12 09:20:00"],
      ["陈屿白", "yubai.chen@example.com", "Enterprise", "上海", 42500, "2026-02-05 14:15:00"],
      ["苏明远", "mingyuan.su@example.com", "Standard", "北京", 3290, "2026-03-18 11:02:00"],
      ["周清浅", "qingqian.zhou@example.com", "VIP", "深圳", 21480, "2026-04-09 16:40:00"],
      ["陆景行", "jingxing.lu@example.com", "Standard", "成都", 1580, "2026-05-22 10:08:00"],
      ["沈星辞", "xingci.shen@example.com", "Enterprise", "杭州", 36800, "2026-06-15 17:30:00"],
      ["许南乔", "nanqiao.xu@example.com", "Standard", "广州", 4890, "2026-07-03 13:45:00"],
      ["顾沉舟", "chenzhou.gu@example.com", "VIP", "北京", 15400, "2026-08-19 08:55:00"]
    ];
    for (const row of customers) insertCustomer.run(...row);

    const insertProduct = db.prepare(
      "INSERT INTO products (sku, name, category, price, stock, status) VALUES (?, ?, ?, ?, ?, ?)"
    );
    const products = [
      ["DB-PRO-01", "AI Studio 企业版年卡", "软件订阅", 4999, 120, "active"],
      ["HW-KBD-02", "静电容机械键盘 Pro", "外设硬件", 1299, 45, "active"],
      ["HW-MON-03", "4K 护眼开发者显示器", "外设硬件", 3499, 18, "active"],
      ["CLD-GPU-04", "云端算力额度包 500H", "云服务", 2800, 300, "active"],
      ["BK-SQL-05", "数据库内核实战指南", "技术图书", 128, 240, "active"],
      ["HW-HUB-06", "雷电 4 扩展坞", "外设硬件", 699, 85, "active"],
      ["DB-TEAM-07", "团队协作席位扩展包", "软件订阅", 1999, 200, "active"],
      ["HW-CHR-08", "人体工学护腰椅（停产清仓）", "办公家具", 2199, 6, "clearance"]
    ];
    for (const row of products) insertProduct.run(...row);

    const insertOrder = db.prepare(
      "INSERT INTO orders (order_no, customer_id, total_amount, status, created_at, note) VALUES (?, ?, ?, ?, ?, ?)"
    );
    const orders = [
      ["ORD-2026-1001", 1, 8498, "paid", "2026-09-02 10:15:00", "需要开具增值税专用发票"],
      ["ORD-2026-1002", 2, 19996, "shipped", "2026-09-05 15:30:00", "企业批量采购"],
      ["ORD-2026-1003", 3, 1427, "pending", "2026-09-10 09:42:00", "待财务确认付款"],
      ["ORD-2026-1004", 4, 6299, "paid", "2026-09-14 18:05:00", "顺丰加急"],
      ["ORD-2026-1005", 5, 699, "cancelled", "2026-09-18 11:20:00", "用户改买其他型号"],
      ["ORD-2026-1006", 6, 13998, "shipped", "2026-10-01 14:10:00", "研发中心采购"],
      ["ORD-2026-1007", 7, 2800, "pending", "2026-10-12 16:50:00", "算力包扩容申请"],
      ["ORD-2026-1008", 8, 5698, "paid", "2026-11-01 09:05:00", "VIP 优先配送"],
      ["ORD-2026-1009", 1, 3499, "pending", "2026-11-28 20:10:00", "等待双十二优惠核对"],
      ["ORD-2026-1010", 2, 9998, "paid", "2026-12-03 11:30:00", "续费 2 套企业版"]
    ];
    for (const row of orders) insertOrder.run(...row);

    const insertItem = db.prepare(
      "INSERT INTO order_items (order_id, product_id, quantity, unit_price) VALUES (?, ?, ?, ?)"
    );
    const items = [
      [1, 1, 1, 4999],
      [1, 3, 1, 3499],
      [2, 1, 4, 4999],
      [3, 2, 1, 1299],
      [3, 5, 1, 128],
      [4, 3, 1, 3499],
      [4, 4, 1, 2800],
      [5, 6, 1, 699],
      [6, 1, 2, 4999],
      [6, 7, 2, 1999],
      [7, 4, 1, 2800],
      [8, 1, 1, 4999],
      [8, 6, 1, 699],
      [9, 3, 1, 3499],
      [10, 1, 2, 4999]
    ];
    for (const row of items) insertItem.run(...row);
  } finally {
    db.close();
  }
  return dbPath;
}

/** 允许一键安装的数据库驱动白名单（杜绝任意包名注入）。 */
export const DRIVER_CATALOG = {
  mysql: { pkg: "mysql2", requireId: "mysql2/promise", label: "MySQL 驱动 (mysql2)" },
  postgres: { pkg: "pg", requireId: "pg", label: "PostgreSQL 驱动 (pg)" }
};

const NPM_MIRROR_REGISTRY = "https://registry.npmmirror.com";
const DRIVER_INSTALL_LOG_LIMIT = 12_000;
const DRIVER_INSTALL_TIMEOUT_MS = 240_000;

/** 驱动安装任务状态表（按 mysql / postgres 隔离）。 */
const driverJobs = new Map();

function canResolveDriver(driverKey) {
  const spec = DRIVER_CATALOG[driverKey];
  if (!spec) return false;
  try {
    const req = createRequire(join(HERE, "package.json"));
    req.resolve(spec.requireId);
    return true;
  } catch {
    return false;
  }
}

/** 热加载已安装的驱动模块（优先 createRequire 规避 ESM 负缓存，装完即用无需重启服务）。 */
async function loadDriverModule(driverKey) {
  const spec = DRIVER_CATALOG[driverKey];
  if (!spec) throw new Error(`不支持的驱动类型：${driverKey}`);
  try {
    const req = createRequire(join(HERE, "package.json"));
    return req(spec.requireId);
  } catch {
    return await import(spec.requireId);
  }
}

function killInstallTree(pid) {
  if (!pid || pid <= 0) return;
  if (process.platform === "win32") {
    try {
      const killer = spawn("taskkill", ["/F", "/T", "/PID", String(pid)], { stdio: "ignore", windowsHide: true });
      killer.on("error", () => undefined);
      killer.unref?.();
    } catch { /* ignore */ }
    return;
  }
  try { process.kill(-pid, "SIGTERM"); } catch {
    try { process.kill(pid, "SIGTERM"); } catch { /* ignore */ }
  }
}

function getDriverStatuses() {
  const out = {
    sqlite: { installed: true, installing: false, status: "installed", label: "SQLite (Node 内置)" }
  };
  for (const [key, spec] of Object.entries(DRIVER_CATALOG)) {
    const installed = canResolveDriver(key);
    const job = driverJobs.get(key);
    const installing = job?.status === "installing";
    out[key] = {
      installed,
      installing,
      pkg: spec.pkg,
      label: spec.label,
      status: installing ? "installing" : installed ? "installed" : job?.status || "missing",
      logTail: job?.log || "",
      error: !installing && !installed ? job?.error : undefined,
      elapsedMs: job ? (job.endedAt ?? Date.now()) - job.startedAt : 0
    };
  }
  return out;
}

/** 检测可选驱动可用性（mysql2 / pg）。 */
async function probeOptionalDrivers() {
  return {
    sqlite: true,
    mysql: canResolveDriver("mysql"),
    postgres: canResolveDriver("postgres")
  };
}

/** 在作品目录下自动执行白名单驱动安装（支持国内镜像源与中途取消）。 */
function startDriverInstall(driverKey, { useMirror = false } = {}) {
  const spec = DRIVER_CATALOG[driverKey];
  if (!spec) throw new Error(`不支持安装该驱动：${String(driverKey)}`);
  if (canResolveDriver(driverKey)) {
    return { alreadyInstalled: true, driver: getDriverStatuses()[driverKey] };
  }
  const existing = driverJobs.get(driverKey);
  if (existing && existing.status === "installing") {
    return { alreadyInstalling: true, driver: getDriverStatuses()[driverKey] };
  }

  // 确保作品目录拥有独立的 package.json，避免 npm 向上查找到宿主仓库目录。
  const localPkgPath = join(HERE, "package.json");
  if (!existsSync(localPkgPath)) {
    writeFileSync(
      localPkgPath,
      `${JSON.stringify({ name: "ai-db-studio", private: true, type: "module" }, null, 2)}\n`,
      "utf8"
    );
  }

  const npmArgs = ["install", "--no-audit", "--no-fund", spec.pkg];
  if (useMirror === true) {
    npmArgs.push(`--registry=${NPM_MIRROR_REGISTRY}`);
  }

  const job = {
    driverKey,
    status: "installing",
    startedAt: Date.now(),
    endedAt: undefined,
    log: `$ npm ${npmArgs.join(" ")}\n`,
    error: undefined,
    cancelled: false,
    child: undefined,
    timer: undefined
  };
  driverJobs.set(driverKey, job);

  const appendLog = (chunk) => {
    const text = Buffer.isBuffer(chunk) ? chunk.toString("utf8") : String(chunk ?? "");
    if (!text) return;
    job.log += text;
    if (job.log.length > DRIVER_INSTALL_LOG_LIMIT) {
      job.log = job.log.slice(job.log.length - DRIVER_INSTALL_LOG_LIMIT);
    }
  };

  let child;
  try {
    const isWin = process.platform === "win32";
    child = spawn(isWin ? "npm.cmd" : "npm", npmArgs, {
      cwd: HERE,
      windowsHide: true,
      shell: isWin,
      detached: !isWin,
      stdio: ["ignore", "pipe", "pipe"]
    });
  } catch (error) {
    job.status = "failed";
    job.endedAt = Date.now();
    job.error = `无法启动 npm：${error instanceof Error ? error.message : String(error)}`;
    appendLog(`[启动失败] ${job.error}\n`);
    return { started: false, driver: getDriverStatuses()[driverKey] };
  }

  job.child = child;
  job.timer = setTimeout(() => {
    if (job.status !== "installing") return;
    job.status = "failed";
    job.endedAt = Date.now();
    job.error = `安装超时（超过 ${Math.round(DRIVER_INSTALL_TIMEOUT_MS / 1000)} 秒），可尝试勾选「使用国内镜像源」重试`;
    appendLog(`\n[超时] ${job.error}\n`);
    killInstallTree(child.pid);
    try { child.kill(); } catch { /* ignore */ }
  }, DRIVER_INSTALL_TIMEOUT_MS);
  job.timer.unref?.();

  child.stdout?.on("data", appendLog);
  child.stderr?.on("data", appendLog);
  child.on("error", (error) => {
    if (job.status !== "installing") return;
    clearTimeout(job.timer);
    job.status = "failed";
    job.endedAt = Date.now();
    job.error = /ENOENT/u.test(String(error.code))
      ? "未在本机 PATH 中找到 npm，请先安装 Node.js"
      : `npm 启动失败：${error.message}`;
    appendLog(`[错误] ${job.error}\n`);
  });
  child.on("close", (code) => {
    if (job.status !== "installing") return;
    clearTimeout(job.timer);
    job.endedAt = Date.now();
    if (job.cancelled) {
      job.status = "failed";
      job.error = "已取消驱动安装";
      return;
    }
    if (code === 0 && canResolveDriver(driverKey)) {
      job.status = "installed";
      job.error = undefined;
      appendLog(`\n✓ ${spec.label} 安装成功，可立即连接！\n`);
      return;
    }
    job.status = "failed";
    job.error = code === 0
      ? `npm 已结束但未能解析 ${spec.pkg}，请重试`
      : `驱动安装失败（退出码 ${code ?? "未知"}），可尝试勾选「使用国内镜像源」重试`;
    appendLog(`\n[失败] ${job.error}\n`);
  });

  return { started: true, driver: getDriverStatuses()[driverKey] };
}

function cancelDriverInstall(driverKey) {
  const job = driverJobs.get(driverKey);
  if (!job || job.status !== "installing") return false;
  job.cancelled = true;
  clearTimeout(job.timer);
  job.status = "failed";
  job.endedAt = Date.now();
  job.error = "用户已取消驱动安装";
  job.log += "\n[已取消] 用户中止了驱动安装\n";
  if (job.child?.pid) killInstallTree(job.child.pid);
  try { job.child?.kill(); } catch { /* ignore */ }
  return true;
}

// —— 数据库适配器抽象（SQLite / MySQL / PostgreSQL 统一接口）——

function createSqliteAdapter(config) {
  const isDemo = config.isDemo === true || config.filePath === "demo" || !config.filePath;
  const resolvedPath = isDemo ? ensureDemoDatabase(DEMO_DB_PATH) : resolve(config.filePath);
  if (!isDemo && !isAbsolute(resolvedPath)) {
    throw new Error("SQLite 文件路径必须是有效的绝对路径");
  }
  mkdirSync(dirname(resolvedPath), { recursive: true });
  const db = new DatabaseSync(resolvedPath);
  db.exec("PRAGMA foreign_keys = ON;");

  const listTablesSync = () => {
    const raw = db.prepare(
      "SELECT name, type, sql FROM sqlite_master WHERE type IN ('table', 'view') AND name NOT LIKE 'sqlite_%' ORDER BY type ASC, name ASC"
    ).all();
    return raw.map((item) => {
      const name = String(item.name);
      const q = quoteIdentifier(name, "sqlite");
      let rowCount = 0;
      try {
        const cnt = db.prepare(`SELECT count(*) AS cnt FROM ${q}`).get();
        rowCount = Number(cnt?.cnt ?? 0);
      } catch {
        rowCount = 0;
      }
      const cols = db.prepare(`PRAGMA table_info(${q})`).all().map((c) => ({
        name: String(c.name),
        type: String(c.type || "TEXT"),
        notNull: Number(c.notnull) === 1,
        primaryKey: Number(c.pk) > 0,
        defaultValue: c.dflt_value ?? null
      }));
      const fks = db.prepare(`PRAGMA foreign_key_list(${q})`).all().map((fk) => ({
        from: String(fk.from),
        table: String(fk.table),
        to: String(fk.to)
      }));
      const pkCol = cols.find((c) => c.primaryKey)?.name ?? null;
      return {
        name,
        type: String(item.type),
        rowCount,
        primaryKey: pkCol,
        columns: cols,
        foreignKeys: fks,
        ddl: String(item.sql ?? "")
      };
    });
  };

  return {
    dialect: "sqlite",
    label: config.name || (isDemo ? "内置演示库 (电商 SaaS)" : basename(resolvedPath)),
    detail: resolvedPath,
    isDemo,
    async getSchema() {
      return { dialect: "sqlite", database: basename(resolvedPath), tables: listTablesSync() };
    },
    async getTableRows({ table, page = 1, pageSize = 50, search = "", orderBy = "", orderDir = "asc" }) {
      const tables = listTablesSync();
      const meta = tables.find((t) => t.name === table);
      if (!meta) throw new Error(`找不到表「${table}」`);
      const qTable = quoteIdentifier(meta.name, "sqlite");
      const limit = Math.min(200, Math.max(1, Number(pageSize) || 50));
      const safePage = Math.max(1, Number(page) || 1);
      const offset = (safePage - 1) * limit;

      let whereSql = "";
      const params = [];
      const keyword = String(search ?? "").trim();
      if (keyword && meta.columns.length > 0) {
        const clauses = meta.columns.map((c) => `CAST(${quoteIdentifier(c.name, "sqlite")} AS TEXT) LIKE ?`);
        whereSql = ` WHERE ${clauses.join(" OR ")}`;
        for (let i = 0; i < meta.columns.length; i += 1) params.push(`%${keyword}%`);
      }

      let orderSql = "";
      if (orderBy && meta.columns.some((c) => c.name === orderBy)) {
        const dir = String(orderDir).toLowerCase() === "desc" ? "DESC" : "ASC";
        orderSql = ` ORDER BY ${quoteIdentifier(orderBy, "sqlite")} ${dir}`;
      }

      const countRow = db.prepare(`SELECT count(*) AS cnt FROM ${qTable}${whereSql}`).get(...params);
      const total = Number(countRow?.cnt ?? 0);
      const rows = db.prepare(`SELECT * FROM ${qTable}${whereSql}${orderSql} LIMIT ? OFFSET ?`).all(...params, limit, offset);
      return {
        table: meta.name,
        primaryKey: meta.primaryKey,
        columns: meta.columns,
        rows: normalizeRows(rows),
        total,
        page: safePage,
        pageSize: limit
      };
    },
    async insertRow({ table, values }) {
      const meta = listTablesSync().find((t) => t.name === table);
      if (!meta) throw new Error(`找不到表「${table}」`);
      const entries = Object.entries(values ?? {}).filter(([k, v]) => meta.columns.some((c) => c.name === k) && v !== undefined);
      if (entries.length === 0) throw new Error("请至少填写一个字段值");
      const cols = entries.map(([k]) => quoteIdentifier(k, "sqlite")).join(", ");
      const placeholders = entries.map(() => "?").join(", ");
      const params = entries.map(([, v]) => (v === "" ? null : v));
      const res = db.prepare(`INSERT INTO ${quoteIdentifier(meta.name, "sqlite")} (${cols}) VALUES (${placeholders})`).run(...params);
      return { changes: Number(res.changes ?? 1), lastInsertRowid: normalizeValue(res.lastInsertRowid) };
    },
    async updateRow({ table, primaryKey, keyValue, values }) {
      const meta = listTablesSync().find((t) => t.name === table);
      if (!meta) throw new Error(`找不到表「${table}」`);
      const pk = primaryKey || meta.primaryKey;
      if (!pk || !meta.columns.some((c) => c.name === pk)) throw new Error("该表缺少有效主键，无法定位更新行");
      const entries = Object.entries(values ?? {}).filter(([k, v]) => k !== pk && meta.columns.some((c) => c.name === k) && v !== undefined);
      if (entries.length === 0) throw new Error("没有可更新的字段");
      const setSql = entries.map(([k]) => `${quoteIdentifier(k, "sqlite")} = ?`).join(", ");
      const params = entries.map(([, v]) => v);
      const res = db
        .prepare(`UPDATE ${quoteIdentifier(meta.name, "sqlite")} SET ${setSql} WHERE ${quoteIdentifier(pk, "sqlite")} = ?`)
        .run(...params, keyValue);
      return { changes: Number(res.changes ?? 0) };
    },
    async deleteRows({ table, primaryKey, keyValues }) {
      const meta = listTablesSync().find((t) => t.name === table);
      if (!meta) throw new Error(`找不到表「${table}」`);
      const pk = primaryKey || meta.primaryKey;
      if (!pk || !meta.columns.some((c) => c.name === pk)) throw new Error("该表缺少有效主键，无法按主键删除");
      const keys = Array.isArray(keyValues) ? keyValues : [];
      if (keys.length === 0) throw new Error("未选择要删除的记录");
      const placeholders = keys.map(() => "?").join(", ");
      const res = db
        .prepare(`DELETE FROM ${quoteIdentifier(meta.name, "sqlite")} WHERE ${quoteIdentifier(pk, "sqlite")} IN (${placeholders})`)
        .run(...keys);
      return { changes: Number(res.changes ?? 0) };
    },
    async executeQuery({ sql, readOnly = false }) {
      const classification = classifySql(sql);
      if (classification.kind === "empty") throw new Error("SQL 语句不能为空");
      if (readOnly && !classification.isReadOnly) {
        throw new Error(classification.warning || "只读接口拒绝执行写入或结构变更 SQL");
      }
      const started = Date.now();
      if (classification.isReadOnly) {
        const stmt = db.prepare(sql);
        const all = stmt.all();
        const truncated = all.length > MAX_QUERY_ROWS;
        const sliced = normalizeRows(truncated ? all.slice(0, MAX_QUERY_ROWS) : all);
        const columns = sliced.length > 0 ? Object.keys(sliced[0]) : [];
        return {
          classification,
          columns,
          rows: sliced,
          rowCount: sliced.length,
          totalFetched: all.length,
          truncated,
          durationMs: Date.now() - started
        };
      }
      if (classification.statementCount === 1) {
        const res = db.prepare(sql).run();
        return {
          classification,
          columns: [],
          rows: [],
          rowCount: 0,
          changes: Number(res.changes ?? 0),
          lastInsertRowid: normalizeValue(res.lastInsertRowid),
          durationMs: Date.now() - started
        };
      }
      db.exec(sql);
      return {
        classification,
        columns: [],
        rows: [],
        rowCount: 0,
        changes: 0,
        durationMs: Date.now() - started
      };
    },
    async close() {
      try { db.close(); } catch { /* ignore */ }
    }
  };
}

async function createMysqlAdapter(config) {
  let mysql;
  try {
    mysql = await loadDriverModule("mysql");
  } catch {
    throw new Error("尚未安装 MySQL 驱动（mysql2），请在「连接数据库」弹窗中点击「一键安装 MySQL 驱动」按钮自动安装。");
  }
  const pool = mysql.createPool({
    host: config.host || "127.0.0.1",
    port: Number(config.port) || 3306,
    user: config.user || "root",
    password: config.password ?? "",
    database: config.database || undefined,
    ...(config.ssl === true
      ? { ssl: { rejectUnauthorized: false } }
      : { allowPublicKeyRetrieval: config.allowPublicKeyRetrieval !== false }),
    connectionLimit: 4,
    multipleStatements: false
  });
  try {
    await pool.query("SELECT 1");
  } catch (error) {
    await pool.end().catch(() => undefined);
    throw error;
  }
  const dbName = config.database || "";

  const listTables = async () => {
    const [tables] = await pool.query(
      "SELECT TABLE_NAME, TABLE_TYPE, TABLE_ROWS FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() ORDER BY TABLE_NAME"
    );
    const out = [];
    for (const item of tables) {
      const name = String(item.TABLE_NAME);
      const [colsRaw] = await pool.query(
        "SELECT COLUMN_NAME, COLUMN_TYPE, IS_NULLABLE, COLUMN_KEY, COLUMN_DEFAULT FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? ORDER BY ORDINAL_POSITION",
        [name]
      );
      const columns = colsRaw.map((c) => ({
        name: String(c.COLUMN_NAME),
        type: String(c.COLUMN_TYPE),
        notNull: String(c.IS_NULLABLE) === "NO",
        primaryKey: String(c.COLUMN_KEY) === "PRI",
        defaultValue: c.COLUMN_DEFAULT ?? null
      }));
      let ddl = "";
      try {
        const [ddlRows] = await pool.query(`SHOW CREATE TABLE ${quoteIdentifier(name, "mysql")}`);
        ddl = String(ddlRows[0]?.["Create Table"] ?? ddlRows[0]?.["Create View"] ?? "");
      } catch { /* ignore */ }
      out.push({
        name,
        type: String(item.TABLE_TYPE).includes("VIEW") ? "view" : "table",
        rowCount: Number(item.TABLE_ROWS ?? 0),
        primaryKey: columns.find((c) => c.primaryKey)?.name ?? null,
        columns,
        foreignKeys: [],
        ddl
      });
    }
    return out;
  };

  return {
    dialect: "mysql",
    label: config.name || `MySQL · ${config.host}:${config.port || 3306}/${dbName}`,
    detail: `${config.user || "root"}@${config.host}:${config.port || 3306}/${dbName}`,
    isDemo: false,
    async getSchema() {
      return { dialect: "mysql", database: dbName, tables: await listTables() };
    },
    async getTableRows({ table, page = 1, pageSize = 50, search = "", orderBy = "", orderDir = "asc" }) {
      const tables = await listTables();
      const meta = tables.find((t) => t.name === table);
      if (!meta) throw new Error(`找不到表「${table}」`);
      const qTable = quoteIdentifier(meta.name, "mysql");
      const limit = Math.min(200, Math.max(1, Number(pageSize) || 50));
      const safePage = Math.max(1, Number(page) || 1);
      const offset = (safePage - 1) * limit;
      let whereSql = "";
      const params = [];
      const keyword = String(search ?? "").trim();
      if (keyword && meta.columns.length > 0) {
        whereSql = ` WHERE ${meta.columns.map((c) => `CAST(${quoteIdentifier(c.name, "mysql")} AS CHAR) LIKE ?`).join(" OR ")}`;
        for (let i = 0; i < meta.columns.length; i += 1) params.push(`%${keyword}%`);
      }
      let orderSql = "";
      if (orderBy && meta.columns.some((c) => c.name === orderBy)) {
        orderSql = ` ORDER BY ${quoteIdentifier(orderBy, "mysql")} ${String(orderDir).toLowerCase() === "desc" ? "DESC" : "ASC"}`;
      }
      const [cntRows] = await pool.query(`SELECT COUNT(*) AS cnt FROM ${qTable}${whereSql}`, params);
      const [rows] = await pool.query(`SELECT * FROM ${qTable}${whereSql}${orderSql} LIMIT ? OFFSET ?`, [...params, limit, offset]);
      return {
        table: meta.name,
        primaryKey: meta.primaryKey,
        columns: meta.columns,
        rows: normalizeRows(rows),
        total: Number(cntRows[0]?.cnt ?? 0),
        page: safePage,
        pageSize: limit
      };
    },
    async insertRow({ table, values }) {
      const meta = (await listTables()).find((t) => t.name === table);
      if (!meta) throw new Error(`找不到表「${table}」`);
      const entries = Object.entries(values ?? {}).filter(([k, v]) => meta.columns.some((c) => c.name === k) && v !== undefined);
      if (entries.length === 0) throw new Error("请至少填写一个字段值");
      const cols = entries.map(([k]) => quoteIdentifier(k, "mysql")).join(", ");
      const [res] = await pool.query(
        `INSERT INTO ${quoteIdentifier(meta.name, "mysql")} (${cols}) VALUES (${entries.map(() => "?").join(", ")})`,
        entries.map(([, v]) => (v === "" ? null : v))
      );
      return { changes: Number(res.affectedRows ?? 1), lastInsertRowid: normalizeValue(res.insertId) };
    },
    async updateRow({ table, primaryKey, keyValue, values }) {
      const meta = (await listTables()).find((t) => t.name === table);
      if (!meta) throw new Error(`找不到表「${table}」`);
      const pk = primaryKey || meta.primaryKey;
      if (!pk) throw new Error("该表缺少主键");
      const entries = Object.entries(values ?? {}).filter(([k, v]) => k !== pk && meta.columns.some((c) => c.name === k) && v !== undefined);
      if (entries.length === 0) throw new Error("没有可更新的字段");
      const setSql = entries.map(([k]) => `${quoteIdentifier(k, "mysql")} = ?`).join(", ");
      const [res] = await pool.query(
        `UPDATE ${quoteIdentifier(meta.name, "mysql")} SET ${setSql} WHERE ${quoteIdentifier(pk, "mysql")} = ?`,
        [...entries.map(([, v]) => v), keyValue]
      );
      return { changes: Number(res.affectedRows ?? 0) };
    },
    async deleteRows({ table, primaryKey, keyValues }) {
      const meta = (await listTables()).find((t) => t.name === table);
      if (!meta) throw new Error(`找不到表「${table}」`);
      const pk = primaryKey || meta.primaryKey;
      if (!pk) throw new Error("该表缺少主键");
      const keys = Array.isArray(keyValues) ? keyValues : [];
      if (keys.length === 0) throw new Error("未选择要删除的记录");
      const [res] = await pool.query(
        `DELETE FROM ${quoteIdentifier(meta.name, "mysql")} WHERE ${quoteIdentifier(pk, "mysql")} IN (${keys.map(() => "?").join(", ")})`,
        keys
      );
      return { changes: Number(res.affectedRows ?? 0) };
    },
    async executeQuery({ sql, readOnly = false }) {
      const classification = classifySql(sql);
      if (classification.kind === "empty") throw new Error("SQL 语句不能为空");
      if (readOnly && !classification.isReadOnly) throw new Error(classification.warning || "只读接口拒绝执行写入 SQL");
      const started = Date.now();
      const [result] = await pool.query(sql);
      if (Array.isArray(result)) {
        const truncated = result.length > MAX_QUERY_ROWS;
        const sliced = normalizeRows(truncated ? result.slice(0, MAX_QUERY_ROWS) : result);
        return {
          classification,
          columns: sliced.length > 0 ? Object.keys(sliced[0]) : [],
          rows: sliced,
          rowCount: sliced.length,
          totalFetched: result.length,
          truncated,
          durationMs: Date.now() - started
        };
      }
      return {
        classification,
        columns: [],
        rows: [],
        rowCount: 0,
        changes: Number(result.affectedRows ?? 0),
        lastInsertRowid: normalizeValue(result.insertId),
        durationMs: Date.now() - started
      };
    },
    async close() {
      await pool.end();
    }
  };
}

async function createPostgresAdapter(config) {
  let pg;
  try {
    pg = await loadDriverModule("postgres");
  } catch {
    throw new Error("尚未安装 PostgreSQL 驱动（pg），请在「连接数据库」弹窗中点击「一键安装 PostgreSQL 驱动」按钮自动安装。");
  }
  const Pool = pg.Pool ?? pg.default?.Pool;
  const pool = new Pool({
    host: config.host || "127.0.0.1",
    port: Number(config.port) || 5432,
    user: config.user || "postgres",
    password: config.password ?? "",
    database: config.database || "postgres",
    ...(config.ssl === true ? { ssl: { rejectUnauthorized: false } } : {}),
    max: 4
  });
  try {
    await pool.query("SELECT 1");
  } catch (error) {
    await pool.end().catch(() => undefined);
    throw error;
  }

  const listTables = async () => {
    const res = await pool.query(
      "SELECT table_name, table_type FROM information_schema.tables WHERE table_schema = 'public' ORDER BY table_name"
    );
    const out = [];
    for (const item of res.rows) {
      const name = String(item.table_name);
      const colRes = await pool.query(
        "SELECT column_name, data_type, is_nullable, column_default FROM information_schema.columns WHERE table_schema = 'public' AND table_name = $1 ORDER BY ordinal_position",
        [name]
      );
      const pkRes = await pool.query(
        "SELECT kcu.column_name FROM information_schema.table_constraints tc JOIN information_schema.key_column_usage kcu ON tc.constraint_name = kcu.constraint_name WHERE tc.table_schema = 'public' AND tc.table_name = $1 AND tc.constraint_type = 'PRIMARY KEY'",
        [name]
      );
      const pks = new Set(pkRes.rows.map((r) => String(r.column_name)));
      const columns = colRes.rows.map((c) => ({
        name: String(c.column_name),
        type: String(c.data_type),
        notNull: String(c.is_nullable) === "NO",
        primaryKey: pks.has(String(c.column_name)),
        defaultValue: c.column_default ?? null
      }));
      let rowCount = 0;
      try {
        const cnt = await pool.query(`SELECT COUNT(*)::int AS cnt FROM ${quoteIdentifier(name, "postgres")}`);
        rowCount = Number(cnt.rows[0]?.cnt ?? 0);
      } catch { /* ignore */ }
      out.push({
        name,
        type: String(item.table_type).includes("VIEW") ? "view" : "table",
        rowCount,
        primaryKey: columns.find((c) => c.primaryKey)?.name ?? null,
        columns,
        foreignKeys: [],
        ddl: ""
      });
    }
    return out;
  };

  return {
    dialect: "postgres",
    label: config.name || `PostgreSQL · ${config.host}:${config.port || 5432}/${config.database || "postgres"}`,
    detail: `${config.user || "postgres"}@${config.host}:${config.port || 5432}/${config.database || "postgres"}`,
    isDemo: false,
    async getSchema() {
      return { dialect: "postgres", database: config.database || "postgres", tables: await listTables() };
    },
    async getTableRows({ table, page = 1, pageSize = 50, search = "", orderBy = "", orderDir = "asc" }) {
      const tables = await listTables();
      const meta = tables.find((t) => t.name === table);
      if (!meta) throw new Error(`找不到表「${table}」`);
      const qTable = quoteIdentifier(meta.name, "postgres");
      const limit = Math.min(200, Math.max(1, Number(pageSize) || 50));
      const safePage = Math.max(1, Number(page) || 1);
      const offset = (safePage - 1) * limit;
      let whereSql = "";
      const params = [];
      const keyword = String(search ?? "").trim();
      if (keyword && meta.columns.length > 0) {
        whereSql = ` WHERE ${meta.columns.map((c) => `CAST(${quoteIdentifier(c.name, "postgres")} AS TEXT) ILIKE $1`).join(" OR ")}`;
        params.push(`%${keyword}%`);
      }
      let orderSql = "";
      if (orderBy && meta.columns.some((c) => c.name === orderBy)) {
        orderSql = ` ORDER BY ${quoteIdentifier(orderBy, "postgres")} ${String(orderDir).toLowerCase() === "desc" ? "DESC" : "ASC"}`;
      }
      const cnt = await pool.query(`SELECT COUNT(*)::int AS cnt FROM ${qTable}${whereSql}`, params);
      const rows = await pool.query(
        `SELECT * FROM ${qTable}${whereSql}${orderSql} LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
        [...params, limit, offset]
      );
      return {
        table: meta.name,
        primaryKey: meta.primaryKey,
        columns: meta.columns,
        rows: normalizeRows(rows.rows),
        total: Number(cnt.rows[0]?.cnt ?? 0),
        page: safePage,
        pageSize: limit
      };
    },
    async insertRow({ table, values }) {
      const meta = (await listTables()).find((t) => t.name === table);
      if (!meta) throw new Error(`找不到表「${table}」`);
      const entries = Object.entries(values ?? {}).filter(([k, v]) => meta.columns.some((c) => c.name === k) && v !== undefined);
      if (entries.length === 0) throw new Error("请至少填写一个字段值");
      const cols = entries.map(([k]) => quoteIdentifier(k, "postgres")).join(", ");
      const placeholders = entries.map((_, i) => `$${i + 1}`).join(", ");
      const res = await pool.query(
        `INSERT INTO ${quoteIdentifier(meta.name, "postgres")} (${cols}) VALUES (${placeholders})`,
        entries.map(([, v]) => (v === "" ? null : v))
      );
      return { changes: Number(res.rowCount ?? 1) };
    },
    async updateRow({ table, primaryKey, keyValue, values }) {
      const meta = (await listTables()).find((t) => t.name === table);
      if (!meta) throw new Error(`找不到表「${table}」`);
      const pk = primaryKey || meta.primaryKey;
      if (!pk) throw new Error("该表缺少主键");
      const entries = Object.entries(values ?? {}).filter(([k, v]) => k !== pk && meta.columns.some((c) => c.name === k) && v !== undefined);
      if (entries.length === 0) throw new Error("没有可更新的字段");
      const setSql = entries.map(([k], i) => `${quoteIdentifier(k, "postgres")} = $${i + 1}`).join(", ");
      const res = await pool.query(
        `UPDATE ${quoteIdentifier(meta.name, "postgres")} SET ${setSql} WHERE ${quoteIdentifier(pk, "postgres")} = $${entries.length + 1}`,
        [...entries.map(([, v]) => v), keyValue]
      );
      return { changes: Number(res.rowCount ?? 0) };
    },
    async deleteRows({ table, primaryKey, keyValues }) {
      const meta = (await listTables()).find((t) => t.name === table);
      if (!meta) throw new Error(`找不到表「${table}」`);
      const pk = primaryKey || meta.primaryKey;
      if (!pk) throw new Error("该表缺少主键");
      const keys = Array.isArray(keyValues) ? keyValues : [];
      if (keys.length === 0) throw new Error("未选择要删除的记录");
      const placeholders = keys.map((_, i) => `$${i + 1}`).join(", ");
      const res = await pool.query(
        `DELETE FROM ${quoteIdentifier(meta.name, "postgres")} WHERE ${quoteIdentifier(pk, "postgres")} IN (${placeholders})`,
        keys
      );
      return { changes: Number(res.rowCount ?? 0) };
    },
    async executeQuery({ sql, readOnly = false }) {
      const classification = classifySql(sql);
      if (classification.kind === "empty") throw new Error("SQL 语句不能为空");
      if (readOnly && !classification.isReadOnly) throw new Error(classification.warning || "只读接口拒绝执行写入 SQL");
      const started = Date.now();
      const res = await pool.query(sql);
      if (Array.isArray(res.rows) && res.fields && res.fields.length > 0) {
        const truncated = res.rows.length > MAX_QUERY_ROWS;
        const sliced = normalizeRows(truncated ? res.rows.slice(0, MAX_QUERY_ROWS) : res.rows);
        return {
          classification,
          columns: res.fields.map((f) => f.name),
          rows: sliced,
          rowCount: sliced.length,
          totalFetched: res.rows.length,
          truncated,
          durationMs: Date.now() - started
        };
      }
      return {
        classification,
        columns: [],
        rows: [],
        rowCount: 0,
        changes: Number(res.rowCount ?? 0),
        durationMs: Date.now() - started
      };
    },
    async close() {
      await pool.end();
    }
  };
}

// —— 活跃连接表与 HTTP 服务器 ——

const connections = new Map();

function getAdapter(connectionId) {
  const entry = connections.get(connectionId);
  if (!entry) throw new Error("数据库连接已失效或未建立，请重新选择连接");
  return entry;
}

function sendJson(res, payload, status = 200) {
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type"
  });
  res.end(JSON.stringify(payload));
}

function readJsonBody(req) {
  return new Promise((resolveBody, rejectBody) => {
    const chunks = [];
    let total = 0;
    req.on("data", (chunk) => {
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        rejectBody(new Error("请求体超过 2 MB 上限"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (chunks.length === 0) {
        resolveBody({});
        return;
      }
      try {
        resolveBody(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      } catch {
        rejectBody(new Error("请求体不是合法 JSON"));
      }
    });
    req.on("error", rejectBody);
  });
}

async function serveStatic(res, pathname) {
  const rel = pathname === "/" ? "index.html" : pathname.replace(/^\/+/u, "");
  if (rel.includes("..") || rel.includes("\\") || rel.endsWith(".sqlite")) {
    res.writeHead(403);
    res.end("Forbidden");
    return;
  }
  const fullPath = resolve(HERE, rel);
  if (!fullPath.startsWith(HERE)) {
    res.writeHead(403);
    res.end("Forbidden");
    return;
  }
  try {
    const data = await readFile(fullPath);
    const mime = MIME_TYPES[extname(fullPath).toLowerCase()] ?? "application/octet-stream";
    res.writeHead(200, {
      "Content-Type": mime,
      "Cache-Control": "no-store",
      "Access-Control-Allow-Origin": "*"
    });
    res.end(data);
  } catch {
    res.writeHead(404);
    res.end("Not Found");
  }
}

export function createDbBridgeServer() {
  ensureDemoDatabase(DEMO_DB_PATH);

  const server = createServer(async (req, res) => {
    const url = new URL(req.url || "/", "http://127.0.0.1");
    if (req.method === "OPTIONS") {
      res.writeHead(204, {
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
        "Access-Control-Allow-Headers": "Content-Type"
      });
      res.end();
      return;
    }

    if (!url.pathname.startsWith("/api/")) {
      await serveStatic(res, url.pathname);
      return;
    }

    try {
      if (url.pathname === "/api/health" && req.method === "GET") {
        const drivers = await probeOptionalDrivers();
        sendJson(res, {
          ok: true,
          service: "ai-db-studio-bridge",
          demoPath: DEMO_DB_PATH,
          drivers,
          driverStatuses: getDriverStatuses(),
          activeConnections: connections.size
        });
        return;
      }

      if (url.pathname === "/api/drivers" && req.method === "GET") {
        sendJson(res, { ok: true, drivers: getDriverStatuses() });
        return;
      }

      if (req.method !== "POST") {
        sendJson(res, { ok: false, error: "仅支持 POST 请求" }, 405);
        return;
      }

      const body = await readJsonBody(req);

      if (url.pathname === "/api/drivers/install") {
        const driverKey = String(body.driver || "").toLowerCase();
        const result = startDriverInstall(driverKey, { useMirror: body.useMirror === true });
        sendJson(res, { ok: true, ...result, drivers: getDriverStatuses() });
        return;
      }

      if (url.pathname === "/api/drivers/cancel") {
        const driverKey = String(body.driver || "").toLowerCase();
        const cancelled = cancelDriverInstall(driverKey);
        sendJson(res, { ok: true, cancelled, drivers: getDriverStatuses() });
        return;
      }

      if (url.pathname === "/api/connect") {
        const dialect = String(body.dialect || "sqlite").toLowerCase();
        let adapter;
        if (dialect === "sqlite") adapter = createSqliteAdapter(body);
        else if (dialect === "mysql") adapter = await createMysqlAdapter(body);
        else if (dialect === "postgres" || dialect === "postgresql") adapter = await createPostgresAdapter(body);
        else throw new Error(`不支持的数据库类型：${dialect}`);

        const connectionId = `conn-${randomUUID().slice(0, 10)}`;
        connections.set(connectionId, adapter);
        const schema = await adapter.getSchema();
        sendJson(res, {
          ok: true,
          connectionId,
          dialect: adapter.dialect,
          label: adapter.label,
          detail: adapter.detail,
          isDemo: adapter.isDemo,
          schema
        });
        return;
      }

      if (url.pathname === "/api/disconnect") {
        const entry = connections.get(body.connectionId);
        if (entry) {
          connections.delete(body.connectionId);
          await entry.close();
        }
        sendJson(res, { ok: true });
        return;
      }

      if (url.pathname === "/api/demo/reset") {
        // 先关掉所有指向演示库的连接句柄（Windows 下未关闭句柄无法删文件）
        for (const [id, entry] of [...connections.entries()]) {
          if (entry.isDemo) {
            connections.delete(id);
            await entry.close();
          }
        }
        ensureDemoDatabase(DEMO_DB_PATH, true);
        const fresh = createSqliteAdapter({ isDemo: true });
        const connectionId = `conn-${randomUUID().slice(0, 10)}`;
        connections.set(connectionId, fresh);
        const schema = await fresh.getSchema();
        sendJson(res, {
          ok: true,
          connectionId,
          dialect: fresh.dialect,
          label: fresh.label,
          detail: fresh.detail,
          isDemo: true,
          schema
        });
        return;
      }

      const adapter = getAdapter(body.connectionId);

      if (url.pathname === "/api/schema") {
        sendJson(res, { ok: true, schema: await adapter.getSchema() });
        return;
      }
      if (url.pathname === "/api/table/rows") {
        sendJson(res, { ok: true, ...(await adapter.getTableRows(body)) });
        return;
      }
      if (url.pathname === "/api/table/insert") {
        sendJson(res, { ok: true, ...(await adapter.insertRow(body)) });
        return;
      }
      if (url.pathname === "/api/table/update") {
        sendJson(res, { ok: true, ...(await adapter.updateRow(body)) });
        return;
      }
      if (url.pathname === "/api/table/delete") {
        sendJson(res, { ok: true, ...(await adapter.deleteRows(body)) });
        return;
      }
      if (url.pathname === "/api/query") {
        sendJson(res, { ok: true, ...(await adapter.executeQuery(body)) });
        return;
      }

      sendJson(res, { ok: false, error: `未知端点：${url.pathname}` }, 404);
    } catch (error) {
      sendJson(res, { ok: false, error: error instanceof Error ? error.message : String(error) });
    }
  });

  server.on("close", () => {
    for (const key of [...driverJobs.keys()]) {
      cancelDriverInstall(key);
    }
    for (const entry of connections.values()) {
      void entry.close();
    }
    connections.clear();
  });

  return server;
}

function parsePort(argv) {
  const idx = argv.indexOf("--port");
  if (idx >= 0 && argv[idx + 1]) {
    const parsed = Number(argv[idx + 1]);
    if (Number.isInteger(parsed) && parsed > 0 && parsed < 65536) return parsed;
  }
  const envPort = Number(process.env.PORT);
  if (Number.isInteger(envPort) && envPort > 0 && envPort < 65536) return envPort;
  return DEFAULT_PORT;
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  const port = parsePort(process.argv.slice(2));
  const server = createDbBridgeServer();
  server.listen(port, "127.0.0.1", () => {
    console.log(`[ai-db-studio] bridge listening on http://127.0.0.1:${port} (demo: ${DEMO_DB_PATH})`);
  });
  const shutdown = () => {
    server.close(() => process.exit(0));
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}
