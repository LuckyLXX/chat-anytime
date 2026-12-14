import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { classifySql, isSafeIdentifier, quoteIdentifier } from "./sql-guard.mjs";
import { createDbBridgeServer } from "./bridge.mjs";

const tempDirs = [];
const activeServers = [];

afterEach(async () => {
  for (const srv of activeServers.splice(0)) {
    await new Promise((resolve) => srv.close(() => resolve()));
  }
  for (const dir of tempDirs.splice(0)) {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      // ignore
    }
  }
});

describe("sql-guard：SQL 分类与安全护栏", () => {
  it("准确识别只读查询、带注释查询以及字符串内分号", () => {
    expect(classifySql("SELECT * FROM orders LIMIT 10;")).toMatchObject({ kind: "read", isReadOnly: true, statementCount: 1 });
    expect(classifySql("-- 查询客户\n/* 多行注释 */\nSELECT name FROM customers WHERE note = 'a; DROP TABLE x'")).toMatchObject({
      kind: "read",
      isReadOnly: true,
      statementCount: 1
    });
    expect(classifySql("WITH top_orders AS (SELECT * FROM orders) SELECT * FROM top_orders")).toMatchObject({
      kind: "read",
      isReadOnly: true
    });
    expect(classifySql("PRAGMA table_info(orders)")).toMatchObject({ kind: "read", isReadOnly: true });
  });

  it("拦截多语句拼接与无 WHERE 高危更新/删除", () => {
    expect(classifySql("SELECT 1; DROP TABLE orders;")).toMatchObject({ kind: "dangerous", isReadOnly: false, risk: "high" });
    expect(classifySql("SELECT 1; SELECT 2;")).toMatchObject({ isReadOnly: false, statementCount: 2 });
    expect(classifySql("DELETE FROM orders")).toMatchObject({ kind: "dangerous", isReadOnly: false, risk: "high" });
    expect(classifySql("UPDATE products SET price = 1")).toMatchObject({ kind: "dangerous", isReadOnly: false, risk: "high" });
    expect(classifySql("UPDATE products SET price = 99 WHERE id = 1")).toMatchObject({ kind: "write", isReadOnly: false, risk: "medium" });
    expect(classifySql("CREATE TABLE coupons (id INTEGER PRIMARY KEY, code TEXT)")).toMatchObject({ kind: "ddl", isReadOnly: false });
    expect(classifySql("PRAGMA foreign_keys = OFF")).toMatchObject({ kind: "write", isReadOnly: false });
  });

  it("标识符校验与方言转义拒绝非法字符", () => {
    expect(isSafeIdentifier("order_items")).toBe(true);
    expect(isSafeIdentifier("users; DROP TABLE x")).toBe(false);
    expect(quoteIdentifier("orders", "sqlite")).toBe('"orders"');
    expect(quoteIdentifier("orders", "mysql")).toBe("`orders`");
    expect(() => quoteIdentifier('bad";--', "sqlite")).toThrow();
  });
});

describe("bridge.mjs：端到端数据库 CRUD 与只读护栏", () => {
  it("完整跑通健康检查、连接、建表、增删改查与只读接口拦截", async () => {
    const server = createDbBridgeServer();
    activeServers.push(server);
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = server.address().port;
    const base = `http://127.0.0.1:${port}`;

    const post = async (path, body) => {
      const res = await fetch(`${base}${path}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body)
      });
      return res.json();
    };

    const health = await (await fetch(`${base}/api/health`)).json();
    expect(health.ok).toBe(true);
    expect(health.drivers.sqlite).toBe(true);

    // 连接独立临时 SQLite 库，验证完整 CRUD
    const dir = mkdtempSync(join(tmpdir(), "aidb-test-"));
    tempDirs.push(dir);
    const dbFile = join(dir, "test.sqlite");
    const conn = await post("/api/connect", { dialect: "sqlite", filePath: dbFile, name: "测试库" });
    expect(conn.ok).toBe(true);
    const { connectionId } = conn;

    // 1. 建表
    const ddl = await post("/api/query", {
      connectionId,
      sql: "CREATE TABLE items (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, price REAL NOT NULL)"
    });
    expect(ddl.ok).toBe(true);

    // 2. 插入行
    const ins = await post("/api/table/insert", {
      connectionId,
      table: "items",
      values: { name: "机械键盘", price: 599 }
    });
    expect(ins.ok).toBe(true);
    expect(ins.lastInsertRowid).toBe(1);

    // 3. 查询行
    const rowsRes = await post("/api/table/rows", { connectionId, table: "items", search: "键盘" });
    expect(rowsRes.ok).toBe(true);
    expect(rowsRes.total).toBe(1);
    expect(rowsRes.rows[0]).toMatchObject({ id: 1, name: "机械键盘", price: 599 });

    // 4. 更新行
    const upd = await post("/api/table/update", {
      connectionId,
      table: "items",
      primaryKey: "id",
      keyValue: 1,
      values: { price: 499 }
    });
    expect(upd.ok).toBe(true);
    expect(upd.changes).toBe(1);

    // 5. 只读查询接口正常返回更新后的值，且拒绝写操作
    const readRes = await post("/api/query", { connectionId, sql: "SELECT price FROM items WHERE id = 1", readOnly: true });
    expect(readRes.ok).toBe(true);
    expect(readRes.rows[0].price).toBe(499);

    const blocked = await post("/api/query", { connectionId, sql: "DELETE FROM items WHERE id = 1", readOnly: true });
    expect(blocked.ok).toBe(false);
    expect(blocked.error).toContain("只读");

    // 6. 删除行
    const del = await post("/api/table/delete", {
      connectionId,
      table: "items",
      primaryKey: "id",
      keyValues: [1]
    });
    expect(del.ok).toBe(true);
    expect(del.changes).toBe(1);

    const disc = await post("/api/disconnect", { connectionId });
    expect(disc.ok).toBe(true);

    // 7. 驱动状态查询与白名单拦截
    const driversRes = await (await fetch(`${base}/api/drivers`)).json();
    expect(driversRes.ok).toBe(true);
    expect(driversRes.drivers.sqlite.installed).toBe(true);
    expect(driversRes.drivers.mysql.pkg).toBe("mysql2");
    expect(driversRes.drivers.postgres.pkg).toBe("pg");

    const badInstall = await post("/api/drivers/install", { driver: "evil-pkg; whoami" });
    expect(badInstall.ok).toBe(false);
    expect(badInstall.error).toContain("不支持安装该驱动");
  });
});
