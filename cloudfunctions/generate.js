'use strict';

/**
 * 云函数 index.js / package.json 生成器（cloud-be 独占作用域）
 * ------------------------------------------------------------
 * 每个 index.js 自包含：内联共享运行时（见 _shared/runtime.js），
 * 云函数冷启动时无需 __dirname 之外的相对 require，单独上传即可运行。
 * 生成后立即 node --check 校验；本脚本可重复执行，幂等覆盖。
 */

const fs = require('node:fs');
const path = require('node:path');

const DIR = __dirname;
const RUNTIME_PATH = path.join(DIR, '_shared', 'runtime.js');
const FIXTURES_SRC = path.join(DIR, '..', 'data', 'fixtures');
const runtime = fs.readFileSync(RUNTIME_PATH, 'utf8');

// 去掉 module.exports = {...} 导出段（内部函数仍在同文件作用域内可调用）
const exportMarker = '// ---------------------------------------------------------------------------\n// 导出\n// ---------------------------------------------------------------------------';
const markerIndex = runtime.indexOf(exportMarker);
if (markerIndex === -1) throw new Error('export marker not found in runtime.js');
const runtimeBody = runtime.slice(0, markerIndex).replace(/^'use strict';\s*/, '');

/** 每个云函数的业务入口：仅从内联运行时调用对应 handler。 */
const HANDLERS = {
  getMerchants: 'getMerchants',
  getWeather: 'getWeather',
  recordHistory: 'recordHistory',
  getRecommend: 'getRecommend',
  toggleFavorite: 'toggleFavorite',
  comparePrices: 'comparePrices',
  claimCoupons: 'claimCoupons',
  invalidatePriceCache: 'invalidatePriceCache',
  watchPrice: 'watchPrice',
  upsertMerchantProfile: 'upsertMerchantProfile',
  claimMerchant: 'claimMerchant',
  bindPlatformEntry: 'bindPlatformEntry',
  listMergeCandidates: 'listMergeCandidates',
  resolveMerge: 'resolveMerge',
  splitEntity: 'splitEntity',
  // §7.2 新增 6 个（R4）
  searchMerchants: 'searchMerchants',
  getFavorites: 'getFavorites',
  trackEvent: 'trackEvent',
  checkContent: 'checkContent',
  getPriceWatchList: 'getPriceWatchList',
  getAnalytics: 'getAnalytics',
  // §8.5 新增 7 个（v2.0，A 线；签名冻结）
  getPhoneNumber: 'getPhoneNumber',
  bindPhone: 'bindPhone',
  getProfile: 'getProfile',
  channelAuthState: 'channelAuthState',
  startChannelAuth: 'startChannelAuth',
  reverseGeocode: 'reverseGeocode',
  merchantProxy: 'merchantProxy',
};

/**
 * P2-6：每个 handler 冷启动前需回填的 store 列表。
 * 入口模板会先 `await hydrateStores([...])`（幂等、失败静默），
 * 确保云写穿的跨冷启动数据在业务读写前可见。
 */
const HYDRATE_STORES = {
  getMerchants: [],
  getWeather: [],
  recordHistory: ['historyStore'],
  getRecommend: ['favoriteStore', 'historyStore'],
  toggleFavorite: ['favoriteStore'],
  comparePrices: ['priceCache'],
  claimCoupons: ['claimStore'],
  invalidatePriceCache: ['priceCache'],
  watchPrice: ['watchStore'],
  upsertMerchantProfile: ['entityStore', 'claimRequestStore'],
  claimMerchant: ['entityStore', 'claimRequestStore'],
  bindPlatformEntry: ['entityStore', 'claimRequestStore'],
  listMergeCandidates: ['entityStore', 'mergeDecisionStore'],
  resolveMerge: ['entityStore', 'mergeDecisionStore'],
  splitEntity: ['entityStore'],
  searchMerchants: [],
  getFavorites: ['favoriteStore'],
  trackEvent: ['analyticsStore'],
  checkContent: [],
  getPriceWatchList: ['watchStore'],
  getAnalytics: ['analyticsStore'],
  // v2.0
  getPhoneNumber: [],
  bindPhone: ['phoneStore'],
  getProfile: ['phoneStore', 'channelAuthStore', 'consentStore'],
  channelAuthState: ['channelAuthStore'],
  startChannelAuth: ['channelAuthStore'],
  reverseGeocode: [],
  merchantProxy: [],
};

const PACKAGE_JSON = `${JSON.stringify({
  name: 'goeat-cloudfunction',
  version: '1.0.0',
  description: 'goeat 云函数（内联共享运行时，零外部依赖，wx-server-sdk 可选降级）',
  main: 'index.js',
  dependencies: {},
}, null, 2)}\n`;

function buildIndex(name) {
  return `'use strict';

/**
 * goeat 云函数：${name}
 * 契约：CONTRACT.md v1.2 §3。共享运行时内联自包含，单独上传即可运行。
 * 本文件由 cloudfunctions/generate.js 生成，请勿手工编辑；改逻辑请改 _shared/runtime.js 后重新生成。
 */
${runtimeBody}
// ---------------------------------------------------------------------------
// 云函数入口
// ---------------------------------------------------------------------------
exports.main = async (event = {}, context = /* istanbul ignore next */ {}) => {
  // P2-6：冷启动回填所需 store（幂等、失败静默），确保云写入跨冷启动可见。
  await hydrateStores(${JSON.stringify(HYDRATE_STORES[name] || [])});
  return wrap(async (params) => ${HANDLERS[name]}(params), event);
};
`;
}

/**
 * getOpenid（v1.3）：专用自包含入口，不走共享运行时 wrap。
 * 契约 CONTRACT.md §6.1：openid 取 wx-server-sdk 的 getWXContext().OPENID；
 * 拿不到返回 {code:500,message:'openid unavailable'}；不落日志、不返回任何敏感字段。
 * wx-server-sdk 用 try/catch 降级，本地无 SDK/无云上下文时返回失败包络（不抛错、不打印）。
 */
function buildGetOpenidIndex() {
  return `'use strict';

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
`;
}

// 全部 29 个云函数：28 个走共享运行时 wrap（原 15 + §7.2 新增 6 + §8.5 新增 7），getOpenid 走专用入口。
const ALL_FUNCTIONS = Object.keys(HANDLERS).concat(['getOpenid']);
const SPECIAL_BUILDERS = { getOpenid: buildGetOpenidIndex };

// 夹具随每个云函数一起打包：云端 __dirname 上两级没有 data/fixtures，
// 必须把 data/fixtures/*.json 复制进各函数目录，配合 runtime 的本地优先解析。
const FIXTURE_FILES = fs.readdirSync(FIXTURES_SRC).filter((f) => f.endsWith('.json'));

let count = 0;
for (const name of ALL_FUNCTIONS) {
  const dir = path.join(DIR, name);
  fs.mkdirSync(dir, { recursive: true });
  const indexPath = path.join(dir, 'index.js');
  const pkgPath = path.join(dir, 'package.json');
  const build = SPECIAL_BUILDERS[name] || buildIndex;
  fs.writeFileSync(indexPath, build(name), 'utf8');
  fs.writeFileSync(pkgPath, PACKAGE_JSON, 'utf8');
  // 复制夹具到 <fn>/data/fixtures/，使函数自包含（getOpenid 虽不用夹具也统一复制）
  const fixtureDest = path.join(dir, 'data', 'fixtures');
  fs.mkdirSync(fixtureDest, { recursive: true });
  for (const f of FIXTURE_FILES) {
    fs.copyFileSync(path.join(FIXTURES_SRC, f), path.join(fixtureDest, f));
  }
  count += 1;
  process.stdout.write(`generated ${name}/index.js + package.json + ${FIXTURE_FILES.length} fixtures\n`);
}
process.stdout.write(`done: ${count} cloud functions\n`);
