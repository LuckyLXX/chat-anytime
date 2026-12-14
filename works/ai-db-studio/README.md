# AI DB Studio · 智能数据库工作台（面板作品）

作品墙的示范全栈 AI 面板作品：支持 **SQLite（内置零依赖演示库 + 任意本地 `.db`/`.sqlite`）**，并可扩展连接 **MySQL / PostgreSQL**；集成了完整表格增删改查、SQL 控制台，以及基于 PiDesktop **原生 Function Calling（`pidesktop.ai.runTools`）** 的 AI 数据库副驾。

## 文件结构

```text
works/ai-db-studio/
  index.html          三栏工作台界面
  styles.css          深/浅色自适应极客风主题
  app.js              数据 CRUD、SQL 控制台与 AI 原生 Tool Calling 闭环
  bridge.mjs          本地数据库引擎服务（Node 22+ 内置 node:sqlite，默认 127.0.0.1:8792）
  sql-guard.mjs       SQL 风险分类与标识符防注入护栏（纯函数）
  sql-guard.test.mjs  护栏与数据库桥接单测
  cover.svg           16:10 作品墙封面图
```

## 作品墙发布配置

登记/发布到作品墙时使用以下配置（`kind = "panel"`）：

- **类型**：面板（`panel`），建议尺寸 `1280 × 820`
- **入口**：`works/ai-db-studio/index.html`
- **启动命令**：`node bridge.mjs`
- **探活地址**：`http://127.0.0.1:8792/api/health`
- **平台底座能力**：勾选 `ai.complete`（零 Key 复用本机已配模型与原生工具调用）
- **封面**：`works/ai-db-studio/cover.svg`

## 功能亮点

1. **零门槛开箱即用**：首次启动自动创建电商 SaaS 演示库（`customers` / `products` / `orders` / `order_items`），随时可点「重置演示库」还原。
2. **完整增删改查**：表结构/外键/DDL 检查、分页浏览、全表关键词检索、排序、新增行、双击行内编辑、批量删除、导出 CSV，以及带风险分级的 SQL 控制台（`Ctrl+Enter` 执行）。
3. **AI 原生 Tool Calling 副驾**：通过 `pidesktop.ai.runTools` 赋予 AI 5 个原生工具（`list_tables`、`describe_table`、`run_read_sql`、`execute_write_sql`、`focus_table`）：
   - 只读分析自动查库并汇总真实结果；
   - 写操作（`INSERT` / `UPDATE` / `DELETE` / `CREATE` / `ALTER` / `DROP`）默认弹出内联审批卡片，确认后落库并自动刷新数据表（也可按需勾选「允许 AI 直接执行写操作」）。
4. **扩展连接 MySQL / PostgreSQL**：在作品目录安装可选驱动 `npm install mysql2` 或 `npm install pg` 后，点击顶栏「+ 连接数据库」即可直连 MySQL / PostgreSQL。
