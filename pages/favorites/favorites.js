/* pages/favorites/favorites.js —— 我的收藏（CONTRACT §7.2 getFavorites / §7.5 / §6.3 三态） */
const app = getApp();
const auth = require('../../services/auth.js');
const nav = require('../../services/nav.js');
const util = require('../../services/util.js');

function call(name, data) {
  let cloud;
  try {
    cloud = require('../../services/cloud.js');
  } catch (e) {
    return Promise.reject(new Error('services/cloud.js 尚未就绪'));
  }
  return Promise.resolve(cloud.callFunction(name, data));
}

function toast(title) {
  wx.showToast({ title: String(title || '操作失败').slice(0, 20), icon: 'none' });
}

function trackEvent(event, params) {
  try {
    const t = require('../../services/track.js');
    if (t && typeof t.track === 'function') t.track(event, params || {});
  } catch (e) { /* 埋点静默 */ }
}

Page({
  data: {
    list: [],
    loadState: 'loading' // loading | empty | error | ready
  },

  onShow: function () {
    this.loadFavorites();
  },

  onPullDownRefresh: function () {
    const self = this;
    this.loadFavorites().then(function () { wx.stopPullDownRefresh(); });
  },

  loadFavorites: function () {
    const self = this;
    const seq = (this._seq || 0) + 1;
    this._seq = seq;
    this.setData({ loadState: 'loading' });

    return auth.getOpenid().then(function (openid) {
      return call('getFavorites', { openid: openid, limit: 20 });
    }).then(function (res) {
      if (seq !== self._seq) return; // 竞态保护
      const list = (res && Array.isArray(res.list)) ? res.list : [];
      const view = list.map(function (m) {
        return Object.assign({}, m, { distanceText: util.formatDistance(m.distance) });
      });
      self.setData({ list: view, loadState: view.length ? 'ready' : 'empty' });
    }).catch(function () {
      if (seq !== self._seq) return;
      self.setData({ list: [], loadState: 'error' });
    });
  },

  onRetry: function () {
    this.loadFavorites();
  },

  onItemTap: function (e) {
    const id = e.currentTarget.dataset.id;
    if (!id) return;
    nav.toDetail(id);
  },

  onBrowseTap: function () {
    trackEvent('scene_select', { entry: 'favorites_empty' }, 'filter_change');
    nav.toMerchantList(); // tabBar 页由 nav 内部走 switchTab
  }
});
