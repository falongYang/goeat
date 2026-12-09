'use strict';

/**
 * goeat 身份服务：openid 获取（v1.3 加固）。
 * 优先级：app.globalData.openid → 云函数 getOpenid（data.openid）→ 稳定 mock。
 * 特性：5 分钟 TTL 内存缓存 + 并发 Promise 合并；云失败/超时(≤5s)静默降级 mock，
 *      不抛错、不写敏感日志；wx 不可用时（Node 测试）直接走 mock，始终 resolve 非空字符串。
 * 纯 CommonJS。
 */

var STORAGE_KEY = 'goeat_openid';
var TTL_MS = 5 * 60 * 1000;   // 5 分钟 TTL

// 模块级缓存与并发合并状态
var _cacheId = '';
var _cacheTs = 0;
var _inflight = null;

/** 兼容小程序全局变量：优先 app.globalData.openid。 */
function _globalOpenid() {
  if (typeof getApp === 'function') {
    try {
      var app = getApp();
      if (app && app.globalData && typeof app.globalData.openid === 'string' && app.globalData.openid) {
        return app.globalData.openid;
      }
    } catch (_e) { /* 未初始化时忽略 */ }
  }
  return '';
}

function _storageGet() {
  if (typeof wx !== 'undefined' && wx.getStorageSync) {
    try { return wx.getStorageSync(STORAGE_KEY) || ''; } catch (_e) { /* ignore */ }
  }
  return '';
}

function _storageSet(id) {
  if (typeof wx !== 'undefined' && wx.setStorageSync) {
    try { wx.setStorageSync(STORAGE_KEY, id); } catch (_e) { /* ignore */ }
  }
}

/** 记录到内存缓存（TTL 从写入时刻起算）。 */
function _remember(id) {
  if (typeof id === 'string' && id) {
    _cacheId = id;
    _cacheTs = Date.now();
  }
}

/** 稳定 mock openid：优先复用本地已存值，始终返回 'mock-openid-' 前缀非空串。 */
function _mockOpenid() {
  var saved = _storageGet();
  if (typeof saved === 'string' && saved.indexOf('mock-openid-') === 0) return saved;
  var id = 'mock-openid-' + Math.random().toString(36).slice(2, 10);
  _storageSet(id);
  return id;
}

/**
 * 尝试云函数 getOpenid（≤5s 超时），成功取 data.openid（兼容 res.result.openid）。
 * 无云环境 / 超时 / 失败 / 空值 → resolve('')；绝不 reject、不写日志。
 */
function _cloudOpenid() {
  return new Promise(function (resolve) {
    if (typeof wx === 'undefined' || !wx.cloud || !wx.cloud.callFunction) return resolve('');
    var settled = false;
    function done(id) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(typeof id === 'string' ? id : '');
    }
    var timer = setTimeout(function () { done(''); }, 5000);
    try {
      wx.cloud.callFunction({
        name: 'getOpenid',
        data: {},
        success: function (res) {
          var result = res && res.result;
          var data = result && result.data;
          var id = (data && data.openid) || (result && result.openid) || '';
          done(id);
        },
        fail: function () { done(''); }
      });
    } catch (_e) {
      done('');
    }
  });
}

/** 实际解析：云函数 → mock，保证返回非空字符串。 */
function _resolveOpenid() {
  return _cloudOpenid().then(function (id) {
    var finalId = id || _mockOpenid();
    _storageSet(finalId);
    return finalId;
  });
}

/**
 * 获取 openid（始终 resolve 非空字符串）。
 * globalData 优先且同步返回；其后 TTL 缓存 → 并发合并 → 云/mock 链。
 */
function getOpenid() {
  var fromGlobal = _globalOpenid();
  if (fromGlobal) {
    _remember(fromGlobal);
    return Promise.resolve(fromGlobal);
  }

  var now = Date.now();
  if (_cacheId && (now - _cacheTs) < TTL_MS) {
    return Promise.resolve(_cacheId);
  }
  if (_inflight) {
    return _inflight;
  }

  _inflight = _resolveOpenid().then(function (id) {
    _inflight = null;
    _remember(id);
    return id;
  }, function () {
    // 兜底：任何异常都静默降级为稳定 mock，永不 reject。
    _inflight = null;
    var id = _mockOpenid();
    _remember(id);
    return id;
  });
  return _inflight;
}

/** 显式设置 openid（写本地存储 + 全局 + 刷新缓存；空值清空缓存）。 */
function setOpenid(id) {
  var value = typeof id === 'string' ? id : '';
  _storageSet(value);
  if (typeof getApp === 'function') {
    try {
      var app = getApp();
      if (app && app.globalData) app.globalData.openid = value;
    } catch (_e) { /* ignore */ }
  }
  if (value) {
    _remember(value);
  } else {
    _cacheId = '';
    _cacheTs = 0;
  }
  return value;
}

module.exports = {
  getOpenid: getOpenid,
  setOpenid: setOpenid
};
