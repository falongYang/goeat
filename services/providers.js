'use strict';

/**
 * goeat 三方适配层（v1.3，只读、凭据无关）。
 * 当前工程尚未注入任何开放平台凭据：所有渠道一律返回 state:'unavailable'，
 * 零网络请求、不持有/不接触 Secret、不写任何日志。
 * 将来凭据通过云函数 providerProxy 或环境变量注入时，仅替换 _resolve 内部实现。
 * 纯 CommonJS。
 */

var PLATFORMS = ['dianping', 'meituan', 'taobao', 'douyin', 'kuaishou'];

function _isPlatform(p) {
  return PLATFORMS.indexOf(p) >= 0;
}

/**
 * 查询某平台对某商家的绑定数据。
 * @param {string} platform 平台标识（dianping/meituan/taobao/douyin/kuaishou）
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

module.exports = {
  getProviderBinding: getProviderBinding,
  isConfigured: isConfigured,
  PLATFORMS: PLATFORMS
};
