'use strict';

/**
 * goeat 跳转服务（v1.3，CONTRACT §6.3）。
 * 统一约定：非 tabBar 页用 wx.navigateTo，tabBar 页用 wx.switchTab；
 * 查询参数一律 encodeURIComponent；wx 不可用（Node 测试）时静默 no-op、不抛错。
 * 纯 CommonJS。
 */

var TAB_BAR = [
  'pages/index/index',
  'pages/merchant/list/list',
  'pages/mine/mine'
];

var PAGES = {
  index: 'pages/index/index',
  merchantList: 'pages/merchant/list/list',
  mine: 'pages/mine/mine',
  detail: 'pages/merchant/detail/detail',
  sources: 'pages/merchant/sources/sources',
  compare: 'pages/compare/compare',
  reason: 'pages/reason/reason',
  filter: 'pages/filter/filter',
  claim: 'pages/claim/claim',
  wallet: 'pages/wallet/wallet',
  search: 'pages/search/search',
  favorites: 'pages/favorites/favorites',
  pricewatch: 'pages/pricewatch/pricewatch',
  share: 'pages/share/share'
};

/** 归一化为以 '/' 开头的页面路径。 */
function _normalize(path) {
  var p = typeof path === 'string' ? path : '';
  if (PAGES[p]) p = PAGES[p];
  if (p.charAt(0) !== '/') p = '/' + p;
  return p;
}

/** 判断是否为 tabBar 页（去掉前导 '/' 后精确匹配）。 */
function _isTabBar(path) {
  var stripped = _normalize(path).replace(/^\//, '');
  var queryIdx = stripped.indexOf('?');
  if (queryIdx >= 0) stripped = stripped.slice(0, queryIdx);
  return TAB_BAR.indexOf(stripped) >= 0;
}

/** wx API 安全调用：wx 或对应方法不存在时静默 no-op。 */
function _call(method, args) {
  if (typeof wx === 'undefined' || typeof wx[method] !== 'function') return;
  try { wx[method](args); } catch (_e) { /* 静默，不抛错 */ }
}

/** 统一跳转入口：tabBar 页 switchTab，其余 navigateTo。 */
function navigate(path) {
  var url = _normalize(path);
  _call(_isTabBar(url) ? 'switchTab' : 'navigateTo', { url: url });
}

function _withParam(path, key, value) {
  return path + '?' + key + '=' + encodeURIComponent(value == null ? '' : String(value));
}

function toDetail(id) { navigate(_withParam(PAGES.detail, 'id', id)); }
function toCompare(id) { navigate(_withParam(PAGES.compare, 'merchantId', id)); }
function toReason(id) { navigate(_withParam(PAGES.reason, 'merchantId', id)); }
function toSources(id) { navigate(_withParam(PAGES.sources, 'id', id)); }
// v1.4 R4 新增页面跳转（均为非 tabBar，navigateTo）
function toSearch() { navigate(PAGES.search); }
function toFavorites() { navigate(PAGES.favorites); }
function toWatch() { navigate(PAGES.pricewatch); }
function toShare(id) { navigate(_withParam(PAGES.share, 'id', id)); }
function toClaim() { navigate(PAGES.claim); }
function toWallet() { navigate(PAGES.wallet); }
function toFilter() { navigate(PAGES.filter); }
function toMerchantList() { navigate(PAGES.merchantList); }
function toIndex() { navigate(PAGES.index); }
function toMine() { navigate(PAGES.mine); }

function back(delta) {
  var d = typeof delta === 'number' && delta > 0 ? delta : 1;
  _call('navigateBack', { delta: d });
}

/** 显式 switchTab（tabBar 页；传别名或路径均可）。 */
function switchTab(path) {
  _call('switchTab', { url: _normalize(path || PAGES.index) });
}

module.exports = {
  toDetail: toDetail,
  toCompare: toCompare,
  toReason: toReason,
  toSources: toSources,
  toSearch: toSearch,
  toFavorites: toFavorites,
  toWatch: toWatch,
  toShare: toShare,
  toClaim: toClaim,
  toWallet: toWallet,
  toFilter: toFilter,
  toMerchantList: toMerchantList,
  toIndex: toIndex,
  toMine: toMine,
  back: back,
  switchTab: switchTab,
  navigate: navigate,
  PAGES: PAGES,
  TAB_BAR: TAB_BAR
};
