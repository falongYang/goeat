'use strict';

/**
 * goeat 云调用封装 + 离线降级 shim（CONTRACT.md §1.1 / §1.3 / §3）。
 *
 * callFunction(name, data) → Promise<解包后的 data>
 *   - 云环境可用：wx.cloud.callFunction({name,data})，res.result.code===0 → resolve(result.data)，
 *     否则 reject(Error(message))；调用失败/不可用 → 自动走本地 shim。
 *   - 小程序端无 fs，shim 数据来自 services/fixtures.js（由 data/fixtures/*.json 原样内联）。
 */

var fixtures = require('./fixtures');

/** 云环境 ID（goeat 真实云开发环境，2026-12-10 确认）。 */
var ENV = 'cloud1-d3gzwwnnub56d09f9';

var CHANNEL_ORDER = ['dianping', 'meituan', 'taobao', 'douyin', 'kuaishou'];
var CHANNEL_NAME = {
  dianping: '大众点评', meituan: '美团', taobao: '淘宝', douyin: '抖音', kuaishou: '快手'
};
var STALE_THRESHOLD_MS = 30 * 60 * 1000;

var _cloudReady = false;

/** 无 wx 环境时的收藏集合兜底（模块级内存 Set）。 */
var _memoryFavorites = new Set();
var FAVORITES_KEY = 'goeat_favorites';

/** 云环境是否已初始化且可调用。 */
function cloudAvailable() {
  return typeof wx !== 'undefined' && !!(wx.cloud) && typeof wx.cloud.callFunction === 'function' && _cloudReady;
}

/** 初始化云开发；失败静默。显式 env 优先于 ENV。 */
function initCloud(env) {
  if (typeof wx === 'undefined' || !wx.cloud || typeof wx.cloud.init !== 'function') return false;
  try {
    wx.cloud.init({ env: env || ENV });
    _cloudReady = true;
    return true;
  } catch (_e) {
    _cloudReady = false;
    return false;
  }
}

// ---------------------------------------------------------------------------
// 本地 shim 工具
// ---------------------------------------------------------------------------

function isFiniteNumber(v) {
  return typeof v === 'number' && isFinite(v);
}

/** 深链白名单校验（CONTRACT.md §1.4）；与 services/util.js 同口径。 */
function isAllowedUrl(url) {
  if (typeof url !== 'string' || url.length === 0) return false;
  var m = /^(https?):\/\/([^\/?#]+)([^\s]*)$/i.exec(url);
  if (!m) return false;
  var host = m[2].toLowerCase();
  var at = host.lastIndexOf('@');
  if (at !== -1) host = host.slice(at + 1);
  var colon = host.indexOf(':');
  if (colon !== -1) host = host.slice(0, colon);
  return ['dianping.com', 'meituan.com', 'taobao.com', 'douyin.com', 'kuaishou.com'].some(function (h) {
    return host === h || host.endsWith('.' + h);
  });
}

/** 预算串（'20-50' / '<30' / '100+'）→ 是否在区间内；无预算返回 true。 */
function matchBudget(avgPrice, budget) {
  if (!budget || budget === '不限') return true;
  var p = Number(avgPrice);
  var s = String(budget).replace(/[¥￥\s]/g, '');
  var m = /^(\d+)-(\d+)$/.exec(s);
  if (m) return p >= Number(m[1]) && p <= Number(m[2]);
  m = /^[<＜](\d+)$/.exec(s);
  if (m) return p < Number(m[1]);
  m = /^(\d+)\+?$/.exec(s);
  if (m) return p >= Number(m[1]);
  return true;
}

/** toggleFavorite shim：按 merchantId 幂等切换收藏状态，持久化到 wx 存储或内存 Set。 */
function shimToggleFavorite(merchantId) {
  var id = String(merchantId || '');
  var favs = null;
  var useWx = typeof wx !== 'undefined' && wx.getStorageSync && wx.setStorageSync;
  if (useWx) {
    try {
      var saved = wx.getStorageSync(FAVORITES_KEY);
      favs = new Set(Array.isArray(saved) ? saved : []);
    } catch (_e) { favs = null; }
  }
  var store = useWx && favs ? favs : _memoryFavorites;
  var favorited = !store.has(id);
  if (favorited) store.add(id); else store.delete(id);
  if (useWx && favs) {
    try { wx.setStorageSync(FAVORITES_KEY, Array.from(favs)); } catch (_e) { /* ignore */ }
  }
  return { favorited: favorited };
}

/** 单条报价二次校验 + 重算（不采信夹具预存汇总值）。 */
function sanitizeQuote(raw, now, rating) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { quote: null, valid: false };
  var price = isFiniteNumber(raw.price) && raw.price >= 0 ? raw.price : 0;
  var face = (raw.couponFaceValue === undefined || raw.couponFaceValue === null)
    ? 0 : (isFiniteNumber(raw.couponFaceValue) && raw.couponFaceValue >= 0 ? raw.couponFaceValue : 0);
  var channel = CHANNEL_ORDER.indexOf(raw.channel) >= 0 ? raw.channel : '';
  var updatedMs = typeof raw.updatedAt === 'string' ? Date.parse(raw.updatedAt) : NaN;
  var quote = {
    id: typeof raw.id === 'string' ? raw.id : '',
    merchantId: typeof raw.merchantId === 'string' ? raw.merchantId : '',
    channel: channel,
    channelName: channel ? CHANNEL_NAME[channel] : (raw.channelName || ''),
    productName: typeof raw.productName === 'string' ? raw.productName : '',
    price: price,
    originalPrice: isFiniteNumber(raw.originalPrice) && raw.originalPrice >= 0 ? raw.originalPrice : price,
    perPerson: raw.perPerson === true,
    couponFaceValue: face,
    couponId: typeof raw.couponId === 'string' && raw.couponId.length > 0 ? raw.couponId : null,
    afterCouponPrice: Math.max(price - face, 0), // 服务端口径重算
    url: isAllowedUrl(raw.url) ? raw.url : '',
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : new Date(now).toISOString(),
    source: ['openapi', 'merchant_report', 'public_page'].indexOf(raw.source) >= 0 ? raw.source : 'public_page',
    needsCheck: raw.needsCheck === true,
    stale: isFinite(updatedMs) && now - updatedMs > STALE_THRESHOLD_MS
  };
  if (isFiniteNumber(raw.rating)) quote.rating = raw.rating;
  else if (isFiniteNumber(rating)) quote.rating = rating;
  var valid = isFiniteNumber(raw.price) && raw.price >= 0 && !!channel;
  if (!valid) quote.needsCheck = true;
  return { quote: quote, valid: valid };
}

/** 报价按 5 渠道归位（固定顺序，缺失 null）。 */
function alignToFiveSlots(quotes) {
  var slots = [null, null, null, null, null];
  if (!Array.isArray(quotes)) return slots;
  quotes.forEach(function (raw) {
    if (!raw || typeof raw !== 'object') return;
    var idx = CHANNEL_ORDER.indexOf(raw.channel);
    if (idx === -1 || slots[idx] !== null) return;
    slots[idx] = raw;
  });
  return slots;
}

/** comparePrices：读夹具 → 重算摘要（与后端 computePriceSummary 同口径）。 */
function shimComparePrices(data) {
  var merchantId = (data && data.merchantId) || fixtures.quotes.defaultMerchantId;
  var entry = fixtures.quotes.data[merchantId];
  var rawQuotes = entry && Array.isArray(entry.quotes) ? entry.quotes : [];

  var merchant = (fixtures.merchants.data.list || []).filter(function (m) { return m.id === merchantId; })[0];
  var rating = merchant && isFiniteNumber(merchant.rating) ? merchant.rating : 0;

  var now = Date.now();
  var aligned = alignToFiveSlots(rawQuotes);
  var entries = aligned.map(function (raw) {
    var r = sanitizeQuote(raw, now, rating);
    return { quote: r.quote, valid: r.valid };
  });
  var outputQuotes = entries.map(function (e) { return e.quote; }); // 固定 5 项
  var usable = entries.filter(function (e) { return e.valid && e.quote && !e.quote.needsCheck; });
  var priced = entries.filter(function (e) { return e.valid && e.quote; }).map(function (e) { return e.quote.price; });

  var hasCoupon = function (e) { return e.quote.couponFaceValue > 0; };
  usable.sort(function (a, b) {
    if (a.quote.afterCouponPrice !== b.quote.afterCouponPrice) return a.quote.afterCouponPrice - b.quote.afterCouponPrice;
    if (hasCoupon(a) !== hasCoupon(b)) return hasCoupon(a) ? -1 : 1;
    var ar = isFiniteNumber(a.quote.rating) ? a.quote.rating : rating;
    var br = isFiniteNumber(b.quote.rating) ? b.quote.rating : rating;
    if (ar !== br) return br - ar;
    return CHANNEL_ORDER.indexOf(a.quote.channel) - CHANNEL_ORDER.indexOf(b.quote.channel);
  });

  var bestQuote = usable.length ? usable[0].quote : null;
  var bestPrice = bestQuote ? bestQuote.afterCouponPrice : null;
  var marketAvgPrice = priced.length ? Math.round(priced.reduce(function (a, b) { return a + b; }, 0) / priced.length * 100) / 100 : 0;
  var maxPrice = priced.length ? Math.max.apply(null, priced) : 0;
  var maxSaving = bestPrice !== null ? Math.round((maxPrice - bestPrice) * 100) / 100 : 0;
  var savingRate = (maxPrice > 0 && bestPrice !== null)
    ? (Math.round(maxSaving / maxPrice * 1000) / 10).toFixed(1) + '%'
    : '0.0%';
  var stale = entries.some(function (e) { return e.quote && e.quote.stale; });
  var noData = outputQuotes.every(function (q) { return q === null; });

  return {
    merchantId: merchantId,
    quotes: outputQuotes,
    bestQuote: bestQuote,
    bestPrice: bestPrice,
    marketAvgPrice: marketAvgPrice,
    maxSaving: maxSaving,
    savingRate: savingRate,
    stale: stale,
    noData: noData
  };
}

/** getMerchants：地理/业务过滤 + 分页 + 来源/绑定聚合。 */
function shimGetMerchants(data) {
  var d = data || {};
  var filters = d.filters || {};
  var list = (fixtures.merchants.data.list || []).slice();

  if (d.scene) list = list.filter(function (m) { return m.scene === d.scene; });
  if (d.category) list = list.filter(function (m) { return m.category === d.category; });
  if (d.minRating != null) list = list.filter(function (m) { return m.rating >= Number(d.minRating); });
  var radius = d.radius != null ? d.radius : filters.radius;
  if (radius != null) list = list.filter(function (m) { return m.distance <= Number(radius); });
  var budget = d.budget != null ? d.budget : filters.budget;
  if (budget && budget !== '不限') list = list.filter(function (m) { return matchBudget(m.avgPrice, budget); });

  var total = list.length;
  var limit = d.limit != null ? Number(d.limit) : 12;
  var offset = d.offset != null ? Number(d.offset) : 0;
  list = list.slice(offset, offset + limit);

  var wantSources = d.includeSources === true;
  var wantBindings = d.includeBindings === true;
  if (wantSources || wantBindings) {
    var allSources = (fixtures.merchantSources.data.sources || []);
    var candidates = (fixtures.merchantSources.data.candidates || []);
    list = list.map(function (m) {
      var out = Object.assign({}, m);
      var owned = allSources.filter(function (s) { return s.mergedInto === m.id; });
      if (wantSources) {
        out.sources = owned.map(function (s) {
          var copy = Object.assign({}, s);
          delete copy.mergedInto; // 对外结构不含聚合内部字段
          return copy;
        });
      }
      if (wantBindings) {
        out.bindings = owned.filter(function (s) { return CHANNEL_ORDER.indexOf(s.platform) >= 0; }).map(function (s) {
          return {
            platform: s.platform,
            url: 'https://' + s.platform + '.com/merchant/' + (s.platformMerchantId || m.id),
            bindState: s.trustLevel === 1 ? 'verified' : 'pending_verify',
            verifiedAt: s.trustLevel === 1 ? s.capturedAt : null
          };
        });
      }
      out.verified = owned.some(function (s) { return s.trustLevel === 1; });
      out.claimState = out.verified ? 'claimed' : 'unclaimed';
      out.mergedFrom = owned.map(function (s) { return s.platformMerchantId; }).filter(Boolean);
      var ids = out.mergedFrom;
      var related = candidates.filter(function (c) { return ids.indexOf(c.a) >= 0 || ids.indexOf(c.b) >= 0; });
      if (related.length) {
        out.confidence = related.reduce(function (max, c) { return Math.max(max, c.confidence || 0); }, 0);
      }
      return out;
    });
  }

  return { list: list, total: total };
}

/** listMergeCandidates：默认人工裁决 band 0.70–0.92，支持显式区间覆盖。 */
function shimListMergeCandidates(data) {
  var d = data || {};
  var min = d.confidenceMin != null ? Number(d.confidenceMin) : 0.70;
  var max = d.confidenceMax != null ? Number(d.confidenceMax) : 0.92;
  var all = (fixtures.merchantSources.data.candidates || []).filter(function (c) {
    return c.confidence >= min && c.confidence <= max;
  });
  var total = all.length;
  var limit = d.limit != null ? Number(d.limit) : all.length;
  var offset = d.offset != null ? Number(d.offset) : 0;
  return { list: all.slice(offset, offset + limit), total: total };
}

/** 各云函数的本地返回值（语义合理、与 CONTRACT.md §3 对齐）。 */
function localShim(name, data) {
  var d = data || {};
  switch (name) {
    case 'getMerchants':
      return shimGetMerchants(d);

    case 'getWeather':
      return fixtures.weather.data;

    case 'getRecommend':
      return fixtures.recommend.data;

    case 'comparePrices':
      return shimComparePrices(d);

    case 'recordHistory':
      return { ok: true };

    case 'toggleFavorite':
      return shimToggleFavorite(d.merchantId);

    case 'claimCoupons': {
      var available = (fixtures.coupons.data.available || []);
      var authorized = fixtures.coupons.data.authorizedChannels || [];
      var channels = Array.isArray(d.channels) && d.channels.length ? d.channels : authorized;
      var newCoupons = [];
      var unauthorized = [];
      channels.forEach(function (ch) {
        if (authorized.indexOf(ch) < 0) { unauthorized.push(ch); return; }
        available.forEach(function (c) {
          if (c.channel === ch) newCoupons.push(Object.assign({}, c, { status: 'claimed', claimTime: new Date().toISOString() }));
        });
      });
      return { newCoupons: newCoupons, alreadyClaimed: [], partialUnauthorized: unauthorized };
    }

    case 'invalidatePriceCache':
      return { ok: true };

    case 'watchPrice':
      return { ok: true, subscribed: d.action !== 'unsubscribe' };

    case 'upsertMerchantProfile':
      return { entityId: d.entityId || d.openid || 'entity-local', claimState: 'claimed' };

    case 'claimMerchant':
      return { entityId: d.entityId || 'entity-local', claimState: 'pending_review' };

    case 'bindPlatformEntry':
      return {
        platform: d.platform || '',
        url: d.url || '',
        bindState: 'pending_verify',
        verifiedAt: null,
        evidence: d.evidence ? '已提交凭证' : undefined
      };

    case 'listMergeCandidates':
      return shimListMergeCandidates(d);

    case 'resolveMerge':
      return { ok: true, result: d.outcome || 'merge' };

    case 'splitEntity':
      return { ok: true, entities: [] };

    case 'getOpenid':
      return { openid: 'mock-openid-shim' };

    default:
      return {};
  }
}

/**
 * 统一入口（CONTRACT.md §1.1）：
 *   - 云环境不可用 / 传输层失败(fail) / 调用抛错 → 本地 shim 降级（离线能力保留）；
 *   - 云函数业务错误(res.result.code!==0) → 原样 reject(Error(message))，
 *     绝不用本地夹具伪装成功（如把"认领被拒"伪装成 pending_review）。
 */
function callFunction(name, data) {
  if (!cloudAvailable()) return Promise.resolve(localShim(name, data));

  return new Promise(function (resolve, reject) {
    try {
      wx.cloud.callFunction({
        name: name,
        data: data || {},
        success: function (res) {
          var result = res && res.result;
          if (result && result.code === 0) return resolve(result.data);
          // 业务错误：打标记后原样拒绝，不进入下面的传输层降级分支
          var err = new Error((result && result.message) || ('云函数 ' + name + ' 返回异常'));
          err.goeatBusinessError = true;
          reject(err);
        },
        fail: function (err) { reject(err); }
      });
    } catch (err) {
      reject(err);
    }
  }).catch(function (err) {
    if (err && err.goeatBusinessError) throw err; // 业务错误不降级，暴露给调用方
    return localShim(name, data);                  // 仅传输层失败/不可用降级
  });
}

module.exports = {
  ENV: ENV,
  initCloud: initCloud,
  callFunction: callFunction,
  call: callFunction, // 别名
  cloudAvailable: cloudAvailable
};
