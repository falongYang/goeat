# goeat · 冻结接口约定 v1.4（多智能体并行唯一口径源）

> 状态：FROZEN-for-parallel-dev　日期：2026-12-09（v1.3 增量 2026-12-10：getOpenid / provider 适配层 / nav 服务；v1.4 增量 2026-12-10：R1–R4 全阶段开发）
> 本文件是 goeat 小程序工程的唯一契约。所有智能体只读写自己作用域，任何字段增删改须由 lead（PM）批准并升位。
> 口径继承：`/Users/loganyang/project_idea/sufood/contracts/api.contract.json` v1.1.0 + `docs/v1.2提案-商家体系与多平台聚合去重.md`。

---

## 0. 工程事实
- 工程目录：`/Users/loganyang/project_idea/goeat`（项目名 goeat）
- appID：`wxdeababf4e98c7ed8`
- GitHub：`https://github.com/falongYang/goeat`（空仓库，已登录 falongYang）
- 部署：微信云开发 CloudBase；云函数目录 `cloudfunctions/`
- 环境：**云环境 ID 待用户提供/IDE 重新登录后获取**，代码统一读 `services/cloud.js` 的 `ENV`（占位 `goeat-env`，交付前替换）

---

## 1. 全局约定（所有层必须遵守）
1. **响应包络**：成功 `{ code: 0, data: <payload> }`；失败 `{ code: <非零int>, message }`。前端 service 解包 code，非 0 抛错。
2. **数据口径**：价格/券/商家聚合在**服务端（云函数）重算**，前端只读展示，不自行造数、不自行合并。
3. **mock/shim**：未配置云环境时 `services/cloud.js` 自动降级为读 `data/fixtures/*.json`（与 sufood 契约夹具同构），保证离线可跑、可测；不得在页面里直接 import fixtures。
4. **深链**：所有平台 URL 必须白名单校验（域名 ∈ dianping.com/meituan.com/taobao.com/douyin.com/kuaishou.com），否则拒绝绑定。
5. **敏感字段**：`code`（券码）、`phone`（电话）、`licenseNo`（信用代码）、`evidence`（凭证）脱敏，禁止写日志/埋点。
6. **source 枚举**：`openapi` / `merchant_report` / `public_page`（数据口径）；商家来源用独立字段 `sources[]`，不复用 `source`。
7. **合规**：仅官方开放平台 API 或商家授权数据；禁止未授权抓取；未授权渠道降级为「暂无数据」。

---

## 2. 冻结数据结构（TS 风格描述，运行时为 JSON）

### 2.1 Merchant（对外商家主体，v1.2 向后兼容）
```
{
  id: string,                 // 主体稳定 ID（v1.2 起 = entityId；v1.1 兼容保留 mNNN）
  entityId?: string,          // 商家主体稳定 ID（新增 optional）
  name: string, category: string,
  scene: '吃什么'|'去哪玩'|'喝什么'|'聚会游',
  distance: number(米), avgPrice: number, rating: number(0-5),
  status: '营业中'|'休息中'|'即将营业',
  image?: string, tags?: string[], openHours?: string,
  address?: string, lat?: number, lng?: number,
  reason?: string[],
  priceSummary?: merchantPriceSummary,
  // v1.2 新增：
  sources?: MerchantSource[],   // 聚合来源
  bindings?: PlatformBinding[], // 平台入口绑定
  verified?: boolean,           // 已认领并审核
  claimState?: 'unclaimed'|'claimed'|'pending_review'|'suspended',
  mergedFrom?: string[],        // 被合并的原始记录 ID（审计/回滚）
  confidence?: number(0-1)      // 实体解析置信度
}
```

### 2.2 MerchantSource（来源记录）
```
{ platform: 'dianping'|'meituan'|'taobao'|'douyin'|'kuaishou'|'self_reported',
  platformMerchantId?: string,
  source: 'openapi'|'merchant_report'|'public_page',
  name?: string, address?: string, lat?: number, lng?: number,
  phone?: string(masked), licenseNo?: string(masked),
  capturedAt: ISO, trustLevel: 1|2|3 }
```

### 2.3 PlatformBinding（平台入口绑定）
```
{ platform: 'dianping'|'meituan'|'taobao'|'douyin'|'kuaishou',
  url: string(白名单校验),
  bindState: 'unbound'|'pending_verify'|'verified'|'rejected',
  verifiedAt?: ISO|null, evidence?: string(摘要) }
```

### 2.4 PriceQuote / merchantPriceSummary / Coupon / UserCoupon
与 sufood `api.contract.json` v1.1.0 **完全一致**（字段/枚举/公式/规则），本工程不改动。要点：
- 5 渠道固定顺序：大众点评/美团/淘宝/抖音/快手，缺失 `null` 占位
- `afterCouponPrice = max(price - couponFaceValue, 0)`；最优价=券后最低；并列先比有券再比评分
- `marketAvgPrice`=有报价 price 算术平均；`maxSaving=max(price)-bestPrice`；`savingRate` 1 位小数百分比字符串
- `stale`=任一报价 updatedAt 距今 >30min；`needsCheck=true` 不参与最优价竞争

### 2.5 MergeCandidate（人工裁决候选对）
```
{ pairId: string, a: MerchantSource, b: MerchantSource,
  confidence: number, signals: { nameSim:number, addressSim:number, distanceM:number, categoryMatch:boolean, strongIdMatch:boolean },
  state: 'pending'|'merged'|'kept_separate'|'both_source' }
```

---

## 3. 云函数接口（前后端共享，签名冻结）

> 调用统一走 `services/cloud.js` 的 `callFunction(name, data)`，返回解包后的 `data` 或抛错。
> 云函数文件名 = 接口 id，入参 = 下表 data，返回 = 下表 data（包络由云函数框架包 `{code,data}`）。

| id | 入参 data | 返回 data | 关键规则 |
|---|---|---|---|
| `getMerchants` | `{lat,lng,scene,category?,filters?,limit?,offset?,includeSources?,includeBindings?,dedupMode?:'auto'\|'raw'}` | `{list:Merchant[],total:int}` | 服务端地理+业务过滤；默认 auto 去重；v1.1 客户端不传新参行为不变 |
| `getWeather` | `{lat,lng}` | `{condition,temp,advice:{text,boostCategories[]}}` | — |
| `recordHistory` | `{openid,merchantId,scene,time}` | `{ok:true}` | 保留 90 天；幂等 openid+merchantId+time |
| `getRecommend` | `{openid}` | `{categories[],weights[]}` | history+favorites 加权 |
| `toggleFavorite` | `{openid,merchantId}` | `{favorited:boolean}` | 幂等切换 |
| `comparePrices` | `{merchantId}` | `merchantPriceSummary` | §2.4 全部公式；写 PriceCache TTL30min |
| `claimCoupons` | `{openid,channels[]}` | `{newCoupons[],alreadyClaimed[],partialUnauthorized[]}` | 三条件；幂等 openid+coupon.id；失败静默 |
| `invalidatePriceCache` | `{merchantId}` | `{ok:true}` | 失效摘要缓存，下次重算 |
| `watchPrice` | `{openid,merchantId,threshold,action:'subscribe'\|'unsubscribe'}` | `{ok:true,subscribed:boolean}` | 降价提醒 |
| `upsertMerchantProfile` | `{openid,entityId?,name,category,address,lat,lng,...}` | `{entityId,claimState}` | 已认领主体才可改 |
| `claimMerchant` | `{openid,entityId?|newProfile,evidence}` | `{entityId,claimState:'pending_review'}` | 凭证脱敏 |
| `bindPlatformEntry` | `{openid,entityId,platform,url,evidence}` | `PlatformBinding` | 深链白名单；进 pending_verify |
| `listMergeCandidates` | `{confidenceMin?,confidenceMax?,limit?,offset?}` | `{list:MergeCandidate[],total:int}` | 运营只读 |
| `resolveMerge` | `{pairId,outcome:'merge'\|'keep-separate'\|'both-source',operator}` | `{ok:true,result}` | 冻结双方不改写直到裁决；留痕 |
| `splitEntity` | `{entityId,sourceIds[],operator}` | `{ok:true,entities[]}` | 误合并回滚 |
| `getOpenid` (v1.3 新增) | `{}` | `{openid:string}` | `wx.cloud.getWXContext().OPENID`；失败 `{code:nonzero,message}`；不落日志 |

---

## 4. 聚合去重口径（云函数 listMergeCandidates / getMerchants 内部）
1. 强标识：`licenseNo` 一致 → 合并；`phone` 一致且名称相似 ≥0.9 → 合并；平台 ID 映射命中 → 合并。
2. 弱标识打分：名称归一化相似 + 地址相似 + 坐标≤100m + 品类一致 → `confidence`。
3. ≥0.92 自动合并；0.70–0.92 人工裁决（冻结双方）；<0.70 不合并。
4. 误合并 > 漏合并；名称同但距离 >1km 一律不自动合并；合并写 `mergedFrom`，可 `splitEntity` 回滚。

---

## 5. 写作用域（多智能体互斥，严禁越界）
| 智能体 | 独占写作用域 |
|---|---|
| lead（PM） | `CONTRACT.md`, `app.json`, `project.config.json`, `data/fixtures/**`, `tests/**`, `docs/**`, `README.md` |
| miniapp-ui | `pages/index/**`, `pages/merchant/**`, `pages/filter/**`, `pages/mine/**`, `pages/compare/**`, `pages/wallet/**`, `pages/reason/**`, `app.js`, `app.wxss` |
| merchant-ui | `pages/claim/**`, `pages/merchant/sources/**`（仅这些页面目录；不得改 pages/merchant/list|detail） |
| cloud-be | `cloudfunctions/**`（全部云函数） |
| shared-utils | `services/**`, `utils/**`（含 cloud.js 降级 shim、比价公式、去重打分） |

> 公共骨架文件（app.json / project.config.json / 4 个入口 app.* / fixtures）由 lead 先写好，智能体只读引用。**任何智能体不得改他人作用域文件**；需要他人改动请通过消息告知 lead 协调。

**v1.4 新页面写域（R4 新建，单一 owner 独占）**：
| 智能体 | 独占写作用域 |
|---|---|
| ui-work | `pages/search/**`、`pages/favorites/**`、`pages/pricewatch/**`、`pages/share/**` 及 §5 中 miniapp-ui 原有全部页面（`pages/index/**`、`pages/merchant/list/**`、`pages/merchant/detail/**`、`pages/filter/**`、`pages/mine/**`、`pages/compare/**`、`pages/wallet/**`、`pages/reason/**`） |
| ui-core | `app.js`、`app.wxss`（设计令牌/全局组件）、tabBar 图标（若需新增 resources）—— 仅此二者 |
| merchant-ui | `pages/claim/**`、`pages/merchant/sources/**`（不变） |

---

## 6. v1.3 增量口径（2026-12-10，本轮优化冻结）

### 6.1 getOpenid（真实身份）
- 云函数 `cloudfunctions/getOpenid/index.js`：`exports.main = () => ({ code:0, data:{ openid } })`，openid 取 `wx.cloud.getWXContext().OPENID`；拿不到时返回 `{code:500,message:'openid unavailable'}`。
- `services/auth.js` 的 `getOpenid()`：globalData → 云函数 → 稳定 mock；TTL 缓存 5 分钟；并发合并（同一 Promise）；mock 只在无云环境/失败时降级，标识 `mock-openid-` 前缀。
- 所有页面统一 `require('../../services/auth.js').getOpenid()`，**禁止页面内重复实现 openid 降级**。

### 6.2 三方适配层（只读，凭据无关）
- `services/providers.js`：`getProviderBinding(platform, {merchantId, url})` → `{platform, url, state:'unavailable', reason:'no_credentials'|'not_authorized', data:null}`。
- 仅允许官方开放平台授权数据（CONTRACT §1.7）；无凭据时一律 `state:'unavailable'`，页面展示「暂无数据」；**不得发起任何未授权请求、不爬取、不写敏感码到日志**。
- 凭据将来通过 `wx.cloud.callFunction('providerProxy')` 或环境变量注入，前端不持有 Secret。

### 6.3 跳转与状态规范
- `services/nav.js`：封装 `toDetail(id)` / `toCompare(id)` / `toReason(id)` / `toSources(id)` / `toClaim()` / `toWallet()` / `toFilter()` / `back()` / `switchTab(path)`；统一 `encodeURIComponent` 与 tabBar 页用 `switchTab`。
- 页面状态：每个有异步请求的页面必须有 `loading`/`empty`/`error` 三态；`error` 提供重试按钮；空态给引导文案。
- 深链：平台 URL 只走白名单校验 + `wx.setClipboardData` 提示；不自动打开外部浏览器（小程序限制）。

### 6.4 页面质量清单（本轮范围）
| 页面 | 改进点 |
|---|---|
| index | 转盘结果卡统一 nav；场景/筛选联动复查 |
| merchant/list | 加载骨架/空态/重试；筛选回传 |
| merchant/detail | 深链按钮；来源入口；状态规范 |
| merchant/sources | 空态/错误态；绑定状态文案 |
| filter | 条件写回 globalData 并触发刷新 |
| mine | 统一 auth；授权引导（订阅消息/定位） |
| compare | 价格明细状态；无报价降级 |
| wallet | 领券授权引导；未授权渠道提示 |
| reason | 决策理由空态 |
| claim | 统一 auth；URL 白名单预校验提示 |

---

## 7. v1.4 增量口径（2026-12-10，R1–R4 全阶段开发唯一口径源）

> 用户 2026-12-10 授权「全部阶段都进行开发」。本章在 v1.3 冻结基础上增量，不推翻既有口径。
> 冲突时：本章对「新增接口/页面/共源权重」的规定优先；§1–§6 未被本章覆盖者继续有效。
> 所有阶段遵守 §5 写域互斥；跨写域事项由 lead 通过契约协调，不得越界直改。

### 7.1 四阶段目标与门禁
| 阶段 | 目标 | 完成门禁 |
|---|---|---|
| R1 止血 | 修 P0 身份/领券与死控件/卡死 | F1/F4/U1–U7 全部修复；shim↔云端同输入对拍通过；5 套既有测试 + 新增对拍测试全绿 |
| R2 一致性 | 单一口径 | 夹具 total=20 自洽；去重共源；白名单/枚举/formatDistance 单一实现；设计令牌收敛；无硬编码主题色 |
| R3 可信化 | 从 mock 到可信 | 云状态数据库持久化（云优先、内存降级）；去重权威只在服务端；渠道适配结构就位；离线测试仍全绿 |
| R4 增长 | 补齐规划功能 | 新页面注册可达；加权转盘/排除重复；埋点/内容安全不阻断主流程；deeplink 仍守白名单 |

### 7.2 新增云函数接口（v1.4，签名冻结）
| id | 入参 data | 返回 data | 关键规则 |
|---|---|---|---|
| `searchMerchants` | `{keyword,scene?,limit?,offset?}` | `{list:Merchant[],total:int}` | 服务端对 name/tags/category/address 做大小写不敏感子串匹配；limit 默认12、上限20；沿用 §2.1 字段与默认去重 |
| `getFavorites` | `{openid,limit?,offset?}` | `{list:Merchant[],total:int}` | 从服务端 favoriteStore 真值取商家；缺 openid 返回空列表；limit 上限20 |
| `trackEvent` | `{openid?,event,params?,ts?}` | `{ok:true}` | event ∈ §7.7 白名单，非白名单静默丢弃返回 ok；params 不得含 code/phone/licenseNo/evidence（含则剔除）；失败静默 |
| `checkContent` | `{text,openid?}` | `{pass:boolean,degraded:boolean,label?:string}` | 有微信 msgSecCheck 凭据时调用官方接口；无凭据/失败一律 `{pass:true,degraded:true}` 降级放行，绝不误拦；text 不落日志 |
| `getPriceWatchList` | `{openid}` | `{list:Array<{merchantId,threshold,subscribed,ts}>}` | 读 watchStore 真值；缺 openid 返回空 |
| `getAnalytics` | `{event?,limit?,offset?}` | `{list:Array<{event,ts,count?}>,total:int}` | 运营只读聚合；limit 上限50 |

> 新增接口同样由 `cloudfunctions/generate.js` 生成（cloud-be 写域），纳入 `ALL_FUNCTIONS`；每个 index.js 自包含内联运行时。
> shim（shared-utils 写域）须为全部新增接口提供离线降级实现，结构与云端一致。

### 7.3 shim↔云端对拍口径（强制）
1. 同一入参下，shim 与云端的返回**结构、枚举、数值**必须一致；差异只允许「数据源夹具 vs 真实」。
2. 需对拍的接口：getMerchants / comparePrices / claimCoupons / toggleFavorite / searchMerchants / getFavorites / budget 边界 / URL 白名单。
3. 对拍测试由 lead 在 `tests/test_shim_cloud_parity.js` 实现；任一接口结构分叉即失败。

### 7.4 去重共源权重（替换 §4 弱标识口径，utils/entity.js 与 runtime.js 统一）
- 名称归一化：去空白/括号内容/尾部「店|分店」/连接符 `·•-—_`；地址归一化去行政前缀。
- 弱标识置信度 = `nameSim*0.45 + addressSim*0.25 + distanceScore*0.2 + (categoryMatch?0.1:0)`；
  `distanceScore`：`≤100m→1`，`≤1000m→0.5`，否则 `0`；结果四舍五入 3 位。
- 强标识：`licenseNo` 完整一致 /（`phone` 完整一致 且 `nameSim≥0.9`）/ `platformMerchantId` 一致 → 基础 1.0；
  **坐标齐全且距离 >1000m 时封顶 0.919**（不自动合并）。脱敏值（含 `*`）不得作为强标识。
- 门槛：`≥0.92` 自动合并；`0.70–0.92` 人工裁决冻结双方；`<0.70` 不合并。
- 权威在服务端：前端 `utils/entity.js` 仅用于离线展示，返回值须与 `runtime.js:computeConfidence` 逐字段一致。

### 7.5 新增页面与导航（lead 写 app.json；页面实现归 miniapp-ui）
| 页面路径 | 作用 | 归属 |
|---|---|---|
| `pages/search/search` | 关键词搜索商家（接 searchMerchants） | miniapp-ui |
| `pages/favorites/favorites` | 我的收藏（接 getFavorites） | miniapp-ui |
| `pages/share/share` | 分享结果海报（Canvas 绘制，不依赖外部图片） | miniapp-ui |
| `pages/pricewatch/pricewatch` | 降价提醒列表（接 getPriceWatchList + watchPrice 取消） | miniapp-ui |

- nav.js 增加 `toSearch()/toFavorites()/toShare(id)/toWatch()`（shared-utils 写域），统一编码。
- 首页定位条「聚会工具箱」→ toShare；搜索图标 → toSearch；mine「我的收藏」→ toFavorites；detail 增「降价提醒」→ toWatch。
- 新页面一律实现 loading/empty/error 三态（§6.3）。

### 7.6 身份/领券/收藏权威口径（修 F1/F3/F4）
1. **身份**：storage 分键存真实 id（`goeat_openid_real`）与 mock id（`goeat_openid_mock`）；云不可用且存在上次真实 id 时**复用真实 id**，禁止生成新 mock 覆盖。mock 仅在从未取得真实 id 时使用，且前缀 `mock-openid-`。
2. **领券**：`services/cloud.js` 与云端 `claimCoupons` 均须校验三条件：openid 非空 + `autoClaimEnabled===true`（默认关）+ 服务端渠道授权；客户端自报 authorizedChannels 不采信。mock 券的 `code` 一律不得出现在返回体。
3. **收藏**：本地镜像统一为「id→true」对象形态（`goeat_favorites`），页面读取按对象；服务端 `favoriteStore`（Set）为真值，有云时以 `getFavorites` 为准。
4. **夹具**：`services/fixtures.js` 由 `data/fixtures/*.json` 原样内联，`merchants.data.total` 必须为 20；新增夹具自洽测试逐字段比对。

### 7.7 埋点事件白名单（14 事件，trackEvent 只接受这些）
`app_launch`, `scene_select`, `spin_start`, `spin_result`, `merchant_view`, `compare_view`, `best_price_click`, `coupon_auto_claimed`, `coupon_claim`, `favorite_toggle`, `filter_apply`, `search_query`, `share_click`, `price_watch_subscribe`。
- 埋点失败静默、不阻断业务；params 敏感字段剔除（§1.5）。

### 7.8 设计系统与共享工具（收敛重复实现）
- `app.wxss` 建立 6 级字阶（24/28/32/40/48/56rpx）与 8rpx 间距基数；语义色分工：暖橙/金=决策价格、`#4361EE`=比价信任、`#06B6A4`=省钱券、gold `#F59E0B`=最优徽章；正文对比度 ≥4.5:1。
- `services/util.js` 为唯一枚举/格式化/白名单实现：`formatDistance`/`formatPrice`/`platformName`/`sourceName`/`bindStateName`/`claimStateName`/`isAllowedUrl`/`trackLabel`；`isAllowedUrl` 增「夹具占位 `example.com`」为可配置白名单（默认放行，供离线比价深链）。
- 页面禁止硬编码主题色与内联距离格式化；一律引用令牌与 util 函数。
- `trustLevel` 统一显示为 `L{n}`；`rejected` 统一译「已拒绝」。

**app.wxss 权威令牌表（ui-core 在 app.wxss 定义，所有页面引用，禁止另起别名）**：
```
字阶：--text-xs:24rpx; --text-sm:28rpx; --text-md:32rpx; --text-lg:40rpx; --text-xl:48rpx; --text-2xl:56rpx;
间距：--space-1:8rpx; --space-2:16rpx; --space-3:24rpx; --space-4:32rpx; --space-5:40rpx;
品牌：--primary:#FF6B35; --primary-2:#FF8A4C; --primary-50:#FFF4ED; --primary-600:#E85D2A; --primary-700:#C2410C;
语义：--color-trust:#4361EE; --color-save:#06B6A4; --color-gold:#F59E0B;
文本：--ink:#1F2430; --ink-2:#6B7280; --ink-3:#9BA3AF(仅装饰,禁用于正文);
表面：--bg:#FFF7F0; --card:#FFFFFF; --line:#F0E6DC;
```
正文最小字号 ≥`--text-sm`，正文颜色 ≥`--ink-2`（对比度 ≥4.5:1），`--ink-3` 仅图标/装饰。触控区 ≥88rpx。

---

## 8. v2.0 增量口径（2026-12-10，登录体系 / 渠道授权 / 定位 / 真实数据）

> 用户 2026-12-10 授权「开发和实现以上所有功能，版本定位 2.0」，并确认四项前提：
> ①登录=微信(getOpenid)+手机号(getPhoneNumber，待用户完成微信认证后启用真机)；
> ②定位=wx.getLocation 取经纬度，逆地理编码走自有后端解析；
> ③比价渠道=走自有后端聚合接口；④商家=自有后端 API，全部真实数据。
> 本章在 v1.4 冻结基础上增量，§1–§7 未被覆盖者继续有效。

### 8.0 硬约束（v2.0 一切实现的红线）
1. **真实数据不得伪造**：后端接口/凭据未就绪前，只交付「适配层接口定义 + 状态机 + 降级态 UI + 架构骨架」；严禁把 fixtures/mock 标成真实数据冒充已接入。
2. **数据源标识强制**：凡商家/比价/定位解析响应，必须带 `source:'real'|'fixture'`；前端展示真实链路前须确认 `source==='real'`，否则显示降级标记「体验数据」。
3. **凭据服务端持有**：手机号解密、开放平台授权、后端 API 鉴权凭据一律在云函数/自有后端，前端/小程序包不持有 Secret。
4. **身份/渠道/单位取服务端**：openid 取 `wx.cloud.getWXContext().OPENID`；渠道授权状态、手机号绑定关系以服务端为真值；客户端自报一律不采信。

### 8.1 登录体系
- **微信登录**：沿用 §6.1 `services/auth.js.getOpenid()`（globalData→云函数→稳定 mock，5min TTL，真实/mock 分键）。不改动既有降级语义。
- **手机号登录**：新增 `<button open-type="getPhoneNumber" bindgetphonenumber>`（mine 页），拿到 `code` 后走云函数 `getPhoneNumber`（`cloud.openapi.phonenumber.getPhoneNumber({code})` 解密，依赖微信认证）。
  - `services/auth.js` 新增 `getPhone(code)` → `{state:'bound'|'auth_required'|'failed', phoneMask?}`；未认证或失败一律 `state:'auth_required'`，**绝不生成假手机号**。
  - 绑定关系：云函数 `bindPhone` 以 openid 为键服务端存储，返回脱敏 `phoneMask`（前 3 后 4，中间 `****`）。
- **用户资料聚合**：云函数 `getProfile` → `{openid, phoneMask?, channels:ChannelAuthState[], locationConsent:boolean}`；mine 页统一展示。

### 8.2 渠道授权状态机
- 状态枚举（冻结）：`unauthorized | authorizing | authorized | denied | expired`。
- 授权走自有后端聚合接口：云函数 `channelAuthState` 读状态、`startChannelAuth` 发起引导并返回后端授权地址/说明；前端只展示状态与引导，不持有凭据。
- 五平台：`dianping | meituan | taobao | douyin | kuaishou`，沿用 §7.8 `platformName` 枚举。
- 未授权/后端未就绪时：`state:'unauthorized'` 或 `'expired'`，页面显示「去授权」引导；比价数据保持「暂无数据」降级，**不得伪造报价**。

### 8.3 定位
- `app.json` 增 `requiredPrivateInfos:["getLocation"]`（lead 写域）；`permission.scope.userLocation.desc` 文案说明用途。
- 新增 `services/location.js`（shared-utils 写域）：
  - `getPosition()` → `{latitude,longitude}`（wx.getLocation type gcj02）；用户拒绝/失败 → `{denied:true}` 降级，不抛错。
  - `resolveLocation({latitude,longitude})` → 调云函数 `reverseGeocode`（自有后端代理）→ `{address,city,district,nearbyMerchantIds?,source,degraded?}`；失败降级 `{address:'定位解析暂不可用',degraded:true,source:'fixture'}`。
- 定位仅取经纬度；逆地理编码/POI 一律走自有后端，不在前端拼第三方 key。

### 8.4 真实商家数据代理
- 云函数 `merchantProxy`（自有后端 API 代理）：入参 `{action,params}`，返回 `{source:'real'|'fixture',data}`；后端不可达时降级 fixture 并**强制标 `source:'fixture'`**。
- `services/cloud.js` 为 v2.0 全部新接口补 shim 降级实现，结构与云端一致、同样带 `source` 标识。
- 既有 `getMerchants`/`comparePrices` 在真实链路接通前保持 §7 口径；接通后由 `merchantProxy` 覆盖，前端按 `source` 切换展示。

### 8.5 新增云函数接口（v2.0，签名冻结；统一经 generate.js 生成并纳入 ALL_FUNCTIONS）
| id | 入参 data | 返回 data | 关键规则 |
|---|---|---|---|
| `getPhoneNumber` | `{code}` | `{phone,countryCode}` | code 来自 button；cloud.openapi 解密；需认证；未认证返回 `{code:503,message:'authentication required'}` |
| `bindPhone` | `{openid,code}` | `{bound:boolean,phoneMask:string}` | 服务端绑定；phone 脱敏；openid 取上下文不采信入参 |
| `getProfile` | `{openid}` | `{openid,phoneMask?,channels:ChannelAuthState[],locationConsent:boolean}` | 聚合只读 |
| `channelAuthState` | `{openid}` | `{list:Array<{platform,state,authorizedAt?}>}` | 读后端授权真值；state ∈ §8.2 |
| `startChannelAuth` | `{openid,platform}` | `{state:'authorizing',authUrl?,message?}` | 后端授权引导；不持有凭据 |
| `reverseGeocode` | `{latitude,longitude}` | `{address,city,district,nearbyMerchantIds?,source,degraded?}` | 自有后端代理；失败降级放行 |
| `merchantProxy` | `{action,params}` | `{source:'real'\|'fixture',data}` | 自有后端商家 API 代理；降级强制标 fixture |

> 上述为**小程序侧期望签名**，用户提供自有后端文档后在适配层映射，不改前端调用约定；如后端契约冲突由 lead 升位协调。

### 8.6 v2.0 写域（互斥，单一源）
| 智能体 | 独占写作用域 | 承担 |
|---|---|---|
| cloud-be | `cloudfunctions/**` | B 线云函数 7 条缺陷 + A 线新 handler（§8.5）+ generate.js 生成回读 |
| shared-utils | `services/**`、`utils/**` | B 线服务层 4 条缺陷 + A 线 auth/providers/location/cloud 适配层骨架 |
| ui-work | `pages/**` | A 线登录/授权/定位引导页面骨架 + B 线页面层缺陷（审计返回后） |
| lead | `CONTRACT.md`、`app.json`、`tests/**`、`docs/**` | §8 契约、定位声明、测试扩展、集成验收 |

> **`_shared/runtime.js` 与 `services/cloud.js` 为单一源**：B 线修复与 A 线新增由同一 agent 一次性完成，禁止拆分并行造成同文件写冲突。

### 8.7 B 线审计缺陷清单（纳入 v2.0 一并修，只读取证已复现）
**云函数层（均在 `_shared/runtime.js`，改后 generate 回读 21 个 index.js）**：
- P1-1 `favoriteStore` 存 Set，云 DB 开启后序列化成 `{}`、hydrate 回填无 `.has/.size` → 收藏损坏/500；改为 Set/Map 显式编解码或数组化。
- P1-2 `bindPlatformEntry` 对无主/未认领主体无守卫，`getOrBuildEntity` 凭空建主体 → 任意 openid 可挂深链；仅允许 `claimState==='claimed'` 且 owner 一致，否则 403，禁止 bind 路径自动建主体。
- P2-3 `trackEvent` 敏感字段仅过滤顶层，嵌套 `meta.code/phone` 泄漏入库；递归过滤或白名单浅拷标量。
- P2-4 `upsertMerchantProfile` 的 `claimed` 分支不可达（无审核通过流转）→ 认领后资料永不可改；补审核流转或放宽为 `pending_review/claimed` 且 owner 一致。
- P2-5 `recordHistory` 省略 time 时幂等键与写入 time 不一致 → 重复写；先生成最终 time 再构造幂等键。
- P2-6 所有 index.js 从不调用 `hydrate` → 冷启动数据丢失；generate 入口模板对相关 store 先 `await hydrate`（幂等、失败静默）。
- P3-7 `checkContent` 把 `suggest:'review'` 判为硬失败 → 误拦；`review` 视同降级放行，仅 `risky` 拦截。

**服务层**：
- P1-1 `utils/entity.js` 权重/distanceScore/nameSim/decision 枚举与 §7.4 `runtime.js:computeConfidence` 漂移 → 离线误判「自动合并」绕过距离防线；逐字段对齐并同步 `tests/test_entity.js`。
- P1-2 `services/cloud.js:shimGetMerchants` 无状态过滤/limit 封顶/伪造 bindings/多余字段/无 auto 去重 → shim↔云分叉；对齐 §7.3 并扩展 parity 用例。
- P1-3 `shimClaimCoupons` 无幂等 → 降级态重复领券；本地幂等账本 + 价格缓存失效 + parity 用例。
- P2-4 `comparePrices` shim 的 quote 多 `rating` 字段；移除或云端补齐二选一，收紧 parity 全字段比对。

**页面层（11 页只读审计已返回，P1×1、P2×7）**：
- P1-1 首页「聚会工具箱」`onToolsTap` 不传 id → `share?id=`，share 页读 `app.globalData.activeMerchant`（全仓从未写入）→ 恒空态；R4 分享海报从唯一入口 100% 不可达。`finishSpin` 写 `app.globalData.activeMerchant` 且 `onToolsTap` 传 id，或 detail 提供带 id 入口，同步契约口径。
- P2-1 分享页 `onSavePoster` 仅 toast，无 Canvas，与 §7.5「Canvas 绘制海报」漂移；接 Canvas 2D + `canvasToTempFilePath` + `saveImageToPhotosAlbum`，或改按钮文案使行为一致。
- P2-2 `pages/pricewatch/pricewatch.js:40-73` load 无 `_seq` 竞态序号；加序号守卫，废弃过期响应。
- P2-3 `pages/compare/compare.js:77-116` load 与 `:120-127` loadMerchantName 无 `_seq`；分别加序号校验。
- P2-4 设计令牌漂移：`index.wxss:7,9,16,18,19,24,30,32,34,42-44`、`filter.wxml:26` slider activeColor、`filter.wxss:6,10`、`compare.wxss:11,19,22,23-24`、`reason.wxss:4,5,7` 硬编码主题色/低于 `--text-sm` 字号；令牌化（compare.wxss:17 渠道品牌色为契约保留，不动）。
- P2-5 首页定位条 `index.wxml:5`/`index.js:271-278` 假可点（仅 toast）；A 线接真实定位后落地，未接通前改为不可点或明确标「演示位置」。
- P2-6 `pages/filter/filter.js:50` 硬编码路由 `pages/merchant/list/list`；改用 `nav.PAGES.merchantList` 去前导斜杠比较。
- P2-7 `pages/compare/compare.js:144-174` onWatchPrice 阈值仅校验 >0，未校验 < 当前最优价；补 `threshold < bestPrice` 校验。

**lead 裁决（2026-12-10，P1-2 × P2-4 claimState 张力）**：取证 runtime.js:1048-1104，`claimMerchant` 只置 `pending_review`、全仓无 `pending_review→claimed` 审核流转，若 bind 仅允许 `claimed` 则全量失效。裁决：`bindPlatformEntry` 与 `upsertMerchantProfile` 的归属守卫统一放宽为 `claimState ∈ {pending_review, claimed}` 且 owner 一致（owner 取 `entity.ownerOpenid || claimRequest.openid`，须等于调用方 openid）；仍拒绝 `unclaimed`/`suspended`，仍禁止 bind 路径自动建主体（entity 不存在返回 404，绝不 `getOrBuildEntity` 凭空建）。理由：P1-2 安全核心是「owner 一致 + 不自动建主体」，保留即达越权防护；骨架阶段不引入 `approveClaim`（审核角色权限模型属 §8.8 未决项，易引入新越权面）。演进留白：真实审核后台就绪后由 lead 升位契约为「仅 claimed + reviewClaim 审核流转」收紧。

**核查通过（勿重复上报）**：11 页 WXML 事件 handler 全部已定义、导航 0 直跳全经 nav.js、异步页三态齐全、身份统一 auth.js、埋点经 track.js 无敏感字段、wallet autoClaimEnabled 与 shim 口径一致。

### 8.8 未决项（阻断真实链路，需用户提供；不阻断骨架交付）
1. 自有后端 API 地址、鉴权方式、商家/比价聚合/逆地理编码接口文档（用户承诺提供）。
2. 微信认证完成进度（`getPhoneNumber` 真机依赖）；认证前手机号登录保持 `auth_required` 降级。
3. 手机号↔openid 绑定关系的权威存储位置（自有后端 or 云数据库）。

---

## 9. v2.0 自有后端服务契约（2026-12-10，真实数据链路的服务端实现）

> 用户 2026-12-10 追加授权：并行开发 ①五平台比价后端服务及接口 ②商家体系后端服务及接口（商家从五平台取）③分析其余需后端的能力并开发。
> 本章定义 `backend/` 自有后端服务的写域、接口签名与数据口径，是三个后端 agent 的唯一依据。
> 与 §8 的关系：§8 定义小程序侧云函数 handler 的期望签名（前端调用约定）；本章定义自有后端服务的真实实现与适配器。云函数通过环境变量 `BACKEND_BASE_URL` 代理到这些服务；后端不可达时云函数保持 §8 降级。

### 9.1 目录布局与写域（互斥）
| 服务 | 独占写域 | agent |
|---|---|---|
| 五平台比价服务 | `backend/price-service/**` | be-price |
| 商家体系服务 | `backend/merchant-service/**` | be-merchant |
| 其余能力服务 | `backend/` 下除上述两者外的新子目录 + `backend/README.md` | be-extra |

- 各服务**自包含**，不建 `backend/common` 共享目录（避免写冲突）；算法重复时各自内联实现或只读 `require('../../data/fixtures/*.json')`，禁止跨服务写。
- 三个后端写域与已在跑的三个小程序 agent（cloudfunctions / services+utils / pages）完全隔离。

### 9.2 通用约定
- **零依赖** Node.js（`node:http` + 内置模块），每服务一个 `server.js` + 启动脚本；端口走 `PORT` 环境变量（默认 price=3101、merchant=3102）。不新增 npm 依赖。
- 响应包络 `{code:0,data}` / `{code:非零,message}`，与 §1.1 一致。
- **source 标识强制**：所有涉及真实数据的响应在 `data` 内带 `source:'real'|'fixture'`；降级必须标 `source:'fixture'` 且 `degraded:true`。
- **凭据服务端持有**：平台 API Key/Secret、微信认证凭据、地图 key 一律环境变量注入；代码/日志/响应不得出现明文。
- **适配器模式**：每个平台一个 adapter 模块，统一 `fetchQuote({keyword,merchantId})`；无凭据/未授权返回 `{available:false,reason:'no_credentials'|'not_authorized',degraded:true}`，**绝不发起未授权请求、不爬取、不伪造数据**。
- **降级数据源**：只读 `data/fixtures/*.json`；外部不可达时降级 fixtures 并强制 `source:'fixture'`。

### 9.3 比价服务 price-service（写域 `backend/price-service/**`）
| 方法 | 路径 | 入参 | 返回 data |
|---|---|---|---|
| GET | `/health` | - | `{ok:true,service:'price',ts}` |
| GET | `/api/quotes` | `merchantId`,`keyword?` | `{list:PriceQuote[],source,degraded}` |
| GET | `/api/compare` | `merchantId` | `merchantPriceSummary`（§2.4 服务端重算）+ `{source,degraded}` |
| GET | `/api/channels/state` | `openid?` | `{list:Array<{platform,state,authorizedAt?}>}`，state ∈ §8.2 |
| POST | `/api/channels/authorize` | `openid`,`platform` | `{state:'authorizing',authUrl?,message?}` |
| GET | `/api/channels/platforms` | - | 五平台枚举与能力声明 |
规则：
- 五平台 adapter：`dianping|meituan|taobao|douyin|kuaishou`，统一接口；**固定五渠道顺序，缺失 `null` 占位**。
- `/api/compare` 服务端重算：`afterCouponPrice=max(price-couponFaceValue,0)`；最优价=券后最低、并列先比有券再比评分；`marketAvgPrice`=有报价 price 算术平均；`maxSaving=max(price)-bestPrice`；`savingRate` 1 位小数百分比字符串；`stale`=任一报价 updatedAt>30min；`needsCheck=true` 不参与最优价竞争。公式与 §2.4 / sufood `api.contract.json` v1.1.0 一致，前端不重算。
- 无凭据/未授权时返回 fixture 报价并**强制** `source:'fixture',degraded:true`；绝不返回伪造的 `source:'real'`。

### 9.4 商家服务 merchant-service（写域 `backend/merchant-service/**`）
依赖：price-service（环境变量 `PRICE_SERVICE_URL`，默认 `http://127.0.0.1:3101`）。用户明确「商家从五平台取」。
| 方法 | 路径 | 入参 | 返回 data |
|---|---|---|---|
| GET | `/health` | - | `{ok:true,service:'merchant',ts}` |
| GET | `/api/merchants` | `scene?`,`keyword?`,`limit?`,`offset?` | `{list:Merchant[],total,source,degraded}` |
| GET | `/api/merchants/:id` | - | `Merchant`（§2.1） |
| GET | `/api/merchants/:id/sources` | - | `{list:MerchantSource[]（§2.2）,total,source,degraded}`（包络，承载 source/degraded；云函数代理原样透传 data，见 §9.1） |
| GET | `/api/search` | `keyword`,`scene?`,`limit?`,`offset?` | `{list,total,source,degraded}` |
规则：
- 商家主体由五平台聚合生成：调 price-service 拿平台数据 → 结合 `merchant-sources.json` 的 `platformMerchantId/name/address/lat/lng` 做实体解析；实体解析/去重口径与 §7.4 一致（弱标识权重、强标识 0.919 封顶、≥0.92 自动合并 / 0.70–0.92 冻结 / <0.70 不合并），服务端重算、权威在服务端。
- 状态过滤：`status==='休息中'` 不进营业列表（与云端 getMerchants 一致）；limit 默认 12、上限 20。
- Merchant 字段集严格按 §2.1，不额外注入字段。
- price-service 不可达时降级 fixtures 并强制 `source:'fixture',degraded:true`。

### 9.5 其余后端能力（be-extra 分析后开发，写域 `backend/` 下除 price/merchant 外新子目录）
用户 v2.0 需求（§8）中，除比价与商家外的候选后端能力（be-extra 先分析哪些真正需要、再开发）：
- 手机号解密与绑定（§8.1，依赖微信认证凭据）
- 渠道授权回调与凭据托管（§8.2）
- 逆地理编码代理（§8.3，依赖地图 key）
- 用户资料聚合（§8.1 getProfile）
- 埋点聚合 / 内容安全（§7.2 getAnalytics/checkContent）
约束：
- 与 §8 云函数 handler 对接：云函数通过 `BACKEND_BASE_URL` 代理到这些服务，云函数侧骨架由 v2-cloud agent 负责，双方通过 §8.5 签名对接，**不互相改写域**。
- 未取得凭据者一律适配器占位 + 降级，不发起未授权请求、不伪造真实数据。
- 分析结论与开发清单写入 `backend/README.md`（be-extra 写域）；若发现需改 §8 云函数签名或其他服务接口，**只报 lead，不越界改**。

### 9.6 对接与验收口径
- 后端服务不直接暴露给小程序；只经云函数转发。云函数 `BACKEND_BASE_URL` 未配置/不可达时保持 §8 降级。
- 数据口径以服务端（backend + 云函数）重算为准，前端只读展示。
- 每服务交付门禁：`node --check` 全通过、`/health` 可访问、核心接口用 curl 按契约验过、source 标识与降级路径正确、无明文凭据、无伪造真实数据；三个服务写域互不重叠（git status 核对）。
