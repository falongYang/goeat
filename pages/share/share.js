/* pages/share/share.js —— 决策海报（CONTRACT §7.5 / §6.3 三态） */
const app = getApp();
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
    merchant: null,
    loadState: 'loading', // loading | empty | error | ready
    reasonText: '',
    distanceText: '',
    bestText: ''
  },

  onLoad: function (query) {
    const id = (query && query.id) || '';
    if (id) {
      this.loadMerchant(id);
    } else {
      // 无 id：用 activeMerchant 兜底；没有则提示引导
      const m = (app && app.globalData && app.globalData.activeMerchant) || null;
      if (m) {
        this.applyMerchant(m);
      } else {
        this.setData({ loadState: 'empty' });
      }
    }
  },

  loadMerchant: function (id) {
    const self = this;
    const seq = (this._seq || 0) + 1;
    this._seq = seq;
    this.setData({ loadState: 'loading' });
    // 契约无按 id 单独取商家的云函数；同 detail.js 用 getMerchants 后按 id 找。
    call('getMerchants', { limit: 100, offset: 0 }).then(function (res) {
      if (seq !== self._seq) return;
      const list = (res && Array.isArray(res.list)) ? res.list : [];
      const m = list.find(function (x) { return String(x.id) === String(id); });
      if (m) self.applyMerchant(m);
      else {
        const local = (app && app.globalData && app.globalData.activeMerchant);
        if (local && String(local.id) === String(id)) self.applyMerchant(local);
        else self.setData({ loadState: 'error' });
      }
    }).catch(function () {
      if (seq !== self._seq) return;
      const local = (app && app.globalData && app.globalData.activeMerchant);
      if (local && String(local.id) === String(id)) self.applyMerchant(local);
      else self.setData({ loadState: 'error' });
    });
  },

  applyMerchant: function (m) {
    const reasons = Array.isArray(m.reason) ? m.reason : (m.reason ? [m.reason] : []);
    const ps = m.priceSummary || {};
    this.setData({
      merchant: m,
      loadState: 'ready',
      reasonText: reasons.length ? reasons[0] : '这家值得一试，就它了！',
      distanceText: util.formatDistance(m.distance),
      bestText: ps.bestPrice ? ('券后 ¥' + ps.bestPrice + ' · 省 ¥' + (ps.maxSaving || 0)) : ''
    });
    trackEvent('share_click', { merchantId: m.id, entry: 'poster' }, 'tools_open');
  },

  onRetry: function () {
    const id = this.data.merchant && this.data.merchant.id;
    if (id) this.loadMerchant(id);
    else this.setData({ loadState: 'empty' });
  },

  onSavePoster: function () {
    // 纯 WXML 卡片海报：不引入 Canvas/相册权限，长按需用户自行截图保存。
    toast('长按图片保存，或截图分享给好友');
  },

  onBack: function () {
    nav.back(1);
  }
});
