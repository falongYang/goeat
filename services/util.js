'use strict';

/**
 * goeat 共享工具函数（CONTRACT.md §1 全局约定 / §2 数据结构）。
 * 纯函数，无 wx/Node 内置依赖，可在小程序端与 Node 测试环境直接引用。
 */

/** 允许的深链域名白名单（CONTRACT.md §1.4 / §2.3）。 */
var ALLOWED_HOSTS = [
  'dianping.com',
  'meituan.com',
  'taobao.com',
  'douyin.com',
  'kuaishou.com',
  'example.com' // 夹具占位域名（云端 runtime.js:isAllowedQuoteUrl 放行，供离线比价深链）
];

var PLATFORM_NAMES = {
  dianping: '大众点评',
  meituan: '美团',
  taobao: '淘宝',
  douyin: '抖音',
  kuaishou: '快手'
};

var SOURCE_NAMES = {
  openapi: '官方开放平台',
  merchant_report: '商家提供',
  public_page: '公开信息'
};

var BIND_STATE_NAMES = {
  unbound: '未绑定',
  pending_verify: '待核验',
  verified: '已核验',
  rejected: '已拒绝'
};

var CLAIM_STATE_NAMES = {
  unclaimed: '未认领',
  claimed: '已认领',
  pending_review: '待审核',
  suspended: '已停用'
};

/** 格式化价格：¥ 前缀 + 两位小数；非法值返回 ¥0.00。 */
function formatPrice(n) {
  var v = Number(n);
  if (!isFinite(v) || v < 0) v = 0;
  return '¥' + v.toFixed(2);
}

/** 格式化距离：<1000 显示 "Xm"（取整），否则 "X.Xkm"（1 位小数）。 */
function formatDistance(meters) {
  var m = Number(meters);
  if (!isFinite(m) || m < 0) m = 0;
  if (m < 1000) return Math.round(m) + 'm';
  return (m / 1000).toFixed(1) + 'km';
}

/** 平台枚举 → 中文名；未知原样返回。 */
function platformName(platform) {
  return PLATFORM_NAMES[platform] || platform || '';
}

/** source 枚举 → 中文名；未知原样返回。 */
function sourceName(source) {
  return SOURCE_NAMES[source] || source || '';
}

/** bindState 枚举 → 中文名；未知原样返回。 */
function bindStateName(s) {
  return BIND_STATE_NAMES[s] || s || '';
}

/** claimState 枚举 → 中文名；未知原样返回。 */
function claimStateName(s) {
  return CLAIM_STATE_NAMES[s] || s || '';
}

/** trustLevel（1|2|3）→ 统一显示 L{n}；未知原样返回。CONTRACT.md §7.8 */
function trustLevelLabel(n) {
  if (n === 1 || n === 2 || n === 3) return 'L' + n;
  return n;
}

/** 埋点事件白名单 → 中文标签（CONTRACT.md §7.7，14 事件）；未知事件原样返回。 */
var TRACK_LABELS = {
  app_launch: '启动应用',
  scene_select: '选择场景',
  spin_start: '开始转盘',
  spin_result: '转盘结果',
  merchant_view: '查看商家',
  compare_view: '查看比价',
  best_price_click: '点击最优价',
  coupon_auto_claimed: '自动领券',
  coupon_claim: '领取优惠券',
  favorite_toggle: '切换收藏',
  filter_apply: '应用筛选',
  search_query: '搜索查询',
  share_click: '点击分享',
  price_watch_subscribe: '订阅降价提醒'
};

function trackLabel(event) {
  return TRACK_LABELS[event] || event;
}

/**
 * 名称归一化：去空白、去括号内容（中英文括号）、去尾部"店/分店"后缀、小写。
 * 供 utils/entity.js 与实体去重复用。
 */
function normalizeName(s) {
  if (typeof s !== 'string') return '';
  return s
    .replace(/[\s\u3000]+/g, '')                  // 空白
    .replace(/[（(][^）)]*[）)]/g, '')            // 括号内容（含括号）
    .replace(/(?:分)?店$/, '')                    // 尾部 店 / 分店
    .toLowerCase();
}

/** 球面距离（米），Haversine 公式；非法入参返回 NaN。 */
function haversine(lat1, lng1, lat2, lng2) {
  var a1 = Number(lat1), b1 = Number(lng1), a2 = Number(lat2), b2 = Number(lng2);
  if (![a1, b1, a2, b2].every(function (v) { return isFinite(v); })) return NaN;
  var R = 6371000; // 地球半径（米）
  var toRad = Math.PI / 180;
  var dLat = (a2 - a1) * toRad;
  var dLng = (b2 - b1) * toRad;
  var s = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(a1 * toRad) * Math.cos(a2 * toRad) *
    Math.sin(dLng / 2) * Math.sin(dLng / 2);
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(s)));
}

/**
 * 深链白名单校验：协议 http/https，主机名 ∈ ALLOWED_HOSTS（含子域，含夹具占位 example.com）。
 * 小程序端无 URL 构造器依赖，用正则解析，能力等价且更安全。
 */
function isAllowedUrl(url) {
  if (typeof url !== 'string' || url.length === 0) return false;
  var m = /^(https?):\/\/([^\/?#]+)([^\s]*)$/i.exec(url);
  if (!m) return false;
  var host = m[2].toLowerCase();
  // 去掉端口与 userinfo
  var at = host.lastIndexOf('@');
  if (at !== -1) host = host.slice(at + 1);
  var colon = host.indexOf(':');
  if (colon !== -1) host = host.slice(0, colon);
  return ALLOWED_HOSTS.some(function (allowed) {
    return host === allowed || host.endsWith('.' + allowed);
  });
}

/** 防抖：ms 内重复调用只执行最后一次。 */
function debounce(fn, ms) {
  var timer = null;
  var wait = Number(ms) || 0;
  return function () {
    var ctx = this;
    var args = arguments;
    if (timer) clearTimeout(timer);
    timer = setTimeout(function () {
      timer = null;
      fn.apply(ctx, args);
    }, wait);
  };
}

/** ISO 时间 → 'YYYY-MM-DD HH:mm'（本地时间）；非法返回空串。 */
function formatTime(iso) {
  var d = iso instanceof Date ? iso : new Date(iso);
  if (isNaN(d.getTime())) return '';
  function pad(n) { return n < 10 ? '0' + n : '' + n; }
  return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) +
    ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes());
}

module.exports = {
  ALLOWED_HOSTS: ALLOWED_HOSTS,
  formatPrice: formatPrice,
  formatDistance: formatDistance,
  platformName: platformName,
  sourceName: sourceName,
  bindStateName: bindStateName,
  claimStateName: claimStateName,
  trustLevelLabel: trustLevelLabel,
  trackLabel: trackLabel,
  TRACK_LABELS: TRACK_LABELS,
  normalizeName: normalizeName,
  haversine: haversine,
  isAllowedUrl: isAllowedUrl,
  debounce: debounce,
  formatTime: formatTime
};
