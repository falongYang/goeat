# goeat v2.0 自有后端服务 — 其余能力分析与开发清单（be-extra）

> 唯一口径源：`CONTRACT.md` §8（v2.0 登录/渠道/定位/真实数据）、§8.5（7 个云函数 handler 签名）、§9（自有后端服务契约，尤其 §9.1 写域、§9.5 其余后端能力）。
> 本文是 be-extra 的分析结论与交付清单，写域仅限 `backend/` 下除 `price-service/**`、`merchant-service/**` 外的新子目录 + 本文件。
> 原则（§8.0 / §9.2）：凭据服务端持有、source 标识强制、未取得凭据一律适配器占位 + 降级、不发起未授权请求、不伪造真实数据。

## 一、逐项分析判定（§8 中除五平台比价与商家外能力）

| # | 能力 | 契约锚点 | 是否需要后端服务/接口 | 依赖凭据 | 未就绪时降级 | 归属判定 |
|---|---|---|---|---|---|---|
| 1 | 手机号解密与绑定 | §8.1 / §8.5 `getPhoneNumber`,`bindPhone` / §8.8-2,3 | **需要（部分）**：`cloud.openapi.phonenumber.getPhoneNumber({code})` 解密是云函数能力（wx-server-sdk），自有后端承担「绑定关系权威存储（openid↔phoneMask）+ 解密适配器占位」，不可由前端持有凭据 | 微信认证完成 + cloud.openapi 调用权限（云侧）；无自有后端 API Key | 未认证/解密失败 → `state:'auth_required'`、`degraded:true`，**不返回任何手机号、不伪造 phoneMask**；云函数 `getPhoneNumber` 映射为 `{code:503,message:'authentication required'}` | be-extra 实现 `auth-service` 的解密适配器 + 绑定账本 + getProfile；云函数侧由 cloud-be 不动 |
| 2 | 渠道授权回调与凭据托管 | §8.2 / §8.5 `channelAuthState`,`startChannelAuth` / §9.3 | **需要，但已归属 price-service**：§9.3 已把 `/api/channels/state`、`/api/channels/authorize` 划给 `backend/price-service/**`（be-price）；本 agent 不重复实现 | 五平台开放平台 AppKey/Secret + 授权回调域名（环境变量注入，当前未就绪） | 无凭据 → 五平台状态全部 `unauthorized`、比价「暂无数据」，不伪造授权态/报价（§8.2） | be-extra **不建服务**，仅记协调项（见第三节）；回调 URL 与 token 托管落点未定（§8.8 未列，需 lead 协调） |
| 3 | 逆地理编码代理 | §8.3 / §8.5 `reverseGeocode` | **需要**：定位只取经纬度，逆地理编码/POI 必须服务端代理转发地图服务，前端不拼 key | 地图 WebService Key + 上游 URL（环境变量 `MAP_SERVICE_KEY` / `MAP_SERVICE_URL`，当前未就绪） | 无 key / 上游失败 → `{address:'定位解析暂不可用',degraded:true,source:'fixture'}`，不伪造真实地址/POI | be-extra 实现 `geo-service` |
| 4 | 用户资料聚合 getProfile | §8.1 / §8.5 `getProfile` | **需要**：聚合只读 openid / phoneMask / channels / locationConsent，是服务端真值汇总视图 | 无独立凭据；依赖 #1 绑定账本 + #2 price-service 渠道状态（可选 HTTP，短超时） | 未绑定 → 无 `phoneMask`；渠道取不到 → 全部 `unauthorized`；整体 `source:'fixture',degraded:true` | be-extra 并入 `auth-service` |
| 5 | 埋点聚合 getAnalytics | §7.2 / §8.7-P2-3 | **需要（可选，无凭据即可实现）**：跨用户聚合需服务端存储；本交付为零依赖内存账本骨架（生产应换持久存储） | 无凭据；事件白名单 14 项、敏感键 `code/phone/licenseNo/evidence` 递归剔除 | 无持久存储 → 内存态、进程重启丢失，`source:'fixture',degraded:true`，不回传 openid/params 敏感字段 | be-extra 实现 `ops-service` |
| 6 | 内容安全 checkContent | §7.2 / §8.7-P3-7 | **需要（适配器占位）**：`cloud.openapi.security.msgSecCheck` 是云函数能力；自有后端提供可插拔审核适配器占位 | 微信内容安全接口凭据（云侧 `MSG_SEC_CHECK_ENABLED`）；可选自建审核上游 `CONTENT_CHECK_URL`+`CONTENT_CHECK_KEY`（当前未就绪） | 无凭据 → `{pass:true,degraded:true,source:'fixture'}` 降级放行；`review`/`suggest:review` 视同放行（P3-7），仅 `risky` 拦截；text 绝不落日志/响应 | be-extra 并入 `ops-service` |

**结论**：真正需要 be-extra 自建零依赖服务的为 #1/#4（auth-service）、#3（geo-service）、#5/#6（ops-service）；#2 已由 §9.3 划归 price-service，本 agent 不重复开发。所有凭据均未就绪，故全部以适配器占位 + 降级态交付，零真实请求、零伪造数据。

## 二、开发清单（已实现）

| 服务（写域） | 端口 | 接口 | 对接云函数（§8.5） |
|---|---|---|---|
| `backend/auth-service/` | 3201 | `GET /health`；`POST /api/phone/decrypt`（解密适配器占位）；`POST /api/phone/bind`（openid→phoneMask 绑定账本）；`GET /api/profile?openid=`（资料聚合） | `getPhoneNumber` / `bindPhone` / `getProfile` |
| `backend/geo-service/` | 3202 | `GET /health`；`GET /api/reverse-geocode?lat=&lng=`（逆地理编码代理） | `reverseGeocode` |
| `backend/ops-service/` | 3203 | `GET /health`；`POST /api/track`；`GET /api/analytics`；`POST /api/content/check` | `getAnalytics` / `checkContent`（及埋点写入） |

通用约定：零依赖 `node:http`；端口走 `PORT` 环境变量；响应包络 `{code:0,data}` / `{code:非零,message}`（§1.1/§9.2）；真实数据响应 `data` 带 `source:'real'|'fixture'` 且降级强制 `degraded:true`；密钥仅环境变量注入、绝不进日志/响应；上游凭据缺失时**不发起外部请求**。

### 各服务降级与 source 口径
- **auth-service**：`WECHAT_AUTH_ENABLED!=='true'` → decrypt 返回 `state:'auth_required',degraded:true,source:'fixture'`，无 `phone` 字段；bind 只在存在真凭据解密出的 phoneMask 时才写账本，否则 `bound:false` 且无伪造脱敏号；profile 的 `channels` 优先经 `PRICE_SERVICE_URL` 读 price-service `/api/channels/state`（短超时），失败即全部 `unauthorized`，`phoneMask` 仅来自真实绑定账本。
- **geo-service**：`MAP_SERVICE_KEY` 缺失 → 不请求上游，返回 §8.3 规定降级体；有 key 时经 `MAP_SERVICE_URL` 携带服务端 key 请求并解析 `address/city/district`，`source:'real',degraded:false`；失败一律降级且擦除上游错误细节。
- **ops-service**：track 递归剔除敏感键（比云函数顶层过滤更严，供 cloud-be 对齐 §8.7-P2-3 参考）；analytics 内存聚合不回传 openid/params，离线骨架 `source:'fixture',degraded:true`；content check 无凭据降级放行，`suggest:'review'` 视同放行，仅 `risky` 拦截，文本不落日志。

## 三、需 lead 协调事项（不越界改契约/他人写域）

1. §8.5 的 7 个 handler 签名是「小程序侧期望签名」；本交付的后端路径为 `/api/*` + 标准包络，云函数 `BACKEND_BASE_URL` 代理时的字段映射（尤其 `getPhoneNumber` 的 `auth_required`→`{code:503}`）需 cloud-be 与 lead 确认。本 agent 未改任何 `cloudfunctions/**`。
2. 渠道授权**回调地址**与开放平台 **token 凭据托管**落点（§9.3 归 price-service，但 §8.8 未列回调 URL/token 存储）：需 lead 明确是 price-service 内托管还是独立，本 agent 未建重复服务。
3. §8.8-3 手机号↔openid 绑定关系权威存储位置未定：本服务以进程内 `Map` 占位（重启丢失），生产需云数据库/自有 DB；需 lead 定夺后由 cloud-be/部署方接入。
4. 地图服务厂商与 key、内容安全是否启用、微信认证进度：均为 §8.8 未决项，凭据注入后对应适配器自动从 `degraded` 切 `real`，无需改代码。

## 四、门禁自测记录

见各服务目录 `server.js`；统一验证：全部 `.js` 通过 `node --check`；三服务 `/health` 可访问；核心接口 curl 验证 `source`/`degraded` 正确；`git status` 仅新增 `backend/` 本写域文件。
