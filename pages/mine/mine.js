/* pages/mine/mine.js —— 我的：登录/openid、自动领券开关、收藏、卡包、认领 */
const app = getApp();

// v1.3 §6.1：身份统一走 services/auth.js（内含 globalData→云函数→稳定 mock 与 TTL/并发合并）。
const auth = require('../../services/auth.js');
// v1.3 §6.3：跳转统一走 services/nav.js（tabBar 页自动 switchTab）。
const nav = require('../../services/nav.js');

function toast(t) { wx.showToast({ title: String(t || '操作失败').slice(0, 20), icon: 'none' }); }

Page({
  data: {
    openid: '',
    loggedIn: false,
    autoCoupon: false,
    favoriteCount: 0,
    couponCount: 0,
    // v1.3 §6.3 三态：'loading' | 'empty' | 'error' | 'ready'
    loadState: 'ready'
  },

  onLoad: function () {
    this.setData({ autoCoupon: !!wx.getStorageSync('goeat_auto_coupon') });
  },

  onShow: function () {
    this.refreshCounts();
    if (app && app.globalData && app.globalData.openid) {
      this.setData({ openid: app.globalData.openid, loggedIn: true });
    }
  },

  refreshCounts: function () {
    let fav = 0;
    try {
      const set = wx.getStorageSync('goeat_favorites') || {};
      fav = Object.keys(set).length;
    } catch (e) { /* 忽略 */ }
    let coupons = 0;
    try {
      const c = wx.getStorageSync('goeat_my_coupons') || [];
      coupons = c.length;
    } catch (e) { /* 忽略 */ }
    this.setData({ favoriteCount: fav, couponCount: coupons });
  },

  onLogin: function () {
    const self = this;
    // auth.getOpenid() 内部已吞掉所有失败并降级为稳定 mock，永不 reject。
    auth.getOpenid().then(function (id) {
      if (app && app.globalData) app.globalData.openid = id;
      self.setData({ openid: id, loggedIn: true, loadState: 'ready' });
      wx.showToast({ title: '登录成功', icon: 'success' });
    });
  },

  onAutoCoupon: function (e) {
    const val = !!e.detail.value;
    this.setData({ autoCoupon: val });
    try { wx.setStorageSync('goeat_auto_coupon', val); } catch (err) { /* 忽略 */ }
  },

  onWallet: function () { nav.toWallet(); },

  onFavorites: function () {
    // 收藏列表入口复用商家列表页（tabBar 页，nav 内部自动 switchTab）。
    nav.toMerchantList();
  },

  onClaim: function () { nav.toClaim(); }
});
