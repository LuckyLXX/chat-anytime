import { resolve } from "node:path";
import { createMarketServer } from "./app.mjs";

const port = Number(process.env.PORT) || 8788;
const host = process.env.HOST || "0.0.0.0";
const dataDir = resolve(process.env.DATA_DIR || "./data");
const marketName = process.env.MARKET_NAME || "ChatAnyTime 作品市场";
const themeStoreName = process.env.THEME_STORE_NAME || "";
const uploadToken = process.env.UPLOAD_TOKEN || "";
const basePath = process.env.BASE_PATH || "";
const maxPackageBytes = process.env.MAX_PACKAGE_BYTES ? Number(process.env.MAX_PACKAGE_BYTES) : undefined;

const { server } = createMarketServer({
  dataDir,
  marketName,
  themeStoreName,
  uploadToken,
  basePath,
  maxPackageBytes
});

server.listen(port, host, () => {
  const prefix = basePath ? `/${basePath.replace(/^\/+|\/+$/gu, "")}` : "";
  console.log(`[gallery-market-server] 作品市场已启动：http://${host}:${port}${prefix}`);
  console.log(`[gallery-market-server] 主题商店已启动：http://${host}:${port}${prefix}/themes`);
  console.log(`[gallery-market-server] 数据目录：${dataDir}`);
  console.log(`[gallery-market-server] 上传鉴权：${uploadToken ? "已启用 UPLOAD_TOKEN" : "未设置（内网开放上传）"}`);
});
