/**
 * goeat · v1.3 服务层测试（CONTRACT.md §6）
 * 运行：node tests/test_services_v13.js
 * 说明：Node 无 wx 环境，验证服务层的优雅降级与接口形状，不依赖云环境。
 */
const assert = require('assert');
const path = require('path');
const root = path.join(__dirname, '..');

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

  // ---- providers.js ----
  const providers = require(path.join(root, 'services/providers.js'));
  assert.strictEqual(typeof providers.getProviderBinding, 'function', 'providers.getProviderBinding 存在');
  assert.strictEqual(typeof providers.isConfigured, 'function', 'providers.isConfigured 存在');
  assert.strictEqual(providers.isConfigured(), false, '无凭据：isConfigured=false');
  for (const p of ['dianping', 'meituan', 'taobao', 'douyin', 'kuaishou']) {
    const r = await providers.getProviderBinding(p, { merchantId: 'm001', url: 'https://www.' + p + '.com/x' });
    assert.strictEqual(r.platform, p, '平台回显');
    assert.strictEqual(r.state, 'unavailable', '未配置→unavailable');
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

  console.log('test_services_v13.js: PASS (auth/providers/nav 接口与降级)');
}

run().catch((e) => { console.error('test_services_v13.js: FAIL', e.message); process.exit(1); });
