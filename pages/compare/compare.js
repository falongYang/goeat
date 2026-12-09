/* pages/compare/compare.js —— 5 渠道比价（只读服务端重算 summary） */
const CHANNELS = [
  { key: 'dianping', name: '大众点评', cls: 'dp' },
  { key: 'meituan', name: '美团', cls: 'mt' },
  { key: 'taobao', name: '淘宝', cls: 'tb' },
  { key: 'douyin', name: '抖音', cls: 'dy' },
  { key: 'kuaishou', name: '快手', cls: 'ks' }
];

function call(name, data) {
  let cloud;
  try { cloud = require('../../services/cloud.js'); } catch (e) {
    return Promise.reject(new Error('services/cloud.js 尚未就绪'));
  }
  return Promise.resolve(cloud.callFunction(name, data));
}
function toast(t) { wx.showToast({ title: String(t || '操作失败').slice(0, 20), icon: 'none' }); }

// 5 槽对齐：缺失渠道以 null 占位；bestQuote 用 channel 匹配标星（不用预存汇总当真值）。
function alignQuotes(quotes, bestQuote) {
  const src = Array.isArray(quotes) ? quotes : [];
  const bestChannel = bestQuote && bestQuote.channel;
  const bestId = bestQuote && bestQuote.id;
  return CHANNELS.map(function (c) {
    let q = src.find(function (x) { return x && x.channel === c.key; });
    if (!q) q = null;
    return {
      channel: c.key,
      channelName: c.name,
      cls: c.cls,
      quote: q,
      missing: !q,
      isBest: !!(q && ((bestId && q.id === bestId) || (!bestId && bestChannel === c.key))),
      needsCheck: !!(q && q.needsCheck)
    };
  });
}

Page({
  data: {
    merchantId: '',
    merchantName: '',
    loading: true,
    slots: [],
    bestPrice: null,
    bestChannelName: '',
    marketAvgPrice: null,
    maxSaving: null,
    savingRate: '',
    stale: false,
    hasQuotes: false,
    // v1.3 §6.3 三态：'loading' | 'empty' | 'error' | 'ready'
    loadState: 'loading'
  },

  onLoad: function (options) {
    this.setData({ merchantId: options.merchantId || '' });
    this.load();
  },

  onShow: function () {},

  onPullDownRefresh: function () {
    const self = this;
    this.load(function () { wx.stopPullDownRefresh(); });
  },

  load: function (done) {
    const self = this;
    if (!this.data.merchantId) {
      this.setData({ loading: false, loadState: 'empty' });
      toast('缺少商家参数');
      if (done) done();
      return;
    }
    this.setData({ loading: true, loadState: 'loading' });
    call('comparePrices', { merchantId: this.data.merchantId }).then(function (s) {
      if (!s) throw new Error('比价结果为空');
      const slots = alignQuotes(s.quotes, s.bestQuote);
      const best = s.bestQuote;
      const hasQuotes = slots.some(function (x) { return !x.missing; });
      self.setData({
        merchantName: (best && best.merchantId) ? '' : (s.merchantId || ''),
        slots: slots,
        bestPrice: s.bestPrice,
        bestChannelName: best ? (best.channelName || best.channel || '') : '',
        marketAvgPrice: s.marketAvgPrice,
        maxSaving: s.maxSaving,
        savingRate: s.savingRate || '',
        stale: !!s.stale,
        hasQuotes: hasQuotes,
        loading: false,
        loadState: hasQuotes ? 'ready' : 'empty'
      });
      // 商家名按需从 getMerchants 补齐（不影响比价真值）。
      self.loadMerchantName(s.merchantId);
      if (done) done();
    }).catch(function (err) {
      self.setData({ loading: false, loadState: 'error', slots: alignQuotes([], null) });
      toast((err && err.message) || '比价加载失败');
      if (done) done();
    });
  },

  onRetry: function () { this.load(); },

  loadMerchantName: function (id) {
    const self = this;
    if (!id) return;
    call('getMerchants', { limit: 100, offset: 0 }).then(function (res) {
      const m = ((res && res.list) || []).find(function (x) { return x.id === id; });
      if (m) self.setData({ merchantName: m.name });
    }).catch(function () { /* 名称缺失不阻塞比价展示 */ });
  },

  onQuoteTap: function (e) {
    const i = Number(e.currentTarget.dataset.index);
    const slot = this.data.slots[i];
    if (!slot || slot.missing) { toast('该渠道暂无报价'); return; }
    const q = slot.quote;
    const lines = [
      q.productName || '套餐',
      '现价 ¥' + q.price + ' · 券后 ¥' + q.afterCouponPrice,
      q.couponFaceValue > 0 ? ('已用券减 ¥' + q.couponFaceValue) : '无可用券'
    ];
    if (q.needsCheck) lines.push('⚠️ 口径待核实');
    wx.showModal({ title: slot.channelName + ' 报价', content: lines.join('\n'), showCancel: false });
  }
});
