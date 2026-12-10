/* pages/merchant/list/list.js —— 商家列表（分页，每页 20） */
const app = getApp();
const PAGE_SIZE = 20;

function call(name, data) {
  let cloud;
  try { cloud = require('../../../services/cloud.js'); } catch (e) {
    return Promise.reject(new Error('services/cloud.js 尚未就绪'));
  }
  return Promise.resolve(cloud.callFunction(name, data));
}
// v1.3 §6.3：跳转统一走 services/nav.js（tabBar 页自动 switchTab）。
const nav = require('../../../services/nav.js');
function util() {
  try { return require('../../../services/util.js') || {}; } catch (e) { return {}; }
}
function formatDistance(d) {
  const u = util();
  if (typeof u.formatDistance === 'function') return u.formatDistance(d);
  return d >= 1000 ? (d / 1000).toFixed(1) + 'km' : Math.round(d) + 'm';
}
// R4 §7.7：埋点统一走 services/track.js，try/catch 兼容、失败不阻断业务。
function trackEvent(event, params) {
  try {
    const t = require('../../../services/track.js');
    if (t && typeof t.track === 'function') t.track(event, params || {});
  } catch (e) { /* 埋点失败静默，不阻断主流程 */ }
}
function toast(t) { wx.showToast({ title: String(t || '操作失败').slice(0, 20), icon: 'none' }); }

// 距离格式化只在 JS 侧算好塞进 item.distanceText（§7.8 禁止 WXML 内联格式化）。
function withDistanceText(list) {
  return (Array.isArray(list) ? list : []).map(function (m) {
    return Object.assign({}, m, { distanceText: formatDistance(m.distance) });
  });
}

Page({
  data: {
    list: [],
    total: 0,
    page: 0,
    hasMore: true,
    loading: false,
    // v1.3 §6.3 三态：'loading' | 'empty' | 'error' | 'ready'
    loadState: 'loading',
    scene: '吃什么',
    scenes: ['全部', '吃什么', '去哪玩', '喝什么', '聚会游'],
    query: ''
  },

  onLoad: function () {
    const self = this;
    this.setData({ scene: (app && app.globalData && app.globalData.scene) || '吃什么' });
    // U1：输入防抖 300ms（util.debounce），onSearch 触发，清空输入时恢复正常列表。
    const u = util();
    const debounce = typeof u.debounce === 'function' ? u.debounce : function (fn) { return fn; };
    this._searchToken = 0;
    this._debouncedSearch = debounce(function (kw) { self.doSearch(kw); }, 300);
    this.load(true);
  },

  onShow: function () {
    // 从筛选页返回时按新条件刷新
    if (this._dirty) { this._dirty = false; this.load(true); }
  },

  onPullDownRefresh: function () {
    const self = this;
    this.load(true, function () { wx.stopPullDownRefresh(); });
  },

  onReachBottom: function () {
    if (this.data.hasMore && !this.data.loading && !this.data.query) this.load(false);
  },

  buildQuery: function (reset) {
    const f = (app && app.globalData && app.globalData.filter) || {};
    const page = reset ? 0 : this.data.page + 1;
    const q = {
      scene: this.data.scene === '全部' ? undefined : this.data.scene,
      limit: PAGE_SIZE,
      offset: page * PAGE_SIZE,
      includeSources: true,
      includeBindings: true
    };
    if (f.radius) q.radius = f.radius * 1000; // 筛选页存 km，云函数按米比较
    if (f.minRating) q.minRating = f.minRating;
    const budget = f.budgetToken || f.budget;
    if (budget && budget !== '不限') q.budget = budget;
    return { q: q, page: page };
  },

  load: function (reset, done) {
    const self = this;
    if (this.data.loading) { if (done) done(); return; }
    const built = this.buildQuery(reset);
    // 新一次正常加载：作废旧搜索请求结果，避免回填覆盖正常列表。
    this._searchToken = (this._searchToken || 0) + 1;
    this.setData({ loading: true, loadState: 'loading' });
    call('getMerchants', built.q).then(function (res) {
      const incoming = withDistanceText((res && res.list) || []);
      const total = (res && res.total) != null ? res.total : incoming.length;
      const list = reset ? incoming : self.data.list.concat(incoming);
      self.setData({
        list: list,
        total: total,
        page: built.page,
        hasMore: list.length < total && incoming.length > 0,
        loading: false,
        loadState: list.length ? 'ready' : 'empty'
      });
      if (done) done();
    }).catch(function (err) {
      self.setData({ loading: false, loadState: 'error' });
      toast((err && err.message) || '商家加载失败');
      if (done) done();
    });
  },

  // U1：关键词搜索（searchMerchants），结果直接作为列表；清空则恢复正常列表。
  doSearch: function (keyword) {
    const self = this;
    const kw = String(keyword == null ? '' : keyword).trim();
    if (!kw) {
      // 清空输入：恢复正常 getMerchants 列表。
      this._searchToken = (this._searchToken || 0) + 1;
      this.load(true);
      return;
    }
    const token = ++this._searchToken;
    const scene = (app && app.globalData && app.globalData.scene) || this.data.scene;
    this.setData({ loading: true, loadState: 'loading' });
    call('searchMerchants', { keyword: kw, scene: scene, limit: 20 }).then(function (res) {
      if (token !== self._searchToken) return; // 过期请求丢弃
      const incoming = withDistanceText((res && res.list) || []);
      const total = (res && res.total) != null ? res.total : incoming.length;
      self.setData({
        list: incoming,
        total: total,
        hasMore: false,
        loading: false,
        loadState: incoming.length ? 'ready' : 'empty'
      });
      trackEvent('search_query', { keyword: kw, scene: scene });
    }).catch(function (err) {
      if (token !== self._searchToken) return;
      self.setData({ loading: false, loadState: 'error' });
      toast((err && err.message) || '搜索失败');
    });
  },

  onRetry: function () { this.load(true); },

  onSceneTap: function (e) {
    // 切换场景时退出搜索态，避免搜索结果与场景混淆。
    this.setData({ scene: e.currentTarget.dataset.scene, query: '' });
    this.load(true);
  },

  onSearch: function (e) {
    // U1：onSearch 传入 e.detail.value；实际请求由 300ms 防抖触发。
    const v = (e && e.detail && e.detail.value) || '';
    this.setData({ query: v });
    if (this._debouncedSearch) this._debouncedSearch(v);
  },

  onTap: function (e) {
    const id = e.currentTarget.dataset.id;
    trackEvent('merchant_view', { merchantId: id });
    nav.toDetail(id);
  },

  onFilterTap: function () {
    nav.toFilter();
  },

  onCompareTap: function (e) {
    nav.toCompare(e.currentTarget.dataset.id);
  }
});
