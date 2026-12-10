/**
 * goeat · v1.4 全阶段验收门禁（CONTRACT.md §7）
 * 运行：node tests/test_v14_acceptance.js
 * 检查：契约版本、新页面注册、新云函数生成、设计令牌、导航/埋点服务、夹具自洽。
 * 说明：本测试在全部开发 agent 交付后由 lead 运行，验证集成后的整体状态。
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
const exists = (rel) => fs.existsSync(path.join(root, rel));

function run() {
  // 1. 契约 v1.4 章节齐全
  const contract = read('CONTRACT.md');
  assert.ok(contract.includes('v1.4'), '契约升至 v1.4');
  ['7.1 四阶段目标', '7.2 新增云函数接口', '7.3 shim↔云端对拍', '7.4 去重共源权重',
   '7.5 新增页面与导航', '7.6 身份/领券/收藏权威口径', '7.7 埋点事件白名单', '7.8 设计系统与共享工具'
  ].forEach((s) => assert.ok(contract.includes(s), '契约含章节 ' + s));

  // 2. app.json 注册 14 页（含 4 个新页）
  const app = JSON.parse(read('app.json'));
  ['pages/search/search', 'pages/favorites/favorites', 'pages/pricewatch/pricewatch', 'pages/share/share']
    .forEach((p) => assert.ok(app.pages.includes(p), '注册新页 ' + p));
  assert.strictEqual(app.tabBar.list.length, 3, '底部 3 tab 不变');

  // 3. 新页面四件套齐全（.js/.wxml/.wxss/.json）
  ['pages/search/search', 'pages/favorites/favorites', 'pages/pricewatch/pricewatch', 'pages/share/share']
    .forEach((p) => ['js', 'wxml', 'wxss', 'json'].forEach((ext) =>
      assert.ok(exists(p + '.' + ext), p + '.' + ext + ' 存在')));

  // 4. 云函数 generate.js 纳入新 handler，且产物已生成
  const gen = read('cloudfunctions/generate.js');
  ['searchMerchants', 'getFavorites', 'trackEvent', 'checkContent', 'getPriceWatchList', 'getAnalytics']
    .forEach((fn) => assert.ok(gen.includes(fn + ':'), 'generate.js 含新函数 ' + fn));
  ['searchMerchants', 'getFavorites', 'trackEvent', 'checkContent', 'getPriceWatchList', 'getAnalytics']
    .forEach((fn) => assert.ok(exists('cloudfunctions/' + fn + '/index.js'), fn + '/index.js 已生成'));

  // 5. runtime.js 导出新 handler
  const rt = read('cloudfunctions/_shared/runtime.js');
  ['function searchMerchants', 'function getFavorites', 'function trackEvent',
   'function checkContent', 'function getPriceWatchList', 'function getAnalytics']
    .forEach((s) => assert.ok(rt.includes(s), 'runtime 含 ' + s));

  // 6. app.wxss 设计令牌表（容忍冒号后空格）
  const wxss = read('app.wxss').replace(/:\s+/g, ':');
  ['--text-xs:24rpx', '--text-sm:28rpx', '--space-1:8rpx', '--primary:#FF6B35',
   '--color-trust:#4361EE', '--color-save:#06B6A4', '--color-gold:#F59E0B',
   '--ink:#1F2430', '--ink-2:#6B7280', '--bg:#FFF7F0'
  ].forEach((t) => assert.ok(wxss.includes(t), 'app.wxss 含令牌 ' + t));

  // 7. nav.js 新增跳转服务
  const nav = read('services/nav.js');
  ['toSearch', 'toFavorites', 'toWatch', 'toShare'].forEach((m) =>
    assert.ok(new RegExp(m + '\\s*\\(').test(nav), 'nav 含 ' + m));

  // 8. track.js 埋点服务 + 白名单
  assert.ok(exists('services/track.js'), 'services/track.js 存在');
  const track = read('services/track.js');
  ['spin_result', 'coupon_auto_claimed', 'price_watch_subscribe', 'share_click']
    .forEach((e) => assert.ok(track.includes(e), 'track 白名单含 ' + e));

  // 9. 夹具自洽：fixtures.js total 与 JSON 一致
  const mj = JSON.parse(read('data/fixtures/merchants.json'));
  const fx = read('services/fixtures.js');
  assert.strictEqual(mj.data.total, 20, 'merchants.json total=20');
  assert.ok(/"?total"?\s*:\s*20/.test(fx), 'fixtures.js total=20');

  // 10. util.js 新增 trackLabel + example.com 白名单
  const util = read('services/util.js');
  assert.ok(/trackLabel/.test(util), 'util.js 含 trackLabel');
  assert.ok(/example\.com/.test(util), 'util.js 白名单含 example.com');

  console.log('test_v14_acceptance.js: PASS (契约/页面/云函数/令牌/导航/埋点/夹具 全阶段验收)');
}
try { run(); } catch (e) { console.error('test_v14_acceptance.js: FAIL', e.message); process.exit(1); }
