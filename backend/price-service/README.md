# goeat · 五平台比价后端服务（price-service）

零依赖 Node.js（`node:http` + 内置模块）实现的五平台比价服务，契约依据 `CONTRACT.md` §9.2 / §9.3 / §2.4 / §8.2。

## 目录结构（自包含，独占写域 `backend/price-service/**`）

```
backend/price-service/
├── server.js            # HTTP 入口，全部路由
├── constants.js         # 渠道常量/env 变量名/阈值/端口
├── fixtures.js          # 只读 data/fixtures/*.json（降级数据源）
├── pricing.js           # §2.4 服务端重算 computePriceSummary
├── channels.js          # §8.2 渠道授权状态机
├── adapters/
│   ├── index.js         # 五平台聚合入口
│   ├── base.js          # 统一守卫基类（凭据判定）
│   ├── dianping.js      # 大众点评
│   ├── meituan.js       # 美团
│   ├── taobao.js        # 淘宝
│   ├── douyin.js        # 抖音
│   └── kuaishou.js      # 快手
└── README.md
```

## 启动

```bash
cd /Users/loganyang/project_idea/goeat/backend/price-service
node server.js
```

端口走 `PORT` 环境变量，默认 `3101`：

```bash
PORT=3101 node server.js
```

零 npm 依赖，无需 `npm install`。`node --check` 静态检查：

```bash
for f in $(find . -name '*.js'); do node --check "$f" || exit 1; done
```

## 环境变量（凭据仅服务端持有，绝不写入代码/日志/响应）

| 平台 | API Key 变量 | API Base 变量 | 授权地址变量 |
|---|---|---|---|
| 大众点评 | `DP_API_KEY` | `DP_API_BASE_URL` | `DP_AUTH_URL` |
| 美团 | `MT_API_KEY` | `MT_API_BASE_URL` | `MT_AUTH_URL` |
| 淘宝 | `TB_API_KEY` | `TB_API_BASE_URL` | `TB_AUTH_URL` |
| 抖音 | `DY_API_KEY` | `DY_API_BASE_URL` | `DY_AUTH_URL` |
| 快手 | `KS_API_KEY` | `KS_API_BASE_URL` | `KS_AUTH_URL` |

- 无凭据的 adapter 返回 `{available:false, degraded:true, reason:'no_credentials'}`，绝不发起未授权网络请求、不爬取。
- 当前 v2.0 平台 API 文档尚未提供：即便配置了凭据，adapter 也返回 `reason:'not_authorized'`，保持不触网/不伪造。
- 所有聚合响应强制 `source:'fixture'` + `degraded:true`；真实链路就绪后由 adapter 返回真实报价方可标 `source:'real'`。
- `PORT`：服务监听端口，默认 3101。

## HTTP 接口

响应包络：成功 `{code:0,data}`，失败 `{code:非零,message}`。

| 方法 | 路径 | 入参 | data |
|---|---|---|---|
| GET | `/health` | - | `{ok:true,service:'price',ts}` |
| GET | `/api/quotes` | `merchantId`,`keyword?` | `{list:PriceQuote[],source,degraded}` |
| GET | `/api/compare` | `merchantId` | `merchantPriceSummary`（§2.4 重算）+ `{source,degraded}` |
| GET | `/api/channels/state` | `openid?` | `{list:Array<{platform,state,authorizedAt?}>}`，state ∈ §8.2 |
| POST | `/api/channels/authorize` | `{openid,platform}` | `{state:'authorizing',authUrl?,message?}` |
| GET | `/api/channels/platforms` | - | 五平台枚举与能力声明 |

### `/api/compare` 的 data 字段（供 be-merchant / 云函数对接）

```
{
  merchantId,
  quotes: PriceQuote[5],      // 固定五槽，缺失 null；逐条重算 afterCouponPrice
  bestQuote: PriceQuote|null,
  bestPrice: number|null,     // bestQuote.afterCouponPrice
  marketAvgPrice: number,     // 有报价 price 算术平均，2 位小数
  maxSaving: number,          // max(price) - bestPrice，2 位小数
  savingRate: string,         // 1 位小数百分比，分母 = max(price)
  stale: boolean,             // 任一报价 updatedAt > 30min
  noData: boolean,
  source: 'fixture',          // 未接入真实 API 前恒为 fixture
  degraded: true
}
```

`/api/quotes` 的 `data.list` 为**固定五槽** `PriceQuote[]`（缺失 `null` 占位），逐条经服务端重算 `afterCouponPrice=max(price-couponFaceValue,0)`，并带 `source:'fixture'`、`degraded:true`。

## 渠道状态机（§8.2）

冻结枚举：`unauthorized | authorizing | authorized | denied | expired`。真实后端授权未接入前，所有渠道一律 `unauthorized`，不伪造 `authorized` 真值。`POST /api/channels/authorize` 仅返回引导信息，不持有凭据、不触网。

## 对接说明

- 本服务不直接暴露给小程序；云函数经 `BACKEND_BASE_URL` 代理（默认价格服务地址 `http://127.0.0.1:3101`）。
- 商家服务（be-merchant）通过 `PRICE_SERVICE_URL`（默认 `http://127.0.0.1:3101`）调用 `/api/quotes`、`/api/compare` 聚合五平台数据。
- 夹具只读：降级数据来自 `data/fixtures/quotes.json`、`coupons.json`、`merchants.json`，本服务不写这些文件。
