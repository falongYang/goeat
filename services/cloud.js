'use strict';

/**
 * goeat 云调用封装 + 离线降级 shim（CONTRACT.md §1.1 / §1.3 / §3 / §7.3 / §8）。
 *
 * callFunction(name, data) → Promise<解包后的 data>
 *   - 云环境可用：wx.cloud.callFunction({name,data})，res.result.code===0 → resolve(result.data)，
 *     否则 reject(Error(message))；调用失败/不可用 → 自动走本地 shim。
 *   - 业务错误(res.result.code!==0) → 原样 reject(Error(message))，不用夹具伪装成功。
 *   - 小程序端无 fs，shim 数据来自 services/fixtures.js（由 data/fixtures/*.json 原样内联）。
 *
 * §7.3 对拍口径：shim 与云端 runtime.js 对同一入参返回结构/枚举/数值一致，差异仅允许
 * 数据源（夹具 vs 真实）导致的差异；对拍时由 lead 的门禁测试剔除 ts/券码等动态字段。
 * §8 v2.0 新增接口 shim 一律带 source 标识；凭据未就绪只返回降级态，绝不伪造真实数据。
 */

var fixtures = require('./fixtures');

/** 云环境 ID（goeat 真实云开发环境，2026-12-10 确认）。 */
var ENV = 'cloud1-d3gzwwnnub56d09f9';

var CHANNEL_ORDER = ['dianping', 'meituan', 'taobao', 'douyin', 'kuaishou'];
var CHANNEL_NAME = {
  dianping: '大众点评', meituan: '美团', taobao: '淘宝', douyin: '抖音', kuaishou: '快手'
};
var STALE_THRESHOLD_MS = 30 * 60 * 1000;
var PRICE_CACHE_PREFIX = 'price:';
var PRICE_CACHE_TTL_MS = 30 * 60 * 1000;

var _cloudReady = false;

/**
 * 无 wx 时的收藏镜像（对象形态 id→true，与 CONTRACT §7.6.3 一致）。
 * wx 可用时以 wx storage 的对象为准，旧版数组形态读取时自动转成对象。
 */
var _memoryFavorites = Object.create(null);
var FAVORITES_KEY = 'goeat_favorites';
var PRICE_WATCH_KEY = 'goeat_price_watch';

/**
 * 领券幂等账本（§7.3 / §8.7 P1-3）：键 openid|couponId，值为 UserCoupon。
 * wx 可用时持久化到 storage（跨冷启动仍幂等），否则模块级内存对象。
 * 与云端 claimStore 同语义：同一 openid 对同一券只能新领一次，再次命中进 alreadyClaimed。
 */
var CLAIM_KEY = 'goeat_claim_ledger';
var _memoryClaims = Object.create(null);

/**
 * 埋点离线镜像（§7.2/§7.3）：与云端 analyticsStore 同构的聚合真值。
 * wx 可用时优先用 storage，否则用模块级内存 Map；trackEvent 写入、getAnalytics 聚合读出。
 */
var ANALYTICS_EVENTS = ['app_launch', 'scene_select', 'spin_start', 'spin_result', 'merchant_view',
  'compare_view', 'best_price_click', 'coupon_auto_claimed', 'coupon_claim', 'favorite_toggle',
  'filter_apply', 'search_query', 'share_click', 'price_watch_subscribe'];
var ANALYTICS_SENSITIVE_KEYS = ['code', 'phone', 'licenseNo', 'evidence'];
var ANALYTICS_KEY = 'goeat_analytics';
var _memoryAnalytics = Object.create(null);
function _readAnalytics() {
  if (typeof wx !== 'undefined' && wx.getStorageSync) {
    try {
      var saved = wx.getStorageSync(ANALYTICS_KEY);
      if (saved && typeof saved === 'object' && !Array.isArray(saved)) return saved;
    } catch (_e) { /* ignore */ }
  }
  return _memoryAnalytics;
}
function _writeAnalytics(obj) {
  _memoryAnalytics = obj;
  if (typeof wx !== 'undefined' && wx.setStorageSync) {
    try { wx.setStorageSync(ANALYTICS_KEY, obj); } catch (_e) { /* ignore */ }
  }
}

/** 将任意历史形态（数组 / 对象 / 其它）归一为 id→true 对象。 */
function _normalizeFavorites(saved) {
  var out = Object.create(null);
  if (Array.isArray(saved)) {
    saved.forEach(function (id) { if (id != null) out[String(id)] = true; });
  } else if (saved && typeof saved === 'object') {
    Object.keys(saved).forEach(function (k) { if (saved[k]) out[k] = true; });
  }
  return out;
}

/** 读取当前收藏镜像（wx 优先，其次模块级内存对象）。 */
function _readFavorites() {
  if (typeof wx !== 'undefined' && wx.getStorageSync) {
    try { return _normalizeFavorites(wx.getStorageSync(FAVORITES_KEY)); } catch (_e) { /* ignore */ }
  }
  return _memoryFavorites;
}

/** 写回收藏镜像；wx 可用写 wx storage，同时同步内存对象。 */
function _writeFavorites(obj) {
  _memoryFavorites = obj;
  if (typeof wx !== 'undefined' && wx.setStorageSync) {
    try { wx.setStorageSync(FAVORITES_KEY, obj); } catch (_e) { /* ignore */ }
  }
}

/** 读取领券幂等账本（wx storage 优先，值须为对象）。 */
function _readClaims() {
  if (typeof wx !== 'undefined' && wx.getStorageSync) {
    try {
      var saved = wx.getStorageSync(CLAIM_KEY);
      if (saved && typeof saved === 'object' && !Array.isArray(saved)) return saved;
    } catch (_e) { /* ignore */ }
  }
  return _memoryClaims;
}

/** 写入领券幂等账本。 */
function _writeClaims(obj) {
  _memoryClaims = obj;
  if (typeof wx !== 'undefined' && wx.setStorageSync) {
    try { wx.setStorageSync(CLAIM_KEY, obj); } catch (_e) { /* ignore */ }
  }
}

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
  // v1.4 F7：example.com 作为夹具占位域名放行（含子域），供离线比价深链使用；
  // 与 services/util.js 同口径（CONTRACT §7.8）。真实深链仍只允许平台白名单。
  return ['dianping.com', 'meituan.com', 'taobao.com', 'douyin.com', 'kuaishou.com', 'example.com'].some(function (h) {
    return host === h || host.endsWith('.' + h);
  });
}

/** 预算串（'20-50' / '<30' / '100+'）→ 区间对象；与 runtime.js:parseBudget 同口径。 */
function parseBudget(budget) {
  if (!budget || typeof budget !== 'string') return null;
  var s = budget.replace(/[¥￥\s]/g, '');
  var m = /^[<＜](\d+)$/.exec(s);
  if (m) return { low: -Infinity, high: Number(m[1]), lt: true };
  m = /^(\d+)-(\d+)$/.exec(s);
  if (m) {
    var lo = Number(m[1]);
    var hi = Number(m[2]);
    return { low: Math.min(lo, hi), high: Math.max(lo, hi), lt: false };
  }
  m = /^(\d+)\+?$/.exec(s);
  if (m) return { low: Number(m[1]), high: Infinity, lt: false };
  return null;
}

/** toggleFavorite shim：按 merchantId 幂等切换收藏状态，镜像统一为 id→true 对象（F3 / CONTRACT §7.6.3）。 */
function shimToggleFavorite(merchantId) {
  var id = String(merchantId || '');
  var favs = _readFavorites();
  var favorited = !favs[id];
  if (favorited) favs[id] = true; else delete favs[id];
  _writeFavorites(favs);
  return { favorited: favorited };
}

// ---------------------------------------------------------------------------
// 实体去重（§7.4）：复用 utils/entity.js 的同款实现，避免服务层再漂移。
// ---------------------------------------------------------------------------

var entity = require('../utils/entity.js');

// ---------------------------------------------------------------------------
// 比价 shim（§7.3 对拍核心）
// ---------------------------------------------------------------------------

/** 单条报价二次校验 + 重算（不采信夹具预存汇总值）；字段集严格对齐 runtime.js:sanitizeQuote。 */
function sanitizeQuote(raw, now) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { quote: null, valid: false };

  var priceValid = isFiniteNumber(raw.price) && raw.price >= 0;
  var faceRaw = raw.couponFaceValue;
  var faceValid = faceRaw === undefined || faceRaw === null || (isFiniteNumber(faceRaw) && faceRaw >= 0);
  var channel = CHANNEL_ORDER.indexOf(raw.channel) >= 0 ? raw.channel : null;

  var price = priceValid ? raw.price : 0;
  var couponFaceValue = faceValid ? (faceRaw || 0) : 0;
  var afterCouponPrice = Math.max(price - couponFaceValue, 0);

  var whitelisted = isAllowedUrl(raw.url);
  var updatedMs = typeof raw.updatedAt === 'string' ? Date.parse(raw.updatedAt) : NaN;
  var stale = isFinite(updatedMs) && (now - updatedMs) > STALE_THRESHOLD_MS;

  var quote = {
    id: typeof raw.id === 'string' ? raw.id : '',
    merchantId: typeof raw.merchantId === 'string' ? raw.merchantId : '',
    channel: channel || '',
    channelName: channel ? CHANNEL_NAME[channel] : (raw.channelName || ''),
    productName: typeof raw.productName === 'string' ? raw.productName : '',
    price: price,
    originalPrice: isFiniteNumber(raw.originalPrice) && raw.originalPrice >= 0 ? raw.originalPrice : price,
    perPerson: raw.perPerson === true,
    couponFaceValue: couponFaceValue,
    couponId: typeof raw.couponId === 'string' && raw.couponId.length > 0 ? raw.couponId : null,
    afterCouponPrice: afterCouponPrice,
    url: whitelisted ? raw.url : '',
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : new Date(now).toISOString(),
    source: ['openapi', 'merchant_report', 'public_page'].indexOf(raw.source) >= 0 ? raw.source : 'public_page',
    needsCheck: raw.needsCheck === true,
    stale: stale
  };

  // P2-4：shim 不再注入 rating 字段（云端 sanitizeQuote 不写 quote.rating）
  if (!whitelisted && typeof raw.url === 'string' && raw.url.length > 0) quote.deepLinkBlocked = true;
  if (!priceValid) {
    quote.needsCheck = true;
    quote.validationError = 'invalid_price';
  }
  if (!faceValid) {
    quote.needsCheck = true;
    quote.validationError = 'invalid_coupon_face_value';
  }
  return { quote: quote, valid: priceValid && faceValid && !!channel };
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

/**
 * 比价摘要重算（与 runtime.js:computePriceSummary 同口径）：
 * 夹具预存 bestPrice/bestQuote/stale 一律忽略；并列先比有券，再比评分（rating 只做 tie-break，
 * 不写入 quote），渠道固定顺序稳定回退。
 */
function computePriceSummary(quotes, options) {
  var opts = options || {};
  var now = isFiniteNumber(opts.now) ? opts.now : Date.now();
  var rating = isFiniteNumber(opts.rating) ? opts.rating : 0;
  var aligned = alignToFiveSlots(quotes);

  var entries = aligned.map(function (raw, idx) {
    var r = sanitizeQuote(raw, now);
    return { quote: r.quote, valid: r.valid, idx: idx };
  });
  var outputQuotes = entries.map(function (e) { return e.quote; });
  var usable = entries.filter(function (e) { return e.valid && e.quote && !e.quote.needsCheck; });
  var pricedValues = entries.filter(function (e) { return e.valid && e.quote; }).map(function (e) { return e.quote.price; });

  var bestEntry = null;
  if (usable.length > 0) {
    var hasCoupon = function (e) { return e.quote.couponFaceValue > 0; };
    usable.sort(function (a, b) {
      if (a.quote.afterCouponPrice !== b.quote.afterCouponPrice) return a.quote.afterCouponPrice - b.quote.afterCouponPrice;
      if (hasCoupon(a) !== hasCoupon(b)) return hasCoupon(a) ? -1 : 1;
      var ar = isFiniteNumber(a.quote.rating) ? a.quote.rating : rating;
      var br = isFiniteNumber(b.quote.rating) ? b.quote.rating : rating;
      if (ar !== br) return br - ar;
      return a.idx - b.idx;
    });
    bestEntry = usable[0];
  }

  var bestQuote = bestEntry ? bestEntry.quote : null;
  var bestPrice = bestQuote ? bestQuote.afterCouponPrice : null;
  var marketAvgPrice = pricedValues.length > 0
    ? Math.round(pricedValues.reduce(function (a, b) { return a + b; }, 0) / pricedValues.length * 100) / 100
    : 0;
  var maxPrice = pricedValues.length > 0 ? Math.max.apply(null, pricedValues) : 0;
  var maxSaving = isFiniteNumber(bestPrice) ? Math.round((maxPrice - bestPrice) * 100) / 100 : 0;
  var savingRate = (maxPrice > 0 && isFiniteNumber(bestPrice))
    ? (Math.round(maxSaving / maxPrice * 1000) / 10).toFixed(1) + '%'
    : '0.0%';
  var stale = entries.some(function (e) { return e.quote && e.quote.stale === true; });
  var noData = outputQuotes.every(function (q) { return q === null; });

  return { quotes: outputQuotes, bestQuote: bestQuote, bestPrice: bestPrice, marketAvgPrice: marketAvgPrice,
    maxSaving: maxSaving, savingRate: savingRate, stale: stale, noData: noData };
}

/** comparePrices shim：读夹具 → 二次校验 → 离线重算（与云端同结构，无 rating 字段）。 */
function shimComparePrices(data) {
  var d = data || {};
  var merchantId = d.merchantId || fixtures.quotes.defaultMerchantId;
  var entry = fixtures.quotes.data[merchantId];
  var rawQuotes = entry && Array.isArray(entry.quotes) ? entry.quotes : [];

  var rating = 0;
  var merchant = (fixtures.merchants.data.list || []).filter(function (m) { return m.id === merchantId; })[0];
  if (merchant && isFiniteNumber(merchant.rating)) rating = merchant.rating;

  var summary = computePriceSummary(rawQuotes, { now: Date.now(), rating: rating });
  return { merchantId: merchantId, quotes: summary.quotes, bestQuote: summary.bestQuote,
    bestPrice: summary.bestPrice, marketAvgPrice: summary.marketAvgPrice, maxSaving: summary.maxSaving,
    savingRate: summary.savingRate, stale: summary.stale, noData: summary.noData };
}

// ---------------------------------------------------------------------------
// getMerchants shim（§7.3 / §8.7 P1-2）
// ---------------------------------------------------------------------------

/** 球面距离（米）：夹具 distance 为权威；缺失时按 lat/lng 实时 haversine（与云端同口径）。 */
function distanceFor(m, lat, lng) {
  if (isFiniteNumber(m.distance)) return m.distance;
  if ([lat, lng, m.lat, m.lng].every(isFiniteNumber)) return entity.haversineMeters(lat, lng, m.lat, m.lng);
  return Infinity;
}

/**
 * getMerchants shim：与 runtime.js:getMerchants 同口径——
 * 业务/地理过滤（含营业状态）→ 默认 auto 去重 → 来源/绑定只读聚合 → 分页 limit 默认12/封顶20。
 * 修复点：①营业状态过滤 ②limit 封顶 ③bindings 不再伪造 URL，缺失为空数组 ④多余字段不注入 ⑤默认 auto 去重。
 */
function shimGetMerchants(data) {
  var d = data || {};
  var filters = d.filters && typeof d.filters === 'object' ? d.filters : {};
  var dedupMode = d.dedupMode === 'raw' ? 'raw' : 'auto';
  var radius = isFiniteNumber(filters.radius) ? filters.radius
    : (isFiniteNumber(d.radius) ? d.radius : undefined);
  var minRating = isFiniteNumber(filters.minRating) ? filters.minRating
    : (isFiniteNumber(d.minRating) ? d.minRating : undefined);
  var budgetRange = parseBudget(filters.budget || d.budget);

  var limit = d.limit === undefined ? 12 : Number(d.limit);
  if (!isFinite(limit) || Math.floor(limit) !== limit || limit < 1) limit = 12;
  if (limit > 20) limit = 20;
  var offset = d.offset === undefined ? 0 : Number(d.offset);
  if (!isFinite(offset) || Math.floor(offset) !== offset || offset < 0) offset = 0;

  var lat = d.lat;
  var lng = d.lng;
  var all = (fixtures.merchants.data.list || []).map(function (m) { return Object.assign({}, m); });

  // 来源夹具按 mergedInto 反查，供 includeSources 聚合展示（与云端 byEntity 同口径）
  var byEntity = Object.create(null);
  (fixtures.merchantSources.data.sources || []).forEach(function (s) {
    if (!s.mergedInto) return;
    if (!byEntity[s.mergedInto]) byEntity[s.mergedInto] = [];
    byEntity[s.mergedInto].push(Object.assign({}, s));
  });

  all = all.filter(function (m) {
    if (d.scene && m.scene !== d.scene) return false;
    if (d.category && m.category !== d.category) return false;
    if (isFiniteNumber(minRating) && !(m.rating >= minRating)) return false;
    if (budgetRange) {
      var inLow = budgetRange.low === -Infinity ? true : m.avgPrice >= budgetRange.low;
      var inHigh = budgetRange.high === Infinity ? true
        : (budgetRange.lt ? m.avgPrice < budgetRange.high : m.avgPrice <= budgetRange.high);
      if (!(inLow && inHigh)) return false;
    }
    if (isFiniteNumber(radius) && distanceFor(m, lat, lng) > radius) return false;
    // 营业状态过滤：休息中不返回；即将营业保留（v1.1 口径）
    if (m.status !== '营业中' && m.status !== '即将营业') return false;
    return true;
  });

  if (dedupMode === 'auto') all = entity.dedupeMerchants(all);

  var list = all.map(function (m) {
    var out = Object.assign({}, m);
    if (d.includeSources === true) {
      out.sources = entity.dedupeSources((m.sources || []).concat(byEntity[m.id] || []));
    }
    if (d.includeBindings === true) {
      // 绑定关系以服务端 entityStore 为真值；离线无本地绑定账本，返回空数组，绝不伪造 URL。
      out.bindings = [];
    }
    return out;
  });

  return { list: list.slice(offset, offset + limit), total: list.length };
}

// ---------------------------------------------------------------------------
// claimCoupons shim（§8.7 P1-3）：幂等账本 + 价格缓存失效
// ---------------------------------------------------------------------------

/** 本地价格缓存失效：领券成功后清除受影响商家的比价缓存（与云端 invalidatePriceCacheLocal 同语义）。 */
function invalidatePriceCacheLocal(merchantId) {
  if (!merchantId) return;
  try {
    if (typeof wx !== 'undefined' && wx.removeStorageSync) {
      wx.removeStorageSync(PRICE_CACHE_PREFIX + merchantId);
    }
  } catch (_e) { /* 失效失败静默，不阻断领券 */ }
}

/**
 * claimCoupons shim：三条件守卫（openid / autoClaimEnabled===true / 服务端授权夹具），
 * 加本地幂等账本（openid|couponId 命中走 alreadyClaimed），券码 code 绝不进返回体。
 * 与 runtime.js:claimCoupons 同结构：{newCoupons, alreadyClaimed, partialUnauthorized}。
 */
function shimClaimCoupons(data) {
  var d = data || {};
  var result = { newCoupons: [], alreadyClaimed: [], partialUnauthorized: [] };
  if (!d.openid || typeof d.openid !== 'string' || d.openid.length === 0) return result;
  if (d.autoClaimEnabled !== true) return result;

  var authorized = Array.isArray(fixtures.coupons.data.authorizedChannels)
    ? fixtures.coupons.data.authorizedChannels : [];
  var requested = Array.isArray(d.channels) && d.channels.length > 0 ? d.channels : CHANNEL_ORDER.slice();

  var okChannels = [];
  var noChannels = [];
  requested.forEach(function (ch) {
    if (ch === 'platform') {
      // 平台券仅显式请求时领取，不走授权渠道判定（与云端一致）
      if (requested.indexOf('platform') >= 0) okChannels.push(ch);
      return;
    }
    if (authorized.indexOf(ch) >= 0) okChannels.push(ch);
    else if (noChannels.indexOf(ch) < 0) noChannels.push(ch);
  });
  result.partialUnauthorized = noChannels;
  if (okChannels.length === 0) return result;

  var available = Array.isArray(fixtures.coupons.data.available) ? fixtures.coupons.data.available : [];
  var ledger = _readClaims();
  var nowIso = new Date().toISOString();
  var touched = [];
  available.forEach(function (coupon) {
    if (okChannels.indexOf(coupon.channel) < 0) return;
    if (coupon.status && coupon.status !== 'unclaimed') return;
    var key = d.openid + '|' + coupon.id;
    if (ledger[key]) {
      result.alreadyClaimed.push(coupon.id);
      return;
    }
    // UserCoupon：不含 code / evidence 等敏感字段，与云端 buildUserCoupon 同结构。
    var userCoupon = {
      openid: d.openid,
      couponId: coupon.id,
      id: coupon.id, // 兼容页面按 c.id 合并卡包（couponId 为权威字段）
      channel: coupon.channel,
      status: 'claimed',
      claimTime: nowIso,
      source: 'auto',
      merchantId: coupon.merchantId === undefined ? null : coupon.merchantId
    };
    ledger[key] = userCoupon;
    result.newCoupons.push(userCoupon);
    if (userCoupon.merchantId) touched.push(userCoupon.merchantId);
  });
  if (result.newCoupons.length > 0) _writeClaims(ledger);

  // 成功回写：领券后失效相关商家比价缓存（与云端同口径）
  touched.forEach(function (merchantId) {
    try { invalidatePriceCacheLocal(merchantId); } catch (_e) { /* silent */ }
  });
  return result;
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

/** searchMerchants shim（§7.2）：对 name/tags/category/address 做大小写不敏感子串匹配。 */
function shimSearchMerchants(data) {
  var d = data || {};
  var list = (fixtures.merchants.data.list || []).slice();
  var kw = typeof d.keyword === 'string' ? d.keyword.trim().toLowerCase() : '';
  if (kw) {
    list = list.filter(function (m) {
      var fields = [m.name, m.category, m.address].concat(Array.isArray(m.tags) ? m.tags : []);
      return fields.some(function (f) {
        return typeof f === 'string' && f.toLowerCase().indexOf(kw) >= 0;
      });
    });
  }
  if (d.scene) list = list.filter(function (m) { return m.scene === d.scene; });
  var total = list.length;
  var limit = d.limit != null ? Number(d.limit) : 12;
  if (!isFinite(limit) || limit < 0) limit = 12;
  if (limit > 20) limit = 20;
  var offset = d.offset != null ? Number(d.offset) : 0;
  if (!isFinite(offset) || offset < 0) offset = 0;
  return { list: list.slice(offset, offset + limit), total: total };
}

/** getFavorites shim（§7.2）：从本地收藏镜像取商家 id，映射 fixtures；limit 上限 20。 */
function shimGetFavorites(data) {
  var d = data || {};
  var result = { list: [], total: 0 };
  if (!d.openid || typeof d.openid !== 'string' || d.openid.length === 0) return result;
  var favs = _readFavorites();
  var ids = Object.keys(favs).filter(function (k) { return favs[k]; });
  var all = (fixtures.merchants.data.list || []).filter(function (m) { return ids.indexOf(m.id) >= 0; });
  var total = all.length;
  var limit = d.limit != null ? Number(d.limit) : 12;
  if (!isFinite(limit) || limit < 0) limit = 12;
  if (limit > 20) limit = 20;
  var offset = d.offset != null ? Number(d.offset) : 0;
  if (!isFinite(offset) || offset < 0) offset = 0;
  return { list: all.slice(offset, offset + limit), total: total };
}

/** getPriceWatchList shim（§7.2）：本地无 watchStore，读 wx storage goeat_price_watch，缺省空列表。 */
function shimGetPriceWatchList(data) {
  var d = data || {};
  if (!d.openid || typeof d.openid !== 'string' || d.openid.length === 0) return { list: [] };
  if (typeof wx !== 'undefined' && wx.getStorageSync) {
    try {
      var saved = wx.getStorageSync(PRICE_WATCH_KEY);
      if (Array.isArray(saved)) return { list: saved };
    } catch (_e) { /* ignore */ }
  }
  return { list: [] };
}

/** trackEvent shim：与云端同口径——白名单校验、剔敏感字段、写离线镜像，任何失败静默 ok。 */
function shimTrackEvent(d) {
  if (!d || ANALYTICS_EVENTS.indexOf(d.event) < 0) return { ok: true };
  var ts = isFiniteNumber(d.ts) ? d.ts : Date.now();
  var safeParams = null;
  if (d.params && typeof d.params === 'object' && !Array.isArray(d.params)) {
    safeParams = {};
    Object.keys(d.params).forEach(function (k) {
      if (ANALYTICS_SENSITIVE_KEYS.indexOf(k) >= 0) return;
      safeParams[k] = d.params[k];
    });
  }
  try {
    var store = _readAnalytics();
    var key = (d.openid || '') + '|' + d.event + '|' + ts + '|' + Math.random().toString(16).slice(2);
    store[key] = { event: d.event, ts: ts, openid: typeof d.openid === 'string' ? d.openid : '', params: safeParams };
    _writeAnalytics(store);
  } catch (_e) { /* 埋点失败静默 */ }
  return { ok: true };
}

/** getAnalytics shim：与云端同口径——按 event 聚合 count、ts 取最近、limit/offset 封顶，不回传 openid。 */
function shimGetAnalytics(d) {
  var event = d && d.event;
  var limit = d && d.limit !== undefined ? Number(d.limit) : 20;
  if (!isFiniteNumber(limit) || limit < 1) limit = 20;
  if (limit > 50) limit = 50;
  var offset = d && d.offset !== undefined ? Number(d.offset) : 0;
  if (!isFiniteNumber(offset) || offset < 0) offset = 0;
  var byEvent = new Map();
  try {
    var store = _readAnalytics();
    Object.keys(store).forEach(function (k) {
      var v = store[k];
      if (!v || !v.event) return;
      if (event && typeof event === 'string' && v.event !== event) return;
      var ts = isFiniteNumber(v.ts) ? v.ts : 0;
      var prev = byEvent.get(v.event);
      if (!prev) byEvent.set(v.event, { event: v.event, ts: ts, count: 1 });
      else { prev.count += 1; if (ts > prev.ts) prev.ts = ts; }
    });
  } catch (_e) {
    return { list: [], total: 0 };
  }
  var all = Array.from(byEvent.values()).sort(function (a, b) { return b.ts - a.ts; });
  return { list: all.slice(offset, offset + limit), total: all.length };
}

// ---------------------------------------------------------------------------
// v2.0 新接口 shim 降级（§8.5）：结构与云端一致，带 source 标识，绝不伪造真实数据。
// ---------------------------------------------------------------------------

/**
 * getPhoneNumber shim：认证未就绪 → 一律 auth_required，不生成假手机号。
 * 云端未认证返回业务错误 {code:503,message:'authentication required'}，
 * callFunction 遇到业务错误会 reject（不降级）；这里给离线路径返回统一结构。
 */
function shimGetPhoneNumber(d) {
  return {
    code: 503,
    message: 'authentication required'
  };
}

/** bindPhone shim：服务端绑定未就绪 → bound:false，不写本地手机号真值、不伪造脱敏号。 */
function shimBindPhone(d) {
  return { bound: false, phoneMask: '', degraded: true };
}

/** getProfile shim：只读聚合，未就绪时 phoneMask 省略、渠道全 unauthorized、定位未授权。 */
function shimGetProfile(d) {
  var openid = d && typeof d.openid === 'string' ? d.openid : '';
  // 与 runtime.js:getProfile 降级路径对齐：空 openid 返回空 channels，不伪造渠道态。
  if (!openid) return { openid: '', channels: [], locationConsent: false, degraded: true };
  return {
    openid: openid,
    channels: CHANNEL_ORDER.map(function (p) { return { platform: p, state: 'unauthorized' }; }),
    locationConsent: false,
    degraded: true
  };
}

/** channelAuthState shim：后端未就绪，五平台一律 unauthorized（§8.2），不伪造授权时间。 */
function shimChannelAuthState(d) {
  return {
    list: CHANNEL_ORDER.map(function (p) { return { platform: p, state: 'unauthorized' }; }),
    degraded: true
  };
}

/**
 * startChannelAuth shim：与 runtime.js:startChannelAuth 降级路径同构——
 * 后端未就绪时返回 {state:'authorizing',message,degraded:true}，无 authUrl/凭据，不发起未授权请求。
 * 页面据 degraded 显示「暂不可用」引导，不伪造授权成功。
 */
function shimStartChannelAuth(d) {
  return {
    state: 'authorizing',
    message: '授权引导暂不可用，请稍后重试',
    degraded: true
  };
}

/** reverseGeocode shim：自有后端未就绪 → 降级地址，标 source:'fixture' + degraded:true。 */
function shimReverseGeocode(d) {
  return {
    address: '定位解析暂不可用',
    city: '',
    district: '',
    degraded: true,
    source: 'fixture'
  };
}

/** merchantProxy shim：自有后端未就绪 → 返回 fixture 商家列表并强制标 source:'fixture'。 */
function shimMerchantProxy(d) {
  var dd = d || {};
  var action = dd.action || '';
  var params = dd.params && typeof dd.params === 'object' ? dd.params : {};
  // 与 runtime.js:merchantProxy 降级路径同构：degraded 标在 data 内，顶层强制 source:'fixture'。
  var limit = isFiniteNumber(params.limit) ? Math.min(Math.max(params.limit, 0), 20) : 12;
  if (action === 'getMerchants' || action === 'listMerchants' || action === 'search') {
    var list = (fixtures.merchants.data.list || []).slice(0, limit);
    return { source: 'fixture', data: { list: list, total: fixtures.merchants.data.total || list.length, degraded: true } };
  }
  return { source: 'fixture', data: { list: [], total: 0, degraded: true } };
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

    case 'claimCoupons':
      return shimClaimCoupons(d);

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

    // ---- v1.4 新增接口离线降级（CONTRACT §7.2 / §7.3：结构与云端一致）----
    case 'searchMerchants':
      return shimSearchMerchants(d);

    case 'getFavorites':
      return shimGetFavorites(d);

    case 'trackEvent':
      return shimTrackEvent(d);

    case 'checkContent':
      return { pass: true, degraded: true };

    case 'getPriceWatchList':
      return shimGetPriceWatchList(d);

    case 'getAnalytics':
      return shimGetAnalytics(d);

    // ---- v2.0 新增接口（CONTRACT §8.5）：一律降级态，带 source 标识 ----
    case 'getPhoneNumber':
      return shimGetPhoneNumber(d);

    case 'bindPhone':
      return shimBindPhone(d);

    case 'getProfile':
      return shimGetProfile(d);

    case 'channelAuthState':
      return shimChannelAuthState(d);

    case 'startChannelAuth':
      return shimStartChannelAuth(d);

    case 'reverseGeocode':
      return shimReverseGeocode(d);

    case 'merchantProxy':
      return shimMerchantProxy(d);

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
