# goeat v2.0 发布交接清单（登录体系 / 渠道授权 / 定位 / 真实数据 + 自有后端）

> 更新时间：2026-12-10 16:16（Asia/Shanghai）· 口径源：`CONTRACT.md` §8 / §9。
> 分层陈述已验证事实；本地测试、Git 提交/推送、curl 门禁均为交付边界，**不等同于线上小程序正式版已发布**。

---

## 1. 版本基线
| 项 | 值 |
|---|---|
| AppID | `wxdeababf4e98c7ed8`（以 CONTRACT.md 为准） |
| 云环境 ID | `cloud1-d3gzwwnnub56d09f9` |
| 仓库 | `https://github.com/falongYang/goeat`（PUBLIC），分支 `main` |
| 契约 | `CONTRACT.md` §8 / §9（写域互斥、服务端重算、单一源生成回读） |

## 2. 本轮交付范围
### A 线 — v2.0 架构与前端骨架（不伪造真实数据）
- 登录：`services/auth.js`（getPhone / bindPhone / getProfile），微信 getOpenid + 手机号 getPhoneNumber；未认证一律 `auth_required` 降级。
- 渠道授权：`services/providers.js` 五平台状态机，无凭据全 `unauthorized`。
- 定位：`services/location.js`，逆地理走自有后端代理，失败按 §8.3 降级、绝不伪造地址。
- 商家代理：`services/cloud.js` 为 §8.5 七接口补 shim 降级，结构与云端一致。
- **手机号自有解密兜底（本轮修复）**：`cloudfunctions/_shared/runtime.js` 的 `getPhoneNumber` 原仅认 openapi 明文 `phone`，与 auth-service `decryptPhone` 成功态只回 `phoneMask`（明文不出服务端）不一致，导致 openapi 不通时误落 503。现已改为优先尝试 openapi，失败后走自有后端 `/api/phone/decrypt`，采信 `state:'bound' && source:'real'` 的脱敏号 `phoneMask`（正则 `\d{3}\*{4}\d{4}` 校验，防伪造），`services/auth.js` 同步只接受真源脱敏号、拒绝 degraded。明文手机号全程不出服务端（§8.0 红线）。

### B 线 — 审计高置信度缺陷修复
- 云函数层 7（P1×2）、服务层 4（P1×3）、页面层 8（P1×1）已随 v2.0 修复。
- 去重/实体/归属口径与 `cloudfunctions/_shared/runtime.js` 对齐（权重 0.45/0.25/0.2/0.1、`claimState` 两枚举等）。

### C 线 — 自有后端服务（`backend/**`，零依赖 `node:http`）
| 服务 | 端口 | 关键接口 |
|---|---|---|
| `backend/price-service/` | 3101 | `/health`、`/api/quotes`、`/api/compare`、三条 channels 接口 |
| `backend/merchant-service/` | 3102 | `/health`、`/api/merchants`、`/api/merchants/:id/sources`（商家从五平台取数） |
| `backend/auth-service/` | 3201 | `/health`、`/api/phone/decrypt`、`/api/phone/bind`、`/api/profile` |
| `backend/geo-service/` | 3202 | `/health`、`/api/reverse-geocode`（有 key 走 keyed；无 key 走 keyless BigDataCloud） |
| `backend/ops-service/` | 3203 | `/health`、`/api/track`、`/api/analytics`、`/api/content/check` |
| `backend/data-service/` | 3204 | `/health`、`/api/binding/{set,get}`、`/api/consent/{set,get}`、`/api/analytics/{append,summary}`（node:sqlite 权威账本） |
| `backend/consent-service/` | 3205 | `/health`、`/api/{authorize,revoke,expire,state}`（五平台授权 grant/deny 真值） |
- 凭据仅服务端 env、绝不进日志/响应；上游无凭据时不发起外部请求，一律降级，绝不伪造 real。
- `backend/SERVICE-OPPORTUNITIES.md` 记录剩余后端机会分析（结论：能力已覆盖，缺的是集成决策）。

## 3. 已验证事实（截至 2026-12-10 16:00）
- 全量回归 **11/11 PASS**：test_contract / test_pricing / test_entity / test_services_v13 / test_auth_nav_wiring / test_shim_cloud_parity / test_v14_acceptance / test_v2_contract / test_backend_contract / test_cloud_proxy / **test_phone_decrypt_fallback**。
- shim↔cloud 对拍 15 组全 PASS；`node --check`、`bash -n` 全通过。
- `node cloudfunctions/generate.js` 重生成 29 云函数，28 入口含新端口映射与新公网 IP，语法零失败。
- 新服务器 `39.96.117.42`（root，Ubuntu 22.04，Node v22.24.0）已免密部署：七服务 systemd unit 全 active，公网 `/health` 七端口全 200。
- 端到端实测：五平台比价返回真实五槽报价、keyless 逆地理（北京）返回 `source:'real',provider:'keyless'`、绑定写入读回脱敏（`138****8888`）与 `source:'real'`。

## 4. 仓库
- 已提交并推送 `origin/main`：`4439943`、`eb29fc9`（上轮），`363aad4 fix(auth): 手机号自有解密兜底对齐脱敏号口径 + 交接清单更新`（本轮，32 文件）。
- 本轮改动：`cloudfunctions/_shared/runtime.js`、`services/auth.js`、重生成的 28 个云函数入口、新增 `tests/test_phone_decrypt_fallback.js`、本清单。
- 推送已确认成功（`eb29fc9..363aad4 main -> main`）。

## 5. 云上链路口径
- `cloudfunctions/_shared/runtime.js` 的 `CLOUD_BACKEND_HOST = http://39.96.117.42` 为真实云函数环境的公网兜底；本地/CI 无 SDK 时仍连 `127.0.0.1`，保证离线对拍一致。任何 env 配置始终优先。
- 分服务 env：`BACKEND_PRICE_URL` / `BACKEND_MERCHANT_URL` / `BACKEND_AUTH_URL` / `BACKEND_GEO_URL` / `BACKEND_OPS_URL` / `BACKEND_DATA_URL` / `BACKEND_CONSENT_URL`（云开发控制台逐函数配置，优先级高于兜底）。
- 端口：3101/3102/3201/3202/3203/3204/3205 已在云服务器安全组放通（公网 /health 实测可达）。

## 6. 待 lead / 用户操作
### 6.1 集成决策（用户已授权 lead 决策，需最终确认）
1. **手机号解密通道（服务端已就绪，2026-12-10 23:48 实测）**：微信认证已完成。`runtime.js` 双通道兜底：优先 A) 云开发 `cloud.openapi.phonenumber.getPhoneNumber` 自动解密；不通时自动走 B) 自有 auth-service `/api/phone/decrypt`。实测服务器 `/etc/goeat/goeat.env` 的 `WECHAT_APPID`(wxdeababf4e98c7ed8) 与 `WECHAT_APPSECRET` 均已配齐且**有效**——本机用该凭据直连微信官方 `cgi-bin/token` 成功拿到 access_token（len=137），故 auth-service 的 `WECHAT_DIRECT_READY=APPID&&SECRET` 已成立，B 通道的微信官方直连解密分支可用（明文不出服务端，只回脱敏 `138****8888`）。注意 `WECHAT_AUTH_ENABLED=false` 仅关闭旧自建适配器，不影响官方直连分支。**剩余动作**：云函数需重新部署使 openapi 生效；真机上点一次「登录/手机号授权」确认 A 或 B 实际返回脱敏号（物理动作必须用户执行，lead 无法代点）。
2. **授权真值接入（已接线，2026-12-10 23:47）**：`channelAuthState` 已改为三级真值源——① 权威 consent-service(3205) `/api/state`（node:sqlite 持久化 grant/deny，实测 `source:'real',degraded:false`）；② 兼容回退 price-service 内存态；③ 末级降级本地内存。degraded 如实透传，绝不伪造授权。已按单一源纪律 `node cloudfunctions/generate.js` 重生成 29 函数、DRIFT:NONE、全量 12/12 PASS。剩余动作：部署云函数后在真机点渠道授权验证回显。
3. **绑定权威切换**：auth-service 已优先读写 data-service（3204），不可达回退 Map；可直接以 data-service 为权威账本（已为 node:sqlite 持久化）。
4. **数据库**：新服务器已有 MySQL(127.0.0.1:3306) 与 Redis(docker:6379)；当前 data-service/consent-service 用 node:sqlite 文件库（`/opt/goeat/data/*.db`，已验证）。如需迁 MySQL 需另立改造（超出本轮已验收范围）。
5. **地图**：无自有 key，keyless 走 BigDataCloud（服务器实测可达）；量大需评估其 usage policy 或换上游（仅改 `GEO_KEYLESS_URL`）。
6. **内容安全**：无凭据，保持 ops-service 降级放行 `{pass:true,degraded:true,source:'fixture'}`，text 不落日志。
7. **五平台授权**：由小程序用户登录后选择授权；开放平台 OAuth 回调地址与 token 托管落点（§8.8 未列）仍待定。

### 6.2 部署与上线
- commit `4439943` / `eb29fc9` / `363aad4` 均已推送 origin/main（见第 4 节）。
- 增量部署 v2.0 新增 7 个云函数（getPhoneNumber / bindPhone / getProfile / channelAuthState / startChannelAuth / reverseGeocode / merchantProxy）及全部受影响函数（runtime.js 已更新，需重新上传）。
- 真机体验版走查（登录授权、渠道授权、定位、比价、搜索、收藏、分享、降价提醒）后，在微信公众平台提交审核发布正式版。

## 7. 回滚方案
- 代码：`git revert 4439943` 生成反向提交；云函数按 `--names` 重新部署上一版。
- 数据：node:sqlite 文件库备份 `/opt/goeat/data/*.db` 后回滚。
- 服务器：systemd unit 在 `/etc/systemd/system/goeat-*.service`，`systemctl disable --now goeat-{data,consent}` 可停新服务。

## 8. 凭据与访问（不在仓库内）
- 新服务器：`root@39.96.117.42`，已安装本机 `~/.ssh/id_ed25519` 公钥实现免密；密码仅用户持有，不入仓库。
- 旧服务器：`ubuntu@101.42.26.83`（五服务仍 active，未清理；云上兜底已切新服务器）。

---

## 9. 三条链路「真机可上线」状态（2026-12-10 23:49 实测）

| 链路 | 服务端/代码状态 | 真机就绪剩余动作 | 归属 |
|---|---|---|---|
| **手机号登录** | ✅ 凭据有效：官方 access_token 实测可达；auth-service `WECHAT_DIRECT_READY=true`；runtime A/B 双通道 + 脱敏号正则校验齐备 | ① 重新部署云函数使 openapi 生效；② 真机点「手机号授权」确认回显 `138****8888` | ①需 CLI token/IDE 部署 ②必须用户真机 |
| **渠道授权** | ✅ 已接线 consent-service 权威真值（3205，SQLite 持久化），实测 `source:'real'`；三级回退 + degraded 透传 | ① 重新部署云函数；② 真机点渠道授权（grant/deny）验证回显与重启后持久化 | ①需 CLI token/IDE 部署 ②必须用户真机 |
| **定位** | ✅ `wx.getLocation(gcj02)` 取经纬度 + geo-service keyless 逆地理，实测北京 `source:'real',degraded:false`；app.json 已配 `scope.userLocation` + `requiredPrivateInfos`；mine 页有重试+防重入 | ① 真机允许定位授权，确认地址回显；②量大时评估 BigDataCloud usage policy 或换 keyed 上游 | ①必须用户真机 ②可选优化 |

**结论**：三条链路的代码与服务后端已全部就绪且在服务器上实测为真源；**唯一硬阻塞是云函数部署**——本机 WeChat DevTools CLI 已装（`/Applications/wechatwebdevtools.app/Contents/MacOS/cli`）且 IDE HTTP 端口 9420 在跑，但 `cli cloud functions list` 初始化超时，因未配置 CLI 访问 token（`WECHAT_DEVTOOLS_CLI_TOKEN` 未设）。

**解除阻塞（二选一）**：
- 方案 A（lead 可继续自动化）：在微信开发者工具 → 设置 → 安全设置 → 开启「CLI/HTTP 调用」并复制 token，用 `export WECHAT_DEVTOOLS_CLI_TOKEN=<token>` 后 lead 可执行 `cli cloud functions inc-deploy` 增量部署 29 个函数并生成预览二维码。
- 方案 B（用户手动）：在 IDE 里右键云函数目录逐个上传部署（29 个），或点「上传并部署」。

**真机走查清单（部署后，用户执行，lead 无法代点）**：
1. 手机号：我的页点「登录」→ 微信授权手机号 → 应显示脱敏号（非「体验模式/未绑定」）。
2. 渠道授权：渠道授权项点授权 → grant → 退出重进 App → 授权态应保持（验证 SQLite 持久化）。
3. 定位：当前位置点「重新定位」→ 允许位置授权 → 应显示中文地址（非「定位暂不可用」）。
4. 回归：比价/搜索/收藏/分享/降价提醒各点一遍，确认无死控件。

> 未解除部署阻塞前，**不得**把上述三条链路称为「线上正式版已可用」——本地测试与服务端实测均为交付边界，不等同于小程序正式发布。
