/* pages/wallet/wallet.js —— 卡包：领券/可用券/未授权渠道/券面额合计 */
const app = getApp();

// v1.3 §6.1：身份统一走 services/auth.js（内含 globalData→云函数→稳定 mock 与 TTL/并发合并）。
const auth = require('../../services/auth.js');
// U7：未开自动领券时引导到「我的」开启（mine 为 tabBar 页，nav 内部 switchTab）。
const nav = require('../../services/nav.js');

function call(name, data) {
  let cloud;
  try { cloud = require('../../services/cloud.js'); } catch (e) {
    return Promise.reject(new Error('services/cloud.js 尚未就绪'));
  }
  return Promise.resolve(cloud.callFunction(name, data));
}
function util() {
  try { return require('../../services/util.js') || {}; } catch (e) { return {}; }
}
function toast(t) { wx.showToast({ title: String(t || '操作失败').slice(0, 20), icon: 'none' }); }

/** 读取自动领券开关：新键 goeat_auto_claim 优先，兼容旧键 goeat_auto_coupon。 */
function readAutoClaim() {
  try {
    const v = wx.getStorageSync('goeat_auto_claim');
    if (typeof v === 'boolean') return v;
    return !!wx.getStorageSync('goeat_auto_coupon');
  } catch (e) { return false; }
}

/** 读取本地券镜像：新键 goeat_user_coupons 优先，兼容旧键 goeat_my_coupons。 */
function readCoupons() {
  try {
    const c = wx.getStorageSync('goeat_user_coupons');
    if (Array.isArray(c)) return c;
  } catch (e) { /* 忽略 */ }
  try {
    const old = wx.getStorageSync('goeat_my_coupons');
    if (Array.isArray(old)) return old;
  } catch (e) { /* 忽略 */ }
  return [];
}

/** 写回券镜像到新键（同时兼容旧键，避免其它读者读空）。 */
function writeCoupons(list) {
  try {
    wx.setStorageSync('goeat_user_coupons', list);
    wx.setStorageSync('goeat_my_coupons', list);
  } catch (e) { /* 忽略 */ }
}

const ALL_CHANNELS = [
  { key: 'dianping', name: '大众点评' },
  { key: 'meituan', name: '美团' },
  { key: 'taobao', name: '淘宝' },
  { key: 'douyin', name: '抖音' },
  { key: 'kuaishou', name: '快手' }
];

Page({
  data: {
    available: [],
    unauthorized: [],
    totalFaceValue: 0,
    autoCoupon: false,
    claiming: false,
    lastResult: null,
    // v1.3 §6.3 三态 + v1.4 loading：'loading' | 'empty'（空卡包） | 'error'（领券失败） | 'ready'（有券）
    loadState: 'loading'
  },

  onLoad: function () {
    const auto = readAutoClaim();
    this.setData({ autoCoupon: auto, loadState: 'loading' });
    // 自动领券开关打开时，进页自动领一次（进程内去重，避免 onLoad/onShow 重复）。
    if (auto) this.maybeAutoClaim();
    this.loadCoupons();
  },

  onShow: function () {
    const auto = readAutoClaim();
    this.setData({ loadState: 'loading' });
    this.loadCoupons();
    if (this.data.autoCoupon !== auto) this.setData({ autoCoupon: auto });
    this.maybeAutoClaim();
  },

  // 开关开启时自动领券：每个页面实例仅自动触发一次；关闭时不做任何动作。
  maybeAutoClaim: function () {
    const auto = readAutoClaim();
    if (!auto || this._autoClaimDone) return;
    this._autoClaimDone = true;
    this.claimCoupons(auto);
  },

  loadCoupons: function () {
    // 进入时从本地券镜像读取；读不到显示 empty（§任务 4）。
    this.setData({ loadState: 'loading' });
    this.applyCoupons(readCoupons(), []);
  },

  applyCoupons: function (coupons, unauthorized) {
    const u = util();
    const list = (coupons || []).map(function (c) {
      return Object.assign({}, c, {
        channelName: c.channelName || (typeof u.platformName === 'function' ? u.platformName(c.channel) : c.channel)
      });
    });
    const total = list.reduce(function (s, c) { return s + (Number(c.faceValue) || 0); }, 0);
    this.setData({
      available: list,
      unauthorized: unauthorized || [],
      totalFaceValue: total,
      loadState: list.length ? 'ready' : 'empty'
    });
  },

  // U7：未开自动领券时，按钮引导前往「我的」开启（不再是误导性的「领券」toast 拦截）。
  onGoSetting: function () {
    // 先提示，再跳转 tabBar「我的」页（nav.toMine 内部 switchTab）。
    toast('请先在「我的」开启自动领券');
    if (typeof nav.toMine === 'function') nav.toMine();
  },

  onClaim: function () {
    // 用户显式点击「一键领券」：仅在开关开启时可点（WXML 已按 autoCoupon 切换按钮）。
    const auto = readAutoClaim();
    if (!auto) { this.onGoSetting(); return; }
    this.claimCoupons(auto);
  },

  // 实际领券公共方法：autoClaimEnabled 严格传用户开关状态（云函数默认关闭，开才传 true）。
  claimCoupons: function (autoClaimEnabled) {
    const self = this;
    if (this.data.claiming) return;
    this.setData({ claiming: true });
    auth.getOpenid().then(function (openid) {
      // openid 有效 + 用户开关开启（autoClaimEnabled）+ 渠道授权；未授权渠道由后端部分降级。
      const channels = ALL_CHANNELS.map(function (c) { return c.key; });
      return call('claimCoupons', { openid: openid, channels: channels, autoClaimEnabled: !!autoClaimEnabled }).then(function (res) {
        const fresh = (res && res.newCoupons) || [];
        const partial = (res && res.partialUnauthorized) || [];
        let mine = readCoupons();
        const ids = {};
        mine.forEach(function (c) { ids[c.id] = true; });
        fresh.forEach(function (c) { ids[c.id] = true; });
        const merged = Object.keys(ids).map(function (id) {
          return fresh.find(function (c) { return c.id === id; }) || mine.find(function (c) { return c.id === id; });
        }).filter(Boolean);
        writeCoupons(merged);

        // 领券后失效相关商家的价格摘要缓存，下次比价重算券后价。
        const touched = {};
        fresh.forEach(function (c) { if (c.merchantId) touched[c.merchantId] = true; });
        Object.keys(touched).forEach(function (mid) {
          call('invalidatePriceCache', { merchantId: mid }).catch(function () { /* 静默 */ });
        });

        const unauthorizedNames = partial.map(function (p) {
          const hit = ALL_CHANNELS.find(function (c) { return c.key === p; });
          return (hit && hit.name) || p;
        });
        self.setData({
          lastResult: {
            newCount: fresh.length,
            alreadyCount: ((res && res.alreadyClaimed) || []).length
          },
          claiming: false
        }, function () {
          self.applyCoupons(merged, unauthorizedNames);
          wx.showToast({
            title: fresh.length ? ('成功领取 ' + fresh.length + ' 张券') : '暂无新券',
            icon: 'success'
          });
        });
      });
    }).catch(function (err) {
      self.setData({ claiming: false, loadState: self.data.available.length ? 'ready' : 'error' });
      toast((err && err.message) || '领券失败');
    });
  },

  onRetry: function () { this.loadCoupons(); },

  onChannelTip: function () {
    const list = this.data.unauthorized;
    if (!list.length) {
      wx.showModal({
        title: '未授权渠道',
        content: '当前没有检测到未授权渠道；若领券失败，请确认已在对应平台官方渠道完成授权后再试',
        showCancel: false
      });
      return;
    }
    wx.showModal({
      title: '未授权渠道',
      content: list.join('、') + '\n请在对应平台官方渠道完成授权后再领券',
      showCancel: false
    });
  }
});
