'use strict';

/**
 * goeat 云函数：getOpenid（v1.3）
 * 契约：CONTRACT.md v1.3 §6.1 —— 返回真实微信 OPENID。
 * 不落日志、不返回任何敏感字段。
 * 本文件由 cloudfunctions/generate.js 生成，请勿手工编辑。
 */

let cloud = null;
try {
  // eslint-disable-next-line global-require
  const sdk = require('wx-server-sdk');
  cloud = sdk || null;
  if (cloud && typeof cloud.init === 'function') {
    try {
      cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV || 'goeat-env' });
    } catch (_e) {
      // 未配置云环境时忽略；getWXContext 无 OPENID 会走失败包络
    }
  }
} catch (_e) {
  cloud = null;
}

exports.main = async (event = {}, context = /* istanbul ignore next */ {}) => {
  try {
    if (!cloud || typeof cloud.getWXContext !== 'function') {
      return { code: 500, message: 'openid unavailable' };
    }
    const openid = cloud.getWXContext().OPENID;
    if (!openid) return { code: 500, message: 'openid unavailable' };
    return { code: 0, data: { openid } };
  } catch (_e) {
    // 静默失败：不记录异常内容（避免泄漏敏感信息），统一失败包络
    return { code: 500, message: 'openid unavailable' };
  }
};
