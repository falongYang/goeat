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
