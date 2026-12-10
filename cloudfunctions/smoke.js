'use strict';

/**
 * 云函数离线冒烟（仅验证逻辑，不属于 QA 正式单测）
 * 通过每个 index.js 的真实 exports.main 入口调用，验证包络 + 关键公式 + 状态机。
 */

const assert = require('node:assert');
const path = require('node:path');

const root = __dirname;
const load = (name) => require(path.join(root, name, 'index.js'));

const NAMES = [
  'getMerchants', 'getWeather', 'recordHistory', 'getRecommend', 'toggleFavorite',
  'comparePrices', 'claimCoupons', 'invalidatePriceCache', 'watchPrice',
  'upsertMerchantProfile', 'claimMerchant', 'bindPlatformEntry',
  'listMergeCandidates', 'resolveMerge', 'splitEntity', 'getOpenid',
];
const fn = {};
for (const n of NAMES) fn[n] = load(n);

const ok = (res, label) => {
  assert.ok(res && typeof res === 'object', `${label}: envelope missing`);
  assert.equal(res.code, 0, `${label}: expected code=0, got ${JSON.stringify(res)}`);
  assert.ok(Object.prototype.hasOwnProperty.call(res, 'data'), `${label}: data missing`);
  return res.data;
};

(async () => {
  // 1. getMerchants：默认过滤 + auto 去重 + limit/offset + includeSources + includeBindings
  const gm = ok(await fn.getMerchants.main({ scene: '吃什么', limit: 5, offset: 0, includeSources: true, includeBindings: true }), 'getMerchants');
  assert.equal(gm.list.length, 5, 'getMerchants limit=5');
  assert.ok(gm.total >= gm.list.length, 'getMerchants total');
  const m1 = gm.list.find((m) => m.id === 'm001');
  assert.ok(m1 && Array.isArray(m1.sources) && m1.sources.length > 0, 'm001 includeSources');
  assert.ok(Array.isArray(m1.bindings), 'm001 includeBindings');
  console.log('PASS getMerchants: list/total/limit/offset/sources/bindings');

  // 2. getWeather
  const weather = ok(await fn.getWeather.main({ lat: 39.9, lng: 116.4 }), 'getWeather');
  assert.equal(weather.condition, 'sunny');
  console.log('PASS getWeather');

  // 3. comparePrices：服务端重算，忽略夹具预存 bestPrice=124 -> 92/taobao
  const p1 = ok(await fn.comparePrices.main({ merchantId: 'm001' }), 'comparePrices m001');
  assert.equal(p1.quotes.length, 5, '5 渠道固定长度');
  assert.equal(p1.quotes[4], null, '快手缺失占位');
  assert.equal(p1.bestPrice, 92, 'm001 bestPrice=92 (taobao)');
  assert.equal(p1.bestQuote.channel, 'taobao');
  assert.equal(p1.marketAvgPrice, 139.25);
  assert.equal(p1.maxSaving, 76);
  assert.equal(p1.savingRate, '45.2%');
  // PM 裁决：stale 必须按 Date.now() 与 updatedAt 实时重算，不能断言夹具预存值
  const nowMs = Date.now();
  const expectedStale = p1.quotes.some((q) => q && Number.isFinite(Date.parse(q.updatedAt)) && (nowMs - Date.parse(q.updatedAt)) > 30 * 60 * 1000);
  assert.equal(p1.stale, expectedStale, 'stale recomputed in real-time');
  const p3 = ok(await fn.comparePrices.main({ merchantId: 'm003' }), 'comparePrices m003');
  assert.equal(p3.bestPrice, 318, 'm003 bestPrice=318 (douyin)');
  assert.equal(p3.savingRate, '18.0%');
  const p6 = ok(await fn.comparePrices.main({ merchantId: 'm006' }), 'comparePrices m006');
  assert.equal(p6.bestPrice, 20, 'm006 bestPrice=20 (dianping)');
  console.log('PASS comparePrices: m001=92/taobao, m003=318/douyin, m006=20/dianping, formulas');

  // 4. invalidatePriceCache + 重算一致性
  ok(await fn.invalidatePriceCache.main({ merchantId: 'm001' }), 'invalidatePriceCache');
  const p1b = ok(await fn.comparePrices.main({ merchantId: 'm001' }), 'comparePrices after invalidation');
  assert.equal(p1b.bestPrice, 92, 'recompute after invalidation');
  console.log('PASS invalidatePriceCache');

  // 5. claimCoupons：默认关闭开关 -> 静默空；开启后授权渠道领券、幂等
  const c0 = ok(await fn.claimCoupons.main({ openid: 'tester', channels: ['dianping', 'meituan', 'douyin', 'taobao'] }), 'claimCoupons disabled');
  assert.equal(c0.newCoupons.length, 0, 'autoClaimEnabled default off');
  const c1 = ok(await fn.claimCoupons.main({ openid: 'tester', channels: ['dianping', 'meituan', 'douyin', 'taobao'], autoClaimEnabled: true }), 'claimCoupons enabled');
  // 授权渠道 dianping/meituan/douyin 共 4 张券（大众点评 2 张：m001+m003）
  assert.equal(c1.newCoupons.length, 4, '4 authorized coupons');
  assert.deepEqual(c1.partialUnauthorized, ['taobao']);
  assert.ok(c1.newCoupons.every((uc) => !Object.prototype.hasOwnProperty.call(uc, 'code')), 'UserCoupon no code');
  const c2 = ok(await fn.claimCoupons.main({ openid: 'tester', channels: ['dianping', 'meituan', 'douyin', 'taobao'], autoClaimEnabled: true }), 'claimCoupons repeat');
  assert.equal(c2.newCoupons.length, 0, 'idempotent newCoupons');
  assert.equal(c2.alreadyClaimed.length, 4, 'alreadyClaimed');
  // 授权渠道只取服务端夹具：客户端自报 authorizedChannels 不能绕过逐渠道授权。
  // 夹具授权 = dianping/meituan/douyin；即便客户端自报 taobao/kuaishou 也绝不领到 kuaishou 券。
  const cBypass = ok(await fn.claimCoupons.main({
    openid: 'bypass-tester', channels: ['taobao', 'kuaishou'], autoClaimEnabled: true,
    authorizedChannels: ['taobao', 'kuaishou'], // 恶意客户端自报授权
  }), 'claimCoupons authorizedChannels bypass');
  assert.equal(cBypass.newCoupons.length, 0, 'client authorizedChannels must NOT bypass server authority');
  assert.deepEqual(cBypass.partialUnauthorized, ['taobao', 'kuaishou'], 'unauthorized channels reported');
  console.log('PASS claimCoupons: three conditions + idempotency + no code + server-authoritative channels');

  // 6. watchPrice subscribe/unsubscribe
  const w1 = ok(await fn.watchPrice.main({ openid: 'tester', merchantId: 'm001', threshold: 80, action: 'subscribe' }), 'watchPrice sub');
  assert.deepEqual(w1, { ok: true, subscribed: true });
  const w2 = ok(await fn.watchPrice.main({ openid: 'tester', merchantId: 'm001', action: 'unsubscribe' }), 'watchPrice unsub');
  assert.deepEqual(w2, { ok: true, subscribed: false });
  console.log('PASS watchPrice');

  // 7. recordHistory + toggleFavorite + getRecommend 加权
  ok(await fn.recordHistory.main({ openid: 'tester', merchantId: 'm001', scene: '吃什么', time: '2026-12-09T20:00:00+08:00' }), 'recordHistory');
  ok(await fn.recordHistory.main({ openid: 'tester', merchantId: 'm001', scene: '吃什么', time: '2026-12-09T20:00:00+08:00' }), 'recordHistory repeat');
  const fav1 = ok(await fn.toggleFavorite.main({ openid: 'tester', merchantId: 'm001' }), 'toggleFavorite on');
  assert.equal(fav1.favorited, true);
  const fav2 = ok(await fn.toggleFavorite.main({ openid: 'tester', merchantId: 'm001' }), 'toggleFavorite off');
  assert.equal(fav2.favorited, false);
  ok(await fn.toggleFavorite.main({ openid: 'tester', merchantId: 'm001' }), 'toggleFavorite on again');
  const rec = ok(await fn.getRecommend.main({ openid: 'tester' }), 'getRecommend');
  assert.equal(rec.categories.length, rec.weights.length);
  console.log('PASS recordHistory/toggleFavorite/getRecommend');

  // 8. 商家体系：upsert 新建 -> claim 认领 -> upsert 更新
  const up1 = ok(await fn.upsertMerchantProfile.main({ openid: 'shop', name: '测试店', category: '快餐', address: '测试路 1 号', lat: 39.9, lng: 116.4 }), 'upsert create');
  assert.equal(up1.claimState, 'unclaimed');
  const entityId = up1.entityId;
  const updErr = await fn.upsertMerchantProfile.main({ openid: 'shop', entityId, name: '未认领不可改' });
  assert.notEqual(updErr.code, 0, 'unclaimed entity must not be updated');
  console.log('PASS upsertMerchantProfile: create + unclaimed guard');

  const claim = ok(await fn.claimMerchant.main({ openid: 'shop', entityId, evidence: '后台截图凭证原文很长敏感' }), 'claimMerchant');
  assert.equal(claim.claimState, 'pending_review');
  // 归属守卫：他人不得认领已被本人认领(pending_review)的主体
  const hijack = await fn.claimMerchant.main({ openid: 'attacker', entityId, evidence: '伪造凭证' });
  assert.notEqual(hijack.code, 0, 'another openid must not hijack a pending_review entity');
  const idem = ok(await fn.claimMerchant.main({ openid: 'shop', entityId }), 'claimMerchant idempotent');
  assert.equal(idem.claimState, 'pending_review');
  console.log('PASS claimMerchant: pending_review + evidence digest + ownership guard + idempotent');

  // CONTRACT：只有 claimState='claimed' 才可改；pending_review 尚未审核通过，仍不可改
  const up2 = await fn.upsertMerchantProfile.main({ openid: 'shop', entityId, name: '测试店(更新)' });
  assert.notEqual(up2.code, 0, 'pending_review entity must not be updated until claimed');
  console.log('PASS upsertMerchantProfile: pending_review still guarded (only claimed editable)');

  // 9. bindPlatformEntry 白名单
  const bind = ok(await fn.bindPlatformEntry.main({ openid: 'shop', entityId, platform: 'dianping', url: 'https://www.dianping.com/shop/123', evidence: '归属凭证' }), 'bind ok');
  assert.equal(bind.bindState, 'pending_verify');
  assert.ok(bind.evidence && bind.evidence.includes('len='), 'evidence digest');
  const bindBad = await fn.bindPlatformEntry.main({ openid: 'shop', entityId, platform: 'dianping', url: 'https://evil.com/shop/123', evidence: 'x' });
  assert.notEqual(bindBad.code, 0, 'non-whitelist url rejected');
  // 归属守卫 + 不凭空建主体：他人不可绑定、不存在的 entityId 直接拒绝
  const bindHijack = await fn.bindPlatformEntry.main({ openid: 'attacker', entityId, platform: 'meituan', url: 'https://www.meituan.com/shop/1', evidence: 'x' });
  assert.notEqual(bindHijack.code, 0, 'non-owner must not bind');
  const bindGhost = await fn.bindPlatformEntry.main({ openid: 'attacker', entityId: 'ghost-entity', platform: 'dianping', url: 'https://www.dianping.com/shop/1', evidence: 'x' });
  assert.notEqual(bindGhost.code, 0, 'must not auto-create entity on bind');
  console.log('PASS bindPlatformEntry: whitelist + pending_verify + digest + ownership guard + no auto-create');

  // 10. listMergeCandidates + resolveMerge + splitEntity
  const cand = ok(await fn.listMergeCandidates.main({ confidenceMin: 0.7, confidenceMax: 1, limit: 10, offset: 0 }), 'listMergeCandidates');
  assert.equal(cand.total, 2, 'cand-001(0.96) + cand-003(0.78)');
  assert.ok(cand.list[0].a && cand.list[0].a.platform, 'candidate a resolved to source');
  const res = ok(await fn.resolveMerge.main({ pairId: 'cand-001', outcome: 'merge', operator: 'ops' }), 'resolveMerge');
  assert.equal(res.result.state, 'merged');
  assert.ok(res.result.entityId, 'merge entityId');
  const keep = ok(await fn.resolveMerge.main({ pairId: 'cand-003', outcome: 'keep-separate', operator: 'ops' }), 'resolveMerge keep');
  assert.equal(keep.result.state, 'kept_separate');
  const split = ok(await fn.splitEntity.main({ entityId: res.result.entityId, sourceIds: ['dp-8801'], operator: 'ops' }), 'splitEntity');
  assert.equal(split.ok, true);
  assert.ok(split.entities.length >= 2, 'split produces entities');
  console.log('PASS listMergeCandidates/resolveMerge/splitEntity');

  // 11. getOpenid（v1.3）：本地无 wx-server-sdk 时应静态降级为失败包络，不抛错、不泄漏字段
  const go = await fn.getOpenid.main({});
  assert.ok(go && typeof go.code === 'number' && Number.isInteger(go.code), 'getOpenid envelope code');
  if (go.code === 0) {
    assert.ok(go.data && typeof go.data.openid === 'string' && go.data.openid.length > 0, 'getOpenid data.openid');
    assert.equal(Object.keys(go.data).length, 1, 'getOpenid only returns openid');
  } else {
    assert.equal(go.code, 500, 'getOpenid degraded code');
    assert.equal(go.message, 'openid unavailable', 'getOpenid degraded message');
    assert.equal(go.data, undefined, 'getOpenid degraded has no data/sensitive fields');
  }
  console.log('PASS getOpenid: degraded envelope, no sensitive fields');

  // 12. 所有函数均 exports.main 且包络一致（上面已逐项覆盖）
  assert.equal(NAMES.length, 16, '16 cloud functions in NAMES');
  for (const n of NAMES) assert.equal(typeof fn[n].main, 'function', `${n}.main missing`);

  console.log('\nALL SMOKE TESTS PASSED (16 cloud functions)');
})().catch((err) => {
  console.error('SMOKE FAILED:', err && err.stack ? err.stack : err);
  process.exitCode = 1;
});
