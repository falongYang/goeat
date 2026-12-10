'use strict';

/**
 * goeat 埋点服务（v1.4 R4，CONTRACT.md §7.7 / §7.2 trackEvent）。
 *
 * - 14 事件白名单，非白名单静默丢弃（返回 false）。
 * - params 敏感字段 code/phone/licenseNo/evidence 一律剔除（§1.5）。
 * - payload = {event, params, ts:Date.now(), openid?}。
 * - 云上报走 services/cloud.js:callFunction('trackEvent', payload)，fire-and-forget、失败静默。
 * - 同时写本地环形缓冲 wx.setStorageSync('goeat_track_buf', 最近 50 条) 供调试。
 * - 任何异常静默返回 false，绝不抛错、不阻断业务。
 * - Node（无 wx）环境：仅做白名单校验 + 敏感过滤并返回 boolean，不 require cloud（避免副作用）。
 * 纯 CommonJS、无新依赖、无敏感日志。
 */

var STORAGE_KEY = 'goeat_track_buf';
var BUF_MAX = 50;

/** §7.7 埋点事件白名单（14 事件，trackEvent 只接受这些）。 */
var EVENTS = [
  'app_launch',
  'scene_select',
  'spin_start',
  'spin_result',
  'merchant_view',
  'compare_view',
  'best_price_click',
  'coupon_auto_claimed',
  'coupon_claim',
  'favorite_toggle',
  'filter_apply',
  'search_query',
  'share_click',
  'price_watch_subscribe'
];

/** §1.5 敏感字段，禁止写日志/埋点。 */
var SENSITIVE_KEYS = ['code', 'phone', 'licenseNo', 'evidence'];

function _hasWx() {
  return typeof wx !== 'undefined';
}

/** 剔除 params 中的敏感字段，返回全新普通对象；非对象入参返回 {}。 */
function _sanitize(params) {
  var out = {};
  if (!params || typeof params !== 'object' || Array.isArray(params)) return out;
  Object.keys(params).forEach(function (k) {
    if (SENSITIVE_KEYS.indexOf(k) >= 0) return;
    out[k] = params[k];
  });
  return out;
}

/** 同步尽力取 openid（不引入异步副作用）：globalData → storage；取不到返回 ''。 */
function _openid() {
  if (!_hasWx()) return '';
  try {
    if (typeof getApp === 'function') {
      var app = getApp();
      if (app && app.globalData && typeof app.globalData.openid === 'string' && app.globalData.openid) {
        return app.globalData.openid;
      }
    }
  } catch (_e) { /* 未初始化时忽略 */ }
  try {
    if (wx.getStorageSync) return wx.getStorageSync('goeat_openid') || '';
  } catch (_e) { /* ignore */ }
  return '';
}

/** 写本地环形缓冲，保留最近 BUF_MAX 条；失败静默。 */
function _writeBuffer(entry) {
  if (!_hasWx() || !wx.setStorageSync) return;
  try {
    var buf = wx.getStorageSync(STORAGE_KEY);
    if (!Array.isArray(buf)) buf = [];
    buf.push(entry);
    if (buf.length > BUF_MAX) buf = buf.slice(buf.length - BUF_MAX);
    wx.setStorageSync(STORAGE_KEY, buf);
  } catch (_e) { /* ignore */ }
}

/**
 * 上报一个白名单事件。
 * @param {string} event 事件名，必须 ∈ EVENTS
 * @param {object} [params] 事件参数（敏感字段会被剔除）
 * @returns {boolean} 是否进入处理流程；非白名单/异常返回 false
 */
function track(event, params) {
  try {
    if (typeof event !== 'string' || EVENTS.indexOf(event) < 0) return false;
    var cleanParams = _sanitize(params);

    // Node 环境（无 wx）：只做白名单校验与敏感过滤，不 require cloud、不碰 storage。
    if (!_hasWx()) return true;

    var payload = { event: event, params: cleanParams, ts: Date.now() };
    var openid = _openid();
    if (openid) payload.openid = openid;

    // 本地环形缓冲（调试用），失败不影响后续云上报。
    _writeBuffer(payload);

    // 云上报：fire-and-forget，任何失败静默吞掉，绝不阻断业务。
    try {
      var cloudSvc = require('./cloud.js');
      var p = cloudSvc.callFunction('trackEvent', payload);
      if (p && typeof p.catch === 'function') {
        p.catch(function () { /* 静默 */ });
      }
    } catch (_e) { /* 静默：云模块不可用也不影响返回 */ }

    return true;
  } catch (_e) {
    return false;
  }
}

module.exports = {
  track: track,
  EVENTS: EVENTS
};
