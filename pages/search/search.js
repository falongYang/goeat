/* pages/search/search.js —— 关键词搜索商家（CONTRACT §7.2 searchMerchants / §7.5 / §6.3 三态） */
const app = getApp();

function call(name, data) {
  let cloud;
  try {
    cloud = require('../../services/cloud.js');
  } catch (e) {
    return Promise.reject(new Error('services/cloud.js 尚未就绪'));
  }
  return Promise.resolve(cloud.callFunction(name, data));
}

const nav = require('../../services/nav.js');
const util = require('../../services/util.js');

function toast(title) {
  wx.showToast({ title: String(title || '操作失败').slice(0, 20), icon: 'none' });
}

function trackEvent(event, params) {
  try {
    const t = require('../../services/track.js');
    if (t && typeof t.track === 'function') t.track(event, params || {});
  } catch (e) { /* 埋点静默，不阻断 */ }
}

Page({
  data: {
    keyword: '',
    scene: '吃什么',
    list: [],
    loadState: 'empty', // loading | empty | error | ready
    searched: false
  },

  onLoad: function () {
    if (app && app.globalData && app.globalData.scene) {
      this.setData({ scene: app.globalData.scene });
    }
    // 300ms 防抖（util.debounce，§7.8 唯一实现）
    this._debouncedSearch = util.debounce(function () { this.doSearch(); }, 300);
  },

  onUnload: function () { this._seq = (this._seq || 0) + 1; },

  onInput: function (e) {
    this.setData({ keyword: (e.detail && e.detail.value) || '' });
    this._debouncedSearch.call(this);
  },

  onSceneTap: function (e) {
    this.setData({ scene: e.currentTarget.dataset.scene });
    if (this.data.keyword.trim()) this._debouncedSearch.call(this);
  },

  onClear: function () {
    this.setData({ keyword: '', list: [], loadState: 'empty', searched: false });
  },

  onRetry: function () {
    if (this.data.keyword.trim()) this.doSearch();
  },

  doSearch: function () {
    const self = this;
    const keyword = (this.data.keyword || '').trim();
    if (!keyword) {
      this.setData({ list: [], loadState: 'empty', searched: false });
      return;
    }
    const seq = (this._seq || 0) + 1;
    this._seq = seq;
    this.setData({ loadState: 'loading', searched: true });
    trackEvent('search_query', { keyword: keyword, scene: this.data.scene });

    call('searchMerchants', {
      keyword: keyword,
      scene: this.data.scene,
      limit: 12
    }).then(function (res) {
      if (seq !== self._seq) return; // 竞态保护：只接受最后一次输入的结果
      const list = (res && Array.isArray(res.list)) ? res.list : [];
      // 距离在 js 里算好塞进 data（避免 WXML 内联格式化，§约束）
      const view = list.map(function (m) {
        return Object.assign({}, m, { distanceText: util.formatDistance(m.distance) });
      });
      self.setData({ list: view, loadState: view.length ? 'ready' : 'empty' });
    }).catch(function () {
      if (seq !== self._seq) return;
      self.setData({ list: [], loadState: 'error' });
    });
  },

  onItemTap: function (e) {
    const id = e.currentTarget.dataset.id;
    if (!id) return;
    nav.toDetail(id);
  }
});
