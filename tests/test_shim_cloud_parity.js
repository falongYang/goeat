/**
 * goeat · shim ↔ 云端对拍测试（CONTRACT.md v1.4 §7.3 强制门禁）
 * 运行：node tests/test_shim_cloud_parity.js
 *
 * 口径：同一入参下 shim（services/cloud.js localShim）与云端（_shared/runtime.js handler）
 *       返回的「结构、枚举、数值」必须一致；差异只允许数据源夹具 vs 真实（此处剥离 code/ts 等动态字段）。
 */
const assert = require('assert');
const path = require('path');
const root = path.join(__dirname, '..');
const runtime = require(path.join(root, 'cloudfunctions/_shared/runtime.js'));
const cloud = require(path.join(root, 'services/cloud.js'));
const util = require(path.join(root, 'services/util.js'));

/** 剥离动态/数据源差异字段，保留结构与数值。 */
const VOLATILE = new Set(['ts', 'createdAt', 'updatedAt', 'claimedAt', 'claimTime', 'requestedAt', 'expiresAt', 'requestId', 'code']);
function stable(obj) {
  if (Array.isArray(obj)) return obj.map(stable);
  if (obj && typeof obj === 'object') {
    const out = {};
    Object.keys(obj).sort().forEach((k) => { if (!VOLATILE.has(k)) out[k] = stable(obj[k]); });
    return out;
  }
  return obj;
}
const sortedKeys = (obj) => Object.keys(obj).sort();

async function parity(name, params, normalize) {
  const cloudData = await runtime[name](JSON.parse(JSON.stringify(params)));
  const shimData = await cloud.callFunction(name, JSON.parse(JSON.stringify(params)));
  const a = normalize ? normalize(stable(cloudData)) : stable(cloudData);
  const b = normalize ? normalize(stable(shimData)) : stable(shimData);
  assert.deepStrictEqual(b, a, name + ' shim↔云端结构分叉');
  return { cloudData, shimData };
}

async function run() {
  let pass = 0;

  // 1. getMerchants：list/total 结构 + 首项字段 + 数值
  const gm = await parity('getMerchants', { scene: '吃什么', limit: 5 });
  assert.ok(Array.isArray(gm.shimData.list) && Array.isArray(gm.cloudData.list), 'getMerchants list 数组');
  assert.strictEqual(gm.shimData.total, gm.cloudData.total, 'getMerchants total 一致');
  assert.strictEqual(gm.shimData.list.length, gm.cloudData.list.length, 'getMerchants 长度一致');
  if (gm.shimData.list.length) {
    assert.deepStrictEqual(sortedKeys(gm.shimData.list[0]), sortedKeys(gm.cloudData.list[0]), 'getMerchants 首项字段集一致');
  }
  pass++;

  // 2. searchMerchants（v1.4 新增）：结构一致
  const sm = await parity('searchMerchants', { keyword: '烧烤', limit: 5 });
  assert.ok(Array.isArray(sm.shimData.list) && Number.isInteger(sm.shimData.total), 'searchMerchants 结构');
  pass++;

  // 3. getFavorites（空态）：结构一致
  const gf = await parity('getFavorites', { openid: 'parity-test-openid' });
  assert.deepStrictEqual(gf.shimData.list, [], 'getFavorites 空态 list');
  pass++;

  // 4. comparePrices：渠道集合 + 最优价数值（剥离动态 ts/digest）
  const cp = await parity('comparePrices', { merchantId: 'm001' }, (s) => ({
    merchantId: s.merchantId,
    channels: Array.isArray(s.quotes) ? s.quotes.filter(Boolean).map((q) => q.channel).sort() : [],
    bestPrice: s.bestPrice,
  }));
  pass++;

  // 5. claimCoupons 守卫（P0）：空 openid + 默认关 → 双方均空发券
  const cc = await parity('claimCoupons', { openid: '', autoClaimEnabled: false, channels: ['dianping'] });
  assert.deepStrictEqual(cc.shimData.newCoupons, [], 'claimCoupons 空 openid 不发券');
  const cc2 = await parity('claimCoupons', { openid: 'parity-test-openid', autoClaimEnabled: false, channels: ['dianping'] });
  assert.deepStrictEqual(cc2.shimData.newCoupons, [], 'claimCoupons 开关默认关不发券');
  pass++;

  // 6. toggleFavorite：{favorited} 结构与首切语义（双方独立 store，用唯一 id + openid 各自首切均 true）
  const favId = 'm-parity-fav-' + Date.now();
  const tf = await parity('toggleFavorite', { openid: 'parity-test-openid', merchantId: favId });
  assert.strictEqual(typeof tf.shimData.favorited, 'boolean', 'toggleFavorite favorited 布尔');
  assert.strictEqual(tf.shimData.favorited, true, 'toggleFavorite shim 首切为 true');
  assert.strictEqual(tf.cloudData.favorited, true, 'toggleFavorite 云端首切为 true');
  pass++;

  // 7. 预算区间边界（F5）：100-50 双方均解析为有效区间（通过 getMerchants filters）
  const budgetA = await cloud.callFunction('getMerchants', { filters: { budget: '100-50' }, limit: 5 });
  const budgetB = await runtime.getMerchants({ filters: { budget: '100-50' }, limit: 5 });
  assert.deepStrictEqual(stable(budgetA), stable(budgetB), '预算倒挂 100-50 双方一致');
  pass++;

  // 8. URL 白名单（F7）：example.com 夹具占位双方均通过
  const url = 'https://example.com/merchant/1';
  assert.strictEqual(util.isAllowedUrl(url), true, 'util 允许 example.com');
  assert.strictEqual(runtime.isAllowedQuoteUrl(url), true, 'runtime 允许 example.com');
  pass++;

  // 9. 新增埋点/内容安全接口：静默结构
  await parity('trackEvent', { event: 'spin_result', params: {} });
  const sec = await parity('checkContent', { text: '好吃' });
  assert.strictEqual(sec.shimData.pass, true, 'checkContent 降级放行');
  const pw = await parity('getPriceWatchList', { openid: 'parity-test-openid' });
  assert.ok(Array.isArray(pw.shimData.list), 'getPriceWatchList 结构');
  const ga = await parity('getAnalytics', { limit: 5 });
  assert.ok(Array.isArray(ga.shimData.list), 'getAnalytics 结构');
  pass++;

  // 10. getMerchants includeBindings：结构对拍 + bindings 恒为数组（不伪造）
  const ib = await parity('getMerchants', { includeBindings: true, limit: 5 });
  ib.shimData.list.forEach((m) => {
    if ('bindings' in m) assert.ok(Array.isArray(m.bindings), 'includeBindings bindings 数组（不伪造）');
  });
  pass++;

  // 11. getMerchants limit>20：双方均封顶 20（§7.3 / P1-2）
  const lim = await parity('getMerchants', { limit: 99 });
  assert.ok(lim.shimData.list.length <= 20 && lim.cloudData.list.length <= 20, 'limit>20 双方封顶 20');
  pass++;

  // 12. 营业状态过滤：休息中不返回（§7.3）
  const st = await parity('getMerchants', { limit: 20 });
  st.shimData.list.forEach((m) => {
    assert.ok(m.status === '营业中' || m.status === '即将营业', '休息中商家被过滤: ' + m.id);
  });
  pass++;

  // 13. claimCoupons 连续两次幂等（P1-3）：两侧独立 store 各自二次命中 already_claimed
  const idemOpenid = 'parity-idem-' + Date.now();
  const idemParams = { openid: idemOpenid, autoClaimEnabled: true, channels: ['dianping'] };
  await parity('claimCoupons', idemParams); // 首切两侧各自领券
  const second = await parity('claimCoupons', idemParams); // 二切两侧各自应 0 新券
  assert.strictEqual(second.shimData.newCoupons.length, 0, 'shim 二次领券 0 新券（幂等）');
  assert.ok(Array.isArray(second.shimData.alreadyClaimed), 'alreadyClaimed 数组存在');
  pass++;

  // 14. comparePrices 全字段一致（P2-4：quote 无 rating）
  const full = await parity('comparePrices', { merchantId: 'm001' });
  const keys = ['merchantId', 'quotes', 'bestQuote', 'bestPrice', 'marketAvgPrice', 'maxSaving', 'savingRate', 'stale', 'noData'];
  keys.forEach((k) => assert.ok(k in full.shimData, 'comparePrices 字段 ' + k + ' 存在'));
  (full.shimData.quotes || []).filter(Boolean).forEach((q) => {
    assert.ok(!('rating' in q), 'comparePrices quote 无 rating 字段（P2-4）');
  });
  pass++;

  // 15. v2.0 七接口 shim ↔ runtime 降级对拍（§8.5）
  await parity('getPhoneNumber', {});
  await parity('bindPhone', { openid: '' });
  await parity('getProfile', { openid: '' });
  await parity('getProfile', { openid: 'parity-v2-openid' });
  await parity('channelAuthState', { openid: '' });
  await parity('channelAuthState', { openid: 'parity-v2-openid' });
  await parity('startChannelAuth', { openid: 'parity-v2-openid', platform: 'dianping' });
  await parity('reverseGeocode', { latitude: 'bad', longitude: 'bad' });
  await parity('merchantProxy', { action: 'getMerchants', params: { limit: 3 } });
  pass++;

  console.log('test_shim_cloud_parity.js: PASS (' + pass + ' 组对拍)');
}
run().catch((e) => { console.error('test_shim_cloud_parity.js: FAIL', e.message); process.exit(1); });
