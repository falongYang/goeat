'use strict';

/**
 * goeat price-service 常量（唯一内联定义，不跨服务 require）
 * 契约：CONTRACT.md §9.2 / §9.3 / §2.4 / §8.2
 */

// 五渠道固定顺序：大众点评/美团/淘宝/抖音/快手，缺失 null 占位（§2.4 / §9.3）
const CHANNEL_ORDER = ['dianping', 'meituan', 'taobao', 'douyin', 'kuaishou'];

const CHANNEL_NAME = {
  dianping: '大众点评',
  meituan: '美团',
  taobao: '淘宝',
  douyin: '抖音',
  kuaishou: '快手',
};

// 深链白名单域名（§1.4）：仅官方开放平台/授权数据，禁止未授权抓取
const PLATFORM_DOMAINS = CHANNEL_ORDER.map((c) => `${c}.com`);

// 凭据一律环境变量注入（§9.2）；代码/日志/响应不得出现明文 Secret。
// 这里只存变量名，运行时只做「是否存在」判断，绝不读取或输出其值。
const CHANNEL_KEY_ENV = {
  dianping: 'DP_API_KEY',
  meituan: 'MT_API_KEY',
  taobao: 'TB_API_KEY',
  douyin: 'DY_API_KEY',
  kuaishou: 'KS_API_KEY',
};
const CHANNEL_BASE_ENV = {
  dianping: 'DP_API_BASE_URL',
  meituan: 'MT_API_BASE_URL',
  taobao: 'TB_API_BASE_URL',
  douyin: 'DY_API_BASE_URL',
  kuaishou: 'KS_API_BASE_URL',
};
const CHANNEL_AUTH_URL_ENV = {
  dianping: 'DP_AUTH_URL',
  meituan: 'MT_AUTH_URL',
  taobao: 'TB_AUTH_URL',
  douyin: 'DY_AUTH_URL',
  kuaishou: 'KS_AUTH_URL',
};

const STALE_THRESHOLD_MS = 30 * 60 * 1000; // 报价过期阈值 30min（§2.4）
const AUTH_STATES = ['unauthorized', 'authorizing', 'authorized', 'denied', 'expired']; // §8.2 冻结枚举
const DEFAULT_PORT = 3101; // §9.2 price 默认端口
const MAX_BODY_BYTES = 16 * 1024;

module.exports = {
  CHANNEL_ORDER,
  CHANNEL_NAME,
  PLATFORM_DOMAINS,
  CHANNEL_KEY_ENV,
  CHANNEL_BASE_ENV,
  CHANNEL_AUTH_URL_ENV,
  STALE_THRESHOLD_MS,
  AUTH_STATES,
  DEFAULT_PORT,
  MAX_BODY_BYTES,
};
