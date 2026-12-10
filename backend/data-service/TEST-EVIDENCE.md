# be-data-svc 验证证据

日期：2026-12-10（本机 Node v20.20.2，无 `node:sqlite` → data-service 走 JSON 降级层；服务器 Node v22.23.5 自动走原生 sqlite，无需 flag）

工程根：`/Users/loganyang/project_idea/goeat`。所有测试用临时端口，`trap cleanup` 结束后无后台进程残留；`node --check` 与契约测试均只读、不改冻结文件。

---

## 0. 静态检查（全通过）

```
$ node --check backend/data-service/server.js        → exit=0 OK
$ node --check backend/auth-service/server.js        → exit=0 OK
$ bash -n backend/data-service/start.sh              → exit=0 OK
```

---

## 1. data-service `/health`

```
$ PORT=3399 HOST=127.0.0.1 GOEAT_DB_PATH=/tmp/ev-3399.db GOEAT_DATA_JSON=/tmp/ev-3399.json \
    node backend/data-service/server.js
$ curl -s http://127.0.0.1:3399/health
{"code":0,"data":{"ok":true,"service":"data","ts":1796889274654,"storage":"json"}}
```

`storage=json` 证明 Node20 上原生 sqlite 不可用、正确降级为 JSON 文件层（不是纯内存）。

---

## 2. binding set/get + 明文手机号拒收

```
$ curl -s -X POST http://127.0.0.1:3399/api/binding/set -d '{"openid":"oid-A","phoneMask":"138****8888","countryCode":"86"}'
{"code":0,"data":{"bound":true,"phoneMask":"138****8888","countryCode":"86","source":"fixture","degraded":true}}

$ curl -s 'http://127.0.0.1:3399/api/binding/get?openid=oid-A'
{"code":0,"data":{"bound":true,"phoneMask":"138****8888","countryCode":"86","source":"fixture","degraded":true}}

$ curl -s -X POST http://127.0.0.1:3399/api/binding/set -d '{"openid":"oid-B","phone":"13812345678"}'
{"code":400,"message":"plaintext phone rejected; use phoneMask only"}
```

**明文手机号被 400 拒收**；仅存脱敏掩码。

---

## 3. consent set/get + 非法枚举拒收

```
$ curl -s -X POST http://127.0.0.1:3399/api/consent/set -d '{"openid":"oid-A","platform":"meituan","state":"authorized","authorizedAt":1733333333000}'
{"code":0,"data":{"platform":"meituan","state":"authorized","source":"fixture","degraded":true,"authorizedAt":1733333333000}}

$ curl -s -X POST http://127.0.0.1:3399/api/consent/set -d '{"openid":"oid-A","platform":"meituan","state":"bogus"}'
{"code":400,"message":"invalid consent state"}

$ curl -s -X POST http://127.0.0.1:3399/api/consent/set -d '{"openid":"oid-A","platform":"unknown","state":"authorized"}'
{"code":400,"message":"invalid platform"}

$ curl -s 'http://127.0.0.1:3399/api/consent/get?openid=oid-A'
{"code":0,"data":{"list":[{"platform":"dianping","state":"unauthorized"},{"platform":"meituan","state":"authorized","authorizedAt":1733333333000},{"platform":"taobao","state":"unauthorized"},{"platform":"douyin","state":"unauthorized"},{"platform":"kuaishou","state":"unauthorized"}],"source":"fixture","degraded":true}}
```

五平台顺序与 §8.2 完全一致；非法 `state` / `platform` 被 400 拒收。

---

## 4. analytics append/summary（绝不回传 openid）

```
$ curl -s -X POST http://127.0.0.1:3399/api/analytics/append -d '{"event":"page_view","openid":"oid-A","params":{"page":"home","phone":"13812345678","nested":{"openid":"x","token":"t"}}}'
{"code":0,"data":{"appended":true,"id":"e2f3eb33-2a16-454e-aaf4-b445ab6422c5","ts":1796889274775,"source":"fixture","degraded":true}}

$ curl -s http://127.0.0.1:3399/api/analytics/summary
{"code":0,"data":{"total":1,"events":[{"event":"page_view","count":1,"firstTs":1796889274775,"lastTs":1796889274775}],"generatedAt":1796889274786,"source":"fixture","degraded":true}}
```

响应仅含 `total/events[{event,count,firstTs,lastTs}]/generatedAt`，**无 openid、无原始 params**。

---

## 5. 落盘文件核查（脱敏 + 敏感字段 REDACTED）

```
$ grep -c '13812345678' /tmp/ev-3399.json
0

$ cat /tmp/ev-3399.json
{"bindings":[{"openid":"oid-A","phoneMask":"138****8888","countryCode":"86","ts":1796889274684}],"consents":[{"openid":"oid-A","platform":"meituan","state":"authorized","authorizedAt":1733333333000}],"analytics":[{"id":"e2f3eb33-2a16-454e-aaf4-b445ab6422c5","event":"page_view","ts":1796889274775,"openid":"oid-A","params":{"page":"home","phone":"[REDACTED]","nested":{"openid":"[REDACTED]","token":"[REDACTED]"}}}]}
```

- 明文手机号 `13812345678` **一次都没落盘**（grep 计数 0）。
- `params` 中 `phone` / `openid` / `token` 敏感键被递归改写为 `[REDACTED]`。

---

## 6. auth-service case A：data-service 可达（写穿成功）

```
$ PORT=3400 DATA_SERVICE_URL=http://127.0.0.1:3399 WECHAT_AUTH_ENABLED=true \
    PHONE_DECRYPT_URL=http://127.0.0.1:3411/decrypt PHONE_DECRYPT_KEY=testkey \
    node backend/auth-service/server.js
$ curl -s -X POST http://127.0.0.1:3400/api/phone/bind -d '{"openid":"auth-oid-A","code":"fake"}'
{"code":0,"data":{"bound":true,"phoneMask":"139****5678","countryCode":"86","degraded":false,"source":"real"}}

$ curl -s 'http://127.0.0.1:3399/api/binding/get?openid=auth-oid-A'
{"code":0,"data":{"bound":true,"phoneMask":"139****5678","countryCode":"86","source":"fixture","degraded":true}}

$ curl -s 'http://127.0.0.1:3400/api/profile?openid=auth-oid-A'
{"code":0,"data":{"openid":"auth-oid-A","phoneMask":"139****5678","channels":[{"platform":"dianping","state":"unauthorized"},{"platform":"meituan","state":"unauthorized"},{"platform":"taobao","state":"unauthorized"},{"platform":"douyin","state":"unauthorized"},{"platform":"kuaishou","state":"unauthorized"}],"locationConsent":false,"source":"fixture","degraded":true}}
```

本地假上游解密服务返回真号 `13912345678` → 脱敏为 `139****5678` → 写入 data-service（直接查账本确认已落） → profile 读到同一掩码。`source:fixture/degraded:true` 反映本机 data-service 是 JSON 降级层（诚实标记，非伪造 real）；服务器 Node22 sqlite 层将是 real。

---

## 7. auth-service case B：data-service 不可达（回退 Map）

```
$ PORT=3401 DATA_SERVICE_URL=http://127.0.0.1:3499 WECHAT_AUTH_ENABLED=true \
    PHONE_DECRYPT_URL=http://127.0.0.1:3411/decrypt PHONE_DECRYPT_KEY=testkey \
    node backend/auth-service/server.js
$ curl -s -X POST http://127.0.0.1:3401/api/phone/bind -d '{"openid":"auth-oid-B","code":"fake"}'
{"code":0,"data":{"bound":true,"phoneMask":"139****5678","countryCode":"86","degraded":false,"source":"real"}}

$ curl -s 'http://127.0.0.1:3399/api/binding/get?openid=auth-oid-B'
{"code":0,"data":{"bound":false,"source":"fixture","degraded":true}}

$ curl -s 'http://127.0.0.1:3401/api/profile?openid=auth-oid-B'
{"code":0,"data":{"openid":"auth-oid-B","phoneMask":"139****5678","channels":[...五平台...],"locationConsent":false,"source":"fixture","degraded":true}}
```

data-service 不可达时：写穿失败 → 回退进程内 Map；data-service 直接查询 `auth-oid-B` 仍 `bound:false`（证明未意外写穿到权威账本）；profile 从回退 Map 读到掩码。

---

## 8. auth 无凭据：不伪造、保持降级（契约回归）

```
$ PORT=3402 node backend/auth-service/server.js   # 无 WECHAT_* / PHONE_DECRYPT_*
$ curl -s -X POST http://127.0.0.1:3402/api/phone/decrypt -d '{"code":"fake"}'
{"code":0,"data":{"state":"auth_required","degraded":true,"source":"fixture"}}

$ curl -s -X POST http://127.0.0.1:3402/api/phone/bind -d '{"openid":"none","code":"fake"}'
{"code":0,"data":{"bound":false,"degraded":true,"source":"fixture","state":"auth_required"}}
```

无任何凭据时保持 `auth_required + degraded + fixture`，不返回 phone/phoneMask，不伪造 real。

启动日志仅：
```
[auth-service] listening on 127.0.0.1:3400 decryptReady=true
[auth-service] listening on 127.0.0.1:3401 decryptReady=true
[auth-service] listening on 127.0.0.1:3402 decryptReady=false
```
未打印任何密钥 / 手机号 / 敏感字段。

---

## 9. 既有契约测试回归（只读，未修改 tests/）

```
$ PORT=3201 HOST=127.0.0.1 node backend/auth-service/server.js &
$ AUTH_URL=http://127.0.0.1:3201 node tests/test_backend_contract.js
SKIP  price-service 未启动/不可达（http://127.0.0.1:3101）
SKIP  merchant-service 未启动/不可达（http://127.0.0.1:3102）
PASS  auth /api/phone/decrypt 无凭据不返回 phone
PASS  auth /api/profile 未绑定无 phoneMask + 渠道五平台
SKIP  geo-service 未启动/不可达（http://127.0.0.1:3202）
SKIP  ops-service 未启动/不可达（http://127.0.0.1:3203）
=== 汇总 === PASS 2 / FAIL 0 / SKIP 4
```

auth 相关契约用例 2/2 通过，无回归。（其余服务未启动属预期 SKIP，不在本代理写域。）

---

## 备注：微信官方直连分支

本机因无真实 `WECHAT_APPID`/`WECHAT_APPSECRET`，未做微信官方 `cgi-bin/token` + `wxa/business/getuserphonenumber` 真实调用（无凭据无法实测）；已通过自建假上游（case A/B 的 3411 端口，走 `PHONE_DECRYPT_URL` 适配器路径）验证「解密→脱敏→写账本→profile 读」全链路。微信官方分支 `decryptViaWechat` 代码路径已 `node --check` 通过，配置齐备时优先走官方直连，凭据仅服务端 env 持有，绝不进日志/响应/源码；上线前请在服务器填真实 `WECHAT_APPSECRET` 并实测官方接口。
