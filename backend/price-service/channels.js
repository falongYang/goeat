'use strict';

/**
 * 渠道授权状态机（CONTRACT.md §8.2 / §9.3）。
 * 状态枚举（冻结）：unauthorized | authorizing | authorized | denied | expired
 * 渠道授权状态以服务端为真值；客户端自报一律不采信。
 * 未取得真实后端授权前，一律 unauthorized，不伪造 authorized。
 */
const C = require('./constants');
const fixtures = require('./fixtures');
const adapters = require('./adapters');

// 内存态：发起中的授权（进程内，冷启动丢失；生产应接持久存储）
const states = new Map(); // key = `${openid}:${platform}` -> {state, authorizedAt}

/** 校验 state 是否在 §8.2 冻结枚举内。 */
function normalizeState(s) {
  return C.AUTH_STATES.includes(s) ? s : 'unauthorized';
}

/**
 * GET /api/channels/state?openid=
 * 返回 {list:Array<{platform,state,authorizedAt?}>}，state ∈ §8.2。
 * 当前无真实后端授权数据：先查内存 pending，再参考夹具 authorizedChannels，
 * 其余一律 unauthorized（绝不伪造 authorized 真值）。
 */
function getChannelState(openid) {
  const oid = typeof openid === 'string' && openid.length > 0 ? openid : '_anonymous';
  const coupon = fixtures.couponData();
  const authorized = Array.isArray(coupon.authorizedChannels) ? coupon.authorizedChannels : [];
  const list = C.CHANNEL_ORDER.map((platform) => {
    const runtime = states.get(`${oid}:${platform}`);
    if (runtime) {
      const item = { platform, state: normalizeState(runtime.state) };
      if (runtime.authorizedAt) item.authorizedAt = runtime.authorizedAt;
      return item;
    }
    // 夹具里的 authorizedChannels 仅作为「体验态」参考，但真实后端未就绪时不冒充 authorized
    // 统一回落到 unauthorized，保证不伪造授权真值（§8.0.4 / §8.2）
    return { platform, state: 'unauthorized' };
  });
  return { list };
}

/**
 * POST /api/channels/authorize {openid, platform}
 * 返回 {state:'authorizing', authUrl?, message?}。不持有凭据、不触网。
 */
function startAuthorize({ openid, platform }) {
  if (!C.CHANNEL_ORDER.includes(platform)) {
    return { error: 'invalid_platform', message: 'platform 必须为五平台枚举之一' };
  }
  const oid = typeof openid === 'string' && openid.length > 0 ? openid : '_anonymous';
  states.set(`${oid}:${platform}`, { state: 'authorizing' });

  const result = {
    state: 'authorizing',
    message: `${C.CHANNEL_NAME[platform]}授权引导已发起；请在官方开放平台完成授权后回调。当前未接入真实授权回调，状态保持 authorizing。`,
  };
  // authUrl 仅来自服务端配置的官方授权地址，绝不构造带密钥的 URL
  const authUrlEnv = C.CHANNEL_AUTH_URL_ENV[platform];
  if (process.env[authUrlEnv]) result.authUrl = process.env[authUrlEnv];
  return result;
}

/** GET /api/channels/platforms — 五平台枚举与能力声明。 */
function listPlatforms() {
  return C.CHANNEL_ORDER.map((platform) => ({
    platform,
    name: C.CHANNEL_NAME[platform],
    fetchQuote: typeof adapters.adapters[platform].fetchQuote === 'function',
    credentialsAvailable: adapters.channelAvailable(platform),
    state: 'unauthorized',
  }));
}

module.exports = {
  states,
  normalizeState,
  getChannelState,
  startAuthorize,
  listPlatforms,
};
