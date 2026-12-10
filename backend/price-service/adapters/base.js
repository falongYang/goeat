'use strict';

/**
 * adapter 共享守卫基类（§9.2）。平台适配器只声明各自的 env 变量名，
 * 守卫逻辑内联于此，避免重复实现。凭据只判断存在性，绝不读取/输出值。
 */
const C = require('../constants');

function makeAdapter(platform) {
  const keyEnv = C.CHANNEL_KEY_ENV[platform];
  const baseEnv = C.CHANNEL_BASE_ENV[platform];

  return {
    platform,
    keyEnv,
    baseEnv,

    hasCredentials() {
      return !!(process.env[keyEnv] && process.env[baseEnv]);
    },

    /**
     * fetchQuote({merchantId, platform}) — 五平台统一签名。
     * 无凭据 → no_credentials；凭据齐全但平台 API 未授权接入 → not_authorized。
     * 两种情况都不触网、不伪造 real 报价；真实实现待平台 API 文档就绪后补齐。
     */
    async fetchQuote({ merchantId: _merchantId, platform: requestedPlatform } = {}) {
      if (requestedPlatform && requestedPlatform !== platform) {
        return { available: false, degraded: true, reason: 'platform_mismatch' };
      }
      if (!this.hasCredentials()) {
        return { available: false, degraded: true, reason: 'no_credentials' };
      }
      return { available: false, degraded: true, reason: 'not_authorized' };
    },
  };
}

module.exports = { makeAdapter };
