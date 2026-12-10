# goeat · 商家体系后端服务（merchant-service）

零依赖 Node.js（`node:http` + 内置模块）商家体系服务，写域 `backend/merchant-service/**`（唯一可改目录）。
实现口径以 `CONTRACT.md` §9.2 / §9.4 为唯一权威；实体解析/去重按 §7.4，服务端重算、权威在服务端。

## 启动

```bash
cd backend/merchant-service
chmod +x start.sh
# 默认端口 3102；be-price 默认 http://127.0.0.1:3101
PORT=3102 PRICE_SERVICE_URL=http://127.0.0.1:3101 ./start.sh
# 或：node server.js
```

环境变量：

| 变量 | 默认 | 说明 |
|---|---|---|
| `PORT` | `3102` | 监听端口 |
| `HOST` | `127.0.0.1` | 监听地址 |
| `PRICE_SERVICE_URL` | `http://127.0.0.1:3101` | be-price 基址（商家从五平台取） |
| `PRICE_SERVICE_TIMEOUT_MS` | `1500` | 单次探测超时（毫秒） |

服务启动时只探测 be-price 链路状态一次并缓存，不持有任何平台凭据、不打明文日志。

## 接口（响应包络 `{code:0,data}` / `{code:非零,message}`）

| 方法 | 路径 | 入参 | 返回 data |
|---|---|---|---|
| GET | `/health` | - | `{ok:true,service:'merchant',ts}` |
| GET | `/api/merchants` | `scene?`,`keyword?`,`limit?`,`offset?` | `{list:Merchant[],total,limit,offset,source,degraded}` |
| GET | `/api/merchants/:id` | - | `Merchant`(§2.1) + `source`,`degraded` |
| GET | `/api/merchants/:id/sources` | - | `{list:MerchantSource[](§2.2),total,source,degraded}` |
| GET | `/api/search` | `keyword`,`scene?`,`limit?`,`offset?` | 同 `/api/merchants` |
| POST | `/api/merchants/resolve` | 见下 | 实体解析结果 + `source`,`degraded` |

- 状态过滤：`status==='休息中'` 不进营业列表；`limit` 默认 12、上限 20，`offset` 默认 0。
- Merchant 字段集严格按 §2.1，不注入多余字段；`source`/`degraded` 为 §9.2 强制传输元数据。
- `POST /api/merchants/resolve` 三种入参形状：
  1. `{a:MerchantSource,b:MerchantSource}` → 单对重算 `{confidence,decision,signals}`；
  2. `{pairs:[{pairId,a,b}]}` → 逐对重算 `{list,total}`；
  3. 空 body / 其他 → 夹具候选对逐对权威重算 `{list,total}`（不采信夹具预存 `confidence`），每项含 `fixtureConfidence` 与服务端 `confidence` 对照。
  `decision ∈ auto_merge | manual_review | keep_separate`。

## 数据来源与降级（§9.2 / §9.4）

- 真实链路：通过 `PRICE_SERVICE_URL` 调 `GET /api/channels/platforms`、`GET /api/quotes`，
  按 §9.3 的 `{code:0,data}` 包络解包；成功 → `data.source:'real', degraded:false`。
- 不可达 / 超时 / HTTP 非 2xx / 结构不符 → 只读 `data/fixtures/merchants.json` 与 `merchant-sources.json`
  降级，**强制** `source:'fixture', degraded:true`；绝不伪造 `source:'real'`。
- 发现 be-price 响应结构与 §9.3 不符：本服务只降级并在交付回执中报 lead，不改 `backend/price-service/**`。

## 实体解析算法（§7.4，权威重算）

见 `entity.js:computeConfidence`（内联对齐 `cloudfunctions/_shared/runtime.js:computeConfidence`）：

- 名称归一化：去空白/括号内容/尾部「店|分店|连锁店」/连接符 `·•-—_`；
  地址归一化：去行政前缀（中华人民共和国/北京市/市）与 `号`、连接符。
- `nameSim` / `addressSim` = 字符二元组 Dice 系数（`diceCoefficient`）。
- 弱标识 = `nameSim*0.45 + addressSim*0.25 + distanceScore*0.2 + (categoryMatch?0.1:0)`；
  `distanceScore`：≤100m→1、≤1000m→0.5、否则 0（`haversineMeters` 算球面距离）；四位四舍五入 3 位。
- 强标识：`licenseNo` 完整一致 / (`phone` 完整一致且 `nameSim≥0.9`) / `platformMerchantId` 一致 → 基础 1.0；
  **坐标齐全且 >1000m 封顶 0.919**（不自动合并）。脱敏值（含 `*`）不作强标识。
- 门槛：`≥0.92` → `auto_merge`；`0.70–0.92` → `manual_review`（冻结双方）；`<0.70` → `keep_separate`。

## 文件

- `server.js` —— node:http 路由、包络、过滤/分页、source 标识
- `entity.js` —— §7.4 实体解析（Dice/归一化/距离/门槛）
- `fixtures.js` —— 只读夹具加载与 §2.1/§2.2 字段投影
- `price-client.js` —— be-price 适配（§9.3 解包 + 降级 + 结构不符上报）
- `start.sh` —— 启动脚本
