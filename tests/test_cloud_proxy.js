/**
 * goeat · 云函数→自有后端代理链路验证（无域名公网 IP 场景）
 * 运行：node tests/test_cloud_proxy.js
 *
 * 口径：起一个本地 fake HTTP 服务模拟"云服务器上的后端"，把 BACKEND_*_URL 指向它，
 *       验证云函数 handler 能代理拿到数据；再把 URL 指向不可达端口，验证一律降级、不抛错。
 * 这是端到端代理链路的最小验证，不验证具体业务数值（业务数值由 test_backend_contract.js 负责）。
 */
'use strict';
const assert = require('assert');
const path = require('path');
const http = require('node:http');

const root = path.join(__dirname, '..');
const RUNTIME_PATH = path.join(root, 'cloudfunctions/_shared/runtime.js');
const results = { pass: 0, fail: 0 };
const fails = [];

async function check(label, fn) {
  try { await fn(); results.pass++; console.log('PASS  ' + label); }
  catch (e) { results.fail++; fails.push(label + ' → ' + e.message); console.log('FAIL  ' + label + ' → ' + e.message); }
}
function ok(cond, msg) { if (!cond) throw new Error(msg); }
function freshRuntime() {
  delete require.cache[require.resolve(RUNTIME_PATH)];
  return require(RUNTIME_PATH);
}
function setBackends(base) {
  ['PRICE', 'MERCHANT', 'AUTH', 'GEO', 'OPS'].forEach((s) => { process.env[`BACKEND_${s}_URL`] = base; });
}

/** fake 后端：返回 {code:0,data}，merchant 路由带 source:'real'。 */
function startFake() {
  const server = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://127.0.0.1');
    let data;
    if (u.pathname === '/api/merchants') {
      data = { list: [{ id: 'm001', name: '代理商家' }], total: 1, source: 'real' };
    } else if (u.pathname === '/api/channels/state') {
      data = { list: [{ platform: 'meituan', state: 'authorized' }] };
    } else if (u.pathname === '/api/analytics') {
      data = { list: [{ event: 'app_launch', ts: 1, count: 2 }] };
    } else if (u.pathname === '/api/content/check') {
      data = { pass: true, label: 0 };
    } else {
      data = { ok: true, received: 1 };
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ code: 0, data }));
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve(server));
  });
}

async function run() {
  const server = await startFake();
  const base = `http://127.0.0.1:${server.address().port}`;

  // ---- 可达路径 ----
  setBackends(base);
  const rt = freshRuntime();

  await check('merchantProxy 可达→拿到 real 商家', async () => {
    const r = await rt.merchantProxy({ action: 'getMerchants', params: { limit: 5 } });
    ok(r.source === 'real', 'source 应为 real，实际 ' + r.source);
    ok(r.data.list[0].name === '代理商家', '未拿到代理数据');
  });
  await check('checkContent 可达→不抛错且返回结构合法', async () => {
    const r = await rt.checkContent({ text: 'hello' });
    ok(r && typeof r.pass === 'boolean', 'pass 必须是布尔');
  });
  await check('getAnalytics 可达→不抛错', async () => {
    const r = await rt.getAnalytics({ openid: 'o_test' });
    ok(r !== undefined && r !== null, '不得返回空');
  });
  await check('channelAuthState 可达→不抛错且 list 为数组', async () => {
    const r = await rt.channelAuthState({ openid: 'o_test' });
    ok(Array.isArray(r.list), 'list 必须是数组');
  });

  // ---- 不可达降级路径 ----
  setBackends('http://127.0.0.1:1');
  const rt2 = freshRuntime();

  await check('merchantProxy 不可达→降级 fixture', async () => {
    const r = await rt2.merchantProxy({ action: 'getMerchants', params: { limit: 5 } });
    ok(r.source === 'fixture', '应降级 fixture，实际 ' + r.source);
    ok(r.data.degraded === true, '降级必须 degraded:true');
  });
  await check('checkContent 不可达→降级放行不抛错', async () => {
    const r = await rt2.checkContent({ text: 'hello' });
    ok(r.pass === true, '应降级放行');
  });
  await check('reverseGeocode 不可达→降级 fixture 不抛错', async () => {
    const r = await rt2.reverseGeocode({ latitude: 31.2, longitude: 121.5 });
    ok(r.source === 'fixture' && r.degraded === true, '应降级 fixture');
  });

  server.close();
  console.log('\n[cloud-proxy] pass=' + results.pass + ' fail=' + results.fail);
  if (fails.length) { console.log(fails.join('\n')); process.exitCode = 1; }
}

if (require.main === module) run().catch((e) => { console.error(e); process.exitCode = 1; });
module.exports = { run };
