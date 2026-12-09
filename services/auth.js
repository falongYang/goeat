'use strict';

/**
 * goeat 身份服务：openid 获取。
 * 优先级：app.globalData.openid → wx.cloud.callFunction('getOpenid') → 本地稳定 mock。
 * 纯 CommonJS；wx 不可用时（Node 测试）走 mock 分支。
 */

var STORAGE_KEY = 'goeat_openid';

/** 兼容小程序全局变量：优先 app.globalData.openid。 */
function _globalOpenid() {
  if (typeof getApp === 'function') {
    try {
      var app = getApp();
      if (app && app.globalData && app.globalData.openid) return app.globalData.openid;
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

/** 稳定 mock openid：优先复用本地已存值。 */
function _mockOpenid() {
  var saved = _storageGet();
  if (typeof saved === 'string' && saved.indexOf('mock-openid-') === 0) return saved;
  var id = 'mock-openid-' + Math.random().toString(36).slice(2, 10);
  _storageSet(id);
  return id;
}

/** 尝试云函数 getOpenid；不可用/失败时 resolve('')。 */
function _cloudOpenid() {
  return new Promise(function (resolve) {
    if (typeof wx === 'undefined' || !wx.cloud || !wx.cloud.callFunction) return resolve('');
    var timer = setTimeout(function () { resolve(''); }, 5000);
    try {
      wx.cloud.callFunction({
        name: 'getOpenid',
        success: function (res) {
          clearTimeout(timer);
          var result = res && res.result;
          var data = result && result.data;
          var id = (result && result.openid) || (data && (data.openid || data.result && data.result.openid)) || '';
          resolve(typeof id === 'string' ? id : '');
        },
        fail: function () { clearTimeout(timer); resolve(''); }
      });
    } catch (_e) {
      clearTimeout(timer);
      resolve('');
    }
  });
}

/**
 * 获取 openid：globalData → 云函数 → 稳定 mock（写 wx.setStorageSync('goeat_openid')）。
 * 始终 resolve 一个非空字符串。
 */
function getOpenid() {
  var fromGlobal = _globalOpenid();
  if (fromGlobal) return Promise.resolve(fromGlobal);
  return _cloudOpenid().then(function (id) {
    var finalId = id || _mockOpenid();
    _storageSet(finalId);
    return finalId;
  });
}

/** 显式设置 openid（写入本地存储，供后续复用）。 */
function setOpenid(id) {
  var value = typeof id === 'string' ? id : '';
  _storageSet(value);
  if (typeof getApp === 'function') {
    try {
      var app = getApp();
      if (app && app.globalData) app.globalData.openid = value;
    } catch (_e) { /* ignore */ }
  }
  return value;
}

module.exports = {
  getOpenid: getOpenid,
  setOpenid: setOpenid
};
