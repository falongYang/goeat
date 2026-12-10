/* pages/pricewatch/pricewatch.js —— 降价提醒列表（R4 §7.5） */
const app = getApp();
const auth = require('../../services/auth.js');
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

Page({
  data: {
    list: [],
    loading: true,
    // §6.3 三态：'loading' | 'empty' | 'error' | 'ready'
    loadState: 'loading'
  },

  onLoad: function () {
    this.load();
  },

  onShow: function () {
    // 从比价页订阅返回后刷新列表。
    if (this._loaded) this.load();
  },

  onPullDownRefresh: function () {
    const self = this;
    this.load(function () { wx.stopPullDownRefresh(); });
  },

  load: function (done) {
    const self = this;
    // P2-2 竞态序号：onLoad/onShow/下拉刷新可能并发触发，只接受最后一次请求的结果。
    const seq = (this._seq || 0) + 1;
    this._seq = seq;
    this.setData({ loading: true, loadState: 'loading' });
    auth.getOpenid().then(function (openid) {
      if (seq !== self._seq) return; // P2-2：过期响应，丢弃
      return Promise.all([
        call('getPriceWatchList', { openid: openid }),
        call('getMerchants', { limit: 100, offset: 0 }).catch(function () { return { list: [] }; })
      ]).then(function (arr) {
        if (seq !== self._seq) return; // P2-2：过期响应，丢弃
        const watches = (arr[0] && arr[0].list) || [];
        const merchants = ((arr[1] && arr[1].list) || []);
        const nameMap = {};
        merchants.forEach(function (m) { if (m && m.id) nameMap[m.id] = m.name; });
        const u = util();
        const list = watches.map(function (w) {
          return Object.assign({}, w, {
            merchantName: nameMap[w.merchantId] || ('商家 ' + w.merchantId),
            thresholdText: typeof u.formatPrice === 'function' ? u.formatPrice(w.threshold) : ('¥' + w.threshold),
            timeText: typeof u.formatTime === 'function' ? u.formatTime(w.ts) : ''
          });
        });
        self.setData({
          list: list,
          loading: false,
          loadState: list.length ? 'ready' : 'empty'
        });
        self._loaded = true;
        if (done) done();
      });
    }).catch(function (err) {
      if (seq !== self._seq) return; // P2-2：过期响应，丢弃
      self.setData({ loading: false, loadState: 'error' });
      toast((err && err.message) || '降价提醒加载失败');
      if (done) done();
    });
  },

  onUnsubscribe: function (e) {
    const self = this;
    const merchantId = e.currentTarget.dataset.id;
    if (!merchantId) return;
    // 防重入：同一商家重复点「取消订阅」会并发写后端；进行中直接忽略，
    // 并在界面上给出「处理中…」反馈，避免重复成功提示。
    if (this._unsubBusy && this._unsubBusy[merchantId]) return;
    this._unsubBusy = this._unsubBusy || {};
    this._unsubBusy[merchantId] = true;
    this._patchUnsubLabel(merchantId, '处理中…');
    const release = function () {
      self._unsubBusy[merchantId] = false;
      self._patchUnsubLabel(merchantId, '取消订阅');
    };
    auth.getOpenid().then(function (openid) {
      return call('watchPrice', {
        openid: openid,
        merchantId: merchantId,
        action: 'unsubscribe'
      });
    }).then(function () {
      release();
      wx.showToast({ title: '已取消订阅', icon: 'success' });
      self.load();
    }).catch(function (err) {
      release();
      toast((err && err.message) || '取消订阅失败');
    });
  },

  // 仅更新指定商家的按钮文案，不触碰列表数据（避免与 load 的 setData 竞争）。
  _patchUnsubLabel: function (merchantId, text) {
    const patch = {};
    this.data.list.forEach(function (w, i) {
      if (w && w.merchantId === merchantId) patch['list[' + i + ']._cancelText'] = text;
    });
    if (Object.keys(patch).length) this.setData(patch);
  },

  onRetry: function () { this.load(); },

  // 空态引导：比价订阅需带 merchantId（nav.toCompare(id)），
  // 故先去商家列表挑商家 → 详情 → 比价页订阅，而非直接跳比价页。
  onGoCompare: function () {
    nav.toMerchantList();
  }
});
