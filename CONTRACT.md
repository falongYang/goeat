# goeat · 冻结接口约定 v1.2（多智能体并行唯一口径源）

> 状态：FROZEN-for-parallel-dev　日期：2026-12-09（v1.3 增量 2026-12-10：getOpenid / provider 适配层 / nav 服务）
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
