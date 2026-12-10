# geo-service（端口 3202）— 逆地理编码服务

零依赖 `node:http` 服务。为小程序 `reverseGeocode` 云函数提供**服务端**逆地理编码，客户端只传经纬度，不持有任何 key（CONTRACT.md §8.3 / §9.1）。

## 接口

- `GET /health` → `{code:0,data:{ok:true,service:'geo',ts}}`
- `GET /api/reverse-geocode?lat=<纬度>&lng=<经度>`

响应（CONTRACT.md §8.3）：
- 成功：`{code:0,data:{address,city,district,source:'real',degraded:false,provider:'keyed'|'keyless',...}}`
- 降级：`{code:0,data:{address:'定位解析暂不可用',degraded:true,source:'fixture'}}`
- 参数错误：`{code:400,message:'invalid lat/lng'}`

`address/city/district` 严格来自上游字段（去除相邻重复后拼接）；**绝不伪造地址**，不回显 key/上游错误细节。

## 上游分支（优先级）

1. **有 key 路径（MAP_SERVICE_KEY + MAP_SERVICE_URL）**：沿用原逻辑，模板支持 `{lat}`/`{lng}`/`{key}` 占位；失败直接降级，不回退 keyless（避免掩盖凭据错误）。
2. **keyless 公网路径（默认启用）**：`MAP_SERVICE_KEY` 为空且 `GEO_KEYLESS_ENABLED !== 'false'` 时启用。默认上游：
   `https://api.bigdatacloud.net/data/reverse-geocode-client?latitude={lat}&longitude={lng}&localityLanguage=zh-CN`
   解析器同时兼容 Nominatim jsonv2 结构（`address.city/town/village/state`、`county/district/suburb`、`country`）。
3. **降级**：两者都不可用时返回 §8.3 固定降级体。

## 环境变量

| 变量 | 默认 | 说明 |
|---|---|---|
| `PORT` | `3202` | 监听端口 |
| `HOST` | `0.0.0.0` | 绑定地址 |
| `MAP_SERVICE_KEY` | 空 | 有 key 路径凭据；为空走 keyless |
| `MAP_SERVICE_URL` | 空 | 有 key 路径模板（带 `{lat}/{lng}/{key}`） |
| `GEO_KEYLESS_ENABLED` | `true` | 设 `'false'` 关闭 keyless 分支 |
| `GEO_KEYLESS_URL` | BigDataCloud 模板 | 带 `{lat}`/`{lng}` 占位；可换 Nominatim/自建上游 |
| `GEO_KEYLESS_TIMEOUT_MS` | `6000` | 短超时（服务器实测上游偶发 3s+ 抖动） |
| `GEO_KEYLESS_CACHE_TTL_MS` | `600000` | 缓存 10 分钟 |
| `GEO_KEYLESS_CACHE_MAX` | `500` | 缓存条数上限（LRU 近似） |
| `GEO_KEYLESS_UA` | `goeat-geo-service/1.0 (contact: loganyang@goeat.local)` | 合规 User-Agent（Nominatim usage policy 要求带联系标识） |

启动时日志打印 `keyedReady` / `keylessReady` 状态（不含密钥内容）。

## 合规与降级设计

- **只取经纬度**：入参仅 `lat`/`lng`，服务端请求上游并解析 `address/city/district`；不拼第三方 key、不爬取、不伪造 POI/nearbyMerchantIds（上游显式给出才透传）。
- **短超时 + 缓存 + 降级**：6s 超时、进程内缓存（10min/500 条）、任何失败静默降级。
- **HTTP 客户端**：用 `node:https`/`node:http` 的 `lib.get({family:4})`，不用全局 `fetch`——服务器实测 undici/global fetch 对该上游 ETIMEDOUT，`node:https` 稳定 200（见 TEST-EVIDENCE.md）。
- **上游选择依据**：服务器侧实测 Nominatim（nominatim.openstreetmap.org）HTTP/HTTPS 均连接超时（HTTP:000），**未设为默认**；BigDataCloud 服务器侧 HTTP 200 且返回真实字段，设为默认 keyless 上游。
- **usage policy**：默认上游为免 key 公共服务，低频使用；生产若量增大，应评估其使用条款或迁移自建/商业服务，届时可仅替换 `GEO_KEYLESS_URL`，无需改代码。

## 部署提示

- 该服务已在公网 `101.42.26.83:3202`（安全组已放通，`/health` code:0）。云函数侧经 `runtime.js` 的 `BACKEND_GEO_URL` / 默认端口 3202 代理（本次未改 runtime.js）。
- 若后续注入 `MAP_SERVICE_KEY`+`MAP_SERVICE_URL`，有 key 路径自动优先。
- 静态检查：`node --check server.js`；运行：`sh start.sh`（或 `node server.js`）。

详细验证证据见 [TEST-EVIDENCE.md](./TEST-EVIDENCE.md)；后端服务机会分析见 [../SERVICE-OPPORTUNITIES.md](../SERVICE-OPPORTUNITIES.md)。
