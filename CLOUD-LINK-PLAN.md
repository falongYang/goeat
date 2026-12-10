# goeat 无域名云服务器全链路打通方案

> 版本：v1.0 · 2026-12-10 · 适用：有一台云服务器（公网 IP）、**无域名**的场景
> 口径：不改冻结契约、不伪造真实数据、未就绪一律降级。本文只描述架构与凭据边界，具体服务器部署操作步骤见 `backend/deploy/README-部署.md`。

---

## 1. 核心判断：没有域名并不阻断链路

微信小程序端**不使用** `wx.request` 直连自有后端，而是全程走 `wx.cloud.callFunction`（微信官方 HTTPS 通道，天然具备合法域名，无需自己备案域名）。真正的 HTTP 转发发生在**云函数内部**：

```
小程序 ──wx.cloud.callFunction(官方HTTPS)──▶ 微信云函数
                                              │ backendRequest()（Node http/https）
                                              ▼
                                   云服务器 公网IP:端口（五个零依赖服务）
```

- 云函数侧代理实现：`cloudfunctions/_shared/runtime.js` 的 `backendBase()` + `backendRequest()`，用 Node 内置 `http`/`https` + `new URL()` 解析目标，**原生支持 `http://公网IP:端口` 直连**。
- 因此：云服务器只要有**公网 IP + 安全组放行端口**即可，不需要域名、不需要 ICP 备案、不需要 HTTPS 证书（云函数到服务器这一段是内网协议 HTTP，服务器看到的只是来自云函数的普通 HTTP 请求）。
- CONTRACT §9.6 明确：后端服务不直接暴露给小程序，只经云函数转发。

**结论**：链路技术上可打通。剩下的不是"域名"问题，而是**凭据**问题（见第 4 节）——真实数据需要微信认证、地图 key、五平台数据授权，这些不由架构决定。

---

## 2. 端口与服务对照（服务端重算口径）

| 服务 | 默认端口 | 云函数侧 env 变量 | 主要接口 |
|---|---|---|---|
| price-service | 3101 | `BACKEND_PRICE_URL` | `/api/compare`、`/api/quotes`、`/api/channels/*` |
| merchant-service | 3102 | `BACKEND_MERCHANT_URL` | `/api/merchants`、`/api/merchants/:id`、`/api/merchants/:id/sources`、`/api/search` |
| auth-service | 3201 | `BACKEND_AUTH_URL` | `/api/phone/decrypt`、`/api/phone/bind`、`/api/profile` |
| geo-service | 3202 | `BACKEND_GEO_URL` | `/api/reverse-geocode` |
| ops-service | 3203 | `BACKEND_OPS_URL` | `/api/track`、`/api/analytics`、`/api/content/check` |

统一兜底：`BACKEND_BASE_URL`（分服务 env 优先）。所有服务绑定 `HOST=0.0.0.0` 后公网可达。

---

## 3. 云函数侧配置（微信云开发控制台）

在微信云开发控制台 → 云函数 → 配置 → 环境变量中，为每个云函数注入（值替换为你的云服务器公网 IP）：

```
BACKEND_PRICE_URL      = http://<云服务器公网IP>:3101
BACKEND_MERCHANT_URL   = http://<云服务器公网IP>:3102
BACKEND_AUTH_URL       = http://<云服务器公网IP>:3201
BACKEND_GEO_URL        = http://<云服务器公网IP>:3202
BACKEND_OPS_URL        = http://<云服务器公网IP>:3203
```

- 不配置或服务器不可达时，云函数自动走 §8 降级路径（fixture + `degraded:true` / `source:'fixture'`），小程序不会白屏、不会拿到伪造的 `real` 数据。
- 安全建议：云服务器安全组只放行给云函数出口 IP 段（若云厂商可查），否则至少只开这 5 个端口、不要用 root 跑服务、env 里的凭据文件权限设为 600。后端本身不对公网用户提供任何鉴权以外的敏感操作（见 §9.6）。

---

## 4. 真实功能凭据瓶颈与可行路径（诚实清单）

链路打通 ≠ 数据变真实。以下逐项说明"要真跑还缺什么、谁来提供、缺了会怎样"。

| 功能 | 真实数据依赖 | 未就绪时的行为（已实现） | 打通路径 / 谁提供 |
|---|---|---|---|
| 手机号登录 / 绑定 | 微信认证 + `cloud.openapi.phonenumber.getPhoneNumber`，或 auth-service 的 `WECHAT_AUTH_ENABLED=true` + `PHONE_DECRYPT_URL` + `PHONE_DECRYPT_KEY` | 返回 `{code:503,message:'authentication required'}`，绝不生成假手机号 | 用户已确认**微信认证完成**（2026-12-10）；待定：走云 openapi 自动解密，还是配置自有 `PHONE_DECRYPT_URL`/`PHONE_DECRYPT_KEY`。两条路径代码均已就绪 |
| 手机号↔openid 权威存储 | 自有后端 or 云数据库（CONTRACT §8.8-3） | 本地 phoneStore 仅降级记忆脱敏号 | **需你决策**存储位置，落库后 bindPhone 写权威源 |
| 五平台真实报价 | price-service adapters 的每平台 `keyEnv`/`baseEnv` 凭据；`REAL_DATA_READY` 当前硬关 | `source:'fixture', degraded:true`，服务端重算照常但数据是夹具 | **需你提供五平台 API 授权/凭据**；拿到后逐个适配器接入并打开 `REAL_DATA_READY`，仍需遵守不爬取、不伪造 |
| 商家真实数据 | merchant-service 从 price-service 取数；上游是 fixture 则商家也是 fixture | `source:'fixture'` 商家列表/详情 | 随五平台授权一并变真实；商家来自五平台去重聚合（§9） |
| 逆地理编码 | geo-service 的 `MAP_SERVICE_KEY` + `MAP_SERVICE_URL` | `{address:'定位解析暂不可用',degraded:true,source:'fixture'}` | **需你提供地图服务 key**（腾讯/高德等）；客户端 `wx.getLocation` 取经纬度本身可用 |
| 内容安全检测 | ops-service 的 `CONTENT_CHECK_URL` + `CONTENT_CHECK_KEY`（微信 msgSecCheck 或第三方） | `{pass:true,degraded:true}` 降级放行 | **需你开通内容安全接口**并提供凭据；未开通前为兼容降级放行 |
| 埋点聚合 / 运营分析 | ops-service `/api/track`、`/api/analytics` | 不可达时写本地 analyticsStore | 无需额外凭据，服务器部署后即可真实聚合 |
| 渠道授权回调 / 凭据托管 | price-service channels 授权接口 + 平台回调 token（§8.8 未明确） | `authorizing` + message，无 authUrl、不持有凭据 | **需你提供各平台 OAuth 授权回调配置**；未就绪只显示引导 |
| 云状态持久化 | 云数据库集合（CONTRACT §7 store） | 内存 store，重启丢失 | **需你在云开发控制台建对应集合**并开启云 DB 开关 |

**一句话**：域名问题我来打通；**微信认证、五平台授权、地图 key、内容安全凭据、云数据库集合**这五项必须你提供，否则对应功能只能保持降级态——这是数据与合规边界，不是代码能伪造的。

---

## 5. 端到端验收门禁（lead 负责）

1. 五服务 `node --check` 全绿、`/health` 返回 `{code:0}`。✅ 2026-12-10 实测：5/5 node --check 通过；五服务以 `HOST=0.0.0.0` 起临时端口（price4111/merchant4112/auth4201/geo4202/ops4203），lsof 确认绑定 `*:port`，`/health` 全部 HTTP 200 + `code:0`，进程已清理无残留。
2. 五服务契约：✅ 2026-12-10 实测 `tests/test_backend_contract.js` 指向五服务 → **PASS 10 / FAIL 0 / SKIP 0**（price 包络/重算公式/渠道枚举、merchant 包络/字段/状态/sources、auth 无凭据降级、geo 无 key 降级、ops 内容安全降级+敏感键剔除、analytics 不回传 openid）。
3. 云函数代理：用公网 IP 配 `BACKEND_*_URL`，callFunction 触发各 handler，验证能拿到服务返回（`source`/`degraded` 标识正确）。✅ 2026-12-10 本地实测 `tests/test_cloud_proxy.js`（fake 后端模拟云服务器）：可达路径 merchantProxy 拿到 source:'real'、checkContent/getAnalytics/channelAuthState 正常返回。注：真实公网 IP 出网验证待云服务器部署后执行（见第 6 项）。
4. 降级路径：故意指向不可达 IP，验证所有 handler 返回 §8 降级态，不抛错、不伪造 real。✅ 2026-12-10 实测：merchantProxy 降级 fixture+degraded:true、checkContent 降级放行、reverseGeocode 降级 fixture，均未抛错。`test_cloud_proxy.js` pass=7/fail=0。
5. generate 幂等：`node cloudfunctions/generate.js` 后 DRIFT:NONE。✅ 2026-12-10 实测：连跑两次聚合哈希一致（01b643c1…）；`node --check` 31 文件全过；全量测试 8/8（test_v14_acceptance / test_shim_cloud_parity / test_contract / test_v2_contract / test_auth_nav_wiring / test_entity / test_pricing / test_services_v13）全部 rc=0。
6. 真实云服务器部署 + 公网 IP 代理验证。🔶 2026-12-10 部署已完成、公网验证部分阻塞：
   - ✅ SSH（本机 `~/.ssh/id_ed25519` 公钥认证）连入腾讯云 Ubuntu 22.04 / x86_64 / Node v22.23.5 / sudo 免密；`/opt/goeat/{backend,data}` 已上传解压（5 个 server.js 入口齐全）。
   - ✅ `sudo bash /opt/goeat/backend/deploy/deploy.sh` 执行成功：5 个 systemd unit（goeat-price/merchant/auth/geo/ops）安装并 `enable --now`，全部 `active`；`/etc/goeat/goeat.env`（600）首次生成；本机 `/health` 五服务全 `code:0`。
   - ✅ 服务绑定与本机防火墙排除：`ss` 确认五端口均 `0.0.0.0:LISTEN`；内网 IP `10.2.0.9:3101/health` 正常返回；ufw inactive，iptables 自定义链仅封禁 22 端口恶意 IP、不拦业务端口。
   - 🔶 公网验证阻塞：本机与服务器自身 `curl http://101.42.26.83:{3101,3102,3201,3202,3203}/health` 全部超时，而 22 端口可达——定位为腾讯云安全组未在控制台放行这 5 个业务端口（云服务器元数据确认腾讯云 `ins-3uf4fwox`；服务器未装 tccli、无 API 凭据，无法用 API 放行）。需用户在腾讯云控制台为实例安全组添加入站规则放行 TCP 3101/3102/3201/3202/3203（建议仅放云函数出口 IP 段），放行后重跑公网 /health 与云函数代理出网验证。
7. 全量测试回归 + 精确暂存提交推送。✅ 2026-12-10 实测：generate 连跑 DRIFT:NONE（hash fd515c3e…）；云函数 `node --check` 30 文件 0 失败；测试套件 9/9 PASS（v14_acceptance / shim_cloud_parity / contract / v2_contract / auth_nav_wiring / entity / pricing / services_v13 / cloud_proxy）；提交 `ffc5a51` 已精确暂存并推送到 `origin/main`（初始推送因本地 DNS 把 github.com 劫持到 57.155.223.240 失败，改用临时本地 CONNECT 代理指向 140.82.114.4 成功，代理已清理、未改系统文件）。复验服务器五服务仍全部 active、`/health` 全 code:0、无 failed unit。
8. 用户侧待办（交接清单，属云控制台/凭据边界，非代码可代办）：
   - 🔴 腾讯云安全组放行 TCP 3101/3102/3201/3202/3203（当前公网全超时，22 可达；放行后我可立即复验公网 /health 与云函数代理）。
   - 🟡 微信云开发控制台为相关云函数注入 `BACKEND_PRICE_URL=http://101.42.26.83:3101`、`BACKEND_MERCHANT_URL=…:3102`、`BACKEND_AUTH_URL=…:3201`、`BACKEND_GEO_URL=…:3202`、`BACKEND_OPS_URL=…:3203`（无 cloudbase CLI，须手工）。
   - 🟡 决策手机号解密路径（云 openapi 自动解密 A / 自有 PHONE_DECRYPT_URL+KEY B）与 openid↔phone 权威存储位置。
   - 🟡 提供五平台数据授权、地图 key、内容安全凭据、建云 DB 集合——详见 §4 瓶颈表；缺项对应功能保持降级，不伪造真实数据。
