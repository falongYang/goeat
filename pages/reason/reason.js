/* pages/reason/reason.js —— 决策理由卡：命中理由 / 比价结论 / 天气加权 */
const app = getApp();

function call(name, data) {
  let cloud;
  try { cloud = require('../../services/cloud.js'); } catch (e) {
    return Promise.reject(new Error('services/cloud.js 尚未就绪'));
  }
  return Promise.resolve(cloud.callFunction(name, data));
}
// v1.3 §6.3：跳转统一走 services/nav.js。
const nav = require('../../services/nav.js');
function toast(t) { wx.showToast({ title: String(t || '操作失败').slice(0, 20), icon: 'none' }); }

Page({
  data: {
    merchant: null,
    reasons: [],
    summary: null,
    weather: null,
    boosts: [],
    loading: true,
    // v1.3 §6.3 三态：'loading' | 'empty' | 'error' | 'ready'
    loadState: 'loading'
  },

  onLoad: function (options) {
    this.merchantId = options.merchantId || '';
    if (!this.merchantId) {
      // U3：缺 merchantId 时显式转 error，避免初始 'loading' 永久骨架卡死。
      this.setData({ loading: false, loadState: 'error' });
      toast('缺少商家参数');
      return;
    }
    this.load();
  },

  onShow: function () {},

  load: function () {
    const self = this;
    this.setData({ loading: true, loadState: 'loading' });

    // 商家命中理由 + 天气加权并行拉取；比价结论取服务端重算 summary。
    const pMerchant = call('getMerchants', { limit: 100, offset: 0 }).catch(function () { return { list: [] }; });
    const pWeather = call('getWeather', { lat: 39.9042, lng: 116.2270 }).catch(function () { return null; });
    const pPrice = call('comparePrices', { merchantId: this.merchantId }).catch(function () { return null; });

    Promise.all([pMerchant, pWeather, pPrice]).then(function (arr) {
      const m = ((arr[0] && arr[0].list) || []).find(function (x) { return x.id === self.merchantId; }) || null;
      const w = arr[1];
      const s = arr[2];
      const boosts = [];
      if (m && w && w.advice && Array.isArray(w.advice.boostCategories)) {
        w.advice.boostCategories.forEach(function (cat) {
          if (m.category === cat) boosts.push(cat);
        });
      }
      self.setData({
        merchant: m,
        reasons: (m && m.reason) || [],
        summary: s,
        weather: w,
        boosts: boosts,
        loading: false,
        loadState: m ? 'ready' : 'empty'
      });
    }).catch(function (err) {
      self.setData({ loading: false, loadState: 'error' });
      toast((err && err.message) || '理由加载失败');
    });
  },

  onRetry: function () {
    // 缺 id 的错误态无法重试恢复，提供返回列表入口；有 id 时正常重试。
    if (!this.merchantId) { this.onBack(); return; }
    this.load();
  },

  onBack: function () {
    nav.toMerchantList();
  },

  onCompareTap: function () {
    nav.toCompare(this.merchantId);
  }
});
