/* pages/wallet/wallet.js —— 卡包：领券/可用券/未授权渠道/券面额合计 */
const app = getApp();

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
function getOpenid() {
  let auth = null;
  try { auth = require('../../services/auth.js'); } catch (e) { /* 降级 */ }
  if (auth && typeof auth.getOpenid === 'function') {
    return Promise.resolve(auth.getOpenid()).catch(function () {
      return 'mock-openid-' + Date.now();
    });
  }
  return Promise.resolve((app && app.globalData && app.globalData.openid) || 'mock-openid-' + Date.now());
}
function toast(t) { wx.showToast({ title: String(t || '操作失败').slice(0, 20), icon: 'none' }); }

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
    lastResult: null
  },

  onLoad: function () {
    this.setData({ autoCoupon: !!wx.getStorageSync('goeat_auto_coupon') });
    this.loadCoupons();
  },

  onShow: function () { this.loadCoupons(); },

  loadCoupons: function () {
    const self = this;
    // 契约中可用券由 claimCoupons 返回；未领取时先展示空卡包 + 领券入口。
    // 本地镜像记录已领券，避免重复领取展示。
    let mine = [];
    try { mine = wx.getStorageSync('goeat_my_coupons') || []; } catch (e) { /* 忽略 */ }
    self.applyCoupons(mine, []);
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
      totalFaceValue: total
    });
  },

  onClaim: function () {
    const self = this;
    if (this.data.claiming) return;
    this.setData({ claiming: true });
    getOpenid().then(function (openid) {
      // 简化三条件：openid 有效 + 自动领券开关（用户可在「我的」打开）+ 渠道授权。
      // 这里由按钮显式触发，等价于用户授权；渠道列表为全部 5 个，未授权渠道由后端部分降级。
      const channels = ALL_CHANNELS.map(function (c) { return c.key; });
      // 按钮显式点击 = 用户授权，云函数默认关闭自动领券，这里显式开启
      return call('claimCoupons', { openid: openid, channels: channels, autoClaimEnabled: true }).then(function (res) {
        const fresh = (res && res.newCoupons) || [];
        const partial = (res && res.partialUnauthorized) || [];
        let mine = [];
        try { mine = wx.getStorageSync('goeat_my_coupons') || []; } catch (e) { /* 忽略 */ }
        const ids = {};
        mine.forEach(function (c) { ids[c.id] = true; });
        fresh.forEach(function (c) { ids[c.id] = true; });
        const merged = Object.keys(ids).map(function (id) {
          return fresh.find(function (c) { return c.id === id; }) || mine.find(function (c) { return c.id === id; });
        }).filter(Boolean);
        try { wx.setStorageSync('goeat_my_coupons', merged); } catch (e) { /* 忽略 */ }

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
      self.setData({ claiming: false });
      toast((err && err.message) || '领券失败');
    });
  },

  onChannelTip: function () {
    const list = this.data.unauthorized;
    if (!list.length) { toast('所有渠道均已授权'); return; }
    wx.showModal({
      title: '未授权渠道',
      content: list.join('、') + '\n请在对应平台官方渠道完成授权后再领券',
      showCancel: false
    });
  }
});
