# geo-service keyless 逆地理 — 验证证据

> 时间：2026-12-10 ｜ 执行人：be-geo-keyless
> 环境：本机 Node（v20，不支持 node:sqlite，但 geo-service 零依赖可用）；服务器 Ubuntu 22.04 / Node v22.23.5 / 公网 101.42.26.83。

## 1. 静态检查

```
$ node --check backend/geo-service/server.js
CHECK_OK（退出码 0）
```

## 2. 服务器侧上游可达性实测（决定性依据）

SSH：`ubuntu@101.42.26.83`（`~/.ssh/id_ed25519`）。

### 2.1 Nominatim —— 不可达，未设默认

```
curl -4 -sS -m 12 -o /dev/null -w "HTTP:%{http_code} time:%{time_total}\n" \
  "https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=39.9042&lon=116.4074&zoom=12"
→ HTTP:000 time:10.211  （stderr: Failed to connect ... port 443 after 10203 ms: Connection timed out）

curl 走 80 端口同样 HTTP:000（Connection timed out）。
```

结论：从**服务器侧** Nominatim 也不可达 → 不作为默认 keyless 上游；解析器保留兼容其 jsonv2 结构，仅当 `GEO_KEYLESS_URL` 指向 Nominatim 时生效。

### 2.2 BigDataCloud —— 服务器侧可达，设为默认 keyless 上游

上游：`https://api.bigdatacloud.net/data/reverse-geocode-client?latitude=39.9042&longitude=116.4074&localityLanguage=zh-CN`

```
3 次稳定性测试：全部 HTTP 200，time=1.51s / 1.08s / 2.55s
connect ≈ 0.33s（偶发 1.34s），TLSv1.3，证书有效，解析 IP 104.248.99.67:443
```

服务器侧解析结果（北京）：
```json
{"city":"北京市","locality":"東城區","principalSubdivision":"北京市","countryName":"中华人民共和国","postcode":"100006","lookupSource":"coordinates"}
```
上海：`city=上海市, locality=黃浦區`；广州：`city=广州市, locality=越秀區, principalSubdivision=广东省`。

### 2.3 关键坑：Node 全局 fetch 在该服务器超时，node:https 正常

```
node -e "fetch(URL)"                       → ERR fetch failed, cause ETIMEDOUT
  （即使 dns.setDefaultResultOrder('ipv4first') / family:4 仍超时，疑与服务器 IPv6/undici 路由有关）
node -e "https.get({host:'api.bigdatacloud.net',family:4,...})" → HTTP 200，正常返回 JSON
curl -4 同样 200
```

实现决策：keyless 上游请求使用 `node:https`/`node:http` 的 `lib.get({family:4})`，**不用全局 fetch**。（有 key 路径保留原全局 fetch 逻辑不变，未破坏既有部署。）

## 3. 服务器侧端到端验证（更新后的服务真跑）

将最终 `server.js` scp 到服务器 `/tmp/goeat-geo-keyless-test.js`，用默认 keyless 配置在临时端口 4322 启动（**未触碰**线上 `goeat-geo` 服务与 3202 端口）。

```
$ node /tmp/goeat-geo-keyless-test.js
[geo-service] listening on 0.0.0.0:4322 keyedReady=false keylessReady=true
```

| 用例 | 请求 | HTTP | 结果 |
|---|---|---|---|
| 北京（首次） | `?lat=39.9042&lng=116.4074` | 200 | `{"address":"中华人民共和国北京市東城區100006","city":"北京市","district":"東城區","source":"real","degraded":false,"provider":"keyless"}`，time 1.01s |
| 北京（缓存命中） | 同上重复 | 200 | 同上，time 0.0009s（缓存生效） |
| 广州 | `?lat=23.1291&lng=113.2644` | 200 | `{"address":"中华人民共和国广东省广州市越秀區","city":"广州市","district":"越秀區","source":"real","degraded":false,"provider":"keyless"}`，time 1.54s |

> 期间曾以 4000ms 默认超时测到北京首次降级（上游耗时 4.01s）→ 将 `GEO_KEYLESS_TIMEOUT_MS` 默认提到 6000ms 后复测全部通过。临时进程与文件已清理，线上 3202 服务 `active` 未受影响。

## 4. 本机 curl 验证（mock 上游，覆盖四条分支）

本机启动 mock 上游 `/tmp/goeat-mock-upstream.js`（port 4599）：`/key` 返回带 city/locality 的 JSON、`/keyless` 返回 BigDataCloud 结构 JSON、`/broken` 返回缺字段 JSON。分别用不同 env 启动 4 个 geo 实例：

| 分支 | env 关键项 | HTTP | 输出 |
|---|---|---|---|
| A 有 key 路径 | `MAP_SERVICE_KEY=TEST-KEY MAP_SERVICE_URL=http://127.0.0.1:4599/key?lat={lat}&lng={lng}&key={key}` | 200 | `{"address":"MOCK Keyed Address lat=22.54 lng=114.06","city":"深圳市","district":"南山区","source":"real","degraded":false}` — 响应/日志**无 TEST-KEY 泄漏** |
| B keyless 路径 | `GEO_KEYLESS_URL=http://127.0.0.1:4599/keyless?lat={lat}&lng={lng}` | 200 | `{"address":"中华人民共和国北京市海淀区100080","city":"北京市","district":"海淀区","source":"real","degraded":false,"provider":"keyless"}`；2 次缓存命中输出一致 |
| C 降级（字段缺失） | `GEO_KEYLESS_URL=http://127.0.0.1:4599/broken...` | 200 | `{"address":"定位解析暂不可用","degraded":true,"source":"fixture"}` — 上游数据未回显 |
| D keyless 关闭 | `GEO_KEYLESS_ENABLED=false` | 200 | `{"address":"定位解析暂不可用","degraded":true,"source":"fixture"}` |
| 参数非法 | `?lat=999&lng=0` | 400 | `{"code":400,"message":"invalid lat/lng"}` |

解析器单测（Node 直接调用 `parseKeyless`）：
- BigDataCloud 结构 → `{address:"中华人民共和国北京市東城區100006",city:"北京市",district:"東城區"}`
- Nominatim jsonv2 结构 → `{address:"中华人民共和国上海市黄浦区",city:"上海市",district:"黄浦区"}`
- 空对象 → `null`

## 5. 契约符合性

- 降级体与 CONTRACT.md §8.3 完全一致：`{address:'定位解析暂不可用',degraded:true,source:'fixture'}`（tests/test_backend_contract.js:162-173 接受 source real|fixture、fixture 必须 degraded:true）。
- 服务端持有上游地址、客户端只传 lat/lng（§9.1）；真实来源标 `source:'real'`，降级标 fixture，不伪造（§8.0）。
- 上游错误/字段缺失静默擦除，不回显 key/错误细节。
- `node --check` 通过；未改动 CONTRACT.md、tests、其他服务、cloudfunctions、页面；未 git add/commit/push。
