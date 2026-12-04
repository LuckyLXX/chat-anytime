# ChatAnyTime 作品市场服务端（自托管）

轻量、零数据库依赖的 `.catapp` 作品市场服务端，专为团队内网或公网自部署设计。

## 特性

- **与桌面端 100% 协议对齐**：完整实现 `/api/v1/works/ping`、列表搜索、详情多版本、封面直出、带 `X-Content-SHA256` 校验的包下载与一键上架。
- **内置 Web 门户**：浏览器直接访问服务地址即可搜索、下载、拖放上传 `.catapp` 与下架管理。
- **服务端同级安全校验**：上传时严格校验 `pidesktop-work.json`、防 Zip Slip / 符号链接 / Zip Bomb、逐文件校验 `sha256`。
- **原子文件存储**：索引与包体均落盘在 `DATA_DIR`（默认 `./data`），迁移备份直接打包该目录即可。

---

## 快速部署

### 方式一：Docker Compose（推荐）

```bash
cd services/gallery-market-server
# 如需开启上传鉴权，可先在 docker-compose.yml 里设置 UPLOAD_TOKEN
docker compose up -d --build
```

启动后：
- 浏览器访问：`http://<你的服务器IP>:8788`
- ChatAnyTime 桌面端「作品墙 → 作品市场」填入：`http://<你的服务器IP>:8788`

### 方式二：本机 Node.js（Node >= 22）

```bash
cd services/gallery-market-server
npm install --omit=dev
PORT=8788 MARKET_NAME="团队作品市场" UPLOAD_TOKEN="your-secret" npm start
```

---

## 环境变量

| 变量名 | 默认值 | 说明 |
| :--- | :--- | :--- |
| `PORT` | `8788` | 监听端口 |
| `HOST` | `0.0.0.0` | 监听网卡地址 |
| `DATA_DIR` | `./data` | 持久化目录（存放 `index.json`、`packages/`、`covers/`） |
| `MARKET_NAME` | `ChatAnyTime 作品市场` | 市场显示名称 |
| `UPLOAD_TOKEN` | 空（开放上传） | 设置后，`POST /api/v1/works` 与 `DELETE /api/v1/works/:slug` 须带 `Authorization: Bearer <token>` |
| `BASE_PATH` | 空 | 挂在 Nginx 子路径下时填写，如 `/works` |
| `MAX_PACKAGE_BYTES` | `52428800` (50MB) | 单个 `.catapp` 包及解压后体积上限 |

---

## Nginx 反向代理示例

```nginx
location /works/ {
    proxy_pass http://127.0.0.1:8788/works/;
    client_max_body_size 55m;
    proxy_set_header Host $host;
    proxy_set_header X-Real-IP $remote_addr;
}
```
> 搭配环境变量 `BASE_PATH=/works` 使用；桌面端市场地址填写 `https://your-domain.com/works`。

---

## REST API 速查

- `GET /api/v1/works/ping` — 连通性与服务端能力（返回 `supportsUpload` / `requiresToken`）
- `GET /api/v1/works?keyword=&kind=&tag=&pureFrontend=&sortBy=&order=&page=&pageSize=` — 列表与筛选
- `GET /api/v1/works/:slug?version=` — 详情、README 与版本历史
- `GET /api/v1/works/:slug/cover` — 作品封面图片
- `GET /api/v1/works/:slug/download?version=` — 下载 `.catapp`（附带 `X-Content-SHA256` 响应头并统计下载量）
- `POST /api/v1/works` — 上架 `.catapp`（支持 `application/octet-stream` 原始字节或 `multipart/form-data` 的 `file` 字段，可选 `?changelog=...&overwrite=true`）
- `DELETE /api/v1/works/:slug[?version=]` — 下架整个作品或删除单个版本
