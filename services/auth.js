'use strict';

/**
 * goeat 身份服务：openid 获取（v1.3 加固）。
 * 优先级：app.globalData.openid → 云函数 getOpenid（data.openid）→ 稳定 mock。
 * 特性：5 分钟 TTL 内存缓存 + 并发 Promise 合并；云失败/超时(≤5s)静默降级 mock，
 *      不抛错、不写敏感日志；wx 不可用时（Node 测试）直接走 mock，始终 resolve 非空字符串。
 * 纯 CommonJS。
 */

// v1.4 F1：真实 id 与 mock id 分键存储，禁止 mock 覆盖真实身份（CONTRACT §7.6.1）。
var STORAGE_REAL_KEY = 'goeat_openid_real';
var STORAGE_MOCK_KEY = 'goeat_openid_mock';
var STORAGE_LEGACY_KEY = 'goeat_openid'; // 旧版单键，仅作兼容读取/写入，不作为权威
var MOCK_PREFIX = 'mock-openid-';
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

/** 读某个 storage 键；wx 不可用返回空串。 */
function _storageRead(key) {
  if (typeof wx !== 'undefined' && wx.getStorageSync) {
    try { return wx.getStorageSync(key) || ''; } catch (_e) { /* ignore */ }
  }
  return '';
}

function _storageWrite(key, value) {
  if (typeof wx !== 'undefined' && wx.setStorageSync) {
    try { wx.setStorageSync(key, value); } catch (_e) { /* ignore */ }
  }
}

/** 是否为合法 mock id（严格前缀）。 */
function _isMock(id) {
  return typeof id === 'string' && id.indexOf(MOCK_PREFIX) === 0;
}

/**
 * 取上次保存过的「真实」openid：真实键优先，兼容旧单键中非 mock 的历史值。
 * 仅非 mock 值才算真实，避免旧逻辑写入的 mock 被误当成真实身份。
 */
function _savedRealId() {
  var real = _storageRead(STORAGE_REAL_KEY);
  if (typeof real === 'string' && real && !_isMock(real)) return real;
  var legacy = _storageRead(STORAGE_LEGACY_KEY);
  if (typeof legacy === 'string' && legacy && !_isMock(legacy)) return legacy;
  return '';
}

/** 取上次保存过的 mock id：mock 键优先，兼容旧单键。 */
function _savedMockId() {
  var mock = _storageRead(STORAGE_MOCK_KEY);
  if (_isMock(mock)) return mock;
  var legacy = _storageRead(STORAGE_LEGACY_KEY);
  if (_isMock(legacy)) return legacy;
  return '';
}

/**
 * 持久化 id：真实 id 写真实键，mock id 写 mock 键；
 * 旧单键继续同步写入以兼容旧页面，但真实 id 绝不会被任何 mock 覆盖。
 */
function _storageSet(id) {
  if (typeof id !== 'string' || !id) return;
  if (_isMock(id)) {
    _storageWrite(STORAGE_MOCK_KEY, id);
    _storageWrite(STORAGE_LEGACY_KEY, id); // 旧单键同步（仅旧页面读取）
  } else {
    _storageWrite(STORAGE_REAL_KEY, id);
    _storageWrite(STORAGE_LEGACY_KEY, id);
  }
}

/** 记录到内存缓存（TTL 从写入时刻起算）。 */
function _remember(id) {
  if (typeof id === 'string' && id) {
    _cacheId = id;
    _cacheTs = Date.now();
  }
}

/**
 * 稳定 mock openid（F1 核心守卫）：
 *  1. 存在上次真实 id → 直接复用真实 id，绝不生成新 mock 覆盖；
 *  2. 否则复用上次 mock id；都没有才新建 mock，前缀固定 'mock-openid-'。
 * 始终返回非空字符串。
 */
function _mockOpenid() {
  var real = _savedRealId();
  if (real) return real;
  var savedMock = _savedMockId();
  if (savedMock) return savedMock;
  var id = MOCK_PREFIX + Math.random().toString(36).slice(2, 10);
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

/**
 * v2.0 §8.1：微信手机号解密结果适配。
 * 调 getPhoneNumber 云函数；成功包络 code:0 + data 且非降级时：
 *  - data.phoneMask（自有解密，明文不出服务端）→ 直接采用真值脱敏号；
 *  - 或 data.phone（openapi 直连）→ 客户端计算脱敏掩码；
 * 未认证 / 降级 / 后端未就绪 / 失败一律 {state:'auth_required'}，绝不生成假手机号、绝不回显 code。
 * @param {string} code 微信 button 获取的一次性凭证
 * @returns {Promise<{state:'bound'|'auth_required'|'failed',phoneMask?:string}>}
 */
function getPhone(code) {
  var oneTimeCode = typeof code === 'string' ? code : '';
  if (!oneTimeCode) {
    return Promise.resolve({ state: 'auth_required' });
  }
  return new Promise(function (resolve) {
    if (typeof wx === 'undefined' || !wx.cloud || !wx.cloud.callFunction) {
      resolve({ state: 'auth_required' });
      return;
    }
    var settled = false;
    function done(result) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    }
    var timer = setTimeout(function () { done({ state: 'auth_required' }); }, 8000);
    try {
      wx.cloud.callFunction({
        name: 'getPhoneNumber',
        data: { code: oneTimeCode },
        success: function (res) {
          var result = res && res.result;
          // 云函数统一包络 {code:0,data}；非 0 一律 auth_required。
          if (!result || result.code !== 0 || !result.data) {
            done({ state: 'auth_required' });
            return;
          }
          var data = result.data;
          // 降级响应（degraded:true / 非 real）一律不采信，绝不展示假脱敏号。
          if (data.degraded === true || (data.source && data.source !== 'real')) {
            done({ state: 'auth_required' });
            return;
          }
          // 自有解密路径：明文不出服务端，直接采用服务端已脱敏的真值（须符合 前3****后4）。
          if (typeof data.phoneMask === 'string' && /^\d{3}\*{4}\d{4}$/.test(data.phoneMask)) {
            done({ state: 'bound', phoneMask: data.phoneMask });
            return;
          }
          // openapi 直连兼容路径：云端返回明文 phone，客户端本地计算脱敏（不回显明文）。
          var phone = data.phone;
          if (typeof phone !== 'string' || !phone) {
            done({ state: 'auth_required' });
            return;
          }
          var digits = phone.replace(/\D/g, '');
          if (digits.length < 7) {
            done({ state: 'auth_required' });
            return;
          }
          var phoneMask = digits.slice(0, 3) + '****' + digits.slice(-4);
          done({ state: 'bound', phoneMask: phoneMask });
        },
        fail: function () { done({ state: 'auth_required' }); }
      });
    } catch (_e) {
      done({ state: 'auth_required' });
    }
  });
}

module.exports = {
  getOpenid: getOpenid,
  setOpenid: setOpenid,
  getPhone: getPhone
};
