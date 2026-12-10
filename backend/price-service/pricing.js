'use strict';

/**
 * 比价服务端重算（CONTRACT.md §2.4 / §9.3）。
 * 口径与 cloudfunctions/comparePrices 的 computePriceSummary 完全一致：
 *  - 夹具预存的 bestPrice/bestQuote/stale 一律忽略，只把 quotes 当数据源。
 *  - afterCouponPrice = max(price - couponFaceValue, 0)
 *  - 最优价 = 券后最低；并列先比有券(couponFaceValue>0)再比评分，再按固定渠道序稳定回退
 *  - marketAvgPrice = 有报价 price 的算术平均（保留 2 位）
 *  - maxSaving = max(price) - bestPrice
 *  - savingRate = maxSaving / maxPrice * 100，1 位小数百分比字符串（分母是市场最高价，不是均价）
 *  - stale = 任一报价 updatedAt 距今 > 30min
 *  - needsCheck=true 不参与最优价竞争
 *  - 五渠道固定顺序，缺失 null 占位
 */
const C = require('./constants');
const adapters = require('./adapters');

const isFiniteNumber = (v) => typeof v === 'number' && Number.isFinite(v);

/** 深链域名白名单校验（§1.4）：仅官方域名。 */
function isAllowedQuoteUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || rawUrl.length === 0) return false;
  try {
    const u = new URL(rawUrl);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
    const host = u.hostname.toLowerCase();
    return C.PLATFORM_DOMAINS.some((d) => host === d || host.endsWith(`.${d}`));
  } catch (_e) {
    return false;
  }
}

/** 服务端二次校验单条报价，返回 {quote, valid}。 */
function sanitizeQuote(raw, rating = 0, now = Date.now()) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { quote: null, valid: false };

  const priceValid = isFiniteNumber(raw.price) && raw.price >= 0;
  const faceRaw = raw.couponFaceValue;
  const faceValid = faceRaw === undefined || faceRaw === null ||
    (isFiniteNumber(faceRaw) && faceRaw >= 0);
  const channel = C.CHANNEL_ORDER.includes(raw.channel) ? raw.channel : null;

  const price = priceValid ? raw.price : 0;
  const couponFaceValue = faceValid ? (faceRaw || 0) : 0;
  const afterCouponPrice = Math.max(price - couponFaceValue, 0);

  const whitelisted = isAllowedQuoteUrl(raw.url);
  const updatedMs = typeof raw.updatedAt === 'string' ? Date.parse(raw.updatedAt) : NaN;
  const stale = Number.isFinite(updatedMs) && (now - updatedMs) > C.STALE_THRESHOLD_MS;

  const quote = {
    id: typeof raw.id === 'string' ? raw.id : '',
    merchantId: typeof raw.merchantId === 'string' ? raw.merchantId : '',
    channel: channel || '',
    channelName: channel ? C.CHANNEL_NAME[channel] : (raw.channelName || ''),
    productName: typeof raw.productName === 'string' ? raw.productName : '',
    price,
    originalPrice: isFiniteNumber(raw.originalPrice) && raw.originalPrice >= 0 ? raw.originalPrice : price,
    perPerson: raw.perPerson === true,
    couponFaceValue,
    couponId: typeof raw.couponId === 'string' && raw.couponId.length > 0 ? raw.couponId : null,
    afterCouponPrice,
    url: whitelisted ? raw.url : '',
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : new Date(now).toISOString(),
    source: ['openapi', 'merchant_report', 'public_page'].includes(raw.source) ? raw.source : 'public_page',
    needsCheck: raw.needsCheck === true,
    stale,
  };

  if (!whitelisted && typeof raw.url === 'string' && raw.url.length > 0) quote.deepLinkBlocked = true;
  if (!priceValid) {
    quote.needsCheck = true;
    quote.validationError = 'invalid_price';
  }
  if (!faceValid) {
    quote.needsCheck = true;
    quote.validationError = 'invalid_coupon_face_value';
  }
  return { quote, valid: priceValid && faceValid && !!channel };
}

/** 报价对齐固定 5 槽：大众点评/美团/淘宝/抖音/快手，缺失为 null。 */
function alignToFiveSlots(quotes) {
  const slots = new Array(C.CHANNEL_ORDER.length).fill(null);
  if (!Array.isArray(quotes)) return slots;
  for (const raw of quotes) {
    if (!raw || typeof raw !== 'object') continue;
    const idx = C.CHANNEL_ORDER.indexOf(raw.channel);
    if (idx === -1) continue;
    if (slots[idx] === null) slots[idx] = raw; // 同渠道重复仅取第一条
  }
  return slots;
}

/**
 * 纯函数：比价摘要重算。
 * @param {Array} quotes 原始报价数组
 * @param {Object} options {now, rating}
 * @returns merchantPriceSummary + quotes/bestQuote/noData
 */
function computePriceSummary(quotes, options = {}) {
  const now = isFiniteNumber(options.now) ? options.now : Date.now();
  const rating = isFiniteNumber(options.rating) ? options.rating : 0;
  const aligned = alignToFiveSlots(quotes);

  const entries = aligned.map((raw, idx) => {
    const { quote, valid } = sanitizeQuote(raw, rating, now);
    return { quote, valid, idx };
  });

  const outputQuotes = entries.map((e) => e.quote);
  const usable = entries.filter((e) => e.valid && e.quote && !e.quote.needsCheck);
  const pricedValues = entries.filter((e) => e.valid && e.quote).map((e) => e.quote.price);

  let bestEntry = null;
  if (usable.length > 0) {
    const hasCoupon = (e) => e.quote.couponFaceValue > 0;
    usable.sort((a, b) => {
      if (a.quote.afterCouponPrice !== b.quote.afterCouponPrice) {
        return a.quote.afterCouponPrice - b.quote.afterCouponPrice;
      }
      if (hasCoupon(a) !== hasCoupon(b)) return hasCoupon(a) ? -1 : 1;
      const ar = isFiniteNumber(a.quote.rating) ? a.quote.rating : rating;
      const br = isFiniteNumber(b.quote.rating) ? b.quote.rating : rating;
      if (ar !== br) return br - ar;
      return a.idx - b.idx; // 稳定回退：渠道固定顺序
    });
    bestEntry = usable[0];
  }

  const bestQuote = bestEntry ? bestEntry.quote : null;
  const bestPrice = bestQuote ? bestQuote.afterCouponPrice : null;
  const marketAvgPrice = pricedValues.length > 0
    ? Math.round((pricedValues.reduce((a, b) => a + b, 0) / pricedValues.length) * 100) / 100
    : 0;
  const maxPrice = pricedValues.length > 0 ? Math.max(...pricedValues) : 0;
  const maxSaving = Number.isFinite(bestPrice)
    ? Math.round((maxPrice - bestPrice) * 100) / 100
    : 0;
  const savingRate = maxPrice > 0 && Number.isFinite(bestPrice)
    ? `${(Math.round((maxSaving / maxPrice) * 1000) / 10).toFixed(1)}%`
    : '0.0%';
  const stale = entries.some((e) => e.quote && e.quote.stale === true);
  const noData = outputQuotes.every((q) => q === null);

  return {
    quotes: outputQuotes,
    bestQuote,
    bestPrice,
    marketAvgPrice,
    maxSaving,
    savingRate,
    stale,
    noData,
  };
}

/**
 * 真实数据链路总开关。
 * 只有当五平台开放 API 真正接入、且 adapter.fetchQuote 能返回 source:'real' 的授权报价时，
 * 才允许翻为 true。当前未接入任何真实 API，务必保持 false —— 即便 env 注入了凭据，
 * 也绝不能把 fixture 数字标成 source:'real'（§8.0.1 / §9.3）。
 */
const REAL_DATA_READY = false;

/**
 * 当前数据源状态。
 * @returns {source:'real'|'fixture', degraded:boolean}
 */
function sourceState() {
  if (!REAL_DATA_READY) return { source: 'fixture', degraded: true };
  const allReady = C.CHANNEL_ORDER.every((p) => adapters.channelAvailable(p));
  return allReady
    ? { source: 'real', degraded: false }
    : { source: 'fixture', degraded: true };
}

module.exports = {
  isFiniteNumber,
  isAllowedQuoteUrl,
  sanitizeQuote,
  alignToFiveSlots,
  computePriceSummary,
  sourceState,
  REAL_DATA_READY,
};
