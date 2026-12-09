/**
 * goeat · 比价口径单元测试（对应 CONTRACT.md §2.2 / §3 comparePrices）
 * 运行：node tests/test_pricing.js
 */
const assert = require('assert');

// 被测公式：与 CONTRACT.md 一致（此处独立于实现，用于回归契约口径）
function computeSummary(quotes) {
  const order = ['dianping', 'meituan', 'taobao', 'douyin', 'kuaishou'];
  const list = order.map(p => {
    const q = quotes.find(x => x.platform === p);
    if (!q) return { platform: p, missing: true, price: null, afterCouponPrice: null };
    return {
      platform: p,
      price: q.price,
      couponFaceValue: q.couponFaceValue || 0,
      afterCouponPrice: Math.max(q.price - (q.couponFaceValue || 0), 0),
      rating: q.rating || 0,
      needsCheck: !!q.needsCheck,
      updatedAt: q.updatedAt,
    };
  });
  const candidates = list.filter(x => !x.missing && !x.needsCheck)
    .sort((a, b) => a.afterCouponPrice - b.afterCouponPrice || b.couponFaceValue - a.couponFaceValue || b.rating - a.rating);
  const bestQuote = candidates.length ? candidates[0] : null;
  const priced = list.filter(x => x.price != null);
  const marketAvgPrice = priced.length ? priced.reduce((s, x) => s + x.price, 0) / priced.length : null;
  const maxPrice = priced.length ? Math.max(...priced.map(x => x.price)) : null;
  const maxSaving = bestQuote && maxPrice != null ? +(maxPrice - bestQuote.afterCouponPrice).toFixed(2) : null;
  const savingRate = bestQuote && marketAvgPrice ? ((1 - bestQuote.afterCouponPrice / marketAvgPrice) * 100).toFixed(1) + '%' : null;
  const stale = list.some(x => x.updatedAt && Date.now() - new Date(x.updatedAt).getTime() > 30 * 60 * 1000);
  return { list, bestQuote, marketAvgPrice, maxSaving, savingRate, stale };
}

function run() {
  const now = new Date().toISOString();
  const quotes = [
    { platform: 'dianping', price: 88, couponFaceValue: 10, rating: 4.6, updatedAt: now },
    { platform: 'meituan', price: 85, couponFaceValue: 0, rating: 4.8, updatedAt: now },
    { platform: 'taobao', price: 92, couponFaceValue: 20, rating: 4.3, updatedAt: now },
    { platform: 'douyin', price: 79, couponFaceValue: 5, rating: 4.5, updatedAt: now, needsCheck: true },
  ];
  const s = computeSummary(quotes);
  assert.strictEqual(s.list.length, 5, '固定 5 渠道');
  assert.strictEqual(s.list[4].missing, true, '缺失渠道 null');
  assert.strictEqual(s.list[0].afterCouponPrice, 78);
  assert.strictEqual(s.list[2].afterCouponPrice, 72);
  assert.ok(s.bestQuote, '应有最优价');
  assert.strictEqual(s.bestQuote.platform, 'taobao', '淘宝券后 72 最低；抖音 74 但口径待核实不参与');
  assert.strictEqual(s.stale, false);
  assert.ok(s.maxSaving > 0);
  assert.ok(/^\d+\.\d%$/.test(s.savingRate), 'savingRate 一位小数百分比');
  console.log('pricing summary', JSON.stringify({best: s.bestQuote.platform, after: s.bestQuote.afterCouponPrice, avg: s.marketAvgPrice, saving: s.maxSaving, rate: s.savingRate}));
  console.log('test_pricing.js: PASS');
}

try { run(); } catch (e) { console.error('test_pricing.js: FAIL', e.message); process.exit(1); }
