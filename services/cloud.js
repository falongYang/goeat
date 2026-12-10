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

/**
 * 无 wx 时的收藏镜像（对象形态 id→true，与 CONTRACT §7.6.3 一致）。
 * wx 可用时以 wx storage 的对象为准，旧版数组形态读取时自动转成对象。
 */
var _memoryFavorites = Object.create(null);
var FAVORITES_KEY = 'goeat_favorites';
var PRICE_WATCH_KEY = 'goeat_price_watch';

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

/** 预算串（'20-50' / '<30' / '100+'）→ 是否在区间内；无预算返回 true。 */
function matchBudget(avgPrice, budget) {
  if (!budget || budget === '不限') return true;
  var p = Number(avgPrice);
  var s = String(budget).replace(/[¥￥\s]/g, '');
  var m = /^(\d+)-(\d+)$/.exec(s);
  if (m) {
    // v1.4 F5：端点倒挂（如 '100-50'）按 [min,max] 处理，与云端 parseBudget 同口径。
    var lo = Number(m[1]);
    var hi = Number(m[2]);
    return p >= Math.min(lo, hi) && p <= Math.max(lo, hi);
  }
  m = /^[<＜](\d+)$/.exec(s);
  if (m) return p < Number(m[1]);
  m = /^(\d+)\+?$/.exec(s);
  if (m) return p >= Number(m[1]);
  return true;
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

/**
 * claimCoupons shim：复刻云端 runtime.js:676-743 的三条件守卫（CONTRACT §7.6.2 / §3）。
 *  1. openid 非空（字符串且长度>0）；2. autoClaimEnabled===true（默认关）；
 *  3. 渠道授权以服务端夹具为准，客户端自报 authorizedChannels 不采信。
 * 未授权渠道进 partialUnauthorized；券码 code 一律不进返回体。
 */
function shimClaimCoupons(data) {
  var d = data || {};
  var result = { newCoupons: [], alreadyClaimed: [], partialUnauthorized: [] };
  if (!d.openid || typeof d.openid !== 'string' || d.openid.length === 0) return result;
  if (d.autoClaimEnabled !== true) return result;

  var available = Array.isArray(fixtures.coupons.data.available) ? fixtures.coupons.data.available : [];
  var authorized = Array.isArray(fixtures.coupons.data.authorizedChannels)
    ? fixtures.coupons.data.authorizedChannels : [];
  var requested = Array.isArray(d.channels) && d.channels.length > 0 ? d.channels : CHANNEL_ORDER.slice();

  var okChannels = [];
  var noChannels = [];
  var seenNo = Object.create(null);
  requested.forEach(function (ch) {
    if (ch === 'platform') {
      // 平台券仅显式请求时领取，不走授权渠道判定（与云端一致）
      okChannels.push(ch);
      return;
    }
    if (authorized.indexOf(ch) >= 0) okChannels.push(ch);
    else if (!seenNo[ch]) { seenNo[ch] = true; noChannels.push(ch); }
  });
  result.partialUnauthorized = noChannels;
  if (okChannels.length === 0) return result;

  var nowIso = new Date().toISOString();
  available.forEach(function (coupon) {
    if (okChannels.indexOf(coupon.channel) < 0) return;
    if (coupon.status && coupon.status !== 'unclaimed') return;
    // 构造 UserCoupon：不含 code / evidence 等敏感字段，与云端 buildUserCoupon 同结构。
    result.newCoupons.push({
      openid: d.openid,
      couponId: coupon.id,
      id: coupon.id,
      channel: coupon.channel,
      status: 'claimed',
      claimTime: nowIso,
      source: 'auto',
      merchantId: coupon.merchantId === undefined ? null : coupon.merchantId
    });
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
