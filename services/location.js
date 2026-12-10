'use strict';

/**
 * goeat 定位服务（v2.0 §8.3，适配层，绝不伪造定位/地址）。
 * - getPosition：wx.getLocation(type:'gcj02')；用户拒绝/失败/无 wx 一律
 *   resolve({denied:true})，不抛错、不写日志。
 * - resolveLocation：经 services/cloud.js 的 reverseGeocode 云函数解析；成功透传
 *   {address,city,district,nearbyMerchantIds?,source,degraded?}；失败/降级统一
 *   {address:'定位解析暂不可用',degraded:true,source:'fixture'}。
 * 纯 CommonJS，wx / 云不可用（Node 测试）时安全降级。
 */

var cloudSvc = require('./cloud.js');

var FALLBACK_ADDRESS = '定位解析暂不可用';

/**
 * 获取 gcj02 坐标。
 * @returns {Promise<{latitude:number,longitude:number}|{denied:true}>}
 */
function getPosition() {
  return new Promise(function (resolve) {
    if (typeof wx === 'undefined' || typeof wx.getLocation !== 'function') {
      resolve({ denied: true });
      return;
    }
    try {
      wx.getLocation({
        type: 'gcj02',
        success: function (res) {
          var lat = res && res.latitude;
          var lng = res && res.longitude;
          if (typeof lat === 'number' && isFinite(lat) &&
              typeof lng === 'number' && isFinite(lng)) {
            resolve({ latitude: lat, longitude: lng });
          } else {
            resolve({ denied: true });
          }
        },
        fail: function () { resolve({ denied: true }); }
      });
    } catch (_e) {
      resolve({ denied: true });
    }
  });
}

/**
 * 逆地理编码：坐标 → 结构化地址。
 * 透传 cloud.reverseGeocode 的结构与 source/degraded 标识；任何失败安全降级。
 * @param {{latitude:number,longitude:number}} position
 * @returns {Promise<{address:string,city?:string,district?:string,nearbyMerchantIds?:Array,source:string,degraded?:boolean}>}
 */
function resolveLocation(position) {
  var pos = position && typeof position === 'object' ? position : {};
  var lat = pos.latitude;
  var lng = pos.longitude;
  if (typeof lat !== 'number' || !isFinite(lat) ||
      typeof lng !== 'number' || !isFinite(lng)) {
    return Promise.resolve({
      address: FALLBACK_ADDRESS,
      city: '',
      district: '',
      degraded: true,
      source: 'fixture'
    });
  }

  var call;
  try {
    call = cloudSvc.callFunction('reverseGeocode', { latitude: lat, longitude: lng });
  } catch (_e) {
    call = null;
  }

  return Promise.resolve(call).then(function (res) {
    // callFunction 失败返回 null；云函数业务失败包络 {code:nonzero}；
    // 结构与 runtime.js:reverseGeocode 一致时才认可，否则按降级处理。
    var data = null;
    if (res && typeof res === 'object' && res.code === 0 && res.data && typeof res.data === 'object') {
      data = res.data;
    } else if (res && typeof res === 'object' && typeof res.address === 'string') {
      // 兼容直接返回 data 对象的实现
      data = res;
    }
    if (!data || typeof data.address !== 'string' || !data.address) {
      return {
        address: FALLBACK_ADDRESS,
        city: '',
        district: '',
        degraded: true,
        source: 'fixture'
      };
    }
    var out = {
      address: data.address,
      city: typeof data.city === 'string' ? data.city : '',
      district: typeof data.district === 'string' ? data.district : '',
      source: data.source === 'real' ? 'real' : (data.source || 'fixture')
    };
    if (Array.isArray(data.nearbyMerchantIds)) out.nearbyMerchantIds = data.nearbyMerchantIds;
    if (data.degraded === true) out.degraded = true;
    return out;
  }, function () {
    return {
      address: FALLBACK_ADDRESS,
      city: '',
      district: '',
      degraded: true,
      source: 'fixture'
    };
  });
}

module.exports = {
  getPosition: getPosition,
  resolveLocation: resolveLocation
};
