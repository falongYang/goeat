'use strict';

/**
 * 五平台 adapter 聚合入口（§9.2 / §9.3）。
 * 每个平台一个独立模块，统一 fetchQuote({merchantId, platform}) 接口。
 */
const C = require('../constants');

const adapters = {
  dianping: require('./dianping'),
  meituan: require('./meituan'),
  taobao: require('./taobao'),
  douyin: require('./douyin'),
  kuaishou: require('./kuaishou'),
};

/** 返回某渠道是否具备发起真实请求的授权条件。 */
function channelAvailable(platform) {
  const a = adapters[platform];
  return !!(a && typeof a.hasCredentials === 'function' && a.hasCredentials());
}

/** 依次调用五渠道 adapter（当前无凭据/未授权会安全降级，不触网）。 */
async function fetchAllQuotes({ merchantId, keyword } = {}) {
  const results = {};
  for (const p of C.CHANNEL_ORDER) {
    results[p] = await adapters[p].fetchQuote({ merchantId, keyword, platform: p });
  }
  return results;
}

module.exports = {
  adapters,
  channelAvailable,
  fetchAllQuotes,
  PLATFORMS: C.CHANNEL_ORDER.slice(),
};
