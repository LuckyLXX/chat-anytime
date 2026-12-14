/**
 * SQL 分类与安全护栏（纯函数，后端 bridge 与前端面板共用同一口径）。
 *
 * 职责：
 * 1. 剥离单行/块注释与首尾空白，准确识别首条语句类别（read / write / ddl / dangerous）；
 * 2. 防止 `run_read_sql` 被多语句拼接（如 `SELECT 1; DROP TABLE users`）绕过；
 * 3. 对无 WHERE 条件的 UPDATE / DELETE 或 DROP / TRUNCATE 标出高危提醒，供审批卡片醒目提示。
 */

/** 剥离 SQL 注释与引号内字面量，仅保留结构 token 用于语句分类与多语句检测。 */
export function stripSqlCommentsAndLiterals(sql) {
  const input = String(sql ?? "");
  let out = "";
  let i = 0;
  const len = input.length;
  while (i < len) {
    const ch = input[i];
    const next = input[i + 1];
    // -- 单行注释
    if (ch === "-" && next === "-") {
      i += 2;
      while (i < len && input[i] !== "\n") i += 1;
      out += " ";
      continue;
    }
    // # MySQL 单行注释
    if (ch === "#") {
      i += 1;
      while (i < len && input[i] !== "\n") i += 1;
      out += " ";
      continue;
    }
    // /* 块注释 */
    if (ch === "/" && next === "*") {
      i += 2;
      while (i < len && !(input[i] === "*" && input[i + 1] === "/")) i += 1;
      i += 2;
      out += " ";
      continue;
    }
    // 单引号 / 双引号 / 反引号字面量替换为占位符
    if (ch === "'" || ch === '"' || ch === "`") {
      const quote = ch;
      i += 1;
      while (i < len) {
        if (input[i] === "\\" && quote !== "`") {
          i += 2;
          continue;
        }
        if (input[i] === quote) {
          if (input[i + 1] === quote) {
            i += 2;
            continue;
          }
          i += 1;
          break;
        }
        i += 1;
      }
      out += " '' ";
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}

/** 按顶层分号切分非空 SQL 语句数（注释和字符串里的分号不计）。 */
export function splitSqlStatements(sql) {
  const cleaned = stripSqlCommentsAndLiterals(sql);
  return cleaned
    .split(";")
    .map((part) => part.trim())
    .filter(Boolean);
}

const READ_PREFIXES = new Set(["SELECT", "SHOW", "DESCRIBE", "DESC", "EXPLAIN", "PRAGMA", "VALUES"]);
const DDL_PREFIXES = new Set(["CREATE", "ALTER", "DROP", "TRUNCATE", "RENAME", "VACUUM", "ATTACH", "DETACH"]);
const WRITE_PREFIXES = new Set(["INSERT", "UPDATE", "DELETE", "REPLACE", "MERGE", "UPSERT"]);

/**
 * 分类 SQL 风险等级：
 * - `read`：单条只读语句（允许 AI 自动执行）；
 * - `write`：数据变更（INSERT / UPDATE / DELETE）；
 * - `ddl`：表结构变更（CREATE / ALTER / DROP / TRUNCATE）；
 * - `dangerous`：高危变更（DROP / TRUNCATE / 无 WHERE 的 UPDATE 或 DELETE / 多语句混合写入）。
 */
export function classifySql(sql) {
  const statements = splitSqlStatements(sql);
  if (statements.length === 0) {
    return { kind: "empty", isReadOnly: false, statementCount: 0, risk: "low", warning: "SQL 语句为空" };
  }

  let hasWrite = false;
  let hasDdl = false;
  let dangerousWarning;

  for (const stmt of statements) {
    const tokens = stmt.trim().split(/\s+/u);
    const first = (tokens[0] ?? "").toUpperCase();

    // WITH CTE：需要检查内部是否含写关键字（INSERT / UPDATE / DELETE / MERGE）
    if (first === "WITH") {
      if (/\b(?:INSERT|UPDATE|DELETE|MERGE|REPLACE)\b/iu.test(stmt)) {
        hasWrite = true;
      }
      continue;
    }

    // PRAGMA：带 `=` 赋值属于写配置（如 PRAGMA foreign_keys = OFF）
    if (first === "PRAGMA") {
      if (/=/u.test(stmt)) hasWrite = true;
      continue;
    }

    if (READ_PREFIXES.has(first)) {
      continue;
    }

    if (DDL_PREFIXES.has(first)) {
      hasDdl = true;
      if (first === "DROP" || first === "TRUNCATE") {
        dangerousWarning = `包含不可逆结构/清空操作（${first}）`;
      }
      continue;
    }

    if (WRITE_PREFIXES.has(first)) {
      hasWrite = true;
      if ((first === "DELETE" || first === "UPDATE") && !/\bWHERE\b/iu.test(stmt)) {
        dangerousWarning = `${first} 语句未包含 WHERE 条件，将影响整张表的所有记录`;
      }
      continue;
    }

    // 未识别关键字保守归为写操作
    hasWrite = true;
  }

  if (!hasWrite && !hasDdl) {
    if (statements.length > 1) {
      return {
        kind: "read",
        isReadOnly: false,
        statementCount: statements.length,
        risk: "medium",
        warning: "包含多条 SQL 语句；自动只读查询仅允许单条语句"
      };
    }
    return { kind: "read", isReadOnly: true, statementCount: 1, risk: "low" };
  }

  if (dangerousWarning) {
    return {
      kind: "dangerous",
      isReadOnly: false,
      statementCount: statements.length,
      risk: "high",
      warning: dangerousWarning
    };
  }

  if (hasDdl) {
    return {
      kind: "ddl",
      isReadOnly: false,
      statementCount: statements.length,
      risk: "medium",
      warning: "将修改数据库结构（DDL）"
    };
  }

  return {
    kind: "write",
    isReadOnly: false,
    statementCount: statements.length,
    risk: "medium"
  };
}

/** 校验表名 / 列名标识符（防止标识符拼接注入）。 */
export function isSafeIdentifier(name) {
  return typeof name === "string" && name.length > 0 && name.length <= 128 && !/[\u0000`"'\\;]/u.test(name);
}

/** 按数据库方言转义标识符。 */
export function quoteIdentifier(name, dialect = "sqlite") {
  if (!isSafeIdentifier(name)) {
    throw new Error(`非法标识符：${String(name)}`);
  }
  if (dialect === "mysql") return `\`${name.replaceAll("`", "``")}\``;
  return `"${name.replaceAll('"', '""')}"`;
}
