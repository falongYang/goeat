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
const auth = require('../../services/auth.js');
// R4 §7.7：埋点统一走 services/track.js，try/catch 兼容、失败不阻断业务。
function trackEvent(event, params) {
  try {
    const t = require('../../services/track.js');
    if (t && typeof t.track === 'function') t.track(event, params || {});
  } catch (e) { /* 埋点失败静默 */ }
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
    // §6.3 三态：'loading' | 'empty' | 'error' | 'ready'
    loadState: 'loading'
  },

  onLoad: function (options) {
    this.setData({ merchantId: options.merchantId || '' });
    trackEvent('compare_view', { merchantId: options.merchantId || '' });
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
    // P2-3 竞态序号：onPullDownRefresh/onRetry 可能并发，只接受最后一次比价结果。
    const seq = (this._loadSeq || 0) + 1;
    this._loadSeq = seq;
    this.setData({ loading: true, loadState: 'loading' });
    call('comparePrices', { merchantId: this.data.merchantId }).then(function (s) {
      if (seq !== self._loadSeq) return; // P2-3：过期响应，丢弃
      if (!s) throw new Error('比价结果为空');
      const slots = alignQuotes(s.quotes, s.bestQuote);
      const best = s.bestQuote;
      const hasQuotes = slots.some(function (x) { return !x.missing; });
      // 修正（原 83 行逻辑反了）：authoritative merchantId 取 s.merchantId，
      // 不再因 best 带 merchantId 而把 merchantName 置空；名称由 loadMerchantName 异步补齐。
      const authoritativeId = s.merchantId || (best && best.merchantId) || self.data.merchantId;
      self.setData({
        merchantId: authoritativeId,
        merchantName: '',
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
      self.loadMerchantName(authoritativeId);
      if (done) done();
    }).catch(function (err) {
      if (seq !== self._loadSeq) return; // P2-3：过期响应，丢弃
      self.setData({ loading: false, loadState: 'error', slots: alignQuotes([], null) });
      toast((err && err.message) || '比价加载失败');
      if (done) done();
    });
  },

  onRetry: function () { this.load(); },

  loadMerchantName: function (id) {
    const self = this;
    if (!id) return;
    // P2-3 竞态序号：多次 load 可能并发补齐名称，只接受最后一次请求结果。
    const seq = (this._nameSeq || 0) + 1;
    this._nameSeq = seq;
    call('getMerchants', { limit: 100, offset: 0 }).then(function (res) {
      if (seq !== self._nameSeq) return; // P2-3：过期响应，丢弃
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
  },

  // R4 §7.5：最优价出来后提供输入阈值订阅降价提醒（watchPrice subscribe）。
  onWatchPrice: function () {
    const self = this;
    if (!this.data.merchantId) { toast('缺少商家参数'); return; }
    if (!this.data.hasQuotes || this.data.bestPrice == null) { toast('暂无最优价，无法订阅'); return; }
    wx.showModal({
      title: '🔔 降价提醒',
      content: '输入目标价（严格低于当前券后最优价时提醒），当前券后最优 ¥' + self.data.bestPrice,
      editable: true,
      // 占位给一个真实低于最优价的示例（约 9 折、两位小数），避免用户照抄最优价而必然被边界校验拒绝。
      placeholderText: '例如 ' + Math.max(0.01, Math.floor(self.data.bestPrice * 90) / 100),
      success: function (res) {
        if (!res.confirm) return;
        const raw = typeof res.content === 'string' ? res.content.trim() : '';
        const threshold = Number(raw);
        // 边界校验：空白、非数字、NaN、Infinity、负数、0 一律拒绝；两位小数以内。
        if (!raw || !/^\d+(\.\d{1,2})?$/.test(raw) || !isFinite(threshold) || threshold <= 0) {
          toast('请输入有效价格（最多两位小数）');
          return;
        }
        // P2-7：目标价必须严格低于当前券后最优价，否则订阅无意义；上限兜底防止订阅离谱阈值。
        if (threshold >= self.data.bestPrice) {
          toast('目标价需低于当前最优价 ¥' + self.data.bestPrice);
          return;
        }
        if (threshold > 1000000) { toast('目标价超出可订阅范围'); return; }
        // 防重入：连点「降价提醒」会弹出多个输入框并重复写订阅，进行中直接忽略。
        if (self._subscribing) return;
        self._subscribing = true;
        auth.getOpenid().then(function (openid) {
          return call('watchPrice', {
            openid: openid,
            merchantId: self.data.merchantId,
            threshold: threshold,
            action: 'subscribe'
          });
        }).then(function () {
          trackEvent('price_watch_subscribe', {
            merchantId: self.data.merchantId,
            threshold: threshold
          });
          wx.showToast({ title: '已订阅降价提醒', icon: 'success' });
          self._subscribing = false;
        }).catch(function (err) {
          self._subscribing = false;
          toast((err && err.message) || '订阅失败');
        });
      }
    });
  }
});
