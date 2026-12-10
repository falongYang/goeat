/**
 * goeat · v2.0 契约门禁（CONTRACT.md §8.5 / §8.8）
 * 运行：node tests/test_v2_contract.js
 *
 * 口径：后端/微信认证未就绪（§8.8 未决）时，七接口 shim 必须：
 *   - 不伪造真实手机号 / 授权态 / 地址
 *   - 结构符合 §8.5 冻结签名
 *   - 降级态明确（degraded / auth_required / source:'fixture'）
 */
const assert = require('assert');
const path = require('path');
const root = path.join(__dirname, '..');
const cloud = require(path.join(root, 'services/cloud.js'));
const CHANNELS = ['dianping', 'meituan', 'taobao', 'douyin', 'kuaishou'];

async function run() {
  let pass = 0;

  // 1. getPhoneNumber：无 code / 认证未就绪 → code:503 auth_required，绝不返回 phone
  const gp = await cloud.callFunction('getPhoneNumber', { code: '' });
  assert.strictEqual(gp.code, 503, 'getPhoneNumber 未认证 code=503');
  assert.ok(/authentication required/i.test(gp.message), 'getPhoneNumber auth_required 文案');
  assert.ok(!('phone' in gp), 'getPhoneNumber 绝不返回 phone');
  pass++;

  // 2. bindPhone：未绑定 → bound:false + phoneMask:'' + degraded
  const bp = await cloud.callFunction('bindPhone', { openid: '' });
  assert.strictEqual(bp.bound, false, 'bindPhone 未绑定 false');
  assert.strictEqual(bp.phoneMask, '', 'bindPhone 空 phoneMask（不伪造脱敏号）');
  assert.strictEqual(bp.degraded, true, 'bindPhone 降级标记');
  pass++;

  // 3. getProfile：有 openid 五渠道 unauthorized，无 phoneMask，locationConsent:false
  const pr = await cloud.callFunction('getProfile', { openid: 'v2-test-openid' });
  assert.strictEqual(pr.openid, 'v2-test-openid', 'getProfile openid 回显');
  assert.ok(!('phoneMask' in pr), 'getProfile 未绑定无 phoneMask');
  assert.strictEqual(pr.locationConsent, false, 'getProfile locationConsent 默认 false');
  assert.deepStrictEqual(pr.channels.map((c) => c.platform), CHANNELS, 'getProfile 五渠道枚举');
  pr.channels.forEach((c) => assert.strictEqual(c.state, 'unauthorized', 'getProfile 渠道未授权'));
  pass++;

  // 4. channelAuthState：五平台 unauthorized，不伪造 authorizedAt
  const cs = await cloud.callFunction('channelAuthState', { openid: 'v2-test-openid' });
  assert.deepStrictEqual(cs.list.map((c) => c.platform), CHANNELS, 'channelAuthState 五平台');
  cs.list.forEach((c) => {
    assert.strictEqual(c.state, 'unauthorized', 'channelAuthState 未授权');
    assert.ok(!('authorizedAt' in c), 'channelAuthState 不伪造授权时间');
  });
  pass++;

  // 5. startChannelAuth：降级 authorizing + message，无 authUrl、无凭据
  const sa = await cloud.callFunction('startChannelAuth', { openid: 'v2-test-openid', platform: 'dianping' });
  assert.strictEqual(sa.state, 'authorizing', 'startChannelAuth authorizing');
  assert.ok(!('authUrl' in sa), 'startChannelAuth 无 authUrl（后端未就绪）');
  assert.strictEqual(sa.degraded, true, 'startChannelAuth 降级');
  pass++;

  // 6. reverseGeocode：失败降级地址 + source:'fixture' + degraded，不拼第三方 key
  const rg = await cloud.callFunction('reverseGeocode', { latitude: 39.9, longitude: 116.4 });
  assert.strictEqual(rg.source, 'fixture', 'reverseGeocode source fixture');
  assert.strictEqual(rg.degraded, true, 'reverseGeocode 降级');
  assert.ok(!/key|token|secret/i.test(JSON.stringify(rg)), 'reverseGeocode 不泄漏凭据字段');
  pass++;

  // 7. merchantProxy：强制 source:'fixture'，data 带 degraded，不提升 real
  const mp = await cloud.callFunction('merchantProxy', { action: 'getMerchants', params: { limit: 2 } });
  assert.strictEqual(mp.source, 'fixture', 'merchantProxy source fixture');
  assert.strictEqual(mp.data.degraded, true, 'merchantProxy data.degraded');
  assert.ok(Array.isArray(mp.data.list) && mp.data.list.length <= 2, 'merchantProxy limit 生效');
  pass++;

  console.log('test_v2_contract.js: PASS (' + pass + ' 组门禁)');
}
run().catch((e) => { console.error('test_v2_contract.js: FAIL', e.message); process.exit(1); });
