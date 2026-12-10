# goeat v2.0 发布交接清单（登录体系 / 渠道授权 / 定位 / 真实数据 + 自有后端）

> 生成时间：2026-12-10 · 口径源：`CONTRACT.md` §8（v2.0 小程序侧）、§9（自有后端服务契约，v2.0 增量）。
> 本清单区分五个验收层级：本地 → 仓库 → 云端 → 代码包 → 平台。每层只陈述已验证事实，未验证项明确标注「待操作」。
> 边界声明：本地测试、Git 提交/推送、后端服务 curl 门禁均为可验证的**交付边界**，**均不等同于线上正式版已发布**。

---

## 1. 版本基线
| 项 | 值 |
|---|---|
| AppID | `wxdeababf4e98c7ed8` |
| 云环境 ID | `cloud1-d3gzwwnnub56d09f9` |
| 仓库 | `https://github.com/falongYang/goeat`（PUBLIC） |
| 分支 | `main` |
| 契约 | `CONTRACT.md` §8 / §9（v2.0 增量，写域互斥、服务端重算、单一源生成回读） |

## 2. 本轮交付范围（三条并行线，已全部完成并验证）
### A 线 — v2.0 架构与前端骨架（不伪造真实数据）
- 登录体系：`services/auth.js` 的 `getPhone` / `bindPhone` / `getProfile`；微信 `getOpenid` + 手机号 `getPhoneNumber`，认证前一律 `auth_required` 降级。
- 渠道授权：`services/providers.js` 五平台授权状态机（`getChannelAuthState` / `startChannelAuth`），无凭据全部 `unauthorized`、不伪造授权态。
- 定位：`services/location.js` 新增，`getPosition()` 取经纬度、`resolveLocation()` 逆地理编码走自有后端代理；无 key 降级为 §8.3 规定体，`source:'fixture'`。
- 真实商家数据代理：`services/cloud.js` 为 §8.5 七个接口补 shim 降级，结构与云端一致、带 `source` 标识；空 openid 早返回避免多余字段分叉。

### B 线 — 审计缺陷修复（仅只读取证复现的高置信度项）
- 云函数层 7 条（含 P1×2）、服务层 4 条（含 P1×3）、页面层 8 条（含 P1×1）已纳入 v2.0 一并修。
- 关键口径：`utils/entity.js` 对齐 `cloudfunctions/_shared/runtime.js`（去重权重 0.45/0.25/0.2/0.1、`strongIdMatch` 且 >1000m 封顶 0.919、`diceCoefficient`、`decision` 三枚举）；`claimState` 归属守卫统一为 `pending_review`/`claimed`（§8.7）。

### C 线 — 自有后端服务（`backend/**`，零依赖 `node:http`，source 标识 + 降级路径）
| 服务 | 端口 | 接口 | 对接云函数（§8.5） |
|---|---|---|---|
| `backend/price-service/` | 3101 | `/health`、`/api/quotes`、`/api/compare`、三条 channels 接口 | `comparePrices` / 渠道状态 |
| `backend/merchant-service/` | 3102 | `/health`、`/api/merchants`、`/api/merchants/:id/sources` | `getMerchants` / `searchMerchants`（商家从五平台取数） |
| `backend/auth-service/` | 3201 | `/health`、`/api/phone/decrypt`、`/api/phone/bind`、`/api/profile` | `getPhoneNumber` / `bindPhone` / `getProfile` |
| `backend/geo-service/` | 3202 | `/health`、`/api/reverse-geocode` | `reverseGeocode` |
| `backend/ops-service/` | 3203 | `/health`、`/api/track`、`/api/analytics`、`/api/content/check` | `getAnalytics` / `checkContent` |
- 全服务：密钥仅环境变量注入、绝不进日志/响应；上游凭据缺失时**不发起外部请求**，一律降级，绝不伪造 real 数据（`REAL_DATA_READY` 硬关）。
- `backend/README.md` 记录 be-extra 逐项分析（6 项能力判定）、开发清单与 lead 协调事项。

## 3. 本地验证（已通过）
- 8 套回归：test_contract / test_pricing / test_entity / test_services_v13 / test_auth_nav_wiring / test_shim_cloud_parity / test_v14_acceptance / test_v2_contract —— **全 PASS**（8/0）。
- shim↔cloud 对拍：从 9 组扩到 15 组（含 includeBindings、limit>20 封顶、claimCoupons 幂等、comparePrices 全字段、v2 七接口对拍）——全 PASS。
- `node --check`：全仓 84/84 PASS。
- `node cloudfunctions/generate.js` 幂等：生成前后 index.js 哈希一致，DRIFT:NONE。
- 五后端服务 `/health` 全绿；`tests/test_backend_contract.js` **PASS 10 / FAIL 0 / SKIP 0**（含包络、source 标识、服务端重算、字段集、状态过滤、无凭据不返回 phone/phoneMask、逆地理降级、敏感键剔除）。验证后所有服务进程已清理，端口释放。

## 4. 仓库
- v2.0 改动（本轮 46 个修改 + 11 个新增项）经 lead 精确暂存后提交并推送 `origin/main`。
- 注：本环境访问 GitHub 曾需本地代理 `http://127.0.0.1:7897`（直连 443 超时、ICMP 通）；若本次推送直连失败可复用该代理。

## 5. 云端 / 代码包 / 平台
- 本轮 v2.0 改动**尚未**部署云函数、**尚未**上传新代码包、**尚未**提交平台审核（见第 6 节待操作）。
- 历史 v1.4.0 已于前轮完成 22 云函数部署 + 代码包上传；v2.0 需在其基础上增量部署新增云函数（getPhoneNumber / bindPhone / getProfile / channelAuthState / startChannelAuth / reverseGeocode / merchantProxy）。

---

## 6. 待 lead / 用户操作（CLI 无法代劳或需凭据）
### 6.1 真实链路前置（§8.8 未决项，需用户提供）
1. 自有后端 API 地址、鉴权方式、商家/比价聚合/逆地理编码接口文档（用户承诺提供）——注入后对应适配器由 `degraded` 自动切 `real`，无需改代码。
2. 微信认证完成进度（`getPhoneNumber` 真机依赖）；认证前手机号登录保持 `auth_required` 降级。
3. 手机号↔openid 绑定关系的权威存储位置：当前 auth-service 用进程内 `Map` 占位（重启丢失），生产需换云数据库/自有 DB。
4. 渠道授权回调地址 + 开放平台 token 托管落点（§9.3 归 price-service，§8.8 未列）。
5. 地图服务厂商与 key、内容安全是否启用。

### 6.2 部署与上线
- 增量部署 v2.0 新增 7 个云函数；`BACKEND_BASE_URL` 指向五个自有后端服务；随后上传新代码包。
- 真机体验版走查（登录授权、渠道授权、定位、比价、搜索、收藏、分享、降价提醒）后，在微信公众平台提交审核发布正式版。

## 7. 回滚方案
- 代码：本轮提交后可用 `git revert <commit>` 生成反向提交；云函数按 `--names` 重新部署上一版。
- 数据：内存 store 无持久数据；若已开启持久化，回滚前先备份对应云数据库集合。
