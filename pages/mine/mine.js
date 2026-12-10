/* pages/mine/mine.js —— 我的：登录/openid、自动领券开关、收藏、卡包、认领 */
const app = getApp();

// v1.3 §6.1：身份统一走 services/auth.js（内含 globalData→云函数→稳定 mock 与 TTL/并发合并）。
const auth = require('../../services/auth.js');
// v1.3 §6.3：跳转统一走 services/nav.js（tabBar 页自动 switchTab）。
const nav = require('../../services/nav.js');

// R4：埋点服务由 shared-utils agent 新增（services/track.js），此处 try/catch 兼容未就绪场景。
function track(event, params) {
  try {
    const t = require('../../services/track.js');
    const fn = (t && (t.track || t.trackEvent)) || (typeof t === 'function' ? t : null);
    if (typeof fn === 'function') fn(event, params || {});
  } catch (e) { /* 埋点失败静默，不阻断主流程（§7.7） */ }
}

function toast(t) { wx.showToast({ title: String(t || '操作失败').slice(0, 20), icon: 'none' }); }

/** 判断是否为体验模式 mock openid（§7.6.1，前缀 mock-openid-）。 */
function isMockOpenid(id) { return typeof id === 'string' && id.indexOf('mock-openid-') === 0; }

/** openid 脱敏：保留前 6 后 4，中间 ****（如 oabcde****wxyz）。 */
function maskOpenid(id) {
  const s = typeof id === 'string' ? id : '';
  if (s.length <= 10) return s;
  return s.slice(0, 6) + '****' + s.slice(-4);
}

/** 同步自动领券开关到 globalData 与本地存储（键 goeat_auto_claim）。 */
function persistAutoClaim(val) {
  if (app && app.globalData) app.globalData.autoClaim = !!val;
  try { wx.setStorageSync('goeat_auto_claim', !!val); } catch (err) { /* 忽略 */ }
}

Page({
  data: {
    openid: '',
    openidMask: '',
    isMock: false,
    loggedIn: false,
    autoCoupon: false,
    favoriteCount: 0,
    couponCount: 0,
    // v1.3 §6.3 三态：'loading' | 'empty' | 'error' | 'ready'
    loadState: 'ready'
  },

  onLoad: function () {
    // R4：恢复自动领券开关（新键优先，兼容旧键 goeat_auto_coupon）。
    let auto = false;
    try {
      const v = wx.getStorageSync('goeat_auto_claim');
      auto = (typeof v === 'boolean') ? v : !!wx.getStorageSync('goeat_auto_coupon');
    } catch (e) { auto = false; }
    this.setData({ autoCoupon: auto });
    persistAutoClaim(auto);
  },

  onShow: function () {
    this.refreshCounts();
    if (app && app.globalData && app.globalData.openid) {
      const id = app.globalData.openid;
      this.setData({ openid: id, openidMask: maskOpenid(id), isMock: isMockOpenid(id), loggedIn: true });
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
      // 新键优先，兼容旧键 goeat_my_coupons。
      let c = wx.getStorageSync('goeat_user_coupons');
      if (!c) c = wx.getStorageSync('goeat_my_coupons');
      coupons = (c || []).length;
    } catch (e) { /* 忽略 */ }
    this.setData({ favoriteCount: fav, couponCount: coupons });
  },

  onLogin: function () {
    const self = this;
    // R4：埋点 app_launch（try/catch 兼容，不阻断登录）。
    track('app_launch');
    // auth.getOpenid() 内部已吞掉所有失败并降级为稳定 mock，永不 reject。
    auth.getOpenid().then(function (id) {
      if (app && app.globalData) app.globalData.openid = id;
      self.setData({
        openid: id,
        openidMask: maskOpenid(id),
        isMock: isMockOpenid(id),
        loggedIn: true,
        loadState: 'ready'
      });
      // mock 时提示「体验模式已开启」，真实 openid 提示「登录成功」。
      wx.showToast({
        title: isMockOpenid(id) ? '体验模式已开启' : '登录成功',
        icon: 'success'
      });
    });
  },

  onAutoCoupon: function (e) {
    const val = !!e.detail.value;
    this.setData({ autoCoupon: val });
    persistAutoClaim(val);
  },

  onWallet: function () { nav.toWallet(); },

  onFavorites: function () {
    // U6：修复为进入「我的收藏」新页（nav.toFavorites，shared-utils agent 新增）。
    // 兼容未就绪场景：缺失时回退到商家列表，避免死控件。
    if (typeof nav.toFavorites === 'function') nav.toFavorites();
    else nav.toMerchantList();
  },

  onClaim: function () { nav.toClaim(); }
});
