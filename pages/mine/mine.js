/* pages/mine/mine.js —— 我的：登录/openid、自动领券开关、收藏、卡包、认领 */
const app = getApp();

function getOpenid() {
  let auth = null;
  try { auth = require('../../services/auth.js'); } catch (e) { /* 文件尚未交付时降级 */ }
  if (auth && typeof auth.getOpenid === 'function') {
    return Promise.resolve(auth.getOpenid()).then(function (id) {
      if (app && app.globalData) app.globalData.openid = id;
      return id;
    }).catch(function () {
      return 'mock-openid-' + Date.now();
    });
  }
  // 降级占位：本工程简化为 mock-openid；services/auth.js 交付后自动改走真实实现。
  return new Promise(function (resolve) {
    wx.login({
      success: function (res) {
        const id = 'mock-openid-' + (res && res.code ? res.code.slice(0, 8) : Date.now());
        if (app && app.globalData) app.globalData.openid = id;
        resolve(id);
      },
      fail: function () { resolve('mock-openid-' + Date.now()); }
    });
  });
}
function toast(t) { wx.showToast({ title: String(t || '操作失败').slice(0, 20), icon: 'none' }); }

Page({
  data: {
    openid: '',
    loggedIn: false,
    autoCoupon: false,
    favoriteCount: 0,
    couponCount: 0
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
    getOpenid().then(function (id) {
      self.setData({ openid: id, loggedIn: true });
      wx.showToast({ title: '登录成功', icon: 'success' });
    }).catch(function (err) { toast((err && err.message) || '登录失败'); });
  },

  onAutoCoupon: function (e) {
    const val = !!e.detail.value;
    this.setData({ autoCoupon: val });
    try { wx.setStorageSync('goeat_auto_coupon', val); } catch (err) { /* 忽略 */ }
  },

  onWallet: function () { wx.navigateTo({ url: '/pages/wallet/wallet' }); },

  onFavorites: function () {
    // 收藏列表入口复用商家列表页（按收藏集合过滤由列表页 onShow 读取本地集合）。
    wx.switchTab({ url: '/pages/merchant/list/list' });
  },

  onClaim: function () {
    wx.navigateTo({ url: '/pages/claim/claim' });
  }
});
