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
  return wrap(async (params) => ${HANDLERS[name]}(params), event);
};
`;
}

// 夹具随每个云函数一起打包：云端 __dirname 上两级没有 data/fixtures，
// 必须把 data/fixtures/*.json 复制进各函数目录，配合 runtime 的本地优先解析。
const FIXTURE_FILES = fs.readdirSync(FIXTURES_SRC).filter((f) => f.endsWith('.json'));

let count = 0;
for (const name of Object.keys(HANDLERS)) {
  const dir = path.join(DIR, name);
  fs.mkdirSync(dir, { recursive: true });
  const indexPath = path.join(dir, 'index.js');
  const pkgPath = path.join(dir, 'package.json');
  fs.writeFileSync(indexPath, buildIndex(name), 'utf8');
  fs.writeFileSync(pkgPath, PACKAGE_JSON, 'utf8');
  // 复制夹具到 <fn>/data/fixtures/，使函数自包含
  const fixtureDest = path.join(dir, 'data', 'fixtures');
  fs.mkdirSync(fixtureDest, { recursive: true });
  for (const f of FIXTURE_FILES) {
    fs.copyFileSync(path.join(FIXTURES_SRC, f), path.join(fixtureDest, f));
  }
  count += 1;
  process.stdout.write(`generated ${name}/index.js + package.json + ${FIXTURE_FILES.length} fixtures\n`);
}
process.stdout.write(`done: ${count} cloud functions\n`);
