'use strict';

/**
 * goeat 三方适配层（v2.0 §8.2，凭据无关）。
 * - 绑定查询：当前工程未注入任何开放平台凭据，一律 state:'unavailable'，
 *   零网络请求、不持有/不接触 Secret、不写日志。
 * - 渠道授权状态机：前端不持有凭据、不直接发 HTTP 请求；仅经 services/cloud.js
 *   的云函数入口（channelAuthState / startChannelAuth）读取/发起授权引导。
 *   后端未就绪或调用失败一律降级（全 unauthorized + degraded:true），不伪造授权。
 * 纯 CommonJS。
 */

var PLATFORMS = ['dianping', 'meituan', 'taobao', 'douyin', 'kuaishou'];

/** §8.2 冻结状态枚举。 */
var CHANNEL_STATES = ['unauthorized', 'authorizing', 'authorized', 'denied', 'expired'];

var cloudSvc = null;
try {
  cloudSvc = require('./cloud.js');
} catch (_e) {
  cloudSvc = null;
}

function _isPlatform(p) {
  return PLATFORMS.indexOf(p) >= 0;
}

function _isChannelState(s) {
  return CHANNEL_STATES.indexOf(s) >= 0;
}

/** 后端未就绪时的统一降级列表：五平台全 unauthorized，绝不伪造已授权。 */
function _degradedList() {
  return PLATFORMS.map(function (p) { return { platform: p, state: 'unauthorized' }; });
}

/**
 * 查询某平台对某商家的绑定数据（v1.3 既有接口，口径不变）。
 * @param {string} platform
 * @param {{merchantId?:string, url?:string}} options
 * @returns {Promise<{platform:string,url:string,state:'unavailable',reason:string,data:null}>}
 */
function getProviderBinding(platform, options) {
  var opts = options || {};
  var url = typeof opts.url === 'string' ? opts.url : '';
  var result = {
    platform: typeof platform === 'string' ? platform : '',
    url: url,
    state: 'unavailable',
    reason: _isPlatform(platform) ? 'no_credentials' : 'invalid_platform',
    data: null
  };
  // 不发起请求、不读取/写入凭据、不记录日志；直接返回降级结果。
  return Promise.resolve(result);
}

/** 是否已注入凭据：当前恒为 false（前端不持有 Secret）。 */
function isConfigured() {
  return false;
}

/**
 * §8.2 读取渠道授权状态。
 * 仅经 cloud.callFunction('channelAuthState') 取后端真值；对每条记录做白名单过滤
 * （platform ∈ 五平台、state ∈ 冻结枚举），丢弃未知项；后端不可达/非法包络一律降级。
 * @param {string} openid
 * @returns {Promise<{list:Array<{platform:string,state:string,authorizedAt?:string}>,source:string,degraded?:boolean}>}
 */
function getChannelAuthState(openid) {
  var fallback = { list: _degradedList(), source: 'fixture', degraded: true };
  if (!cloudSvc || typeof cloudSvc.callFunction !== 'function') {
    return Promise.resolve(fallback);
  }

  var call;
  try {
    call = cloudSvc.callFunction('channelAuthState', { openid: typeof openid === 'string' ? openid : '' });
  } catch (_e) {
    return Promise.resolve(fallback);
  }

  return Promise.resolve(call).then(function (res) {
    var data = null;
    if (res && typeof res === 'object' && res.code === 0 && res.data && typeof res.data === 'object') {
      data = res.data;
    } else if (res && typeof res === 'object' && Array.isArray(res.list)) {
      data = res;
    }
    if (!data || !Array.isArray(data.list)) return fallback;

    var seen = Object.create(null);
    var list = [];
    data.list.forEach(function (item) {
      if (!item || typeof item !== 'object') return;
      var p = item.platform;
      var state = _isChannelState(item.state) ? item.state : 'unauthorized';
      if (!_isPlatform(p) || seen[p]) return;
      seen[p] = true;
      var out = { platform: p, state: state };
      if (typeof item.authorizedAt === 'string' && item.authorizedAt) {
        out.authorizedAt = item.authorizedAt;
      }
      list.push(out);
    });
    // 后端只返回部分平台时补齐其余平台为 unauthorized，保证页面五槽齐全。
    PLATFORMS.forEach(function (p) {
      if (!seen[p]) list.push({ platform: p, state: 'unauthorized' });
    });

    var out = {
      list: list,
      source: data.degraded === true ? 'fixture' : 'real'
    };
    if (data.degraded === true) out.degraded = true;
    return out;
  }, function () {
    return fallback;
  });
}

/**
 * §8.2 发起渠道授权引导（用户主动点击触发）。
 * 仅经 cloud.callFunction('startChannelAuth') 转交后端；前端不持有凭据、
 * 不自己拼授权 URL。后端未就绪时返回 authorizing + degraded:true（无 authUrl），
 * 明确告知调用方"暂不可用"，绝不谎称授权成功。
 * @param {string} openid
 * @param {string} platform
 * @returns {Promise<{state:'authorizing',authUrl?:string,message?:string,source:string,degraded?:boolean}>}
 */
function startChannelAuth(openid, platform) {
  if (!_isPlatform(platform)) {
    return Promise.resolve({
      state: 'unauthorized',
      message: '不支持的渠道',
      source: 'fixture',
      degraded: true
    });
  }
  var degraded = {
    state: 'authorizing',
    message: '授权引导暂不可用，请稍后重试',
    source: 'fixture',
    degraded: true
  };
  if (!cloudSvc || typeof cloudSvc.callFunction !== 'function') {
    return Promise.resolve(degraded);
  }

  var call;
  try {
    call = cloudSvc.callFunction('startChannelAuth', {
      openid: typeof openid === 'string' ? openid : '',
      platform: platform
    });
  } catch (_e) {
    return Promise.resolve(degraded);
  }

  return Promise.resolve(call).then(function (res) {
    var data = null;
    if (res && typeof res === 'object' && res.code === 0 && res.data && typeof res.data === 'object') {
      data = res.data;
    } else if (res && typeof res === 'object' && _isChannelState(res.state)) {
      data = res;
    }
    if (!data || data.state !== 'authorizing') return degraded;
    // 白名单输出：仅 state / authUrl / message / source / degraded，绝不透传凭据字段。
    var out = { state: 'authorizing', source: data.source === 'real' ? 'real' : 'fixture' };
    if (typeof data.authUrl === 'string' && data.authUrl) out.authUrl = data.authUrl;
    if (typeof data.message === 'string' && data.message) out.message = data.message;
    if (data.degraded === true) out.degraded = true;
    return out;
  }, function () {
    return degraded;
  });
}

module.exports = {
  getProviderBinding: getProviderBinding,
  isConfigured: isConfigured,
  getChannelAuthState: getChannelAuthState,
  startChannelAuth: startChannelAuth,
  CHANNEL_STATES: CHANNEL_STATES,
  PLATFORMS: PLATFORMS
};
