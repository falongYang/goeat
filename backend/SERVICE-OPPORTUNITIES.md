# goeat 后端服务机会清单（SERVICE-OPPORTUNITIES）

> 作者：be-geo-keyless ｜ 时间：2026-12-10
> 目的：回答「还有哪些可以/需要做成后端服务或接口」。口径源：`CONTRACT.md` §8/§9、`backend/README.md`（be-extra 分析）、`cloudfunctions/_shared/runtime.js` v2.0 段（1566–1808 行，handler 与 `backendBase` 分端口）、五个既有服务 `server.js` 顶部注释。
> 写域：本文仅分析记录，不改动任何契约/测试/他人服务。并行 agent 写域：`backend/data-service/**`（be-data-svc）、`backend/consent-service/**`（be-consent-svc）。

## 一、现状基线（已部署五服务 + 两个并行新服务）

| 服务 | 端口 | 状态 | 关键接口 | 凭据依赖 | 真值/降级 |
|---|---|---|---|---|---|
| price-service | 3101 | 已部署 | `/api/quotes`、`/api/compare`、`/api/channels/state|authorize|platforms` | 五平台 API Key/Secret（未就绪） | 无凭据 → fixture + degraded（§9.3） |
| merchant-service | 3102 | 已部署 | `/api/merchants`、`/api/merchants/:id`、`/api/merchants/:id/sources`、`/api/search` | 依赖 price-service（PRICE_SERVICE_URL） | price 不可达 → fixture + degraded（§9.4） |
| auth-service | 3201 | 已部署 | `/api/phone/decrypt`、`/api/phone/bind`、`/api/profile` | 微信认证 + PHONE_DECRYPT_URL/KEY（部分已就绪：认证完成，解密通道待选） | 未认证 → auth_required，绝不伪造手机号（§8.1） |
| geo-service | 3202 | 已部署（本次增 keyless 分支） | `/api/reverse-geocode` | 原依赖 MAP_SERVICE_KEY/URL；本次新增 keyless 公网接口，默认启用 | 上游失败 → §8.3 降级体，不伪造地址 |
| ops-service | 3203 | 已部署 | `/api/track`、`/api/analytics`、`/api/content/check` | 内容安全凭据（未就绪） | 无凭据 → 降级放行 + fixture（§7.2/P3-7） |
| data-service（并行新增） | 3204 | 并行开发中 | `/api/binding/set|get`、`/api/consent/set|get`、`/api/analytics/append|summary` | 无；服务器 node:sqlite 持久化 | sqlite → real；Node20/无 sqlite → fixture（见其 README） |
| consent-service（并行新增） | 3205 | 并行开发中 | `/api/authorize|revoke|expire|state` | 无；持久化用户授权选择（不持有平台 OAuth 凭据） | 存储降级只影响持久性，不伪造 authorized（见其 README） |

云函数代理口径（`runtime.js:1574-1591`）：分端口 env `BACKEND_{SERVICE}_URL` > `BACKEND_BASE_URL` > 内置端口映射（price3101/merchant3102/auth3201/geo3202/ops3203）。新服务 3204/3205 需 lead 增补端口映射与 `BACKEND_DATA_URL` / `BACKEND_CONSENT_URL`（详见第五节协调项）。

## 二、机会清单（每项：优先级 / 是否已有 / 凭据依赖 / 写域建议 / 降级策略）

### 1. 数据存储 / 手机号绑定权威账本 —— 已由 data-service 承接
- **优先级**：P0（§8.8-3 未决项：手机号↔openid 绑定关系权威存储位置）。
- **是否已有**：并行 agent be-data-svc 正在交付 `backend/data-service/**`（端口 3204）。服务器上 node:sqlite（v22.23.5）三表 `phone_bindings / channel_consents / analytics` 持久化；本机 Node20 自动降 JSON/Memory。
- **凭据依赖**：无；仅需可写目录（服务器建议 `/opt/goeat/data/goeat.db`）。手机号解密凭据仍属 auth-service / 微信云侧，与本服务解耦——本服务只收 `phoneMask`，收到明文字段 400 拒收。
- **写域建议**：`backend/data-service/**` 归 be-data-svc；auth-service 已将 bindingStore 优先读写 `DATA_SERVICE_URL=http://127.0.0.1:3204`（不可达回退进程内 Map），**本 agent 不改 auth-service**。
- **降级策略**：无 sqlite（本机 Node20）/写穿失败 → `source:'fixture',degraded:true`；不回传 openid/明文手机号（见该服务 README）。
- **对接要点**：云端 `bindPhone` 真值应逐步从 auth-service 进程内 Map 迁到 data-service；需 lead 确认切换时机与云函数代理字段映射（§8.5 `bindPhone` 期望 `{bound,phoneMask}`）。

### 2. 五平台授权 state 真值 —— 已由 consent-service 承接
- **优先级**：P0（§8.2 状态机、§8.8 授权回调/token 托管落点未定）。
- **是否已有**：并行 agent be-consent-svc 正在交付 `backend/consent-service/**`（端口 3205）。price-service `/api/channels/*` 只是**引导态**（内存 Map），本服务是**登录后用户选择 grant/deny 的持久化真值**，二者格局不同、不重复。
- **凭据依赖**：无平台 OAuth 凭据（只记录用户选择，`authorized` 仅由真实 grant 写入）；不触网、不构造带密钥 URL。
- **写域建议**：`backend/consent-service/**` 归 be-consent-svc；与 price-service 引导态集成由 lead 决策（二选一：云函数 `channelAuthState` 改读 `/api/state` 为真值 / price-service 聚合真值），本 agent 不跨写域改 price-service。
- **降级策略**：sqlite 不可用 → JSON/Memory（持久性降级），但任何模式都不伪造 `authorized`；state 只取 §8.2 冻结枚举。
- **对接要点**：云函数 `startChannelAuth` 仍走 price-service 引导，用户 grant/deny 后前端经云函数转发到本服务 `/api/authorize` 落真值；需 lead 增 `BACKEND_CONSENT_URL` 与端口放通。

### 3. keyless 逆地理编码（本次交付）
- **优先级**：P0（用户明确「地图暂时没有 key」，定位链路 §8.3 不能因无 key 长期降级）。
- **是否已有**：**本次新增**——`backend/geo-service/server.js` 增 keyless 分支，无 key 时默认走公网免 key 接口（详见 `backend/geo-service/README.md`、`TEST-EVIDENCE.md`）。有 key 路径保留不变。
- **凭据依赖**：无 key。默认 `GEO_KEYLESS_URL=https://api.bigdatacloud.net/data/reverse-geocode-client?latitude={lat}&longitude={lng}&localityLanguage=zh-CN`。
- **写域建议**：`backend/geo-service/**`（本 agent 独占）；不改契约/云函数/其他服务。
- **降级策略**：上游不可达/限流/字段缺失 → §8.3 固定降级体 `{address:'定位解析暂不可用',degraded:true,source:'fixture'}`，静默擦除上游错误，不回显 key/错误细节；短超时 6s + 进程内缓存（10min TTL/500 条上限）+ 合规 UA。
- **服务器实测结论**：Nominatim 从服务器 HTTP/HTTPS 均 TCP 超时（HTTP:000），不可达、**未设默认**；BigDataCloud 服务器侧 HTTP 200，Node `https.get(family:4)` 稳定返回真实 `city/district/address`（全局 fetch/undici 在该服务器超时，故实现用 `node:https`）。缓存与降级均实测通过。
- **合规边界**：只取经纬度 → 解析上游明确给出的字段，不拼第三方 key、不爬取、不伪造 POI/nearbyMerchantIds（仅上游显式给出才透传）。生产若量大应评估上游 usage policy 与自建/商业服务迁移。

### 4. 内容安全降级保持现状的边界
- **优先级**：P1（用户要求「内容安全降级」）。
- **是否已有**：已有 ops-service `/api/content/check` 适配器占位（§7.2、§8.7-P3-7），云函数 `checkContent` 用 `cloud.openapi.security.msgSecCheck`（云侧），凭据未就绪。
- **凭据依赖**：微信内容安全接口凭据（云侧 `MSG_SEC_CHECK_ENABLED`）；可选自建 `CONTENT_CHECK_URL`+`CONTENT_CHECK_KEY`（未配置则不请求）。
- **写域建议**：保持现状——`backend/ops-service/**` 不改动；`backend/README.md` §一-6 已记录边界。
- **降级策略（明确的边界）**：无凭据 → `{pass:true,degraded:true,source:'fixture'}` 降级放行；`suggest:'review'` 视同放行（P3-7），仅 `risky` 拦截；text 不落日志/响应。这是**诚实降级**，不是绕过审核：将来凭据就绪后由云函数/ops-service 自动切真值，代码无需改。
- **不要做的事**：不引入爬虫式审核、不把 fixture 放行标成 real、不把用户文本外发到未授权第三方。

### 5. 其他有价值的服务（候选，未开发，建议 lead 排期）

| # | 服务设想 | 优先级 | 是否已有 | 凭据依赖 | 写域建议 | 降级策略 |
|---|---|---|---|---|---|---|
| 5.1 | 定时任务 / 缓存刷新（价格 stale 清理、过期券状态、授权过期 `expired` 写入） | P2 | 无 | 无，服务器 cron 或常驻定时器 | 新 `backend/scheduler-service/**`（或并入 ops-service，需 lead 定） | 定时器失败静默，不污染业务响应；所有写走 data-service，保持 source/degraded 语义 |
| 5.2 | 审计日志（关键操作 append-only：授权变更、绑定变更、价格刷新） | P2 | 无（ops-service 埋点是聚合，不是审计） | 无；依赖 data-service sqlite 追加 | 新 `backend/audit-service/**` 或 data-service 增表（归 be-data-svc） | 存储不可用时内存缓冲 + 静默丢弃，绝不阻断主流程、绝不回传 openid |
| 5.3 | 配置中心（平台开关、UA、超时、降级阈值集中管理，免重启热更） | P2 | 无（当前各服务 env 独立） | 无 | 新 `backend/config-service/**` 或文件 + 云函数 env | 拉取失败用服务内置默认值；配置不携带密钥明文，密钥仍 env 注入 |
| 5.4 | 内容安全审核上游适配器增强（若用户后续给自建审核服务） | P3 | 占位已有（ops-service） | `CONTENT_CHECK_URL`+`CONTENT_CHECK_KEY` | `backend/ops-service/**`（现属 be-extra 已交付） | 无凭据继续降级放行，不发起未授权请求 |
| 5.5 | 聚合网关 / BFF（把五服务按 §8.5 云函数签名统一聚合，减少云函数侧多次往返） | P3 | 无（现为云函数逐个代理） | 无 | 新 `backend/gateway-service/**` | 下游不可达时逐字段降级、整体标 fixture；不得掩盖单服务 real 失败 |

> 上述 5.x 均**未开发**，仅登记机会与边界；是否立项由 lead 依用户优先级决定，本 agent 不越界创建目录。

## 三、和云函数/部署侧的接口坐标（供 lead 集成）

- 云函数代理 `backendBase(service)` 映射（`runtime.js:1574-1591`）：price3101/merchant3102/auth3201/geo3202/ops3203；`BACKEND_{SERVICE}_URL` 优先、`BACKEND_BASE_URL` 兜底、最后按分端口默认。
- 新服务需 lead 增补：`BACKEND_DATA_URL=http://<公网IP>:3204`、`BACKEND_CONSENT_URL=http://<公网IP>:3205`，并在 `runtime.js` 的 `BACKEND_SERVICE_PORT` 增 `data:3204, consent:3205`（**本 agent 不改 runtime.js**）。
- 安全组：新端口 3204/3205 需放通（或按云函数出口 IP 收敛）；geo keyless 出网需服务器能访问 `api.bigdatacloud.net:443`（已实测可达）。
- 凭据注入：geo keyless 无需 key；若后续注入 MAP_SERVICE_KEY+URL，有 key 路径自动优先，失败直接降级（不回退 keyless，避免掩盖凭据错误）。

## 四、结论

- 用户 v2.0 剩余「需要后端」的能力已基本被覆盖：数据/绑定（data-service）、授权真值（consent-service）、逆地理 keyless（本次 geo-service）、内容安全降级（ops-service，保持现状）。
- 真正仍缺的是**集成决策**而非新服务：授权真值接入路径、手机号解密通道二选一、绑定权威切换时机、新端口的代理 env 与安全组——均为 lead/用户边界。
- 其余 5.x 为可选优化，优先级 P2/P3，不阻断当前交付。
