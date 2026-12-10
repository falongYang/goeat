/**
 * goeat · v1.3 服务层测试（CONTRACT.md §6）
 * 运行：node tests/test_services_v13.js
 * 说明：Node 无 wx 环境，验证服务层的优雅降级与接口形状，不依赖云环境。
 */
const assert = require('assert');
const path = require('path');
const root = path.join(__dirname, '..');

// ---- 测试工具：隔离模块状态、可控 wx mock、可控时钟 ----
function freshRequire(rel) {
  const p = path.join(root, rel);
  delete require.cache[require.resolve(p)];
  return require(p);
}
function withGlobals(overrides, fn) {
  const saved = {};
  Object.keys(overrides).forEach((k) => { saved[k] = global[k]; global[k] = overrides[k]; });
  const restore = () => Object.keys(saved).forEach((k) => {
    if (saved[k] === undefined) delete global[k]; else global[k] = saved[k];
  });
  return Promise.resolve().then(fn).then((r) => { restore(); return r; }, (e) => { restore(); throw e; });
}
function withDateNow(value, fn) {
  const orig = Date.now;
  Date.now = () => value;
  return Promise.resolve().then(fn).then((r) => { Date.now = orig; return r; }, (e) => { Date.now = orig; throw e; });
}
function withFakeTimers(fn) {
  const realST = global.setTimeout, realCT = global.clearTimeout;
  const timers = new Map(); let seq = 0;
  global.setTimeout = (f, ms) => { const id = ++seq; timers.set(id, f); return id; };
  global.clearTimeout = (id) => { timers.delete(id); };
  const api = { fireAll() { const fns = Array.from(timers.values()); timers.clear(); fns.forEach((f) => f()); } };
  const restore = () => { global.setTimeout = realST; global.clearTimeout = realCT; };
  return Promise.resolve().then(() => fn(api)).then((r) => { restore(); return r; }, (e) => { restore(); throw e; });
}
// 可控 wx 云 mock：callFunction 不自动回调，由测试显式触发 success/fail
function makeCloudWx() {
  const store = {};
  let callCount = 0; let lastOpts = null;
  const wx = {
    cloud: {
      init() {},
      callFunction(opts) { callCount++; lastOpts = opts; }
    },
    getStorageSync(k) { return store[k]; },
    setStorageSync(k, v) { store[k] = v; }
  };
  return {
    wx,
    get callCount() { return callCount; },
    get lastOpts() { return lastOpts; },
    success(result) { lastOpts.success({ result }); },
    fail() { lastOpts.fail(new Error('transport fail')); }
  };
}

async function run() {
  // ---- auth.js ----
  const auth = require(path.join(root, 'services/auth.js'));
  assert.strictEqual(typeof auth.getOpenid, 'function', 'auth.getOpenid 存在');
  assert.strictEqual(typeof auth.setOpenid, 'function', 'auth.setOpenid 存在');
  const id1 = await auth.getOpenid();
  const id2 = await auth.getOpenid();
  assert.strictEqual(typeof id1, 'string', 'getOpenid resolve 字符串');
  assert.ok(id1.length > 0, 'getOpenid 非空');
  assert.strictEqual(id1, id2, '重复调用返回一致（缓存/稳定 mock）');

  // ==== auth 行为测试（wx mock）====

  // 5s 超时 → 自动降级 mock，且只调用一次云函数
  await withGlobals({ wx: makeCloudWx().wx }, async () => {
    const authT = freshRequire('services/auth.js');
    await withFakeTimers(async (timers) => {
      const p = authT.getOpenid();
      timers.fireAll(); // 触发 5s 超时定时器
      const id = await p;
      assert.ok(/^mock-openid-/.test(id), '5s 超时静默降级 mock-openid');
    });
  });

  // 并发 Promise 合并：两次调用共享同一个 _inflight（云调用只发一次）
  await withGlobals({ wx: null }, async () => {
    const cloud = makeCloudWx();
    global.wx = cloud.wx;
    const authT = freshRequire('services/auth.js');
    const p1 = authT.getOpenid();
    const p2 = authT.getOpenid();
    assert.strictEqual(p1, p2, '并发调用返回同一 Promise（合并）');
    cloud.success({ code: 0, data: { openid: 'real-oid-1' } });
    assert.strictEqual(await p1, 'real-oid-1');
    assert.strictEqual(await p2, 'real-oid-1');
    assert.strictEqual(cloud.callCount, 1, '云函数仅调用一次');
  });

  // 云成功回填 TTL 缓存：5 分钟内复用，边界(=TTL)后重新取云
  await withGlobals({ wx: makeCloudWx().wx }, async () => {
    const authT = freshRequire('services/auth.js');
    const cloud = makeCloudWx(); global.wx = cloud.wx;
    const t0 = 1000000000000;
    await withDateNow(t0, async () => {
      const p = authT.getOpenid();
      cloud.success({ code: 0, data: { openid: 'real-oid-2' } });
      assert.strictEqual(await p, 'real-oid-2');
    });
    // TTL 内：不再调用云
    await withDateNow(t0 + 5 * 60 * 1000 - 1, async () => {
      assert.strictEqual(await authT.getOpenid(), 'real-oid-2', 'TTL 内命中缓存');
      assert.strictEqual(cloud.callCount, 1, 'TTL 内无新云调用');
    });
    // 边界：(now - cacheTs) >= TTL → 缓存失效，重新取云
    await withDateNow(t0 + 5 * 60 * 1000, async () => {
      const p2 = authT.getOpenid();
      cloud.success({ code: 0, data: { openid: 'real-oid-3' } });
      assert.strictEqual(await p2, 'real-oid-3', 'TTL 边界缓存失效，重新取云');
      assert.strictEqual(cloud.callCount, 2, '边界处触发第二次云调用');
    });
  });

  // setOpenid 清空缓存（传空值）：下次调用重新走云/mock
  await withGlobals({ wx: makeCloudWx().wx }, async () => {
    const authT = freshRequire('services/auth.js');
    const cloud = makeCloudWx(); global.wx = cloud.wx;
    const p = authT.getOpenid();
    cloud.success({ code: 0, data: { openid: 'real-oid-4' } });
    assert.strictEqual(await p, 'real-oid-4');
    authT.setOpenid(''); // 清空缓存
    const p2 = authT.getOpenid();
    cloud.success({ code: 0, data: { openid: 'real-oid-5' } });
    assert.strictEqual(await p2, 'real-oid-5', 'setOpenid 清缓存后重新取云');
    assert.strictEqual(cloud.callCount, 2);
  });

  // ---- providers.js ----
  const providers = require(path.join(root, 'services/providers.js'));
  assert.strictEqual(typeof providers.getProviderBinding, 'function', 'providers.getProviderBinding 存在');
  assert.strictEqual(typeof providers.isConfigured, 'function', 'providers.isConfigured 存在');
  assert.strictEqual(providers.isConfigured(), false, '无凭据：isConfigured=false');
  for (const p of ['dianping', 'meituan', 'taobao', 'douyin', 'kuaishou']) {
    const r = await providers.getProviderBinding(p, { merchantId: 'm001', url: 'https://www.' + p + '.com/x' });
    assert.strictEqual(r.platform, p, '平台回显');
    assert.strictEqual(r.state, 'unavailable', '未配置→unavailable');
    assert.strictEqual(r.reason, 'no_credentials', '合法平台 reason=no_credentials');
    assert.strictEqual(r.data, null, '无数据');
  }
  const bad = await providers.getProviderBinding('evil', { merchantId: 'm001', url: 'https://evil.com' });
  assert.strictEqual(bad.state, 'unavailable', '非法平台亦 unavailable');
  assert.strictEqual(bad.reason, 'invalid_platform', '非法平台 reason');

  // ---- nav.js ----
  const nav = require(path.join(root, 'services/nav.js'));
  ['toDetail', 'toCompare', 'toReason', 'toSources', 'toClaim', 'toWallet', 'toFilter', 'back', 'switchTab', 'toMerchantList'].forEach((m) => {
    assert.strictEqual(typeof nav[m], 'function', 'nav.' + m + ' 存在');
  });
  // Node 无 wx：全部静默 no-op 不抛错
  nav.toDetail('m001'); nav.toCompare('m001'); nav.toReason('m001');
  nav.toSources('m001'); nav.toClaim(); nav.toWallet(); nav.toFilter();
  nav.back(); nav.switchTab('/pages/index/index'); nav.toMerchantList();

  // ==== nav 行为测试（wx mock）：tabBar→switchTab，非 tab→navigateTo，参数编码 ====
  await withGlobals({ wx: null }, async () => {
    const calls = [];
    global.wx = {
      switchTab: (o) => calls.push({ method: 'switchTab', url: o.url }),
      navigateTo: (o) => calls.push({ method: 'navigateTo', url: o.url }),
      navigateBack: (o) => calls.push({ method: 'navigateBack', delta: o.delta })
    };
    const navT = freshRequire('services/nav.js');
    navT.toIndex();                       // tabBar 页（别名）
    navT.toMerchantList();                // tabBar 页
    navT.navigate('/pages/mine/mine?tab=x'); // 带 query 的 tabBar 页仍走 switchTab
    navT.toDetail('a b&c=d');             // 非 tabBar 页 + 需编码参数
    navT.toClaim();                       // 非 tabBar 页
    navT.back(2);
    assert.deepStrictEqual(calls.map(c => c.method),
      ['switchTab', 'switchTab', 'switchTab', 'navigateTo', 'navigateTo', 'navigateBack'],
      'tabBar→switchTab，非 tab→navigateTo，back→navigateBack');
    assert.strictEqual(calls[3].url, '/pages/merchant/detail/detail?id=a%20b%26c%3Dd', '参数 encodeURIComponent 编码');
    assert.strictEqual(calls[5].delta, 2, 'back delta 透传');
  });

  console.log('test_services_v13.js: PASS (auth/providers/nav 接口、降级与行为)');
}

run().catch((e) => { console.error('test_services_v13.js: FAIL', e.message); process.exit(1); });
