# consent-service 验证证据（be-consent-svc）

日期：2026-12-10。本机 Node v20.20.2（json 降级）/ v22.23.5（sqlite，无 flag 可用，模拟服务器）。
所有临时端口与 DB 路径均在 `/tmp`，未写入仓库、未污染 git 工作区。

## 1. 静态检查

```
$ node --check backend/consent-service/server.js && echo CHECK_OK
CHECK_OK
$ sh -n backend/consent-service/start.sh && echo SH_OK
SH_OK
$ /Users/loganyang/.nvm/versions/node/v22.23.5/bin/node --check backend/consent-service/server.js && echo CHECK_OK_v22
CHECK_OK_v22
```

## 2. 本机降级模式（Node20 → json）实测 — 端口 32805

启动：`PORT=32805 HOST=127.0.0.1 GOEAT_DB_PATH=/tmp/.../goeat-consent.db node backend/consent-service/server.js`
日志：`[consent-service] listening on http://127.0.0.1:32805 (store=json, source=fixture, degraded=true)`

关键 curl 输出：

| # | 请求 | 输出（节选） |
|---|---|---|
| 1 | `GET /health` | `{"code":0,"data":{"ok":true,"service":"consent","ts":1796889161190}}` |
| 2 | `GET /api/state?openid=tester001` | 五平台全 `unauthorized`；`source:'fixture',degraded:true` |
| 3 | `POST /api/authorize {openid:tester001,platform:dianping,choice:grant}` | `{"code":0,"data":{"platform":"dianping","state":"authorized","authorizedAt":"2026-12-10T07:52:41.206Z",...}}` |
| 4 | `POST /api/authorize {...,platform:meituan,choice:deny}` | state=`denied` |
| 5 | `GET /api/state?openid=tester001` | dianping=authorized(+authorizedAt)、meituan=denied、其余三平台 unauthorized |
| 6 | `POST /api/authorize platform:'unknown'` | `http=400 {"code":400,"message":"invalid_platform"}` |
| 7 | `POST /api/authorize choice:'maybe'` | `http=400 {"code":400,"message":"invalid_choice"}` |
| 8 | `POST /api/revoke {openid:tester001,platform:dianping}` | state=`denied` |
| 9 | `POST /api/expire {openid:tester001,platform:taobao}` | state=`expired` |
| 10 | `GET /api/state?openid=tester001`（最终） | dianping=denied、meituan=denied、taobao=expired、douyin/kuaishou=unauthorized |
| 11 | `GET /api/state?openid=tester002` | 另一 openid 五平台全 unauthorized（数据隔离） |

JSON 落盘内容（原子 rename，键为 openid→platform）：
`{"tester001":{"dianping":{...,"state":"denied",...},"meituan":{...,"state":"denied",...},"taobao":{...,"state":"expired",...}}}`

## 3. JSON 持久化跨重启（Node20）— 端口 32806

写入 `douyin=authorized` → 停服 → 同 DB 路径重启 → 查询：

`{"code":0,"data":{"list":[...,{"platform":"douyin","state":"authorized","authorizedAt":"2026-12-10T07:52:47.091Z"},...],"source":"fixture","degraded":true}}`

结论：JSON 降级模式持久化有效，`authorizedAt` 跨重启保留。

## 4. 纯内存降级（目录不可写）— 端口 32807

构造 `GOEAT_DB_PATH=/tmp/.../blocked.db/nested/goeat.db`（父级是文件，mkdir 必失败）。
日志：`[consent-service] listening on http://127.0.0.1:32807 (store=memory, source=fixture, degraded=true)`
`POST /api/authorize {openid:mem,platform:kuaishou,choice:grant}` → `state:'authorized'`；
`GET /api/state?openid=mem` → kuaishou=authorized，其余 unauthorized。
结论：三种后端逐方法语义一致，不可写时自动退内存，服务不崩。

## 5. sqlite 真值模式（Node22，无 flag）— 端口 32808

```
$ node22 -e "const {DatabaseSync}=require('node:sqlite');new DatabaseSync(':memory:').exec('create table t(a)');console.log('node:sqlite OK no flag')"
node:sqlite OK no flag
```

日志：`[consent-service] listening on http://127.0.0.1:32808 (store=sqlite, source=real, degraded=false)`
（注：Node22 会打印 SQLite experimental warning，属上游正常提示，非错误。）

`POST /api/authorize {openid:sq,platform:meituan,choice:grant}` →
`{"code":0,"data":{"platform":"meituan","state":"authorized","source":"real","degraded":false,"authorizedAt":"2026-12-10T07:52:57.405Z"}}`

`GET /api/state?openid=sq` → meituan=authorized，其余 unauthorized，`source:'real',degraded:false`。

落盘：`goeat-consent.db` 12288 字节（sqlite 表 `channel_consents`，主键 `(openid,platform)`）。
重启后查询：`meituan=authorized` 且 `authorizedAt` 原值保留。
结论：Node22 sqlite 路径可用、持久化有效、无伪造真值。

## 6. 契约符合性自检

- 五平台枚举与 runtime.js `ALL_CHANNELS` / auth-service / price-service 一致：`dianping|meituan|taobao|douyin|kuaishou`。
- state 仅取 §8.2 冻结枚举，库内越界值经 `normalizeState` 回落 `unauthorized`。
- grant 才写 authorized + authorizedAt；deny/revoke 写 denied；expire 写 expired；无记录全 unauthorized，不伪造 authorized。
- 包络 `{code:0,data}` / `{code:非零,message}`；非法 platform/choice/openid/JSON/超大 body 均 400。
- openid 不进日志（日志仅含监听地址与存储模式）；请求体 16KiB + 5s 读超时；server request/headers/keepalive 超时有界。
- 写域仅 `backend/consent-service/**`；未修改 price/auth/data/cloudfunctions/CONTRACT/tests/页面；未 git add/commit/push。
