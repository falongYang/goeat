# consent-service — 渠道授权真值服务（be-consent-svc）

写域：`backend/consent-service/**`（互斥，不修改其他目录）。

## 定位

price-service 的 `/api/channels/*` 是**引导态**（内存 Map，冷启动丢失）。本服务提供**登录后用户明确选择授权/拒绝的持久化真值**，解决「五平台授权由小程序用户登录后选择是否授权」缺少真值服务的问题。

- 绝不伪造 `authorized` 真值：只有 `/api/authorize  choice=grant` 才写 `authorized`；未记录一律 `unauthorized`。
- state 只取 §8.2 冻结枚举 `unauthorized | authorizing | authorized | denied | expired`；platform 只取五平台枚举。
- openid 不打印、不落日志；日志仅含监听地址与存储模式。

契约依据：CONTRACT.md §8.0.4 / §8.2 / §8.5 / §9.2 / §9.5。

## 端口与环境变量

| 项 | 默认 | 说明 |
|---|---|---|
| `PORT` | `3205` | 服务端口（新服务，与 3101/3102/3201/3202/3203 不冲突） |
| `HOST` | `0.0.0.0` | 监听地址，公网可达；可覆盖 |
| `GOEAT_DB_PATH` | `./data/goeat-consent.db` | 服务器应设 `/opt/goeat/data/goeat-consent.db` |

## 持久化分层（逐方法语义一致）

| 运行环境 | 模式 | source | degraded | 存储 |
|---|---|---|---|---|
| Node22+（有 `node:sqlite`，无需 flag） | `sqlite` | `real` | `false` | `channel_consents(openid,platform,state,authorizedAt,ts)`，主键 `(openid,platform)` |
| Node20 或 sqlite 不可用 | `json` | `fixture` | `true` | 同目录 `.json` 文件（`/x/goeat-consent.db` → `/x/goeat-consent.json`），原子 rename 落盘 |
| JSON 目录不可写 | `memory` | `fixture` | `true` | 纯内存 Map（进程重启丢失） |

三种模式对外 API 完全相同；`upsert` 带 `ts` 单调保护（旧写不覆盖新写）；`list` 按平台去重取最新。sqlite 建表/读写失败会逐层回落，不影响服务可用性。

> 注意：`source/degraded` 描述的是**存储持久性**，不是「授权真假」。任何模式下 `authorized` 都只由真实 grant 选择写入，降级模式不伪造授权，只是存储不持久（进程重启可能丢失）。

## 接口表

响应包络：成功 `{code:0,data}`，失败 `{code:非零,message}`。

| 方法 | 路径 | 入参 | 返回 data |
|---|---|---|---|
| GET | `/health` | - | `{ok:true,service:'consent',ts}` |
| POST | `/api/authorize` | `{openid,platform,choice:'grant'\|'deny'}` | `{platform,state:'authorized'\|'denied',authorizedAt?,source,degraded}` |
| POST | `/api/revoke` | `{openid,platform}` | `{platform,state:'denied',source,degraded}` |
| POST | `/api/expire` | `{openid,platform}` | `{platform,state:'expired',source,degraded}` |
| GET | `/api/state?openid=` | query `openid` | `{list:[{platform,state,authorizedAt?}×5],source,degraded}` |

- `authorize` grant → `authorized` 并写 `authorizedAt`（ISO 8601）；deny → `denied`（无 authorizedAt）。
- `revoke` → `denied`；`expire` → `expired`（供授权过期流程）。
- `state` 固定五平台顺序；无记录时五平台全 `unauthorized`，**不伪造 authorized**。
- 非法 `platform` / `choice` / 空 `openid` / 非法 JSON / 超大 body → 400。
- 请求体 16KiB 封顶 + 5s 读超时；server 级 request/headers/keepalive 超时有界。

## 与 price-service 引导态的对接方式（交 lead 集成，不跨写域改动）

- 本服务是授权**真值源**；price-service `/api/channels/state` 是**引导态**，两者格局不同。建议 lead 按以下之一集成：
  1. 云函数 `channelAuthState` 读本服务 `/api/state?openid=` 为真值；`startChannelAuth` 仍走 price-service 引导（返回引导态），用户 grant/deny 后由前端调云函数转发到本服务 `/api/authorize` 落真值。
  2. 或由 price-service 在 `/api/channels/state` 内聚合本服务真值（需 lead 授权 be-price 改动 `/api/channels/state`，本 agent 不跨写域）。
- 环境变量建议：`CONSENT_SERVICE_URL=http://<公网IP>:3205`（云函数代理用），与现有 `BACKEND_*_URL` 命名风格一致。
- 端口 3205 需在云服务器安全组放通（如仅云函数内网访问则按需收敛）。

## 未决项（交 lead 协调）

- 真实开放平台授权回调与 token 凭据托管落点未定（§8.8 未列）；本服务只记录用户选择结果，不持有平台 OAuth 凭据、不触网、不构造带密钥 URL。
- `authorizing` 态由 price-service 引导接口产生，本服务不主动写 `authorizing`（避免把引导态误固化为真值）；如需在授权流程中落 `authorizing`，请 lead 明确语义后再加接口。
