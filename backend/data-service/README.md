# data-service（goeat v2.0 权威数据服务）

零依赖 Node http 服务，承载三份需要服务端权威的数据：手机号脱敏绑定、渠道授权状态、埋点聚合。
口径源：`CONTRACT.md` §8.0/§8.1/§8.2/§9.2/§9.5。写域：`backend/data-service/**`（独占）。

## 启动

```bash
sh backend/data-service/start.sh
# 默认 PORT=3204 HOST=0.0.0.0
PORT=3399 HOST=127.0.0.1 GOEAT_DB_PATH=/tmp/goeat.db sh backend/data-service/start.sh
```

## 环境变量

| 变量 | 默认值 | 说明 |
|---|---|---|
| `PORT` | `3204` | 监听端口 |
| `HOST` | `0.0.0.0` | 绑定地址 |
| `GOEAT_DB_PATH` | `./data/goeat.db`（进程 cwd 相对） | sqlite 数据库文件；服务器建议 `/opt/goeat/data/goeat.db` |
| `GOEAT_DATA_JSON` | 与 DB 同目录的 `goeat-store.json` | sqlite 不可用时的 JSON 兜底文件 |

## 存储分层（node20 / node22 双跑）

- **Node22（服务器，v22.23.5）**：原生 `node:sqlite` 的 `DatabaseSync`，**无需** `--experimental-sqlite` flag。服务启动时 `CREATE TABLE IF NOT EXISTS` 三张表，写入走 `INSERT OR REPLACE` 持久化。此时响应 `source:'real', degraded:false`，`/health` 的 `storage:'sqlite'`。
- **Node20（本机，v20.20.2）**：`require('node:sqlite')` 抛 `ERR_UNKNOWN_BUILTIN_MODULE`，被捕获后自动降级为 JSON 文件（`GOEAT_DATA_JSON`），JSON 写失败再降级为纯内存。此时响应 `source:'fixture', degraded:true`，`/health` 的 `storage:'json'|'memory'`。
- 三层均以同一内存 Map 为读源，写穿顺序 sqlite → json → memory；任一层写穿失败静默降一级并补写，逐方法行为完全一致，差异只通过 `source/degraded` 体现。
- 启动时先从可用层 hydrate 内存镜像（重启不丢数据）。

表结构：

```sql
phone_bindings(openid TEXT PRIMARY KEY, phone_mask TEXT, country_code TEXT, ts INTEGER)
channel_consents(openid TEXT, platform TEXT, state TEXT, authorized_at INTEGER, PRIMARY KEY(openid, platform))
analytics(id TEXT PRIMARY KEY, event TEXT, ts INTEGER, openid TEXT, params TEXT)
```

## 接口表

统一包络：成功 `{code:0,data}`，失败 `{code:非0,message}`。

| 方法 | 路径 | 入参 | 返回 data |
|---|---|---|---|
| GET | `/health` | - | `{ok:true,service:'data',ts,storage}` |
| POST | `/api/binding/set` | `{openid,phoneMask,countryCode?}` | `{bound:true,phoneMask,countryCode,source,degraded}`；收到 `phone` 等明文字段直接 `400` |
| GET | `/api/binding/get?openid=` | - | `{bound,phoneMask?,countryCode?,source,degraded}`；未绑定 `{bound:false,source,degraded}` |
| POST | `/api/consent/set` | `{openid,platform,state,authorizedAt?}` | `{platform,state,authorizedAt?,source,degraded}`；非法 platform/state → `400` |
| GET | `/api/consent/get?openid=` | - | `{list:[{platform,state,authorizedAt?}],source,degraded}`，固定五平台顺序，缺失平台 `state:'unauthorized'` |
| POST | `/api/analytics/append` | `{event,ts?,openid?,params?}` | `{appended:true,id,ts,source,degraded}`；params 敏感键写入前 REDACTED |
| GET | `/api/analytics/summary` | - | `{total,events:[{event,count,firstTs,lastTs}],generatedAt,source,degraded}`；**绝不回传 openid / params** |

枚举：
- `platform` ∈ `dianping|meituan|taobao|douyin|kuaishou`（§8.2 冻结顺序）
- `state` ∈ `unauthorized|authorizing|authorized|denied|expired`（§8.2 冻结）
- `source` ∈ `real`（sqlite 持久化成功）| `fixture`（降级）；`degraded = source==='fixture'`

## 安全与降级口径

- **绝不存明文手机号**：`binding/set` 只接受 `phoneMask`（必须含 `**` 且有数字，非纯数字串）；出现 `phone/phoneNumber/plainPhone/mobile/phone_number` 字段整条 `400` 拒收，不落盘、不进日志。
- **查询不回传 openid**：`binding/get` / `consent/get` / `analytics/summary` 均不含 `openid` 字段；埋点 `params` 写入前递归剔除 `phone/openid/secret/token/idcard/...` 等敏感键，summary 完全不暴露 params。
- **不伪造 real**：无 sqlite / 写穿失败一律 `source:'fixture',degraded:true`；不把 fixture 冒充真实数据。
- **有界**：body ≤ 64KB；请求 10s / 头 11s / keepalive 5s 超时；`params` 深度 ≤ 5、数组 ≤ 50、单字符串 ≤ 256；openid ≤ 128 字符；event ≤ 64 字符。
- **不打印敏感字段**：日志仅启动行（端口 + 存储层），错误路径静默吞掉，不回显上游异常或 body。

## 对接（auth-service）

`backend/auth-service/server.js` 的 bindingStore 优先读写本服务的 `http://127.0.0.1:3204`（可用 `DATA_SERVICE_URL` 覆盖），不可达时回退原有进程内 Map。详见 auth-service 源码头注释与 `backend/deploy/env.example`。
