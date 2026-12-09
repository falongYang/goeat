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
  return d >= 1000 ? (d / 1000).toFixed(1) + 'km' : d + 'm';
}
function toast(t) { wx.showToast({ title: String(t || '操作失败').slice(0, 20), icon: 'none' }); }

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
    this.setData({ scene: (app && app.globalData && app.globalData.scene) || '吃什么' });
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
    if (this.data.hasMore && !this.data.loading) this.load(false);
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
    this.setData({ loading: true, loadState: 'loading' });
    call('getMerchants', built.q).then(function (res) {
      const incoming = (res && res.list) || [];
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

  onRetry: function () { this.load(true); },

  onSceneTap: function (e) {
    this.setData({ scene: e.currentTarget.dataset.scene });
    this.load(true);
  },

  onSearch: function (e) {
    this.setData({ query: e.detail.value });
  },

  onTap: function (e) {
    nav.toDetail(e.currentTarget.dataset.id);
  },

  onFilterTap: function () {
    nav.toFilter();
  },

  onCompareTap: function (e) {
    nav.toCompare(e.currentTarget.dataset.id);
  }
});
